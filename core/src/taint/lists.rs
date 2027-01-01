//! Which entry of a list or Map holds what, after the functions of the language that move entries about, as
//! src/taint-lists.js says it. It is needed to say where one entry came from, and not only where something in the same
//! list did.
//!
//! Entries that the script was not seen writing, such as the constants of a literal, have no node here. A function that
//! is not understood exactly gives false, and then nobody knows any more which entry is which.

use super::ordered::Ordered;
use super::store::{Of, Store, What};
use crate::value::{Texts, Val};
use crate::walk::node::Nodes;
use crate::walk::place::{Holder, Key, Keys, Set, Table, LENGTH};

/// Moving all entries of a long list for each shift() would take forever.
const MOST_MOVED: usize = 1000;

/// An object of the trace
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Object {
    pub id: Holder,
    /// An array, which has a length
    pub is_list: bool,
    /// How many entries that had when the trace met it first, if it says so
    pub first: Option<u64>,
}
/// What a value is looked up in, and what new nodes are put into
pub struct Known<'a> {
    pub nodes: &'a Nodes,
    pub store: &'a mut Store,
    pub keys: &'a mut Keys,
}
impl Known<'_> {
    pub fn v(&self, of: Of) -> Val {
        match (of.in_walk(), self.store.get(of)) {
            (Some(n), _) => self.nodes.v(n),
            (None, own) => own.map_or(Val::Other, |own| own.v),
        }
    }
    /// A value, and what chose that it stands where it was found
    pub fn picked(&mut self, of: Of, by: Of) -> Of {
        let v = self.v(of);
        self.store.add(What::Picked, vec![of, by], v)
    }
    fn entry(&mut self, n: u64) -> Key {
        self.keys.of_entry(n)
    }
}

/// The key of a Map: `1` and `'1'` are two of them, an object is found by what it is.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum MapKey {
    Object(Holder),
    Number(u64),
    BigInt(u32),
    Text(Key),
    Other(u8),
    Thing(u32),
}
impl MapKey {
    /// `id`: of an object, or of a text that was cut
    pub fn of(v: Val, id: Option<Holder>, keys: &mut Keys, texts: &mut Texts) -> Self {
        match v {
            Val::Number(x) if x.is_nan() => MapKey::Number(f64::NAN.to_bits()),
            Val::Number(x) => MapKey::Number((x + 0.0).to_bits()), // 0 and -0 are one
            Val::BigInt(n) => MapKey::BigInt(n),
            Val::Text(_) => keys.of(v, texts).map_or(MapKey::Other(0), MapKey::Text),
            Val::Object(_) | Val::Cut(_) => id.map_or(MapKey::Other(0), MapKey::Object),
            Val::Other => MapKey::Other(0),
            Val::Undefined => MapKey::Other(1),
            Val::Null => MapKey::Other(2),
            Val::Bool(is) => MapKey::Other(3 + u8::from(is)),
            Val::Thing(n) => MapKey::Thing(n),
        }
    }
}

/// Which places could have been written by something that chose one of them
struct Chosen {
    by: Of,
    /// What was written after that
    since: Set<Key>,
    names: Set<Key>,
    /// Any entry, and then also what has no number as its name
    is_whole: bool,
    is_any: bool,
    /// The same entry gives the same node each time, or a walk through a list that holds itself never ends.
    nodes: Table<Of, Of>,
}
/// Which places it could have been
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Where {
    Entries,
    /// Also what has no number as its name
    Anywhere,
    Named(Key),
}
/// What a list is put together of
#[derive(Clone, Copy, Debug)]
pub enum Part {
    One(Of),
    /// The entries of this one
    List(Object),
}
/// What a function that moves entries was given, and what V8 says came out
pub struct Moved<'a> {
    pub given: &'a [Of],
    pub count: Option<u64>,
    pub list: Option<Object>,
}

pub type Fields = Ordered<Key, Of>;
#[derive(Default)]
pub struct Lists {
    pub fields: Table<Holder, Fields>,
    /// None: nobody knows it any more.
    lengths: Table<Holder, Option<u64>>,
    /// The next entry that an iterator gives, and of what
    iterators: Table<Holder, (Of, u64)>,
    maps: Table<Holder, Ordered<MapKey, Of>>,
    chosen: Table<Holder, Chosen>,
}

