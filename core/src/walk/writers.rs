//! Who wrote each entry of each list last, and each field of the objects that somebody asks about. V8 moves the entries
//! of lists by itself, and they keep their writers. What happened to an object that no write tells of makes all from
//! before uncertain.

use super::place::{Holder, Key, Keys, Place, Set, Table, LENGTH};
use super::state::State;
use super::words::Word;
use crate::value::Val;
use std::collections::{HashMap, VecDeque};

/// In the place of a function: it was there before, or a literal or a function of the language made it.
pub const NOBODY: u32 = u32::MAX;
const DOUBTED: u32 = 1 << 31;
const MOST_ENTRIES: f64 = (1 << 22) as f64; // Of a list whose entries are moved
const AHEAD: usize = 64; // So many entries may be left out between two that are kept next to each other

/// What was written last into a place. `when` counts writes and changes together, and no two have the same.
#[derive(Clone, Copy)]
pub struct Put {
    pub v: Val,
    pub by: u32,
    when: u32,
}
const ABSENT: Put = Put { v: Val::Undefined, by: NOBODY, when: 0 };
impl Put {
    fn when(self) -> u32 {
        self.when & !DOUBTED
    }
    fn is_doubted(self) -> bool {
        self.when & DOUBTED != 0
    }
}
/// Something that can have changed all of an object
#[derive(Clone, Copy)]
pub struct Change {
    when: u32,
    pub by: u32,
    pub why: Word,
}
// A value as one that can be looked up, so that two that are the same are found at the same place
type Sortable = (u8, u64);
/// Who put each value into a list, before V8 sorted it. NOBODY: more than one did
struct Sorted {
    when: u32,
    by: HashMap<Sortable, Option<u32>>,
}
#[derive(Default)]
struct List {
    entries: VecDeque<Put>,
    /// Those that are far behind the others
    far: Option<Box<Table<Key, Put>>>,
    /// When V8 or a move said how long it is, and what
    measured: u32,
    length: Option<f64>,
    /// When it was written last
    written: u32,
    sorted: Option<Box<Sorted>>,
}
/// What is known of a place when it is read
#[derive(Clone, Copy)]
pub struct Seen {
    pub by: u32,
    /// Why that is not certain
    pub why: Option<Word>,
    /// What was written there, if anything was
    pub v: Option<Val>,
    pub is_sorted: bool,
}
/// push, pop, shift, unshift, splice, reverse or sort of a list
pub struct Move<'m> {
    pub name: &'m str,
    pub list: Holder,
    /// How long the list was
    pub before: Option<f64>,
    /// What it was given, if that is known
    pub given: Option<&'m [Val]>,
    /// When it began
    pub since: u32,
    pub gave: Val,
}

pub struct Writers {
    now: u32,
    lists: Table<Holder, List>,
    names: Table<Place, Put>,
    /// The objects whose fields are kept in `names`
    asked: Set<Holder>,
    changed: Table<Holder, Change>,
    /// The same for all objects up to that number, which were there by then
    all: Option<(Change, Holder)>,
    deleted: Word,
}
impl Writers {
    /// `deleted`: the word for a place whose value is gone
    pub fn new(asked: Set<Holder>, deleted: Word) -> Self {
        let (lists, names, changed) = (Table::default(), Table::default(), Table::default());
        Writers { now: 0, lists, names, asked, changed, all: None, deleted }
    }
    fn next(&mut self) -> u32 {
        self.now += 1;
        self.now
    }
    pub fn now(&self) -> u32 {
        self.now
    }

    // ---- Changes that no write tells of
    pub fn change(&mut self, id: Holder, by: u32, why: Word) {
        let when = self.next();
        self.changed.insert(id, Change { when, by, why });
        if let Some(list) = self.lists.get_mut(&id) {
            (list.sorted, list.length) = (None, None);
        }
    }
    /// `newest`: the last object that was seen until then
    pub fn change_all(&mut self, by: u32, why: Word, newest: Holder) {
        let when = self.next();
        self.all = Some((Change { when, by, why }, newest));
    }
    fn last_change(&self, id: Holder) -> Option<Change> {
        let all = self.all.filter(|(_, newest)| id <= *newest).map(|(change, _)| change);
        self.changed.get(&id).copied().into_iter().chain(all).max_by_key(|change| change.when)
    }
    fn is_certain(&self, id: Holder, put: Put) -> bool {
        !put.is_doubted() && self.last_change(id).is_none_or(|change| change.when < put.when())
    }
    /// It is known how long a list is now.
    pub fn measure(&mut self, id: Holder, length: f64) {
        let now = self.next();
        let list = self.lists.entry(id).or_default();
        (list.measured, list.length) = (now, Some(length));
    }
    /// The same, as far as it was said since something unknown changed it
    pub fn length_of(&self, id: Holder) -> Option<f64> {
        self.lists.get(&id)?.length.filter(|_| self.is_measured(id))
    }
    fn is_measured(&self, id: Holder) -> bool {
        let measured = self.lists.get(&id).map_or(0, |list| list.measured);
        self.last_change(id).is_none_or(|change| change.when < measured)
    }

