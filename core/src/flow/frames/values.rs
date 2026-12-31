//! What is known of a place: a constant, an address, a list, or that it can be anything. The same as
//! src/frame-values.js.

use super::ordered::Ordered;
use crate::flow::{Block, End, Id};
use crate::formula::kind::Kind;
use crate::formula::text::quoted;
use crate::formula::{Formulas, Item, F};
use crate::value::{number_of_text, text_of_number, Val};
use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::rc::Rc;

/// The number of a list in `Places`
pub type L = u32;
/// The number of a place in `Places`
pub type P = u32;
/// What an address is counted from: the text that names it. `NOTHING` for a number.
pub type S = u32;
pub const NOTHING: S = u32::MAX;
/// Which function it is, by its place in the program. The first one is what runs first.
pub type Fun = usize;
pub const MAIN: Fun = 0;
/// A list and what the places in it are counted from
pub type Region = (L, S);

/// An entry of a map, by the list or function that is its key
const OF: &str = "key ";

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub enum ListKind {
    /// An object that the interpreter began with
    Object(u32),
    /// The program makes it.
    Made,
    /// A function gets it from whoever calls it.
    Handed,
}
struct List {
    kind: ListKind,
    text: u32,
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub enum Key {
    /// The bits of a number that is not -0
    Number(u64),
    Text(u32),
    Of(L),
}
impl Key {
    pub fn number(n: f64) -> Self {
        Key::Number((n + 0.0).to_bits())
    }
    pub fn as_number(self) -> Option<f64> {
        if let Key::Number(bits) = self {
            Some(f64::from_bits(bits))
        } else {
            None
        }
    }
}
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub enum Place {
    Variable(u32),
    Entry { list: L, from: S, key: Key },
}

/// All lists and places that were named so far. The same place always has the same number.
pub struct Places {
    lists: Vec<List>,
    list_of: HashMap<(u8, u32), L>,
    places: Vec<Place>,
    index: HashMap<Place, P>,
    names: HashMap<(Fun, P), u32>,
    helpers: HashSet<P>,
    pub length: u32,
}
impl Places {
    pub fn new(all: &mut Formulas) -> Self {
        Self {
            lists: Vec::new(),
            list_of: HashMap::new(),
            places: Vec::new(),
            index: HashMap::new(),
            names: HashMap::new(),
            helpers: HashSet::new(),
            length: all.word("length"),
        }
    }
    fn list(&mut self, kind: ListKind, text: u32) -> L {
        let tag = match kind {
            ListKind::Object(_) => 0,
            ListKind::Made => 1,
            ListKind::Handed => 2,
        };
        *self.list_of.entry((tag, text)).or_insert_with(|| {
            self.lists.push(List { kind, text });
            self.lists.len() as L - 1
        })
    }
    pub fn object(&mut self, all: &mut Formulas, id: u32) -> L {
        let text = all.word(&format!("#{id}"));
        self.list(ListKind::Object(id), text)
    }
    /// The one that a statement makes
    pub fn made(&mut self, all: &mut Formulas, function: Id, block: Id, n: usize) -> L {
        let units = [&[u16::from(b'@')], all.texts.units(function)].concat();
        let units = [&units, &[u16::from(b' ')][..], all.texts.units(block)].concat();
        let units: Vec<u16> = units.into_iter().chain(format!(" {n}").encode_utf16()).collect();
        let text = all.text_of(&units);
        self.list(ListKind::Made, text)
    }
    /// The one that a function finds in a place. `key`: see `name_in`
    pub fn handed(&mut self, all: &mut Formulas, key: u32) -> L {
        let units = [&[u16::from(b'^')], all.texts.units(key)].concat();
        let text = all.text_of(&units);
        self.list(ListKind::Handed, text)
    }
    pub fn kind(&self, list: L) -> ListKind {
        self.lists[list as usize].kind
    }
    pub fn object_of(&self, list: L) -> Option<u32> {
        if let ListKind::Object(id) = self.kind(list) {
            Some(id)
        } else {
            None
        }
    }
    pub fn is_made(&self, list: L) -> bool {
        self.kind(list) == ListKind::Made
    }

