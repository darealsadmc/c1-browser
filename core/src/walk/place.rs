//! Places of memory: an object or a scope, and a name in it. As in src/shadow.js `list[1]` and `list['1']` are one.

use crate::fault::Fault;
use crate::value::{text_of_number, Texts, Val};
use std::collections::HashMap;
use std::hash::{BuildHasher, Hasher, RandomState};

/// Whose place it is: the number of an object, or that of a scope with SCOPE
pub type Holder = u32;
pub const SCOPE: u32 = 1 << 31;
/// The variables of the page
pub const GLOBAL: Holder = u32::MAX;
/// Those that a direct eval made
pub const EVAL: Holder = u32::MAX - 1;
/// Two functions of the language that the formulas call without a script that names them
pub const ASSIGN: Holder = u32::MAX - 2;
pub const SLICE: Holder = u32::MAX - 3;
/// Those that nobody was seen writing, with a number behind it for each one of a name
pub const BEFORE: Holder = 3 << 30;
/// The variables of the modules, with the number of the script behind it
pub const MODULES: Holder = BEFORE | 1 << 29;
pub const MOST_IDS: u64 = 1 << 30;
/// Objects that only the formulas have, with a number behind it
pub const BOXES: Holder = 1 << 30;
/// Lists in a literal that only a function of the language looks into: they never get a number in the trace.
pub const UNNUMBERED: Holder = BOXES | 1 << 28;
/// Scopes that there are copies of, with their number behind it
pub const COPIES: Holder = BOXES | 1 << 29;
/// Programs in pieces, which are no objects
pub const PIECES: Holder = COPIES | 1 << 28;

/// The number of an entry, or that of a name in `Keys` with NAME
pub type Key = u32;
const NAME: u32 = 1 << 31;
pub const LENGTH: Key = NAME;
pub const LAST_INDEX: Key = NAME | 1;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub struct Place(u64);
impl Place {
    pub const NONE: Place = Place(u64::MAX);
    pub fn new(holder: Holder, key: Key) -> Self {
        Place((holder as u64) << 32 | key as u64)
    }
    pub fn holder(self) -> Holder {
        (self.0 >> 32) as u32
    }
    pub fn key(self) -> Key {
        self.0 as u32
    }
    pub fn is_some(self) -> bool {
        self != Place::NONE
    }
}

/// Numbers that a script can choose: each map mixes them in its own way, so that nobody can write many that meet.
#[derive(Clone)]
pub struct Quick(u64);
impl Default for Quick {
    fn default() -> Self {
        Quick(RandomState::new().hash_one(0u8) | 1)
    }
}
impl BuildHasher for Quick {
    type Hasher = Mixer;
    fn build_hasher(&self) -> Mixer {
        Mixer { seed: self.0, state: 0 }
    }
}
pub struct Mixer {
    seed: u64,
    state: u64,
}
impl Mixer {
    #[inline]
    fn mix(&mut self, n: u64) {
        let wide = ((self.state ^ n) as u128 ^ self.seed as u128) * (self.seed ^ 0x9E37_79B9_7F4A_7C15) as u128;
        self.state = (wide as u64) ^ (wide >> 64) as u64;
    }
}
impl Hasher for Mixer {
    fn finish(&self) -> u64 {
        self.state
    }
    fn write(&mut self, bytes: &[u8]) {
        for piece in bytes.chunks(8) {
            let mut all = [0; 8];
            all[..piece.len()].copy_from_slice(piece);
            self.mix(u64::from_le_bytes(all));
        }
        self.mix(bytes.len() as u64);
    }
    fn write_u16(&mut self, n: u16) {
        self.mix(n as u64);
    }
    fn write_u32(&mut self, n: u32) {
        self.mix(n as u64);
    }
    fn write_u64(&mut self, n: u64) {
        self.mix(n);
    }
    fn write_usize(&mut self, n: usize) {
        self.mix(n as u64);
    }
}
pub type Table<K, V> = HashMap<K, V, Quick>;
pub type Set<K> = std::collections::HashSet<K, Quick>;

/// The names of places, each once.
#[derive(Clone)]
pub struct Keys {
    by_text: HashMap<Vec<u16>, Key, RandomState>,
    all: Vec<Vec<u16>>,
    of_texts: Vec<Key>, // By the number of a text in `Texts`, or UNKNOWN
}
const UNKNOWN: Key = u32::MAX;

