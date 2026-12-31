//! Runs a recording of V8 bytecodes again on paper, as `Shadow` of src/shadow.js does: every value is known, and with
//! it the calculation it came from. `Eyes` hear of every step.
//!
//! Here is what the searches for decoders and for a dispatcher need. What makes a program out of the formulas, all that
//! `isNew` of the eyes turns on there, is not here yet. core/TAKEN.md says from which commit each part was taken.

mod by_name;
mod calls;
pub mod code;
pub mod digest;
mod execute;
pub mod eyes;
mod formula;
mod memory;
pub mod node;
pub mod place;
mod run;
pub mod state;
pub mod words;

use eyes::Eyes;
use state::State;

pub struct Walk<'a, E: Eyes> {
    pub state: State<'a>,
    pub eyes: E,
    pub(crate) bytes: &'a [u8],
    pub(crate) at: usize,
    gone: i64, // Functions that end in the next entry and were left out
}
