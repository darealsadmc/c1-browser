//! From the instructions of a program to its code. The same as src/decompile.js, as far as it is here: core/TAKEN.md
//! says what is missing.

pub mod blocks;
pub mod called_with;
pub mod frame_start;
pub mod lines;
pub mod listing;
pub mod name_order;
pub mod names;
mod open_parts;
pub mod others;
pub mod own;
pub mod printer;
pub mod start;
pub mod turns;
pub mod written;
