//! Loopback HTTP server that streams video preview proxies to the WebView.
//!
//! **Why this exists.** WebKitGTK's media pipeline accepts `http(s)` and
//! `blob:` and refuses everything else — `asset://` and `file://` both fail
//! with `MEDIA_ERR_SRC_NOT_SUPPORTED` — and a `blob:` larger than roughly
//! 2.4 MB plays for about half a second before the pipeline fires a premature
//! end-of-stream and the playhead jumps to the duration. That left loopback
//! HTTP as the only channel that is not size-capped. The full evidence, and
//! the alternatives ruled out against the real engine, are in DECISIONS →
//! "Video preview streams over a loopback HTTP server".
//!
//! **What it is not.** It is not a general static-file server and must never
//! become one. It binds `127.0.0.1` on an ephemeral port — never `0.0.0.0` —
//! and serves only the handful of paths a tool has explicitly [published],
//! each behind an unguessable token. An unknown token is a 404 before any
//! filesystem call, and the resolved path is re-checked against the
//! preview-proxy guard on every request, so a leaked token can still only
//! ever yield a throwaway proxy in the temp dir.
//!
//! The server starts lazily on the first proxy a video tool prepares, so an
//! app that never opens one never opens a socket. It then lives for the rest
//! of the process; tiny_http owns a blocking accept loop on its own thread,
//! which is why tokio needs no extra features for this.
//!
//! [published]: PreviewServer::publish

use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use multitool_core::preview::parse_single_range;
use multitool_core::AppError;
use tiny_http::{Header, Request, Response, Server, StatusCode};

use crate::preview_proxy::is_owned_proxy;

/// Cap on the bytes returned for one ranged request. GStreamer asks for what
/// it wants and re-requests the rest, so answering a narrower range than was
/// asked for is both legal and what keeps a long proxy from being read into
/// memory in one go. Mirrors the cap Tauri's own asset protocol applies.
const MAX_CHUNK: u64 = 1024 * 1024;

static SERVER: OnceLock<PreviewServer> = OnceLock::new();

/// Handle to the running server. Cloning shares the same published-path table.
#[derive(Clone)]
pub struct PreviewServer {
    base_url: String,
    published: Arc<Mutex<HashMap<String, PathBuf>>>,
}

/// The process-wide preview server, started on first use.
///
/// Errors with `AppError::ProcessingFailed` if the loopback socket can't be
/// bound — the caller surfaces that rather than silently falling back to a
/// preview channel we know is broken above 2.4 MB.
pub fn server() -> Result<&'static PreviewServer, AppError> {
    if let Some(existing) = SERVER.get() {
        return Ok(existing);
    }
    let started = PreviewServer::start()?;
    // A concurrent caller may have won the race; theirs is just as good.
    Ok(SERVER.get_or_init(|| started))
}

impl PreviewServer {
    fn start() -> Result<Self, AppError> {
        let server = Server::http("127.0.0.1:0").map_err(|err| AppError::ProcessingFailed {
            detail: format!("failed to bind the preview server to loopback: {err}"),
        })?;
        let port = server
            .server_addr()
            .to_ip()
            .ok_or_else(|| AppError::ProcessingFailed {
                detail: "preview server bound a non-IP address".to_string(),
            })?
            .port();

        let published: Arc<Mutex<HashMap<String, PathBuf>>> = Arc::new(Mutex::new(HashMap::new()));
        let table = Arc::clone(&published);
        std::thread::Builder::new()
            .name("preview-server".into())
            .spawn(move || {
                for request in server.incoming_requests() {
                    // One slow request must not wedge the accept loop, but a
                    // media pipeline opens few connections — serving inline
                    // keeps ordering simple and bounded by MAX_CHUNK.
                    let _ = respond(request, &table);
                }
            })
            .map_err(|err| AppError::ProcessingFailed {
                detail: format!("failed to spawn the preview server thread: {err}"),
            })?;

        tracing::debug!(port, "preview server listening on loopback");
        Ok(Self {
            base_url: format!("http://127.0.0.1:{port}"),
            published,
        })
    }

