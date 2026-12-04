//! Transport primitives for the loopback preview server.
//!
//! The server itself lives in the Tauri shell (`crate::preview_server`) because
//! it owns a socket and the app's job registry. Everything decidable without a
//! socket lives here instead, for two reasons: it is pure
//! `fn(input) -> Result<output>` logic per ARCHITECTURE §3.1, and `cargo test`
//! runs `-p multitool-core` only (see DECISIONS → "Workspace split"), so a test
//! written against the shell crate would never run in CI.

pub mod http;

pub use http::{parse_single_range, ByteRange};