impl Default for Keys {
    fn default() -> Self {
        let mut keys = Keys { by_text: HashMap::default(), all: Vec::new(), of_texts: Vec::new() };
        for name in ["length", "lastIndex"] {
            keys.named(name);
        }
        keys
    }
}
impl Keys {
    /// `${key}`, or nothing for one that has no name in the trace
    pub fn of(&mut self, v: Val, texts: &mut Texts) -> Option<Key> {
        Some(match v {
            Val::Number(x) => {
                let n = x as u32;
                if n as f64 == x && n < NAME {
                    n
                } else {
                    self.named(&text_of_number(x))
                }
            }
            Val::Text(n) => {
                if let Some(known) = self.of_texts.get(n as usize).filter(|key| **key != UNKNOWN) {
                    return Some(*known);
                }
                let key = self.of_units(texts.units(n));
                if self.of_texts.len() <= n as usize {
                    self.of_texts.resize(n as usize + 1, UNKNOWN);
                }
                self.of_texts[n as usize] = key;
                key
            }
            Val::BigInt(n) => {
                let text = texts.big_of(n).text();
                self.named(&text)
            }
            Val::Undefined => self.named("undefined"),
            Val::Null => self.named("null"),
            Val::Bool(true) => self.named("true"),
            Val::Bool(false) => self.named("false"),
            Val::Thing(_) => self.named("[object Object]"),
            Val::Other | Val::Object(_) | Val::Cut(_) => return None,
        })
    }
    /// The same for a text that `of` was asked for before
    pub fn known(&self, v: Val) -> Option<Key> {
        let Val::Text(n) = v else { return None };
        self.of_texts.get(n as usize).copied().filter(|key| *key != UNKNOWN)
    }
    /// For a walk whose texts have other numbers from this one on
    pub fn forget_texts(&mut self, from: usize) {
        self.of_texts.truncate(from);
    }
    pub fn named(&mut self, name: &str) -> Key {
        self.of_units(&name.encode_utf16().collect::<Vec<_>>())
    }
    pub fn of_units(&mut self, units: &[u16]) -> Key {
        if let Some(n) = index_of(units) {
            return n;
        }
        if let Some(key) = self.by_text.get(units) {
            return *key;
        }
        let key = NAME | self.all.len() as u32;
        self.all.push(units.to_vec());
        self.by_text.insert(units.to_vec(), key);
        key
    }
    pub fn text_of(&self, key: Key) -> Vec<u16> {
        match self.all.get((key ^ NAME) as usize) {
            Some(units) if key >= NAME => units.clone(),
            _ => key.to_string().encode_utf16().collect(),
        }
    }
    /// The number of an entry, if it is one
    pub fn index(key: Key) -> Option<u32> {
        (key < NAME).then_some(key)
    }
    /// The same for any entry that a list can have, the last one is 4294967294
    pub fn entry_of(&self, key: Key) -> Option<u64> {
        if key < NAME {
            return Some(key.into());
        }
        let units = &self.all[(key ^ NAME) as usize];
        if units.len() != 10 || units[0] == b'0' as u16 {
            return None;
        }
        let digit = |u: &u16| u.checked_sub(b'0' as u16).filter(|digit| *digit < 10);
        units.iter().try_fold(0u64, |n, u| Some(n * 10 + u64::from(digit(u)?))).filter(|n| *n < u32::MAX.into())
    }
    pub fn of_entry(&mut self, n: u64) -> Key {
        if n < NAME.into() {
            return n as Key;
        }
        self.named(&n.to_string())
    }
    /// `Number(key)` for the name up to its first point, as `cell.split('.')` gives it
    pub fn number_before_point(&self, key: Key) -> f64 {
        if key < NAME {
            return key as f64;
        }
        let units = &self.all[(key ^ NAME) as usize];
        let end = units.iter().position(|u| *u == b'.' as u16).unwrap_or(units.len());
        crate::value::number_of_text(&String::from_utf16_lossy(&units[..end]))
    }
}
// The number of an entry as JavaScript writes it, such as 12 and not 012.
fn index_of(units: &[u16]) -> Option<Key> {
    entry_of(units).filter(|n| *n < NAME)
}
/// The number of the entry that a text names: `list['1']` is `list[1]`
pub fn entry_of(units: &[u16]) -> Option<u32> {
    if units.is_empty() || units.len() > 10 || (units.len() > 1 && units[0] == b'0' as u16) {
        return None;
    }
    let mut n = 0u64;
    for u in units {
        let digit = u.checked_sub(b'0' as u16).filter(|digit| *digit < 10)?;
        n = n * 10 + digit as u64;
    }
    u32::try_from(n).ok().filter(|n| *n < u32::MAX)
}
pub fn small_id(id: u64) -> Result<u32, Fault> {
    if id < MOST_IDS {
        Ok(id as u32)
    } else {
        Err(Fault::Wrong("the number of a text or an object"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_number_and_its_text_are_one_name() {
        let (mut keys, mut texts) = (Keys::default(), Texts::new());
        let mut of = |v| keys.of(v, &mut texts);
        assert_eq!(of(Val::Number(7.0)), Some(7));
        assert_eq!(of(Val::Number(-0.0)), Some(0));
        let half = of(Val::Number(1.5));
        assert_eq!(keys.named("7"), 7);
        assert_ne!(keys.named("07"), 7);
        assert_eq!(Some(keys.named("1.5")), half);
        assert_eq!(keys.named("length"), LENGTH);
        assert_eq!(keys.named("lastIndex"), LAST_INDEX);
        assert_ne!(keys.named("4294967295"), u32::MAX);
        let point = keys.named("12.5");
        assert_eq!(keys.number_before_point(point), 12.0);
        let empty = keys.named("");
        assert_eq!(keys.number_before_point(empty), 0.0);
    }
}
