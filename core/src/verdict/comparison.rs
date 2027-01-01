//! What the recording says that a run gave, as JavaScript that compares it with what a decompiled program gives. The
//! same as `Comparison` and recorded() of src/recorded-result.js.
//!
//! It is closed: every value ends in a rule that checks all of it, or in a gap.

use super::after::{After, MOST};
use crate::formula::builtin::is_standard;
use crate::formula::text::quoted;
use crate::formula::Formulas;
use crate::lifted::{is_it, Id, Key, Kind, Lifted, Place};
use crate::value::{text_of_number, Val};
use std::collections::{HashMap, HashSet};

const LONG: usize = 60; // Letters of a value in a message
const DEEPEST: usize = 500; // Lists in lists. The name of a place grows with each

/// Methods of lists and of objects. They are there without being written down: a read says nothing about the list.
const OF_LISTS: &str =
    "at concat copyWithin fill find findIndex findLast findLastIndex lastIndexOf pop push reverse shift \
    unshift slice sort splice includes indexOf join keys entries values forEach filter flat flatMap map every some \
    reduce reduceRight toReversed toSorted toSpliced with";
const OF_OBJECTS: &str = "constructor __defineGetter__ __defineSetter__ hasOwnProperty __lookupGetter__ \
    __lookupSetter__ isPrototypeOf propertyIsEnumerable toString valueOf toLocaleString";

/// The functions that the comparison uses where it runs. Each gives what is wrong as a text, or null.
pub const HELPERS: &str = r"
function said(at, what) { return at.replace('result', 'it') + ' is ' + what; }
function differs(is, was, at) {
  if (Object.is(is, was)) return null;
  let text = 'something else';
  try { text = String(is).slice(0, 60); } catch {}
  return said(at, text);
}
function kindOf(x) {
  if (x === null) return 'null';
  if (Array.isArray(x)) return 'Array';
  if (ArrayBuffer.isView(x) && !(x instanceof DataView)) return Object.prototype.toString.call(x).slice(8, -1);
  return typeof x;
}
function isOf(kind, x, at) { return kindOf(x) === kind ? null : said(at, 'of the kind ' + kindOf(x)); }
function lacks(x, key, at) { return x !== null && typeof x === 'object' && key in x ? null : said(at, 'not there'); }
function hasMore(x, names, at) {
  if (x === null || typeof x !== 'object') return null;
  const more = Reflect.ownKeys(x).filter((key) => !names.includes(key));
  return more.length ? said(at, 'with a further name: ' + String(more[0]).slice(0, 60)) : null;
}
function others(list) {
  if (list === null || typeof list !== 'object') return null;
  return Object.fromEntries(Reflect.ownKeys(list).filter((key) => !/^(\d+|length)$/.test(String(key))).map((key) => [key, 1]));
}
function isPlainObject(x, at) {
  const above = x !== null && typeof x === 'object' ? Object.getPrototypeOf(x) : null;
  return above === null || above === Object.prototype ? null : said(at, 'no plain object');
}";

/// What a run gave
#[derive(Clone, Debug, Default)]
pub struct Recorded {
    /// JavaScript that gives the first difference as a text, or null
    pub checks: Vec<String>,
    /// The same for a program that gives more or less than the recording can tell
    pub more: Vec<String>,
    /// What the recording does not hold. With one of these two nobody can say that it is the same.
    pub gaps: Vec<String>,
    /// What it gave, in a few letters
    pub text: String,
    /// `returned`, what the call gave, or `left`, what the script read afterwards in its memory
    pub compared: &'static str,
}
fn in_quotes(text: &str) -> String {
    quoted(&text.encode_utf16().collect::<Vec<_>>())
}
/// A value that is no object, as JavaScript
pub fn literal(all: &mut Formulas, v: Val) -> Option<String> {
    Some(match v {
        Val::Undefined => "undefined".into(),
        Val::Null => "null".into(),
        Val::Bool(is) => is.to_string(),
        Val::Number(n) if n == 0.0 && n.is_sign_negative() => "-0".into(),
        Val::Number(n) => text_of_number(n),
        Val::Text(text) => quoted(all.texts.units(text)),
        Val::BigInt(n) => format!("{}n", all.texts.big_of(n).text()),
        _ => return None,
    })
}
/// Whether every list, or every object, has a method of this name
pub fn has_method(name: &str, is_list: bool) -> bool {
    let is_in = |names: &str| names.split(' ').any(|one| one == name);
    is_in(OF_OBJECTS) || (is_list && is_in(OF_LISTS))
}
/// The first letters of a text
pub fn short(text: &str) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    if units.len() > LONG {
        format!("{}…", String::from_utf16_lossy(&units[..LONG]))
    } else {
        text.into()
    }
}
/// What JavaScript calls the kind of numbers of a typed list
pub fn typed_kind(about: &str) -> Option<&'static str> {
    Some(match about {
        "i8" => "Int8Array",
        "u8" => "Uint8Array",
        "clamped" => "Uint8ClampedArray",
        "i16" => "Int16Array",
        "u16" => "Uint16Array",
        "i32" => "Int32Array",
        "u32" => "Uint32Array",
        "f32" => "Float32Array",
        "f64" => "Float64Array",
        _ => return None,
    })
}

