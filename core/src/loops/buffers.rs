//! Bytes that one instruction puts together and reads as a number, such as eight program bytes that are a double. The
//! buffers and views it makes for that are made here as well, so that the number comes out.

use crate::elements::Element::{self, I64};
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::value::Val;
use std::collections::HashMap;

/// Bytes
const LARGEST: usize = 1 << 16;

#[derive(Clone, Copy)]
enum What {
    Buffer,
    /// A `DataView`
    Data,
    Entries(Element),
}
#[derive(Clone, Copy)]
struct Made {
    what: What,
    buffer: usize,
}
#[derive(Clone, Default)]
pub struct Buffers {
    /// By the number of the call that made it
    made: HashMap<usize, Made>,
    bytes: Vec<Vec<u8>>,
    /// What the looks into them gave that are a step in their turn, by the number of the step
    told: HashMap<usize, F>,
}

fn whole(all: &Formulas, f: F) -> Option<f64> {
    all.as_number(f).filter(|n| n.fract() == 0.0)
}
impl Buffers {
    fn of(&self, all: &Formulas, f: F) -> Option<Made> {
        let n = usize::try_from(all.result(f)?).ok()?;
        self.made.get(&n).copied()
    }
    pub fn has(&self, n: usize) -> bool {
        self.made.contains_key(&n)
    }
    pub fn is_empty(&self) -> bool {
        self.made.is_empty() && self.told.is_empty()
    }
    /// Whether a formula is one of them
    pub fn is_shown(&self, all: &Formulas, f: F) -> bool {
        self.of(all, f).is_some()
    }
    pub fn told(&self, n: usize) -> Option<F> {
        self.told.get(&n).copied()
    }
    /// Step `n` is no call but a look: `new Float64Array(bytes.buffer)[0]`.
    pub fn tell(&mut self, n: usize, number: F) {
        self.told.insert(n, number);
    }
    /// Call `n` of the instruction, with its arguments filled in
    pub fn call(&mut self, all: &mut Formulas, n: usize, f: F) {
        if !all.is(f, Kind::NEW) || all.items(f).len() != 2 {
            return;
        }
        let (Some(what), Some(given)) = (all.part(f, 0).filter(|g| all.is(*g, Kind::GLOBAL)), all.part(f, 1)) else {
            return;
        };
        let Some(name) = all.name(what, 0) else { return };
        let owner = match (all.is(given, Kind::CELL), all.part(given, 0), all.part(given, 1)) {
            (true, Some(view), Some(key)) if is_text(all, key, "buffer") => {
                self.of(all, view).filter(|made| !matches!(made.what, What::Buffer))
            }
            _ => self.of(all, given).filter(|made| matches!(made.what, What::Buffer)),
        };
        let buffer = owner.map(|made| made.buffer);
        let size = whole(all, given).filter(|n| (0.0..=LARGEST as f64).contains(n)).map(|n| n as usize);
        let kind = Element::of_class(&name);
        let made = match (name.as_str(), kind, buffer, size) {
            ("ArrayBuffer", _, _, Some(size)) => Some((What::Buffer, self.room(size))),
            ("DataView", _, Some(buffer), _) => Some((What::Data, buffer)),
            // Of a length that does not fit there is no view: the script failed there too.
            (_, Some(kind), Some(buffer), _) => {
                Some((What::Entries(kind), buffer)).filter(|_| self.bytes[buffer].len() % kind.size() == 0)
            }
            (_, Some(kind), None, Some(size)) => Some((What::Entries(kind), self.room(size * kind.size()))),
            _ => None,
        };
        if let Some((what, buffer)) = made {
            self.made.insert(n, Made { what, buffer });
        }
    }
    fn room(&mut self, size: usize) -> usize {
        self.bytes.push(vec![0; size]);
        self.bytes.len() - 1
    }
    /// A write that cannot be done here leaves the buffer and all its views unknown.
    pub fn write(&mut self, all: &mut Formulas, (object, key): (F, F), f: F) {
        let Some(made) = self.of(all, object) else { return };
        let bytes = &mut self.bytes[made.buffer];
        if let (What::Entries(kind), Some(at)) = (made.what, whole(all, key)) {
            let written = match all.value(f) {
                _ if bytes.is_empty() => None, // Such a view has no entry that says what fits
                Some(Item::Value(Val::Number(n))) if !kind.is_big() => Some(kind.bytes_of(n)),
                Some(Item::BigInt(digits)) if kind.is_big() => {
                    Some(low_bits(&all.written(digits)).to_le_bytes().to_vec())
                }
                _ => None,
            };
            if let Some(written) = written {
                let from = if at >= 0.0 { (at as usize).saturating_mul(kind.size()) } else { usize::MAX };
                if let Some(place) = bytes.get_mut(from..from.saturating_add(kind.size())) {
                    place.copy_from_slice(&written);
                }
                return;
            }
        }
        self.made.retain(|_, other| other.buffer != made.buffer);
    }
    /// What a place in a view holds
    pub fn read(&self, all: &mut Formulas, object: F, key: F) -> Option<F> {
        let made = self.of(all, object)?;
        let bytes = &self.bytes[made.buffer];
        if matches!(made.what, What::Buffer) {
            return None;
        }
        if is_text(all, key, "byteLength") {
            return Some(all.number(bytes.len() as f64));
        }
        let What::Entries(kind) = made.what else { return None };
        if is_text(all, key, "length") {
            return Some(all.number((bytes.len() / kind.size()) as f64));
        }
        let from = (whole(all, key).filter(|at| *at >= 0.0)? as usize).saturating_mul(kind.size());
        let bytes = bytes.get(from..from.saturating_add(kind.size()))?;
        if !kind.is_big() {
            return Some(all.number(kind.number(bytes)));
        }
        let n = u64::from_le_bytes(bytes.try_into().ok()?);
        let digits = if kind == I64 { (n as i64).to_string() } else { n.to_string() };
        let digits = all.word(&digits);
        Some(all.make_as(Kind::NUM, &[Item::BigInt(digits)]))
    }
}
/// The lowest 64 bits of a BigInt, as an array of them keeps
fn low_bits(digits: &str) -> u64 {
    let (is_less, digits) = digits.strip_prefix('-').map_or((false, digits), |rest| (true, rest));
    let n = digits.bytes().filter(u8::is_ascii_digit);
    let n = n.fold(0u64, |n, digit| n.wrapping_mul(10).wrapping_add(u64::from(digit - b'0')));
    if is_less {
        n.wrapping_neg()
    } else {
        n
    }
}
fn is_text(all: &Formulas, f: F, word: &str) -> bool {
    matches!(all.value(f), Some(Item::Value(Val::Text(n))) if all.is_word(n, word))
}
