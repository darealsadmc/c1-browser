//! Recordings of the engine: what docs/RECORDING.md describes, read for every tool that asks about one. A recording
//! holds what hostile pages wrote, and a file can come from anybody: every size is checked, nothing that a file says
//! decides how much memory is taken, and whatever is missing or damaged is told in `problems`.

pub mod batches;
pub mod format;
pub mod ordered;
pub mod reader;
pub mod text;