/// An entry of an object: its key, its value, and whether it was only read
type Entry = (Key, Val, bool);
struct Comparison<'a> {
    lifted: &'a Lifted,
    after: &'a After,
    own: Option<HashMap<u32, Vec<Entry>>>,
    /// Number of an object -> where it was compared
    met: HashMap<u32, String>,
    /// How many lists or objects the one that is compared lies in
    deep: usize,
    checks: Vec<String>,
    more: Vec<String>,
    gaps: Vec<String>,
}
fn written(all: &mut Formulas, key: Key) -> String {
    match key {
        Key::Index(n) => format!("\"{n}\""),
        Key::Name(name) => quoted(all.texts.units(name)),
    }
}
impl Comparison<'_> {
    fn gap(&mut self, text: String) {
        if !self.gaps.contains(&text) {
            self.gaps.push(text);
        }
    }
    fn entries_of(&mut self, id: u32) -> Vec<Entry> {
        let after = self.after;
        let own = self.own.get_or_insert_with(|| {
            let mut own: HashMap<u32, Vec<Entry>> = HashMap::new();
            for place in &after.order {
                let Place::Entry(holder, key) = *place else { continue };
                if after.since.get(&holder).is_some_and(|later| !later.contains(place)) {
                    continue;
                }
                let v = after.get(*place).unwrap_or(Val::Undefined);
                own.entry(holder).or_default().push((key, v, after.seen.contains(place)));
            }
            own
        });
        own.get(&id).cloned().unwrap_or_default()
    }
    fn kind_of(&self, v: Val) -> Option<Kind> {
        if let Val::Object(id) = v {
            self.lifted.kinds.get(&id).copied()
        } else {
            None
        }
    }
    fn add(&mut self, all: &mut Formulas, v: Val, it: &str) {
        let at = in_quotes(it);
        if self.checks.len() + self.more.len() >= MOST {
            return self.gap(format!("only the first {MOST} values were compared"));
        }
        if let Some(text) = literal(all, v) {
            return self.checks.push(format!("differs({it}, {text}, {at})"));
        }
        let id = match v {
            Val::Cut(id) => return self.text(all, id, it, &at),
            Val::Object(id) => id,
            _ => return self.gap("a value of a kind that is not recorded".into()),
        };
        let global = self.lifted.globals.get(&id).map(|name| all.written(*name));
        if let Some(name) = global.filter(|name| is_standard(name)) {
            return self.checks.push(format!("{it} === {name} ? null : said({at}, 'something else')"));
        }
        let kind = self.kind_of(v);
        let [what, about] =
            kind.map_or([String::new(), String::new()], |kind| [kind.what, kind.about].map(|n| all.written(n)));
        match what.as_str() {
            "function" | "native" | "bound" => {
                self.checks.push(format!("isOf('function', {it}, {at})"));
                self.gap("a function in it was not compared".into());
            }
            "Array" | "typed" => self.holder(all, (id, &what, &about), it, &at),
            "object" if about.is_empty() => self.holder(all, (id, &what, &about), it, &at),
            _ => {
                let is_it = format!("{it} !== null && /^(object|function)$/.test(typeof {it})");
                self.checks.push(format!("{is_it} ? null : said({at}, typeof {it})"));
                let name = if about.is_empty() { what } else { about };
                self.gap(format!("an object of the kind {name} in it was not compared"));
            }
        }
    }
    fn text(&mut self, all: &mut Formulas, id: u32, it: &str, at: &str) {
        let cut = self.lifted.cuts.iter().find(|cut| cut.id == u64::from(id));
        let Some((length, beginning)) = cut.map(|cut| (cut.length, all.texts.units(cut.beginning).to_vec())) else {
            return self.gap("a value of a kind that is not recorded".into());
        };
        let known = beginning.len();
        self.checks.push(format!("isOf('string', {it}, {at})"));
        self.checks.push(format!("differs({it}?.length, {length}, {})", in_quotes(&format!("{it}.length"))));
        self.checks.push(format!("differs(String({it}).slice(0, {known}), {}, {at})", quoted(&beginning)));
        let end = "the rest of the text is not recorded";
        self.gap(format!("the same up to character {known} of {length}, {end}"));
    }
    // Whether an entry is a method that is there without being written down
    fn is_method(&self, all: &mut Formulas, is_object: bool, key: Key, v: Val) -> bool {
        let (Key::Name(key), Some(kind)) = (key, self.kind_of(v)) else { return false };
        if kind.about != key || !all.is_word(kind.what, "native") {
            return false;
        }
        has_method(&all.written(key), !is_object)
    }
    fn holder(&mut self, all: &mut Formulas, (id, what, about): (u32, &str, &str), it: &str, at: &str) {
        if let Some(before) = self.met.get(&id) {
            // The same object again, perhaps inside of itself
            let why = in_quotes(&format!("not the object at {before}"));
            return self.more.push(format!("{it} === {before} ? null : said({at}, {why})"));
        }
        if self.deep >= DEEPEST {
            return self.gap(format!("what lies in more than {DEEPEST} others was not compared"));
        }
        self.met.insert(id, it.into());
        self.deep += 1;
        self.held(all, (id, what, about), it, at);
        self.deep -= 1;
    }
    fn held(&mut self, all: &mut Formulas, (id, what, about): (u32, &str, &str), it: &str, at: &str) {
        if self.after.changed.contains(&id) {
            let who = "something that the recording does not tell";
            self.gap(format!("a list or an object in it was changed by {who}"));
        }
        let is_object = what == "object";
        match if what == "typed" { typed_kind(about) } else { Some(what) } {
            Some(kind) => self.checks.push(format!("isOf('{kind}', {it}, {at})")),
            None => self.gap("numbers of a kind that is not recorded".into()),
        }
        let entries = self.entries_of(id);
        if is_object {
            self.more.push(format!("isPlainObject({it}, {at})"));
        } else {
            self.list(all, (id, what, about), it, &entries);
        }
        let mut own: Vec<Entry> = Vec::new();
        for (key, v, is_read) in entries {
            let is_counted = matches!(key, Key::Index(_)) || matches!(key, Key::Name(n) if all.is_word(n, "length"));
            if (is_object || !is_counted) && !self.is_method(all, is_object, key, v) {
                own.push((key, v, is_read));
            }
        }
        if is_object && own.is_empty() {
            self.gap("nothing is recorded of what an object in it holds".into());
        }
        let names: Vec<String> = own.iter().map(|(key, ..)| written(all, *key)).collect();
        for (key, v, is_read) in own {
            self.entry(all, (key, v, is_read), it);
        }
        // The entries of a list are counted by its length.
        let of = if is_object { it.to_owned() } else { format!("others({it})") };
        self.more.push(format!("hasMore({of}, [{}], {at})", names.join(",")));
    }
    // One that was read and not found can be there without a value or not be there: the recording has one word for both.
    fn entry(&mut self, all: &mut Formulas, (key, v, is_read): Entry, it: &str) {
        let key_text = written(all, key);
        let place = match key {
            Key::Index(n) => format!("{it}?.[{n}]"),
            Key::Name(_) => format!("{it}?.[{key_text}]"),
        };
        if !(is_read && matches!(v, Val::Undefined)) {
            self.checks.push(format!("lacks({it}, {key_text}, {})", in_quotes(&place)));
        }
        self.add(all, v, &place);
    }
    fn list(&mut self, all: &mut Formulas, (id, what, about): (u32, &str, &str), it: &str, entries: &[Entry]) {
        let is_array = what == "Array";
        let told = entries.iter().find(|(key, ..)| matches!(key, Key::Name(name) if all.is_word(*name, "length")));
        let told = told.and_then(|(_, v, _)| if let Val::Number(n) = v { Some(*n) } else { None });
        // What was said when the list was first seen, which may have been before the program filled it
        let first: Option<f64> = if is_array { about.parse().ok().or(Some(0.0)) } else { None };
        let mut own: Vec<(u32, Val, bool)> = Vec::new();
        for (key, v, is_read) in entries {
            if let Key::Index(n) = *key {
                if !(is_array && self.after.gone.contains(&Place::Entry(id, *key))) {
                    own.push((n, *v, *is_read));
                }
            }
        }
        own.sort_by_key(|(n, ..)| *n);
        // A read behind the end of a list finds nothing, and is no entry.
        let end = told.unwrap_or(first.unwrap_or(0.0));
        own.retain(|(n, v, is_read)| !(*is_read && matches!(v, Val::Undefined) && f64::from(*n) >= end));
        let known = own.last().map_or(0.0, |(n, ..)| f64::from(*n) + 1.0);
        let length = known.max(told.unwrap_or(0.0));
        let is_sure = told.map_or(first == Some(known), |told| told >= known);
        let is_length =
            format!("differs({it}?.length, {}, {})", text_of_number(length), in_quotes(&format!("{it}.length")));
        if is_sure {
            self.checks.push(is_length.clone());
        }
        for (n, v, is_read) in &own {
            self.entry(all, (Key::Index(*n), *v, *is_read), it);
        }
        // Entries without a gap from the beginning
        let whole = own.iter().zip(0..).take_while(|((n, ..), at)| n == at).count();
        let least = if told.is_some() { length } else { length.max(first.unwrap_or(0.0)) };
        if (whole as f64) < least {
            let least = text_of_number(least);
            self.gap(format!("the same up to entry {whole} of {least}, not all of the others are recorded"));
        // A list only grows by what is written into it. Bytes have their length from the beginning.
        } else if !is_array && !is_sure {
            self.gap("how many bytes or numbers there are is not recorded".into());
        } else if !is_sure {
            self.more.push(is_length);
        }
    }
}

