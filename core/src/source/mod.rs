//! Reads the text of a script: which parts it has, where each of them stands, and which variable a name means.

pub(crate) mod letters;
pub mod lexer;
mod names;
mod parser;
pub mod scopes;
pub mod script;
pub mod tree;

pub use lexer::{Read, Wrong};
pub use parser::{parse, parse_as};