/// A number as V8 takes it for a place: cut towards zero, and what is no number is 0
pub fn cut_place(n: f64) -> f64 {
    if n.is_nan() {
        0.0
    } else {
        n.trunc()
    }
}
/// A place as slice and splice count it, from the end when it is negative. None when the length is not known
pub fn place_in(length: Option<u64>, n: f64) -> Option<u64> {
    let (length, n) = (length? as f64, cut_place(n));
    Some(if n < 0.0 { (length + n).max(0.0) } else { n.min(length) } as u64)
}
/// The number that was given, or `or` where nothing was
fn number(known: &Known, given: Option<&Of>, or: Option<u64>) -> Option<f64> {
    match given.map_or(Val::Undefined, |of| known.v(*of)) {
        Val::Number(n) => Some(n),
        Val::Undefined | Val::Null => or.map(|n| n as f64),
        _ => None,
    }
}

impl Lists {
    // ---- Lengths
    /// How many entries a list has now. The trace tells it when it meets the list first.
    pub fn length_of(&self, v: Object) -> Option<u64> {
        if !v.is_list {
            return None;
        }
        self.lengths.get(&v.id).copied().unwrap_or(v.first)
    }
    pub fn set_length(&mut self, v: Object, length: Option<u64>) {
        if v.is_list {
            self.lengths.insert(v.id, length);
        }
    }
    /// The script wrote something under this key. `length`: what it wrote, if that is a whole number
    pub fn wrote(&mut self, v: Object, key: Key, length: Option<u64>, keys: &Keys) {
        if let Some(chosen) = self.chosen.get_mut(&v.id) {
            chosen.since.insert(key);
        }
        if !v.is_list {
            return;
        }
        if key == LENGTH {
            return self.cut(v, length, keys);
        }
        if let (Some(n), Some(length)) = (keys.entry_of(key), self.length_of(v)) {
            if n >= length {
                self.set_length(v, Some(n + 1));
            }
        }
    }
    fn cut(&mut self, v: Object, length: Option<u64>, keys: &Keys) {
        let before = self.length_of(v);
        self.set_length(v, length);
        let (Some(length), Some(fields)) = (length, self.fields.get_mut(&v.id)) else { return };
        if before.is_some_and(|before| length >= before) {
            return;
        }
        let gone: Vec<Key> = fields.iter().map(|(key, _)| key).collect();
        for key in gone.into_iter().filter(|key| keys.entry_of(*key).is_some_and(|n| n >= length)) {
            fields.delete(key);
        }
    }

    // ---- Places that were chosen
    /// Something was written to a place that `by` chose. It could have been any other one, so each entry tells of it.
    pub fn choose(&mut self, id: Holder, by: Of, places: Where) {
        let chosen = self.chosen.entry(id).or_insert_with(|| Chosen {
            by,
            since: Set::default(),
            names: Set::default(),
            is_whole: false,
            is_any: false,
            nodes: Table::default(),
        });
        chosen.by = by;
        chosen.nodes.clear();
        if let Where::Named(name) = places {
            chosen.since.remove(&name);
            chosen.names.insert(name);
            return;
        }
        chosen.since.clear();
        chosen.is_whole = true;
        chosen.is_any |= places == Where::Anywhere;
    }
    pub fn is_chosen(&self, id: Holder) -> bool {
        self.chosen.contains_key(&id)
    }
    /// The node of an entry, together with what chose the last place, unless this one was written after that
    pub fn at(&mut self, id: Holder, key: Key, known: &mut Known) -> Option<Of> {
        let node = *self.fields.get(&id)?.get(key)?;
        let Some(chosen) = self.chosen.get_mut(&id).filter(|_| key != LENGTH) else { return Some(node) };
        let is_hit =
            chosen.is_any || chosen.names.contains(&key) || (chosen.is_whole && known.keys.entry_of(key).is_some());
        if chosen.since.contains(&key) || !is_hit {
            return Some(node);
        }
        let by = chosen.by;
        Some(*chosen.nodes.entry(node).or_insert_with(|| known.picked(node, by)))
    }
    /// Each key with its node, as at() gives them
    pub fn all(&mut self, id: Holder, known: &mut Known) -> Vec<(Key, Of)> {
        let all: Vec<_> =
            self.fields.get(&id).iter().flat_map(|fields| fields.iter()).map(|(k, of)| (k, *of)).collect();
        if !self.is_chosen(id) {
            return all;
        }
        all.into_iter().filter_map(|(key, _)| Some((key, self.at(id, key, known)?))).collect()
    }

