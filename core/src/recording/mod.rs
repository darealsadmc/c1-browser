pub mod address;
mod ahead;
pub mod api;
pub mod batches;
mod by_name;
mod cause;
pub mod cookies;
pub mod counts;
pub mod deeds;
pub mod format;
pub mod hidden;
mod inflate;
pub mod items;
mod lines;
mod net_errors;
pub mod ordered;
mod packed;
mod peers;
pub mod reader;
pub mod realm;
pub mod session;
mod style;
pub mod text;
pub mod wasm;
pub mod who;
mod wire;
mod worker_starts;

/// A process and one of its threads. Most numbers of the engine are unique inside one.
pub type Thread = (u32, u32);

/// What the clocks of this computer say, in ms. Whoever reads gives them, so that the same file gives the same answer
/// in a test.
#[derive(Clone, Copy, Debug, Default)]
pub struct Clock {
    /// Since 1970
    pub date: f64,
    /// Only goes on, whatever somebody does to the date
    pub steady: f64,
}
