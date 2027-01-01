//! Runs a recording of V8 bytecodes again on paper, as `Shadow` of src/shadow.js does: every value is known, and with
//! it the calculation it came from. `Eyes` hear of every step.
//!
//! What only the formulas of a program need, all that `isNew` of the eyes turns on there, is in forms.rs,
//! closures.rs and accessors.rs. core/TAKEN.md says from which commit each part was taken, and what is not here yet.

mod accessors;
pub mod before_run;
pub mod begin;
pub mod book;
mod by_name;
pub mod call_sites;
pub(crate) mod came_in;
mod calls;
mod classes;
mod closures;
pub mod code;
mod code_literals;
mod counted;
pub mod cutting;
mod decoders;
pub mod digest;
mod dispatch;
mod ends;
mod execute;
pub mod eyes;
mod flows;
mod forms;
pub(crate) mod formula;
mod from_input;
mod given;
mod helped;
pub mod host;
pub mod in_text;
mod iterated;
mod kept;
mod lift;
pub mod list_changes;
pub mod literal_contents;
pub mod long_texts;
pub mod made_functions;
mod memory;
pub mod most_read;
mod moved;
mod names;
pub mod never_ran;
pub mod node;
pub mod one_name;
mod own;
pub mod place;
mod remembered;
mod run;
pub mod same_code;
pub mod scope_copies;
pub mod search;
mod site_program;
mod shown_bytes;
pub mod state;
pub mod step_programs;
mod unproven;
pub mod values_before;
mod views;
pub mod vm_states;
mod ways;
pub mod who_put;
pub mod whole;
pub mod words;
mod writers;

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
