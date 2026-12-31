//! Getters and setters. An object holds the two functions of a property like two methods whose names no script can
//! write: `\0get v` and `\0set v`.

use super::kind::Kind;
use super::{Formulas, Item, F};
use crate::value::Val;

/// What `object[key]` is called where it can run a function of the program
pub const GETS: &str = "get []";
/// What `object[key] = value` is called there
pub const SETS: &str = "set []";
/// What is read from an object behind a call that changed it, see readNow() in src/lift.js
pub const READ_NOW: &str = "now []";
const HEADS: [(&str, &str); 2] = [("get", "\0get "), ("set", "\0set ")];

impl Formulas {
    /// "get" or "set" and the key of the property, for the formula of a key that holds one of its functions
    pub fn accessor_of(&mut self, key: F) -> Option<(&'static str, F)> {
        let (text, rest) = if self.is(key, Kind::ADD) { (self.part(key, 0)?, self.part(key, 1)) } else { (key, None) };
        let Some(Item::Value(Val::Text(n))) = self.value(text) else { return None };
        let units = self.texts.units(n);
        if units.first() != Some(&0) {
            return None;
        }
        let is_head = |head: &str| head.encode_utf16().eq(units.iter().take(head.len()).copied());
        let (kind, head) = HEADS.into_iter().find(|(_, head)| is_head(head))?;
        let name = units[head.len()..].to_vec();
        let rest = rest.unwrap_or_else(|| {
            let name = self.text_of(&name);
            self.constant(Val::Text(name))
        });
        Some((kind, rest))
    }
    /// The key of the property itself, for the formula of any key
    pub fn property_of(&mut self, key: F) -> F {
        self.accessor_of(key).map_or(key, |(_, property)| property)
    }
}