    // ---- Iterators
    pub fn iterate(&mut self, id: Holder, of: Of) {
        self.iterators.insert(id, (of, 0));
    }
    /// The place of the next entry, which counts as taken. `is_pair`: whether two units of a text there are one letter
    pub fn next(&mut self, id: Holder, is_pair: impl FnOnce(Of, u64) -> bool) -> Option<(Of, u64)> {
        let (of, at) = self.iterators.get_mut(&id)?;
        let now = (*of, *at);
        *at += 1 + u64::from(is_pair(*of, *at));
        Some(now)
    }

    // ---- Maps
    pub fn add_map(&mut self, id: Holder) {
        self.maps.insert(id, Ordered::default());
    }
    /// Of a Map that the script made
    pub fn map_of(&self, id: Holder) -> Option<&Ordered<MapKey, Of>> {
        self.maps.get(&id)
    }
    pub fn map_mut(&mut self, id: Holder) -> Option<&mut Ordered<MapKey, Of>> {
        self.maps.get_mut(&id)
    }

    // ---- Functions that move entries
    /// True when it is known where each entry is now
    pub fn change(&mut self, name: &str, v: Object, moved: &Moved, known: &mut Known) -> bool {
        if !v.is_list {
            return false;
        }
        let (length, given) = (self.length_of(v), moved.given);
        let count = given.len() as u64;
        match name {
            "push" => {
                let Some(first) = moved.count.and_then(|all| all.checked_sub(count)) else { return false };
                self.put_all(v.id, first, given, known);
                self.set_length(v, moved.count);
            }
            "pop" => {
                let Some(length) = length else { return false };
                if let (Some(fields), Some(last)) = (self.fields.get_mut(&v.id), length.checked_sub(1)) {
                    fields.delete(known.entry(last));
                }
                self.set_length(v, Some(length.saturating_sub(1)));
            }
            "unshift" => {
                if moved.count.is_none() || !self.shift(v.id, known, |n| Some(n + count)) {
                    return false;
                }
                self.put_all(v.id, 0, given, known);
                self.set_length(v, moved.count);
            }
            "shift" => {
                let Some(length) = length else { return false };
                if !self.shift(v.id, known, |n| n.checked_sub(1)) {
                    return false;
                }
                self.set_length(v, Some(length.saturating_sub(1)));
            }
            "reverse" => {
                let Some(length) = length else { return false };
                return self.shift(v.id, known, |n| length.checked_sub(n + 1));
            }
            "splice" => return self.splice(v, moved, length, known),
            _ => return false,
        }
        true
    }
    fn splice(&mut self, v: Object, moved: &Moved, length: Option<u64>, known: &mut Known) -> bool {
        let added = moved.given.get(2..).unwrap_or(&[]);
        let start = number(known, moved.given.first(), None).and_then(|n| place_in(length, n));
        let gone = moved.list.filter(|gone| gone.is_list).and_then(|gone| Some((gone, gone.first?)));
        let (Some(start), Some((gone, removed)), Some(length)) = (start, gone, length) else { return false };
        let end = start + removed;
        let count = added.len() as u64;
        for (n, key) in self.entries(v.id, start, end, known.keys) {
            if let Some(node) = self.at(v.id, key, known) {
                self.put(gone.id, n - start, node, known);
            }
        }
        let place = |n: u64| match n {
            n if n < start => Some(n),
            n if n < end => None,
            n => Some(n - removed + count),
        };
        if !self.shift(v.id, known, place) {
            return false;
        }
        self.put_all(v.id, start, added, known);
        self.set_length(v, (length + count).checked_sub(removed));
        true
    }
    /// The entries between two places, in the order of their numbers
    fn entries(&self, id: Holder, start: u64, end: u64, keys: &Keys) -> Vec<(u64, Key)> {
        let Some(fields) = self.fields.get(&id) else { return Vec::new() };
        let all = fields.iter().filter_map(|(key, _)| Some((keys.entry_of(key)?, key)));
        let mut all: Vec<_> = all.filter(|(n, _)| (start..end).contains(n)).collect();
        all.sort_unstable();
        all
    }
    /// Puts what the parts are made of into a new list, one after the other.
    pub fn copy(&mut self, into: Holder, parts: &[Part], known: &mut Known) -> bool {
        let mut at = 0;
        for (n, part) in parts.iter().enumerate() {
            let list = match part {
                Part::One(node) => {
                    self.put(into, at, *node, known);
                    at += 1;
                    continue;
                }
                Part::List(list) => list,
            };
            for (key, node) in self.all(list.id, known) {
                if let Some(entry) = known.keys.entry_of(key) {
                    self.put(into, at + entry, node, known);
                }
            }
            match self.length_of(*list) {
                Some(length) => at += length,
                None => return n == parts.len() - 1,
            }
        }
        true
    }
    /// What slice(start, end) of a list gives
    pub fn slice(&mut self, into: Holder, v: Object, given: &[Of], known: &mut Known) -> bool {
        let length = self.length_of(v);
        let place = |given: Option<&Of>, or| number(known, given, or).and_then(|n| place_in(length, n));
        let (start, end) = (place(given.first(), Some(0)), place(given.get(1), length));
        let (Some(start), Some(end)) = (start, end) else { return false };
        for (key, node) in self.all(v.id, known) {
            if let Some(n) = known.keys.entry_of(key).filter(|n| (start..end).contains(n)) {
                self.put(into, n - start, node, known);
            }
        }
        true
    }
    /// Nobody knows any more which entry is which. Objects stay, because what is in them is still in the list.
    pub fn mix(&mut self, id: Holder, known: &Known) {
        let Some(fields) = self.fields.get_mut(&id) else { return };
        let is_gone = |(key, of): &(Key, Of)| known.keys.entry_of(*key).is_some() && !known.v(*of).is_ref();
        let gone: Vec<_> = fields.iter().map(|(key, of)| (key, *of)).filter(is_gone).collect();
        for (key, _) in gone {
            fields.delete(key);
        }
    }