    fn of(&mut self, place: Place) -> P {
        *self.index.entry(place).or_insert_with(|| {
            self.places.push(place);
            self.places.len() as P - 1
        })
    }
    pub fn variable(&mut self, all: &mut Formulas, name: u32) -> P {
        let p = self.of(Place::Variable(name));
        if is_helper_name(all.texts.units(name)) {
            self.helpers.insert(p);
        }
        p
    }
    pub fn entry(&mut self, list: L, from: S, key: Key) -> P {
        self.of(Place::Entry { list, from, key })
    }
    pub fn length_of(&mut self, list: L) -> P {
        self.entry(list, NOTHING, Key::Text(self.length))
    }
    pub fn place(&self, p: P) -> Place {
        self.places[p as usize]
    }
    /// The list, what it is counted from and the key of an entry
    pub fn entry_of(&self, p: P) -> Option<(L, S, Key)> {
        if let Place::Entry { list, from, key } = self.place(p) {
            Some((list, from, key))
        } else {
            None
        }
    }
    pub fn list_with(&self, p: P) -> Option<L> {
        self.entry_of(p).map(|(list, ..)| list)
    }
    /// The region and the number of an entry that has one
    pub fn numbered(&self, p: P) -> Option<(Region, f64)> {
        let (list, from, key) = self.entry_of(p)?;
        key.as_number().map(|k| ((list, from), k))
    }
    pub fn is_length(&self, p: P) -> bool {
        matches!(self.place(p), Place::Entry { key: Key::Text(text), .. } if text == self.length)
    }
    /// A variable that stands for something between the parts of one instruction
    pub fn is_helper(&self, p: P) -> bool {
        self.helpers.contains(&p)
    }

