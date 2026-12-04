# Video preview: loopback HTTP server

Ephemeral working doc. Delete when this ships.

## The bug

Video Trimmer and Video Compress show their preview by fetching the WebM proxy
over the asset protocol, then playing it from `URL.createObjectURL(blob)`. Above
roughly **2.4 MB of blob**, WebKitGTK fires a premature end-of-stream: playback
runs for about half a second, then `currentTime` jumps to the exact duration and
pauses. Reported as "it jumps straight to the end"; near the threshold it reads
as "plays a few seconds, no sound".

Measured on a 1920×1080 30fps OBS capture, proxy sizes from the shipped recipe:

| Proxy | Size | Duration | Playback |
| --- | --- | --- | --- |
| 28s source | 0.82 MB | 28.3s | plays |
| 125s source, 854px crf50 | 1.07 MB | 125.4s | plays |
| 125s source, 854px crf34 | 1.92 MB | 125.4s | plays |
| 125s source, 854px crf30 | 2.23 MB | 125.4s | plays |
| 125s source, 854px crf26 | 2.57 MB | 125.4s | **jumps to end** |
| 30s source, 1280px crf8 | 4.02 MB | 30.0s | **jumps to end** |
| 125s source, shipped recipe | 3.63 MB | 125.4s | **jumps to end** |

Size decides it, not duration: a long small proxy plays, a short large one does
not. Everything upstream is healthy — the proxy transcodes correctly, the fetch
returns all bytes, `duration` and `seekable` are right and `readyState` is 4.

## Why a loopback server

Ruled out against real WebKitGTK 4.1 (PyGObject harness, same engine the app
embeds):

| Channel | Result |
| --- | --- |
| `<video src="asset://…">` | `MEDIA_ERR_SRC_NOT_SUPPORTED` — pipeline rejects the scheme |
| `<video src="file://…">` | `MEDIA_ERR_SRC_NOT_SUPPORTED` |
| `response.blob()` instead of `new Blob([arrayBuffer])` | same jump to end — it is a blob limit, not an ArrayBuffer artifact |
| MediaSource Extensions | `isTypeSupported('video/webm; codecs="vp9,opus"')` is false; `addSourceBuffer` throws |
| `<video src="http://127.0.0.1:PORT/…">` with Range | **plays continuously, seeks exactly** |

WebKitGTK's media pipeline takes `http(s)` and `blob:` and nothing else, so
loopback HTTP is the only channel left that is not size-capped. Approved by
@alex-yokisama-drewl 2026-12-04 over a size-budgeted proxy, which would have
left long videos degraded (past roughly half an hour the audio alone exceeds any
safe budget).

## Shape

- Bind `127.0.0.1:0` — ephemeral port, loopback only, never `0.0.0.0`.
- Serve **only** paths explicitly published to it, keyed by a random per-proxy
  token. An unknown or unpublished token is a 404.
- Honour single-range `Range` requests; that is all GStreamer asks for.
- Pure request/response logic lives in `multitool-core` so CI actually runs its
  tests — `cargo test` runs `-p multitool-core` only (see DECISIONS → "Workspace
  split"), so tests in the shell crate would never execute.

## Commits

| # | Scope | State |
| --- | --- | --- |
| 1 | `multitool-core`: pure range parsing + response head building, unit-tested | done `a803226` |
| 2 | shell: `preview_server` module, publish/unpublish wired into `prepare_preview_proxy` / cleanup | done `cf10cef` |
| 3 | frontend: both video tools stream from the served URL; drop fetch + blob | done — SHA below |
| 4 | docs: DECISIONS entry, CLAUDE.md network rule scoped to outbound, drop this doc | pending |

## Gotchas found

- `prepare_preview_proxy` no longer grants asset-protocol scope on the proxy —
  the served URL replaces it. The `protocol-asset` Tauri feature still has to
  stay: image and audio previews are unchanged and still go through it.
- The token is the proxy's filename, which already carries the per-pick job
  UUID. Reusing it keeps the URL correlatable with the file on disk.
- Shell-crate tests don't run in CI, so `preview_server` itself is covered
  end-to-end by hand plus the core-side range tests; keep any new pure logic
  on the core side.
- `videoAssetUrl` is gone: dropping the blob left nothing using it. Image and
  audio previews keep their own asset-URL wrappers.
- The e2e browser is plain Chromium with no loopback server behind it, so the
  `preparePreviewProxy` mock returns a tiny `data:` URL as `preview_url`.
- **Verified against the reported file** (96MB / 125s OBS capture) in
  `pnpm tauri dev`: streams from `http://127.0.0.1:<port>/…`, `duration` and
  `seekable` both 125.433, timeupdates advance continuously instead of jumping,
  and a seek to 100s lands at 101.93 and keeps playing.

## Open

- CLAUDE.md currently says "no runtime network calls". Commit 4 scopes that to
  outbound traffic, so a loopback preview socket is not a violation by wording.
- Audio Trimmer is unaffected: it feeds the ArrayBuffer to `decodeAudioData`
  rather than a blob URL, so no blob limit applies.
