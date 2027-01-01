//! The bytecodes of a function as numbers, for the reader that checks each step, and the reader of the numbers that
//! JavaScript hands over.

use crate::fault::Fault;
use crate::steps::{CALCULATE, CHANGE, COMPARE, FIXED, LAST, TYPE, WITH_NUMBER};
use crate::value::big::Big;
use crate::value::{Texts, Val, SIGNS, TYPES};
use std::collections::HashMap;

pub(crate) const NO_REGISTER: i32 = i32::MIN;

const SHORT: Fault = Fault::Tables("they end too early");

/// Reads the little numbers of a file from its beginning to its end.
pub struct Bytes<'a> {
    bytes: &'a [u8],
    at: usize,
}
impl<'a> Bytes<'a> {
    pub fn new(bytes: &'a [u8]) -> Self {
        Bytes { bytes, at: 0 }
    }
    /// Of all that was given
    pub fn size(&self) -> usize {
        self.bytes.len()
    }
    pub fn take(&mut self, size: usize) -> Result<&'a [u8], Fault> {
        let end = self.at.checked_add(size).filter(|end| *end <= self.bytes.len());
        let end = end.ok_or(SHORT)?;
        let taken = &self.bytes[self.at..end];
        self.at = end;
        Ok(taken)
    }
    fn four(&mut self) -> Result<[u8; 4], Fault> {
        self.take(4)?.try_into().map_err(|_| SHORT)
    }
    pub fn number(&mut self) -> Result<u32, Fault> {
        Ok(u32::from_le_bytes(self.four()?))
    }
    pub fn long(&mut self) -> Result<u64, Fault> {
        Ok(self.number()? as u64 | (self.number()? as u64) << 32)
    }
    pub fn float(&mut self) -> Result<f64, Fault> {
        Ok(f64::from_bits(self.long()?))
    }
    pub fn text(&mut self) -> Result<Vec<u16>, Fault> {
        let size = self.number()? as usize;
        let bytes = self.take(size.checked_mul(2).ok_or(SHORT)?)?;
        Ok(bytes.chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]])).collect())
    }
    pub fn constant(&mut self, texts: &mut Texts, things: &mut u32) -> Result<Val, Fault> {
        Ok(match self.take(1)?[0] {
            0 => Val::Undefined,
            1 => Val::Null,
            2 => Val::Bool(false),
            3 => Val::Bool(true),
            4 => {
                let low = self.number()? as u64;
                Val::Number(f64::from_bits(low | (self.number()? as u64) << 32))
            }
            5 => Val::Text(texts.add(self.text()?)),
            6 => {
                *things += 1;
                Val::Thing(*things)
            }
            7 => {
                let is_below = self.number()? != 0;
                let pieces = (0..self.number()?).map(|_| self.number()).collect::<Result<_, _>>()?;
                texts.big(Big::new(is_below, pieces))
            }
            _ => return Err(Fault::Tables("a constant of no known kind")),
        })
    }
}

/// One function. The lists have an entry for each offset, as those of `Program` have.
pub struct Program {
    pub number: u32,
    pub slots: usize,
    pub does: Vec<u8>,
    pub flags: Vec<u8>,
    pub next: Vec<i32>,
    pub x: Vec<i32>,
    pub y: Vec<i32>,
    pub z: Vec<i32>,
    /// Register of each parameter, `this` first. Those behind the end are used by no bytecode.
    pub parameters: Vec<i32>,
    /// What each register is called: its number, or -1 for `this` and -2, -3, … for the arguments. NO_REGISTER for
    /// an operand that is none
    pub(crate) names: Vec<i32>,
    pub(crate) lists: HashMap<u32, Vec<i32>>,
    pub constants: Vec<Val>,
}
impl Program {
    // What is looked up in a list by these numbers is there, so nothing has to ask again for each step.
    pub(crate) fn check(&self) -> Result<(), Fault> {
        let is_right = |at: usize| {
            let below = |n: i32, count: usize| usize::try_from(n).is_ok_and(|n| n < count);
            match self.does[at] {
                CALCULATE | WITH_NUMBER => below(self.x[at], SIGNS.len()),
                FIXED | COMPARE => below(self.x[at], 5),
                CHANGE => below(self.x[at], 5),
                TYPE => self.x[at] < TYPES.len() as i32,
                does => does <= LAST,
            }
        };
        if (0..self.does.len()).all(|at| self.next[at] <= 0 || is_right(at)) {
            Ok(())
        } else {
            Err(Fault::Tables("a bytecode that does nothing known"))
        }
    }
    pub fn list(&self, offset: usize) -> &[i32] {
        self.lists.get(&(offset as u32)).map_or(&[], |list| list)
    }
    /// `r3`, `a0`, `<this>`, or nothing for what is no register
    pub fn register(&self, slot: u32) -> String {
        match self.names.get(slot as usize).copied().unwrap_or(NO_REGISTER) {
            NO_REGISTER => String::new(),
            -1 => "<this>".into(),
            n if n < 0 => format!("a{}", -2 - n),
            n => format!("r{n}"),
        }
    }
    /// Where the bytecode at this offset ends, or None if no bytecode begins there.
    pub fn behind(&self, offset: i64) -> Option<i64> {
        let next = *self.next.get(usize::try_from(offset).ok()?)?;
        (next > 0).then_some(next as i64)
    }
}

/// Texts for which a trace may have the beginning only.
pub fn long_texts(bytes: &mut Bytes, texts: &mut Texts) -> Result<Vec<u32>, Fault> {
    (0..bytes.number()?).map(|_| Ok(texts.add(bytes.text()?))).collect()
}