// What the run wrote into the global object, or into the variables of the page: JavaScript for the place, and what lies
// there now.
fn to_outside(
    all: &mut Formulas,
    lifted: &Lifted,
    n: usize,
    after: &After,
    names: &HashMap<u32, String>,
) -> Vec<(String, Val)> {
    let mut done: HashSet<Place> = HashSet::new();
    let mut out = Vec::new();
    let effects = lifted.steps.iter().filter(|step| step.run == n).flat_map(|step| &step.stretches);
    for e in effects.flat_map(|x| x.effects()).filter(|e| e.target.is_some()) {
        if !done.insert(e.place) {
            continue;
        }
        let (holder, key) = match e.place {
            Place::Entry(id, key) => {
                let global: Option<Id> = lifted.globals.get(&id).copied();
                if !global.is_some_and(|name| all.is_word(name, "globalThis")) {
                    continue;
                }
                (names.get(&id).cloned(), written(all, key))
            }
            Place::Named(name) | Place::Variable(name) => {
                let units = all.texts.units(name).to_vec();
                let before: Vec<u16> = "global.".encode_utf16().collect();
                let Some(key) = units.strip_prefix(before.as_slice()) else { continue };
                (None, quoted(key))
            }
        };
        let holder = holder.unwrap_or_else(|| "globalThis".into());
        out.push((format!("{holder}[{key}]"), after.get(e.place).unwrap_or(Val::Undefined)));
    }
    out
}
/// What the run with this number gave, or nothing if the script got nothing from it that could be compared. `names`:
/// what the JavaScript calls the objects that the program gets.
pub fn recorded(
    all: &mut Formulas,
    lifted: &Lifted,
    n: usize,
    after: &After,
    names: &HashMap<u32, String>,
) -> Option<Recorded> {
    let run = &lifted.runs[n];
    let (checks, more, gaps) = (Vec::new(), Vec::new(), Vec::new());
    let mut found = Comparison { lifted, after, own: None, met: HashMap::new(), deep: 0, checks, more, gaps };
    let outside = to_outside(all, lifted, n, after, names);
    let end = |found: Comparison, text, compared| {
        Some(Recorded { checks: found.checks, more: found.more, gaps: found.gaps, text, compared })
    };
    let told = |all: &mut Formulas, v: Val, otherwise: &str| literal(all, v).map_or(otherwise.into(), |v| short(&v));
    if !matches!(run.gave, Val::Undefined) {
        found.add(all, run.gave, "result");
        for (it, v) in &outside {
            found.add(all, *v, it);
        }
        // `return out;`, and the script reads `out` as well: that is the same result once more.
        let is_told = |at: &Place| {
            let v = after.get(*at).filter(|v| matches!(at, Place::Variable(_)) && !v.is_ref());
            crate::repairs::are_on() && v.is_some_and(|v| is_it(v, run.gave))
        };
        if !run.left.iter().all(is_told) {
            found.gap("what it left behind for the script was not compared".into());
        }
        return end(found, told(all, run.gave, "a list or an object"), "returned");
    }
    // It gave nothing, but the script read something afterwards that it had left in its memory.
    let left: Vec<Val> = run.left.iter().map(|at| after.get(*at).unwrap_or(Val::Undefined)).collect();
    for (at, v) in left.iter().enumerate() {
        let it = if left.len() == 1 { "result".into() } else { format!("result?.[{at}]") };
        found.add(all, *v, &it);
    }
    for (it, v) in &outside {
        found.add(all, *v, it);
    }
    if found.checks.is_empty() && found.gaps.is_empty() {
        return None;
    }
    let text = match left.as_slice() {
        [] => short(&outside.iter().map(|(_, v)| told(all, *v, "an object")).collect::<Vec<_>>().join(", ")),
        [one] => told(all, *one, "what it left"),
        _ => "what it left".into(),
    };
    end(found, text, "left")
}
