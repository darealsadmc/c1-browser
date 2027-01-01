//! From the instructions of a program to its code. The same as src/decompile.js, as far as it is here: core/TAKEN.md
//! says what is missing.

pub mod blocks;
pub mod called_with;
mod dispatcher;
pub mod frame_start;
pub mod function;
pub mod heading;
mod given_lists;
mod inner;
pub mod lines;
pub mod listing;
pub mod name_order;
pub mod names;
mod open_parts;
pub mod of_script;
pub mod others;
pub mod own;
pub mod printer;
pub mod program;
pub mod start;
mod taken;
pub mod turns;
pub mod written;
