//! Whether a decompiled program does what its script does with inputs that nobody recorded: src/trial.js and what
//! stands beside it. What is made here are texts of JavaScript and what their answers mean. Running them stays with the
//! host.

pub mod asks;
pub mod choice;
pub mod entry;
pub mod inputs;
pub mod more_ways;
pub mod new_inputs;
pub mod on_recorded;
pub mod page;
pub mod reading;
pub mod script;
pub mod source;

use crate::formula::text::quoted;
use crate::value::big::Big;
use crate::value::text_of_number;
use std::rc::Rc;

/// A value that can be written down
#[derive(Clone, Debug)]
pub enum Plain {
    Undefined,
    Null,
    Bool(bool),
    Number(f64),
    Text(Rc<[u16]>),
    BigInt(Rc<Big>),
}
impl Plain {
    pub fn of_text(text: &str) -> Self {
        Plain::Text(text.encode_utf16().collect())
    }
    /// What `String(v)` gives
    pub fn text(&self) -> Vec<u16> {
        let text = match self {
            Plain::Undefined => "undefined".into(),
            Plain::Null => "null".into(),
            Plain::Bool(is) => is.to_string(),
            Plain::Number(x) => text_of_number(*x),
            Plain::BigInt(big) => big.text(),
            Plain::Text(units) => return units.to_vec(),
        };
        text.encode_utf16().collect()
    }
    pub fn type_name(&self) -> &'static str {
        match self {
            Plain::Undefined => "undefined",
            Plain::Null => "object",
            Plain::Bool(_) => "boolean",
            Plain::Number(_) => "number",
            Plain::Text(_) => "string",
            Plain::BigInt(_) => "bigint",
        }
    }
    /// As it stands in a script, in plain letters
    pub fn literal(&self) -> String {
        match self {
            Plain::Text(units) => plain_letters(&quoted(units)),
            Plain::Number(x) if *x == 0.0 && x.is_sign_negative() => "-0".into(),
            Plain::BigInt(big) => format!("{}n", big.text()),
            _ => String::from_utf16_lossy(&self.text()),
        }
    }
    /// `Object.is`
    pub fn is(&self, other: &Self) -> bool {
        match (self, other) {
            (Plain::Number(a), Plain::Number(b)) => a.to_bits() == b.to_bits() || (a.is_nan() && b.is_nan()),
            (Plain::Text(a), Plain::Text(b)) => a == b,
            (Plain::BigInt(a), Plain::BigInt(b)) => a.order(b).is_eq(),
            (Plain::Bool(a), Plain::Bool(b)) => a == b,
            (Plain::Undefined, Plain::Undefined) | (Plain::Null, Plain::Null) => true,
            _ => false,
        }
    }
}
/// Everything beside the letters of ASCII as `\u`
pub fn plain_letters(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for unit in text.encode_utf16() {
        match unit {
            32..=126 => out.push(unit as u8 as char),
            _ => out.push_str(&format!("\\u{unit:04x}")),
        }
    }
    out
}