    /// Publish `path` behind a fresh token and return the URL to play it from.
    ///
    /// `token` is the proxy's own stem, which already carries the per-pick job
    /// UUID — unguessable, and it keeps the served URL correlatable with the
    /// file on disk when debugging.
    pub fn publish(&self, path: &Path) -> Result<String, AppError> {
        if !is_owned_proxy(path) {
            return Err(AppError::ProcessingFailed {
                detail: format!(
                    "refusing to publish {}: not a multitool preview proxy in the temp dir",
                    path.display()
                ),
            });
        }
        let token = path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or_else(|| AppError::ProcessingFailed {
                detail: format!("preview proxy {} has no filename", path.display()),
            })?
            .to_string();

        let mut table = self
            .published
            .lock()
            .map_err(|_| AppError::ProcessingFailed {
                detail: "preview server table was poisoned".to_string(),
            })?;
        table.insert(token.clone(), path.to_path_buf());
        Ok(format!("{}/{token}", self.base_url))
    }

    /// Stop serving `path`. Called alongside deleting the proxy, so a token
    /// outlives neither the file nor the tool session that made it.
    pub fn unpublish(&self, path: &Path) {
        if let Ok(mut table) = self.published.lock() {
            table.retain(|_, published| published != path);
        }
    }

    /// Stop serving everything. Pairs with the stale-proxy sweep.
    pub fn unpublish_all(&self) {
        if let Ok(mut table) = self.published.lock() {
            table.clear();
        }
    }
}

fn header(name: &str, value: &str) -> Option<Header> {
    Header::from_bytes(name.as_bytes(), value.as_bytes()).ok()
}

/// Resolve one request and write its response.
fn respond(request: Request, table: &Mutex<HashMap<String, PathBuf>>) -> std::io::Result<()> {
    // `url()` is the path (plus any query); the token is its single segment.
    let token = request
        .url()
        .trim_start_matches('/')
        .split('?')
        .next()
        .unwrap_or_default()
        .to_string();

    let path = table.lock().ok().and_then(|t| t.get(&token).cloned());
    // An unknown token stops here, before any filesystem call. The guard is
    // re-checked even for a known one: the table is in-process, but a proxy
    // path must still be a throwaway proxy in the temp dir.
    let Some(path) = path.filter(|p| is_owned_proxy(p)) else {
        return request.respond(Response::empty(StatusCode(404)));
    };

    let mut file = match std::fs::File::open(&path) {
        Ok(file) => file,
        Err(_) => return request.respond(Response::empty(StatusCode(404))),
    };
    let len = match file.metadata() {
        Ok(meta) => meta.len(),
        Err(_) => return request.respond(Response::empty(StatusCode(500))),
    };

    let range_header = request
        .headers()
        .iter()
        .find(|h| h.field.equiv("Range"))
        .map(|h| h.value.as_str().to_string());

    match parse_single_range(range_header.as_deref(), len) {
        // Unsatisfiable: 416 must carry the real length so the client can
        // recover rather than retry the same bad range.
        Err(()) => {
            let mut response = Response::empty(StatusCode(416));
            if let Some(h) = header("Content-Range", &format!("bytes */{len}")) {
                response.add_header(h);
            }
            request.respond(response)
        }
        // No range: hand over the whole proxy.
        Ok(None) => {
            let mut response = Response::from_file(file).with_status_code(StatusCode(200));
            for h in content_headers() {
                response.add_header(h);
            }
            request.respond(response)
        }
        Ok(Some(range)) => {
            let serve = range.len().min(MAX_CHUNK);
            let end = range.start + serve - 1;
            if file.seek(SeekFrom::Start(range.start)).is_err() {
                return request.respond(Response::empty(StatusCode(500)));
            }
            let mut buf = vec![0u8; usize::try_from(serve).unwrap_or(usize::MAX)];
            if let Err(err) = file.read_exact(&mut buf) {
                tracing::warn!(?err, "preview server short read");
                return request.respond(Response::empty(StatusCode(500)));
            }
            let mut response = Response::from_data(buf).with_status_code(StatusCode(206));
            for h in content_headers() {
                response.add_header(h);
            }
            if let Some(h) = header(
                "Content-Range",
                &format!("bytes {}-{end}/{len}", range.start),
            ) {
                response.add_header(h);
            }
            request.respond(response)
        }
    }
}

/// Headers every success response carries. `Accept-Ranges` is what tells the
/// media pipeline it may seek at all.
fn content_headers() -> Vec<Header> {
    [("Content-Type", "video/webm"), ("Accept-Ranges", "bytes")]
        .into_iter()
        .filter_map(|(name, value)| header(name, value))
        .collect()
}
