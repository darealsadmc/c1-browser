//! Runs a recording of V8 bytecodes again on paper, as `Shadow` of src/shadow.js does: every value is known, and with
//! it the calculation it came from. `Eyes` hear of every step.
//!
//! Here is what the searches for decoders and for a dispatcher need. What makes a program out of the formulas, all that
//! `isNew` of the eyes turns on there, is not here yet. core/TAKEN.md says from which commit each part was taken.

mod by_name;
mod calls;
pub mod code;
mod decoders;
mod dispatch;
pub mod digest;
mod execute;
pub mod eyes;
mod formula;
mod given;
mod memory;
pub mod node;
mod own;
pub mod place;
mod remembered;
mod run;
pub mod search;
pub mod state;
mod ways;
pub mod words;

use eyes::Eyes;
use state::State;

pub struct Walk<'a, E: Eyes> {
    pub state: State<'a>,
    pub eyes: E,
    pub(crate) bytes: &'a [u8],
    pub(crate) at: usize,
    gone: i64, // Functions that end in the next entry and were left out
    looks_at: usize, // Where it is asked again how much memory all this takes
}