    /// What stands for the key of an entry
    pub fn key_of(&self, all: &mut Formulas, key: Key) -> F {
        match key {
            Key::Number(bits) => all.number(f64::from_bits(bits)),
            Key::Text(text) => all.constant(Val::Text(text)),
            Key::Of(list) => {
                let text = self.text_of_key(all, list);
                all.constant(Val::Text(text))
            }
        }
    }
    fn text_of_key(&self, all: &mut Formulas, list: L) -> u32 {
        let name = all.texts.units(self.lists[list as usize].text);
        let units: Vec<u16> = OF.encode_utf16().chain(name.iter().copied()).collect();
        all.text_of(&units)
    }
    /// The text of a place, which no other one has
    pub fn text(&self, all: &mut Formulas, p: P) -> Vec<u16> {
        let (list, from, key) = match self.place(p) {
            Place::Variable(name) => {
                return "v ".encode_utf16().chain(all.texts.units(name).iter().copied()).collect();
            }
            Place::Entry { list, from, key } => (list, from, key),
        };
        let list = quoted(all.texts.units(self.lists[list as usize].text));
        let from = if from == NOTHING { "\"\"".to_owned() } else { quoted(all.texts.units(from)) };
        let (kind, key) = match key {
            Key::Number(bits) => ("number", format!("\"{}\"", text_of_number(f64::from_bits(bits)))),
            Key::Text(text) => ("string", quoted(all.texts.units(text))),
            Key::Of(list) => {
                let text = self.text_of_key(all, list);
                ("string", quoted(all.texts.units(text)))
            }
        };
        format!("s [{list},{from},\"{kind}\",{key}]").encode_utf16().collect()
    }
    /// How a function calls a place: its own name in front
    pub fn name_in(&mut self, all: &mut Formulas, (fun, function): (Fun, Id), p: P) -> u32 {
        if let Some(name) = self.names.get(&(fun, p)) {
            return *name;
        }
        let place = self.text(all, p);
        let units = [all.texts.units(function), &[u16::from(b' ')], &place].concat();
        let name = all.text_of(&units);
        self.names.insert((fun, p), name);
        name
    }
}
fn is_helper_name(units: &[u16]) -> bool {
    let is_digit = |unit: &u16| (u16::from(b'0')..=u16::from(b'9')).contains(unit);
    units.len() > 1 && units[0] == u16::from(b't') && units[1..].iter().all(is_digit)
}

#[derive(Clone, Copy, Debug)]
pub enum Value {
    Any,
    Number(f64),
    /// A constant that is no number
    Constant(F),
    /// An address: so far from what it is counted from
    At(S, f64),
    /// The length of a list: it is this one or more.
    Least(S, f64),
    List(L),
    /// What a place held when the function began
    In(P),
    /// One of several things, and some of them are lists. That is fine as long as nobody reads it. Its number in
    /// `Mixed`: each has its own.
    Mixed(u32),
}
impl Value {
    pub fn is_list(self) -> bool {
        matches!(self, Value::List(_) | Value::Mixed(_))
    }
    pub fn is_constant(self) -> bool {
        matches!(self, Value::Number(_) | Value::Constant(_))
    }
    pub fn is_at(self) -> bool {
        matches!(self, Value::At(..) | Value::Number(_))
    }
    pub fn is_bound(self) -> bool {
        self.is_at() || matches!(self, Value::Least(..))
    }
    /// Of an address or a number: what it is counted from, and how far
    pub fn count(self) -> Option<(S, f64)> {
        match self {
            Value::Number(n) => Some((NOTHING, n)),
            Value::At(from, k) | Value::Least(from, k) => Some((from, k)),
            _ => None,
        }
    }
    pub fn at(from: S, k: f64) -> Self {
        if from == NOTHING {
            Value::Number(k)
        } else {
            Value::At(from, k)
        }
    }
    pub fn of(all: &mut Formulas, v: Val) -> Self {
        if let Val::Number(n) = v {
            Value::Number(n)
        } else {
            Value::Constant(all.constant(v))
        }
    }
}
/// Which lists each of the mixed values can be, in the order of their names
#[derive(Default)]
pub struct Mixed(Vec<Rc<[L]>>);
impl Mixed {
    pub fn lists(&self, v: Value) -> Vec<L> {
        match v {
            Value::List(list) => vec![list],
            Value::Mixed(n) => self.0[n as usize].to_vec(),
            _ => Vec::new(),
        }
    }
    pub fn of(&mut self, all: &mut Formulas, places: &Places, mut lists: Vec<L>) -> Value {
        lists.sort_unstable();
        lists.dedup();
        lists.sort_by(|a, b| by_text(all, places.lists[*a as usize].text, places.lists[*b as usize].text));
        self.0.push(lists.into());
        Value::Mixed(self.0.len() as u32 - 1)
    }
    pub fn mix(&mut self, all: &mut Formulas, places: &Places, values: &[Value]) -> Value {
        let lists = values.iter().flat_map(|v| self.lists(*v)).collect();
        self.of(all, places, lists)
    }
    pub fn is_equal(&self, a: Value, b: Value) -> bool {
        match (a, b) {
            (Value::Any, Value::Any) => true,
            (Value::Number(a), Value::Number(b)) => a.to_bits() == b.to_bits() || a.is_nan() && b.is_nan(),
            (Value::Constant(a), Value::Constant(b)) => a == b,
            (Value::At(a, k), Value::At(b, l)) | (Value::Least(a, k), Value::Least(b, l)) => a == b && k == l,
            (Value::List(a), Value::List(b)) => a == b,
            (Value::In(a), Value::In(b)) => a == b,
            (Value::Mixed(a), Value::Mixed(b)) => a == b || self.0[a as usize] == self.0[b as usize],
            _ => false,
        }
    }
}
fn by_text(all: &mut Formulas, a: u32, b: u32) -> Ordering {
    let a = all.texts.units(a).to_vec();
    a.as_slice().cmp(all.texts.units(b))
}

/// What each place holds at one moment. A copy costs nothing until one of the two changes.
#[derive(Clone, Default)]
pub struct Env {
    values: Rc<Ordered<P, Value>>,
    /// From where on calls that are over have written
    beyond: Rc<BTreeMap<Region, f64>>,
}
impl Env {
    pub fn get(&self, p: P) -> Option<Value> {
        self.values.get(p).copied()
    }
    pub fn has(&self, p: P) -> bool {
        self.values.has(p)
    }
    pub fn set(&mut self, p: P, v: Value) {
        Rc::make_mut(&mut self.values).set(p, v);
    }
    pub fn remove(&mut self, p: P) {
        if self.values.has(p) {
            Rc::make_mut(&mut self.values).remove(p);
        }
    }
    pub fn all(&self) -> impl Iterator<Item = (P, Value)> + '_ {
        self.values.iter().map(|(p, v)| (p, *v))
    }
    pub fn places(&self) -> impl Iterator<Item = P> + '_ {
        self.values.keys()
    }
    pub fn beyond(&self, region: Region) -> f64 {
        self.beyond.get(&region).copied().unwrap_or(f64::INFINITY)
    }
    pub fn regions(&self) -> impl Iterator<Item = (Region, f64)> + '_ {
        self.beyond.iter().map(|(region, k)| (*region, *k))
    }
    /// Something wrote from there on.
    pub fn wrote_from(&mut self, region: Region, k: f64) {
        let least = least(k, self.beyond(region));
        Rc::make_mut(&mut self.beyond).insert(region, least);
    }
    /// Whether nothing was written to one of them since they were copied
    pub fn is_copy_of(&self, other: &Env) -> bool {
        Rc::ptr_eq(&self.values, &other.values) && Rc::ptr_eq(&self.beyond, &other.beyond)
    }
    pub fn has_same_regions(&self, other: &Env) -> bool {
        self.beyond == other.beyond
    }
}
/// The lower one, and no number if one of them is none
pub fn least(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        f64::NAN
    } else {
        a.min(b)
    }
}

