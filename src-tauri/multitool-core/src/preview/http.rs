//! The sliver of HTTP/1.1 the preview server needs.
//!
//! WebKitGTK's media pipeline drives this, and it asks for one thing: a `GET`
//! with an optional single-range `Range` header. Multi-range requests are
//! legal HTTP but GStreamer never sends them, so they are rejected rather than
//! half-implemented — a wrong `multipart/byteranges` body is worse than a
//! clean refusal.

/// A resolved, inclusive byte range, already clamped to the file length.
///
/// `start <= end < len` always holds for a value returned by
/// [`parse_single_range`], so a caller can seek and read `len()` bytes without
/// re-checking bounds.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ByteRange {
    pub start: u64,
    pub end: u64,
}

impl ByteRange {
    /// Number of bytes the range covers. Never zero: a range is inclusive and
    /// `start <= end`.
    pub fn len(&self) -> u64 {
        self.end - self.start + 1
    }

    /// Always false — kept so `len()` doesn't trip `clippy::len_without_is_empty`.
    pub fn is_empty(&self) -> bool {
        false
    }

    /// The `Content-Range` value for this range against a `total`-byte file.
    pub fn content_range(&self, total: u64) -> String {
        format!("bytes {}-{}/{}", self.start, self.end, total)
    }
}

/// Parse a `Range` header value against a file of `len` bytes.
///
/// Returns:
/// - `Ok(Some(range))` for a satisfiable single range.
/// - `Ok(None)` when the header is absent or not a `bytes=` range — the caller
///   should answer `200` with the whole body.
/// - `Err(())` when the range is syntactically fine but unsatisfiable, which
///   the caller must answer with `416`.
///
/// Handles the three forms that matter: `bytes=START-END`, `bytes=START-`
/// (open-ended, clamped to the last byte) and `bytes=-SUFFIX` (the final
/// `SUFFIX` bytes). A zero-length file has no satisfiable range at all.
#[allow(clippy::result_unit_err)]
pub fn parse_single_range(header: Option<&str>, len: u64) -> Result<Option<ByteRange>, ()> {
    let Some(raw) = header else {
        return Ok(None);
    };
    let Some(spec) = raw.trim().strip_prefix("bytes=") else {
        // A unit we don't speak. Per RFC 9110 an unrecognised unit is ignored,
        // so fall back to the whole body rather than failing the request.
        return Ok(None);
    };
    let spec = spec.trim();
    if spec.contains(',') {
        // Multi-range: refuse rather than mis-serve. See the module header.
        return Err(());
    }
    if len == 0 {
        return Err(());
    }
    let last = len - 1;

    let (raw_start, raw_end) = spec.split_once('-').ok_or(())?;
    let (start, end) = if raw_start.is_empty() {
        // `bytes=-N` — the final N bytes. N == 0 is unsatisfiable.
        let suffix: u64 = raw_end.trim().parse().map_err(|_| ())?;
        if suffix == 0 {
            return Err(());
        }
        (len.saturating_sub(suffix), last)
    } else {
        let start: u64 = raw_start.trim().parse().map_err(|_| ())?;
        let end = if raw_end.trim().is_empty() {
            last
        } else {
            raw_end.trim().parse::<u64>().map_err(|_| ())?.min(last)
        };
        (start, end)
    };

    if start > last || start > end {
        return Err(());
    }
    Ok(Some(ByteRange { start, end }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn absent_header_means_whole_body() {
        assert_eq!(parse_single_range(None, 100), Ok(None));
    }

    #[test]
    fn unknown_unit_falls_back_to_whole_body() {
        assert_eq!(parse_single_range(Some("items=0-10"), 100), Ok(None));
    }

    #[test]
    fn closed_range_is_taken_verbatim() {
        assert_eq!(
            parse_single_range(Some("bytes=10-20"), 100),
            Ok(Some(ByteRange { start: 10, end: 20 })),
        );
    }

    #[test]
    fn open_ended_range_runs_to_the_last_byte() {
        // `bytes=0-` is GStreamer's opening move on every media load.
        assert_eq!(
            parse_single_range(Some("bytes=0-"), 100),
            Ok(Some(ByteRange { start: 0, end: 99 })),
        );
    }

    #[test]
    fn end_past_the_file_clamps_rather_than_failing() {
        assert_eq!(
            parse_single_range(Some("bytes=90-500"), 100),
            Ok(Some(ByteRange { start: 90, end: 99 })),
        );
    }

    #[test]
    fn suffix_range_counts_back_from_the_end() {
        assert_eq!(
            parse_single_range(Some("bytes=-10"), 100),
            Ok(Some(ByteRange { start: 90, end: 99 })),
        );
    }

    #[test]
    fn suffix_longer_than_the_file_starts_at_zero() {
        assert_eq!(
            parse_single_range(Some("bytes=-500"), 100),
            Ok(Some(ByteRange { start: 0, end: 99 })),
        );
    }

    #[test]
    fn start_past_the_end_is_unsatisfiable() {
        assert_eq!(parse_single_range(Some("bytes=100-"), 100), Err(()));
        assert_eq!(parse_single_range(Some("bytes=200-300"), 100), Err(()));
    }

    #[test]
    fn inverted_range_is_unsatisfiable() {
        assert_eq!(parse_single_range(Some("bytes=50-10"), 100), Err(()));
    }

    #[test]
    fn zero_suffix_is_unsatisfiable() {
        assert_eq!(parse_single_range(Some("bytes=-0"), 100), Err(()));
    }

    #[test]
    fn empty_file_has_no_satisfiable_range() {
        assert_eq!(parse_single_range(Some("bytes=0-"), 0), Err(()));
    }

    #[test]
    fn multi_range_is_refused_not_half_served() {
        assert_eq!(parse_single_range(Some("bytes=0-10,20-30"), 100), Err(()));
    }

    #[test]
    fn garbage_is_unsatisfiable() {
        assert_eq!(parse_single_range(Some("bytes=abc-def"), 100), Err(()));
        assert_eq!(parse_single_range(Some("bytes="), 100), Err(()));
    }

    #[test]
    fn range_reports_its_length_and_content_range() {
        let r = ByteRange { start: 10, end: 20 };
        assert_eq!(r.len(), 11);
        assert_eq!(r.content_range(100), "bytes 10-20/100");
    }

    #[test]
    fn whole_file_range_covers_every_byte() {
        let r = parse_single_range(Some("bytes=0-"), 4242).unwrap().unwrap();
        assert_eq!(r.len(), 4242);
    }
}
