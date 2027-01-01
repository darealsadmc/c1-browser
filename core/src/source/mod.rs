//! Reads the text of a script: which parts it has, where each of them stands, and which variable a name means.

mod letters;
pub mod lexer;
mod names;
mod parser;
pub mod scopes;
pub mod tree;

pub use lexer::Wrong;
pub use parser::{parse, parse_as};
