//! Runs a recording of V8 bytecodes again on paper, as `Shadow` of src/shadow.js does: every value is known, and with
//! it the calculation it came from. `Eyes` hear of every step.
//!
//! Here is what the searches for decoders and for a dispatcher need. What makes a program out of the formulas, all that
//! `isNew` of the eyes turns on there, is not here yet. core/TAKEN.md says from which commit each part was taken.

pub mod book;
mod by_name;
mod calls;
pub mod code;
mod counted;
mod decoders;
pub mod digest;
mod dispatch;
mod execute;
pub mod eyes;
mod flows;
pub(crate) mod formula;
mod from_input;
mod given;
mod helped;
pub mod host;
mod memory;
pub mod node;
mod own;
pub mod place;
mod remembered;
mod run;
pub mod search;
pub mod state;
mod unproven;
mod ways;
pub mod words;

use eyes::Eyes;
use host::Steps;
use state::State;

pub struct Walk<'a, E: Eyes> {
    pub state: State<'a>,
    pub eyes: E,
    steps: Steps<'a>,
    pub(crate) at: usize,
    gone: i64,       // Functions that end in the next entry and were left out
    pub look: u32,   // Which of several walks through the same trace this is
    looks_at: usize, // Where the host is asked again whether to go on
}