    fn put(&mut self, id: Holder, n: u64, node: Of, known: &mut Known) {
        let key = known.entry(n);
        self.fields.entry(id).or_default().set(key, node);
        if let Some(chosen) = self.chosen.get_mut(&id) {
            chosen.since.insert(key);
        }
    }
    fn put_all(&mut self, id: Holder, first: u64, all: &[Of], known: &mut Known) {
        for (n, node) in all.iter().enumerate() {
            self.put(id, first + n as u64, *node, known);
        }
    }
    /// Gives each entry another number, or takes it out.
    fn shift(&mut self, id: Holder, known: &mut Known, place: impl Fn(u64) -> Option<u64>) -> bool {
        if let Some(chosen) = self.chosen.get_mut(&id) {
            chosen.since.clear(); // Which ones were written later is not moved along.
        }
        let Some(fields) = self.fields.get_mut(&id).filter(|fields| !fields.is_empty()) else { return true };
        if fields.len() > MOST_MOVED {
            return false;
        }
        let before = std::mem::take(fields);
        for (key, node) in before.iter() {
            let key = match known.keys.entry_of(key) {
                Some(n) => place(n).map(|n| known.entry(n)),
                None => Some(key),
            };
            if let Some(key) = key {
                fields.set(key, *node);
            }
        }
        true
    }

    /// All that is still asked about here, for whoever throws away the others
    pub fn nodes(&self) -> impl Iterator<Item = Of> + '_ {
        let of_fields = self.fields.values().flat_map(|fields| fields.iter()).map(|(_, of)| *of);
        let of_maps = self.maps.values().flat_map(|map| map.iter()).map(|(_, of)| *of);
        let of_chosen = self
            .chosen
            .values()
            .flat_map(|one| one.nodes.iter().flat_map(|(node, picked)| [*node, *picked]).chain([one.by]));
        of_fields.chain(of_maps).chain(of_chosen).chain(self.iterators.values().map(|(of, _)| *of))
    }
}