    // ---- Places
    /// `is_list`: entries of this object are kept whether somebody asks or not.
    pub fn write(&mut self, place: Place, is_list: bool, length: Option<f64>, v: Val, by: u32) {
        let when = self.next();
        self.set(place, is_list, length, Put { v, by, when });
    }
    /// A place can hold something else than what was written there.
    pub fn doubt(&mut self, place: Place, is_list: bool) {
        let put = self.get(place);
        self.set(place, is_list, None, Put { when: put.when | DOUBTED, ..put });
    }
    fn set(&mut self, place: Place, is_list: bool, length: Option<f64>, put: Put) {
        if let Some(key) = Keys::index(place.key()).filter(|_| is_list) {
            let n = key as usize;
            let list = self.lists.entry(place.holder()).or_default();
            list.written = put.when();
            let count = list.entries.len();
            let is_near = n <= count * 2 + AHEAD || length.is_some_and(|length| (n as f64) < length.min(65536.0));
            if is_near && !list.far.as_ref().is_some_and(|far| far.contains_key(&key)) {
                if n >= count {
                    list.entries.resize(n + 1, ABSENT);
                }
                list.entries[n] = put;
            } else {
                list.far.get_or_insert_default().insert(key, put);
            }
        } else if self.asked.contains(&place.holder()) {
            self.names.insert(place, put);
        }
    }
    fn get(&self, place: Place) -> Put {
        let index = Keys::index(place.key());
        let found = match index.and_then(|n| Some((n, self.lists.get(&place.holder())?))) {
            Some((n, list)) => {
                let near = list.entries.get(n as usize).filter(|put| put.when != 0);
                near.or_else(|| list.far.as_ref()?.get(&n))
            }
            None => self.names.get(&place),
        };
        found.copied().unwrap_or(ABSENT)
    }
    /// `id`: the object that it is read from, which can show what another one holds
    pub fn read(&self, place: Place, id: Holder) -> Seen {
        let put = self.get(place);
        let seen = Seen { by: put.by, why: None, v: Some(put.v).filter(|_| put.when() != 0), is_sorted: false };
        match self.last_change(id) {
            Some(change) if change.when > put.when() => {
                let sorted = self.lists.get(&id).and_then(|list| list.sorted.as_ref());
                let is_sorted = sorted.is_some_and(|sorted| sorted.when == change.when);
                Seen { by: change.by, why: Some(change.why), v: None, is_sorted }
            }
            _ if put.is_doubted() => Seen { why: Some(self.deleted), ..seen },
            _ => seen,
        }
    }
    /// Who alone put this value into a list that V8 sorted
    pub fn writer_of(&self, s: &mut State, id: Holder, v: Val) -> Option<u32> {
        let sorted = self.lists.get(&id)?.sorted.as_ref()?;
        *sorted.by.get(&sortable(s, v)?)?
    }
    /// Behind a shorter length the entries are gone. Gives whether that is all that happened.
    pub fn cut(&mut self, id: Holder, length: Val) -> bool {
        let Val::Number(length) = length else { return false };
        let list = self.lists.entry(id).or_default();
        if list.sorted.is_some() || list.far.is_some() || length.fract() != 0.0 || length < 0.0 {
            return false;
        }
        for put in list.entries.iter_mut().skip(length as usize).filter(|put| put.when != 0) {
            put.when |= DOUBTED;
        }
        self.measure(id, length);
        true
    }
    /// An entry was written that makes a list so long, or nobody knows whether it does.
    pub fn grow(&mut self, id: Holder, length: Option<f64>, by: u32) {
        let place = Place::new(id, LENGTH);
        if let Some(length) = length.filter(|_| self.is_measured(id)) {
            self.measure(id, length);
            self.write(place, true, None, Val::Other, by);
        } else {
            self.doubt(place, true);
        }
    }
    /// What is in a list, if all of it is known
    pub fn values_in(&self, id: Holder, length: f64) -> Option<Vec<Val>> {
        if !self.is_measured(id) {
            return None;
        }
        let known = |n: u32| {
            let put = self.get(Place::new(id, n));
            Some(put.v).filter(|v| put.when() != 0 && self.is_certain(id, put) && !v.is_other())
        };
        (0..length as u32).map(known).collect()
    }

