//! Why something cannot be read. The bytes come from a recording, so nothing about them is taken for granted.

use std::fmt;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Fault {
    /// The trace ends inside of a number or a text
    Ends,
    /// A number, a length or an order that no trace has
    Wrong(&'static str),
    /// A step where no function runs
    Outside,
    NoBytecode {
        code: u32,
        offset: i64,
    },
    /// A function whose bytecodes the recording does not have
    NoCode(u32),
    /// It asks for more memory than any real trace. This one is never passed over.
    TooMuch(&'static str),
    /// It takes more memory than the computer has left: so many bytes were allowed
    NoRoom(u64),
    /// JavaScript goes on here, and this part of the core does not know yet how
    Refused(&'static str),
    /// Who asks is older or newer than this program
    Version,
    /// The bytecodes of the functions do not fit
    Tables(&'static str),
}

impl Fault {
    /// The kind and up to two numbers, as `read` in test/core.js has them.
    pub fn numbers(&self) -> [i64; 3] {
        match *self {
            Fault::Ends => [0, 0, 0],
            Fault::Wrong(_) => [1, 0, 0],
            Fault::Outside => [2, 0, 0],
            Fault::NoBytecode { code, offset } => [3, code as i64, offset],
            Fault::NoCode(code) => [4, code as i64, 0],
            Fault::TooMuch(_) => [5, 0, 0],
            Fault::Tables(_) => [6, 0, 0],
            Fault::Refused(_) => [7, 0, 0],
            Fault::NoRoom(most) => [8, most as i64, 0],
            Fault::Version => [9, 0, 0],
        }
    }
}
impl fmt::Display for Fault {
    fn fmt(&self, to: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Fault::Ends => write!(to, "the trace ends inside of a number"),
            Fault::Wrong(what) => write!(to, "{what}: the trace cannot be read"),
            Fault::Outside => write!(to, "A step outside any function"),
            Fault::NoBytecode { code, offset } => {
                write!(to, "No bytecode at {offset} of function {code}: the trace cannot be read")
            }
            Fault::NoCode(code) => write!(to, "Function {code} without its bytecodes: the trace cannot be read"),
            Fault::TooMuch(what) => write!(to, "{what}: more than any real trace needs"),
            Fault::Version => write!(to, "it is of another version than the rest of C1"),
            Fault::NoRoom(most) => write!(to, "it needs more than {} MB", most >> 20),
            Fault::Refused(what) => write!(to, "{what}: src/shadow.js has to answer this"),
            Fault::Tables(what) => write!(to, "the bytecodes cannot be read: {what}"),
        }
    }
}