/// What a formula makes new
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum New {
    Array(f64),
    Object,
    Instance,
    Function,
    Map,
}
impl New {
    pub fn of(all: &mut Formulas, f: F) -> Option<Self> {
        if all.is(f, Kind::FRESH) {
            return match all.name(f, 0)?.as_str() {
                "array" => Some(New::Array(0.0)),
                "object" => Some(New::Object),
                "instance" => Some(New::Instance),
                "function" => Some(New::Function),
                _ => None,
            };
        }
        let what = all.part(f, 0).filter(|what| all.is(f, Kind::NEW) && all.is(*what, Kind::GLOBAL))?;
        let name = all.name(what, 0)?;
        let given: Vec<F> = all.parts(f).skip(1).collect();
        match (name.as_str(), given.as_slice()) {
            ("Map" | "WeakMap", []) => Some(New::Map),
            ("Array", []) => Some(New::Array(0.0)),
            ("Array", [length]) => all.as_number(*length).filter(|n| n.is_finite() && n.fract() == 0.0).map(New::Array),
            _ => None,
        }
    }
    /// Whether something can be found under this name in a new one, although nobody put it there. Nothing if that is
    /// not known of its kind.
    pub fn inherits(self, name: &str) -> Option<bool> {
        match self {
            New::Array(_) => Some(name == "length" || OF_LISTS.contains(&name) || OF_OBJECTS.contains(&name)),
            New::Object => Some(OF_OBJECTS.contains(&name)),
            _ => None,
        }
    }
}
const OF_OBJECTS: [&str; 12] = [
    "constructor",
    "__defineGetter__",
    "__defineSetter__",
    "hasOwnProperty",
    "__lookupGetter__",
    "__lookupSetter__",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "toString",
    "valueOf",
    "__proto__",
    "toLocaleString",
];
#[rustfmt::skip]
const OF_LISTS: [&str; 38] = [
    "at", "concat", "copyWithin", "fill", "find", "findIndex", "findLast", "findLastIndex", "lastIndexOf", "pop",
    "push", "reverse", "shift", "unshift", "slice", "sort", "splice", "includes", "indexOf", "join", "keys", "entries",
    "values", "forEach", "filter", "flat", "flatMap", "map", "every", "some", "reduce", "reduceRight", "toReversed",
    "toSorted", "toSpliced", "with", "toLocaleString", "toString",
];

/// The key of an entry. `list["2"]` is `list[2]`, and a text that begins as the key of a map is none.
pub fn key_from(all: &mut Formulas, v: Value) -> Option<Key> {
    let is_whole = |n: f64| n.is_finite() && n.fract() == 0.0;
    match v {
        Value::Number(n) if is_whole(n) => Some(Key::number(n)),
        Value::Constant(f) => {
            let Some(Item::Value(Val::Text(text))) = all.value(f) else { return None };
            let first = all.texts.units(text).first().copied();
            if first == Some(u16::from(b'k')) && all.written(text).starts_with(OF) {
                return None;
            }
            // Only those can be the text of a number.
            if !first.is_some_and(|unit| b"-0123456789I".iter().any(|one| u16::from(*one) == unit)) {
                return Some(Key::Text(text));
            }
            let written = all.written(text);
            let n = number_of_text(&written).trunc();
            if n.is_nan() || text_of_number(n) != written {
                return Some(Key::Text(text));
            }
            Some(n).filter(|n| is_whole(*n)).map(Key::number)
        }
        _ => None,
    }
}

/// Loops that only make a list longer, `while (list.length < end) list.push(undefined)`: the block -> the length
pub fn rooms_in(all: &mut Formulas, blocks: &[&Block]) -> HashMap<Id, F> {
    let mut rooms = HashMap::new();
    let (length_key, one) = {
        let text = all.word("length");
        (all.constant(Val::Text(text)), all.number(1.0))
    };
    let nothing = all.constant(Val::Undefined);
    let mut with_id: HashMap<Id, Vec<&Block>> = HashMap::new();
    for b in blocks {
        with_id.entry(b.id).or_default().push(b);
    }
    for b in blocks {
        let End::Choice { test, yes, .. } = &b.end else { continue };
        let (true, Some(length), Some(go)) = (all.is(*test, Kind::LESS), all.part(*test, 0), yes.go()) else {
            continue;
        };
        if !all.is(length, Kind::CELL) || all.part(length, 1) != Some(length_key) {
            continue;
        }
        let Some(list) = all.part(length, 0) else { continue };
        let end_of_list = all.make_as(Kind::CELL, &[Item::Formula(list), Item::Formula(length)]);
        let longer = all.make_as(Kind::ADD, &[Item::Formula(length), Item::Formula(one)]);
        let is_growing = |round: &&Block| match round.body.as_slice() {
            [put, grow] => {
                round.end.go() == Some(b.id)
                    && (put.f, put.to) == (nothing, end_of_list)
                    && (grow.f, grow.to) == (longer, length)
            }
            _ => false,
        };
        if with_id.get(&go).is_some_and(|those| those.iter().all(is_growing)) {
            rooms.insert(b.id, length);
        }
    }
    rooms
}