    // ---- Lists that V8 changes by itself
    /// It is over. `is_closed`: some of its entries cannot be written, or come from somewhere else.
    pub fn moved(&mut self, s: &mut State, one: &Move, is_closed: bool, by: u32) {
        let Move { name, list: id, before, given, since, gave } = *one;
        let list = self.lists.entry(id).or_default();
        let is_untouched = list.written <= since && list.sorted.is_none();
        let is_untouched = is_untouched && self.last_change(id).is_none_or(|change| change.when <= since);
        let before = before.filter(|before| *before <= MOST_ENTRIES && is_untouched && !is_closed);
        let is_moved = match (before.filter(|_| self.is_measured(id)), given) {
            (Some(before), Some(given)) => {
                self.gather(id, before as usize);
                self.moves(s, name, id, given, gave, by)
            }
            _ => false,
        };
        if !is_moved {
            let why = s.words.of(name);
            self.change(id, by, why);
        }
        let length = match (name, before, gave) {
            ("push" | "unshift", _, Val::Number(length)) => Some(length),
            ("sort", Some(before), _) if is_moved => Some(before),
            ("pop", Some(before), _) if is_moved => Some((before - 1.0).max(0.0)),
            _ => self.lists.get(&id).map(|list| list.entries.len() as f64).filter(|_| is_moved),
        };
        if let Some(length) = length {
            self.measure(id, length);
        }
        if is_moved && !matches!(name, "reverse" | "sort") {
            self.write(Place::new(id, LENGTH), true, None, Val::Other, by);
        }
    }
    // All entries of a list next to each other, and none behind its end
    fn gather(&mut self, id: Holder, length: usize) {
        let list = self.lists.entry(id).or_default();
        list.entries.resize(length, ABSENT);
        for (n, put) in list.far.take().into_iter().flat_map(|far| *far) {
            if let Some(entry) = list.entries.get_mut(n as usize) {
                *entry = put;
            }
        }
    }
    fn moves(&mut self, s: &mut State, name: &str, id: Holder, given: &[Val], gave: Val, by: u32) -> bool {
        let when = self.next();
        let new = given.iter().map(|v| Put { v: *v, by, when });
        let list = self.lists.entry(id).or_default();
        list.written = when;
        let entries = &mut list.entries;
        match name {
            "push" => entries.extend(new),
            "pop" => {
                if let Some(last) = entries.back_mut() {
                    *last = Put { v: Val::Undefined, by, when }; // It is gone afterwards
                }
            }
            "shift" => _ = entries.pop_front(),
            "unshift" => new.rev().for_each(|put| entries.push_front(put)),
            "reverse" => entries.make_contiguous().reverse(),
            "sort" => return self.sort(s, id),
            _ => return self.splice(s, id, given, gave, Put { v: Val::Undefined, by, when }),
        }
        true
    }
    fn splice(&mut self, s: &mut State, id: Holder, given: &[Val], gave: Val, new: Put) -> bool {
        let whole = |n: usize| match given.get(n) {
            None | Some(Val::Undefined) => Some(0.0),
            Some(Val::Number(x)) if x.fract() == 0.0 => Some(*x),
            _ => None,
        };
        let (Some(start), Some(count), false) = (whole(0), whole(1), given.is_empty()) else { return false };
        let change = self.last_change(id).map_or(0, |change| change.when);
        let Some(list) = self.lists.get_mut(&id) else { return false };
        let length = list.entries.len() as f64;
        let start = if start < 0.0 { (length + start).max(0.0) } else { start.min(length) };
        let count = if given.len() == 1 { length - start } else { count.clamp(0.0, length - start) };
        let mut rest = list.entries.split_off(start as usize);
        let behind = rest.split_off(count as usize);
        list.entries.extend(given.iter().skip(2).map(|v| Put { v: *v, ..new }));
        list.entries.extend(behind);
        // In the new list nothing tells any more that the old one was changed after they were written.
        for put in rest.iter_mut().filter(|put| put.when() < change) {
            put.when |= DOUBTED;
        }
        if let Some(gone) = s.id_of(gave) {
            self.lists.insert(gone, List { entries: rest, ..List::default() });
        }
        true
    }
    // Sorting only moves values. So the writer of a value is found again when it is read, if nobody else put the same
    // value into the list.
    fn sort(&mut self, s: &mut State, id: Holder) -> bool {
        let Some(list) = self.lists.get_mut(&id) else { return false };
        let entries = std::mem::take(&mut list.entries);
        let mut by = HashMap::new();
        for put in entries {
            let known = (put.when != 0 && self.is_certain(id, put)).then(|| sortable(s, put.v)).flatten();
            let Some(value) = known else { return false }; // It could be the same as one that is known
            let writer = by.entry(value).or_insert(Some(put.by));
            *writer = writer.filter(|by| *by == put.by);
        }
        let why = s.words.of("sort");
        self.change(id, NOBODY, why);
        let when = self.now;
        if let Some(list) = self.lists.get_mut(&id) {
            list.sorted = Some(Box::new(Sorted { when, by }));
        }
        true
    }
}
fn sortable(s: &mut State, v: Val) -> Option<Sortable> {
    Some(match v {
        Val::Undefined => (0, 0),
        Val::Null => (1, 0),
        Val::Bool(is) => (2, u64::from(is)),
        Val::Number(x) if x.is_nan() => (3, 0),
        Val::Number(x) => (4, (x + 0.0).to_bits()),
        Val::Text(_) => (5, u64::from(s.key(v)?)),
        Val::BigInt(n) => (6, u64::from(n)),
        Val::Object(n) => (7, u64::from(n)),
        Val::Cut(n) => (8, u64::from(n)),
        Val::Other | Val::Thing(_) => return None,
    })
}
