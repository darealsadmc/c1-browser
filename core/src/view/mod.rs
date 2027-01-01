//! What C1 shows of a VM: what it held at every step, what each of these values is, and where one came from. Everything
//! is answered as JSON, in the form that src/vm-verbs.js and src/vm-desk.js turn into text and rows.

pub mod asked;
pub mod blocks;
pub mod browser;
pub mod call_sites;
pub mod code;
pub mod follow;
pub mod held;
pub mod inside;
pub mod listing;
pub mod moments;
pub mod most_read;
pub mod opcodes;
pub mod out;
pub mod purpose;
pub mod roles;
pub mod same_handlers;
pub mod shapes;
pub mod timeline;
pub mod verdicts;
