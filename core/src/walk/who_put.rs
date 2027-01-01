//! Who put a value into an object of a VM when no instruction of the VM did: the function that filled the program or a
//! table before the VM began, or one that changed a cell while it ran. The whole trace is read once more with plain
//! values, and all cells are answered together.
//!
//! An answer is certain only if nothing happened between the write and the read that could have changed the place, and
//! V8 gave for the read what the write put there. What is left open: something that nobody saw wrote the same value once
//! more. test/link-traps.js has the scripts that try to fool it.

use super::code::{Does, Function, Instruction};
use super::eyes::Eyes;
use super::host::Host;
use super::node::N;
use super::place::{Holder, Key, Keys, Place, Set, Table, LENGTH};
use super::search::{known, size_of_steps, Known};
use super::shown_bytes::{kept, size_of, ShownBytes, Shows};
use super::state::{Frame, LongTexts, Settings, State};
use super::vm_states::{How, Step};
use super::words::{What, Word};
use super::writers::{Move, Seen, Writers, NOBODY};
use super::Walk;
use crate::fault::Fault;
use crate::formula::Formulas;
use crate::lifted::VmStates;
use crate::table::Bytes;
use crate::value::{Texts, Val};
use std::collections::HashMap;
use std::rc::Rc;

/// A value of a lift, for a walk that has texts of its own
#[derive(Clone, Debug)]
pub enum Found {
    /// undefined, null, a boolean or a number
    Plain(Val),
    Text(Rc<[u16]>),
    /// An object, by its number in the trace
    Object(Holder),
    /// The same for a text of which only the beginning is there
    Cut(Holder),
    /// Something that is not kept
    Other,
}
impl Found {
    pub fn of(texts: &mut Texts, v: Val) -> Self {
        match v {
            Val::Text(n) => Found::Text(texts.units(n).into()),
            Val::Object(n) => Found::Object(n),
            Val::Cut(n) => Found::Cut(n),
            Val::Other | Val::Thing(_) | Val::BigInt(_) => Found::Other,
            v => Found::Plain(v),
        }
    }
}
/// What a step of a VM found in a field of an object
pub struct Asked {
    pub object: Holder,
    pub name: Rc<[u16]>,
    /// The steps of V8 in which the step of the VM ran. Its opcode was read at the end of the one before.
    pub from: u64,
    pub to: u64,
    pub v: Found,
}
#[derive(Clone, PartialEq, Debug)]
pub struct Answer {
    /// The number of the function that wrote it. None: nobody who was seen did, as with a literal
    pub code: Option<u32>,
    /// Otherwise it is the last one that could have changed it, and `why` a word for how, such as `fill`.
    pub is_certain: bool,
    pub why: Option<String>,
}
/// Which place a question is about: the object, its field, and the step of the VM that found the value there
pub type Cell = (Holder, Rc<[u16]>, Step);

/// What is open in the states of a lift: each value that a step found in an object and no step put there
pub fn questions(all: &mut Formulas, held: &VmStates) -> Vec<(Cell, Asked)> {
    let states = &held.states;
    let mut texts: HashMap<u32, Found> = HashMap::new();
    let mut found = Vec::new();
    for (id, place) in states.places().iter().enumerate() {
        let id = id as u32;
        let first = place.seen.zip(states.beginning(id));
        let later = states.history(id).filter(|write| write.how == How::Outside);
        let all_found: Vec<_> =
            first.into_iter().chain(later.filter_map(|write| Some((write.step, write.v?)))).collect();
        if all_found.is_empty() {
            continue;
        }
        let key = all.written(place.name.key);
        // Variables and registers lie in no object.
        let Some((object, name)) = key.split_once('.').and_then(|(id, name)| Some((id.parse().ok()?, name))) else {
            continue;
        };
        let name: Rc<[u16]> = name.encode_utf16().collect();
        for (step, v) in all_found {
            let v = match v {
                // One text can be in many places.
                Val::Text(n) => texts.entry(n).or_insert_with(|| Found::of(&mut all.texts, v)).clone(),
                v => Found::of(&mut all.texts, v),
            };
            let from = step.checked_sub(1).map_or(0, |before| states.at(before) as u64);
            let to = if step + 1 < states.len() { states.at(step + 1) as u64 } else { u64::MAX };
            found.push(((object, name.clone(), step), Asked { object, name: name.clone(), from, to, v }));
        }
    }
    found
}

/// The question is that of `Whole`, and only its first part is read. An answer is missing where the trace has no read of
/// that place in those steps that gave the value. Those of one place stand in the order of their steps.
pub fn who_put(question: &[u8], host: &dyn Host, asked: &[Asked]) -> Result<Vec<Option<Answer>>, Fault> {
    let bytes = &mut Bytes::new(question);
    let Known { code, constants, in_source, mut texts, mut shared } = known(bytes)?;
    let size = size_of_steps(bytes)?;
    let long = LongTexts::new(&constants, in_source, &shared, &mut texts);
    let settings = Settings::default();
    let mut state = State::new(&code, &settings, &mut shared, texts, long);
    let links = Links::new(&mut state, asked);
    let mut walk = Walk::new(state, links, host, size);
    walk.run()?;
    let Walk { state, eyes: links, .. } = walk;
    let told = |seen: Seen| Answer {
        code: code.functions.get(seen.by as usize).map(|of| of.number),
        is_certain: seen.why.is_none(),
        why: seen.why.map(|why| state.words.text(why).to_owned()),
    };
    Ok(links.answers.into_iter().map(|seen| seen.map(told)).collect())
}

/// What the functions of the language do to what they are given, by the name that V8 itself has for them
#[derive(Clone, Copy)]
struct Rules {
    /// Changes nothing. Those that use a pattern do (test, exec, match, replace): they write its lastIndex.
    is_quiet: bool,
    /// Changes the object that it is called on, and nothing else. `set` and `add` are not among them, since Reflect and
    /// Atomics have them too.
    only_own: bool,
    /// Behind it a write can do nothing, or something else than to write.
    closes: bool,
    /// Calls the function that it is called on
    calls_on: bool,
    /// Calls what it is given
    calls_back: bool,
    /// Moves the entries of a list
    moves: bool,
}
impl Rules {
    #[rustfmt::skip]
    fn of(name: &str) -> Self {
        Rules {
            is_quiet: matches!(name, "Number" | "String" | "Boolean" | "at" | "charAt" | "charCodeAt" | "codePointAt"
                | "concat" | "create" | "endsWith" | "entries" | "fromCharCode" | "get" | "has" | "hasOwnProperty"
                | "includes" | "indexOf" | "isArray" | "join" | "keys" | "lastIndexOf" | "map" | "forEach" | "filter"
                | "reduce" | "some" | "every" | "find" | "findIndex" | "slice" | "startsWith" | "subarray" | "substr"
                | "substring" | "toString" | "valueOf" | "values" | "imul" | "floor" | "ceil" | "round" | "abs" | "min"
                | "max" | "pow" | "random" | "log" | "now" | "hasOwn" | "is" | "getPrototypeOf" | "getOwnPropertyNames"
                | "getOwnPropertyDescriptor" | "isInteger" | "isSafeInteger" | "isNaN" | "isFinite" | "parseInt"
                | "parseFloat" | "trim" | "toLowerCase" | "toUpperCase" | "stringify" | "split" | "padStart" | "padEnd"
                | "repeat"),
            only_own: matches!(name, "push" | "pop" | "shift" | "unshift" | "splice" | "sort" | "reverse" | "fill"
                | "copyWithin" | "setUint8" | "setInt8" | "setUint16" | "setInt16" | "setUint32" | "setInt32"
                | "setFloat32" | "setFloat64" | "next"),
            closes: matches!(name, "freeze" | "seal" | "preventExtensions" | "defineProperty" | "defineProperties"
                | "__defineGetter__" | "__defineSetter__"),
            calls_on: matches!(name, "apply" | "call" | "construct"),
            calls_back: matches!(name, "map" | "forEach" | "filter" | "reduce" | "some" | "every" | "find" | "findIndex"
                | "sort" | "stringify" | "split"),
            moves: matches!(name, "push" | "pop" | "shift" | "unshift" | "splice" | "reverse" | "sort"),
        }
    }
}
const MOST_GIVEN: f64 = 300.0; // Entries of a list that a function is called with
const DEEPEST: u32 = 16; // Functions that call each other through `call` and `apply`

/// A read that is going on
struct Read {
    object: Val,
    key: Key,
    /// What is known of the place, if somebody asks
    seen: Option<Seen>,
    has_getter: bool,
}
struct Moving {
    name: Word,
    list: Holder,
    before: Option<f64>,
    given: Option<Vec<Val>>,
    since: u32,
}
/// What the object that comes out has to do with others
enum Made {
    Part { from: Val, first: Val },
    View { buffer: Val, start: Val },
    Closed,
}
/// A function of the language that runs
#[derive(Default)]
struct Ran {
    changed: Vec<(Holder, Word)>,
    changed_all: Option<Word>,
    /// It called a function of the script, and may have gone on afterwards.
    has_called: bool,
    made: Option<Made>,
}
/// What the last bytecode of a function began
enum Wait {
    Read(Read),
    Wrote(Holder),
    Moving(Moving),
    Ran(Ran),
}
/// The questions about one place, in the order of their steps
#[derive(Default)]
struct Queue {
    all: Vec<usize>,
    next: usize,
}
struct Names {
    prototype: Key,
    proto: Key,
    proxy: Key,
    buffer: Key,
}
struct Whys {
    bytes: Word,
    unknown: Word,
    length: Word,
    closed: Word,
    global: Word,
    prototype: Word,
    getter: Word,
    another: Word,
    error: Word,
    with: Word,
}
struct Links<'q> {
    asked: &'q [Asked],
    wanted: Table<Place, Queue>,
    values: Vec<Val>, // That are asked about, in the words of this walk
    answers: Vec<Option<Seen>>,
    writers: Writers,
    /// Objects of which no read is certain any more
    loose: Set<Holder>,
    parents: Set<Holder>,
    /// Where fields were written whose name somebody asks about, for what shows behind an object
    written: Set<Place>,
    wanted_names: Set<Key>,
    /// Objects with a field whose name is not known
    with_any: Set<Holder>,
    with_entries: Set<Holder>,
    has_inherited_entries: bool,
    /// Names that were written as variables of the page
    globals: Set<Key>,
    has_proxies: bool,
    has_with: bool,
    views: ShownBytes,
    rules: Table<Word, Rules>,
    waits: Vec<(u64, Wait)>, // By the number of the call
    names: Names,
    whys: Whys,
}

impl Eyes for Links<'_> {
    fn at(&mut self, s: &mut State) {
        let Some(f) = s.top() else { return };
        let (id, by, acc, last) = (f.id, f.code, s.v(f.acc), f.last);
        if let Some(wait) = self.take(id) {
            self.finish(s, wait, acc, by);
        }
        let Some(i) = last else { return };
        if let Some(wait) = self.begins(s, &i, by, acc) {
            self.waits.push((id, wait));
        }
    }
    fn enter(&mut self, s: &mut State) -> Option<u32> {
        let caller = s.frames.len().checked_sub(2).map(|n| s.frames[n].id)?;
        match self.waits.last_mut().filter(|(id, _)| *id == caller).map(|(_, wait)| wait) {
            Some(Wait::Read(read)) => read.has_getter = true,
            Some(Wait::Wrote(id)) => _ = self.loose.insert(*id), // A setter
            Some(Wait::Ran(ran)) => ran.has_called = true,
            Some(Wait::Moving(_)) | None => {}
        }
        None
    }
    fn leave(&mut self, s: &mut State, gone: &mut Frame) {
        if let Some(wait) = self.take(gone.id) {
            self.fails(s, wait, gone.code);
        }
    }
    fn caught(&mut self, s: &mut State, _: bool, _: N) {
        let Some((id, by)) = s.top().map(|f| (f.id, f.code)) else { return };
        if let Some(wait) = self.take(id) {
            self.fails(s, wait, by);
        }
    }
}

impl<'q> Links<'q> {
    fn new(s: &mut State, asked: &'q [Asked]) -> Self {
        let mut texts: HashMap<*const u16, u32> = HashMap::new();
        let mut wanted: Table<Place, Queue> = Table::default();
        let (mut objects, mut wanted_names) = (Set::default(), Set::default());
        let mut values = Vec::with_capacity(asked.len());
        for (n, one) in asked.iter().enumerate() {
            let key = s.keys.of_units(&one.name);
            wanted.entry(Place::new(one.object, key)).or_default().all.push(n);
            objects.insert(one.object);
            wanted_names.insert(key);
            values.push(match &one.v {
                Found::Plain(v) => *v,
                Found::Text(units) => {
                    Val::Text(*texts.entry(units.as_ptr()).or_insert_with(|| s.texts.add(units.to_vec())))
                }
                Found::Object(_) | Found::Cut(_) | Found::Other => Val::Other,
            });
        }
        let [prototype, proto, proxy, buffer] =
            ["prototype", "__proto__", "proxy", "buffer"].map(|name| s.keys.named(name));
        let mut word = |text: &str| s.words.of(text);
        let whys = Whys {
            bytes: word("same bytes"),
            unknown: word("unknown name"),
            length: word("length"),
            closed: word("closed, a Proxy or arguments"),
            global: word("global"),
            prototype: word("prototype"),
            getter: word("getter"),
            another: word("another value"),
            error: word("error"),
            with: word("with"),
        };
        Links {
            asked,
            wanted,
            values,
            answers: vec![None; asked.len()],
            writers: Writers::new(objects, word("deleted or cut")),
            loose: Set::default(),
            parents: Set::default(),
            written: Set::default(),
            wanted_names,
            with_any: Set::default(),
            with_entries: Set::default(),
            has_inherited_entries: false,
            globals: Set::default(),
            has_proxies: false,
            has_with: false,
            views: ShownBytes::default(),
            rules: Table::default(),
            waits: Vec::new(),
            names: Names { prototype, proto, proxy, buffer },
            whys,
        }
    }
    fn take(&mut self, id: u64) -> Option<Wait> {
        self.waits.pop_if(|(of, _)| *of == id).map(|(_, wait)| wait)
    }

    // ---- Bytecodes
    fn begins(&mut self, s: &mut State, i: &Instruction, by: u32, acc: Val) -> Option<Wait> {
        let code = s.code;
        let of = &code.functions[by as usize];
        match i.does {
            Does::Named => self.read(s, held(s, of, i, 0), of.constant(i, 1)),
            Does::Keyed => self.read(s, held(s, of, i, 0), acc),
            Does::SetNamed { .. } => self.write(s, held(s, of, i, 0), of.constant(i, 1), acc, by),
            Does::SetKeyed | Does::SetInLiteral => {
                let key = held(s, of, i, 1);
                self.write(s, held(s, of, i, 0), key, acc, by)
            }
            Does::Delete => {
                self.delete(s, held(s, of, i, 0), acc, by);
                None
            }
            Does::StoreGlobal => {
                self.globals.extend(s.key(of.constant(i, 0)));
                None
            }
            Does::StoreLookup => {
                self.globals.extend(s.key(of.constant(i, 0)));
                if self.has_with {
                    self.writers.change_all(by, self.whys.with, s.newest);
                }
                None
            }
            Does::With => {
                self.has_with = true;
                None
            }
            // What is written into it is written into the parameters as well, and the other way round.
            Does::Arguments { is_mapped: true } => Some(Wait::Ran(Ran { made: Some(Made::Closed), ..Ran::default() })),
            Does::CallProperty(count) => self.call(s, of, i, Called { count: Some(count + 1), ..ON }, by),
            Does::CallPlain(count) => self.call(s, of, i, Called { count: Some(count), ..PLAIN }, by),
            Does::CallPlainRow => self.call(s, of, i, PLAIN, by),
            Does::CallRow => self.call(s, of, i, ON, by),
            Does::CallSpread => self.call(s, of, i, Called { is_spread: true, ..ON }, by),
            Does::Construct => {
                let is_spread = code.names[i.name as usize].text == "ConstructWithSpread";
                self.call(s, of, i, Called { is_new: true, is_spread, ..PLAIN }, by)
            }
            _ => None,
        }
    }
    fn finish(&mut self, s: &mut State, wait: Wait, v: Val, by: u32) {
        match wait {
            Wait::Read(read) => self.was_read(s, read, v, by),
            Wait::Wrote(_) => {}
            Wait::Moving(Moving { name, list, before, given, since }) => {
                let is_closed = self.loose.contains(&list) || self.has_inherited_entries;
                let name = s.words.text(name).to_owned();
                let given = given.as_deref();
                let one = Move { name: &name, list, before, given, since, gave: v };
                self.writers.moved(s, &one, is_closed, by);
            }
            Wait::Ran(ran) => {
                self.goes_on(s, &ran, by);
                match ran.made {
                    Some(Made::Closed) => self.loose.extend(s.id_of(v)),
                    Some(Made::Part { from, first }) => {
                        if let Some((from, part)) = shows(s, from).zip(shows(s, v)) {
                            let lost = self.views.part(from, first, part);
                            self.change_each(lost, by, self.whys.bytes);
                        }
                    }
                    Some(Made::View { buffer, start }) => {
                        if let Some((buffer, view)) = shows(s, buffer).zip(shows(s, v)) {
                            let lost = self.views.made(view, buffer, start);
                            self.change_each(lost, by, self.whys.bytes);
                        }
                    }
                    None => {}
                }
            }
        }
    }
    // It threw an error, and nobody knows how far it came.
    fn fails(&mut self, s: &State, wait: Wait, by: u32) {
        match wait {
            Wait::Moving(Moving { list, .. }) => self.writers.change(list, by, self.whys.error),
            Wait::Ran(ran) => self.goes_on(s, &ran, by),
            Wait::Read(_) | Wait::Wrote(_) => {}
        }
    }
    // What it changed can have been changed after the functions that it called.
    fn goes_on(&mut self, s: &State, ran: &Ran, by: u32) {
        if ran.has_called {
            ran.changed.iter().for_each(|(id, why)| self.writers.change(*id, by, *why));
            if let Some(why) = ran.changed_all {
                self.writers.change_all(by, why, s.newest);
            }
        }
    }
    fn change_each(&mut self, all: Vec<Holder>, by: u32, why: Word) {
        all.into_iter().for_each(|id| self.writers.change(id, by, why));
    }

    // ---- Reads and writes
    fn length_of(&self, s: &State, list: Val, id: Holder) -> Option<f64> {
        self.writers.length_of(id).or_else(|| s.length_of(list))
    }
    // Where the entries of typed arrays with the same bytes are kept
    fn place(&self, id: Holder, key: Key, is_typed: bool) -> Place {
        let (home, first) = if is_typed && Keys::index(key).is_some() { self.views.home(id) } else { (id, 0) };
        Place::new(home, key + first)
    }
    fn read(&mut self, s: &mut State, object: Val, key: Val) -> Option<Wait> {
        let (what, id) = (s.what(object)?, s.id_of(object)?);
        let key = s.key(key)?;
        let Names { prototype, proto, proxy, buffer } = self.names;
        let tells = [prototype, proto, proxy, buffer, LENGTH].contains(&key);
        let is_asked = self.wanted.contains_key(&Place::new(id, key));
        if !tells && !is_asked {
            return None;
        }
        let seen = is_asked.then(|| {
            let seen = self.writers.read(self.place(id, key, what == What::Typed), id);
            if seen.why.is_some() && !seen.is_sorted {
                return seen;
            }
            let why = if self.loose.contains(&id) {
                Some(self.whys.closed)
            } else if what == What::Object && self.globals.contains(&key) {
                Some(self.whys.global) // It could be the global object
            } else if seen.by == NOBODY && seen.v.is_none() && !seen.is_sorted && self.shows_behind(key) {
                Some(self.whys.prototype)
            } else {
                return seen;
            };
            Seen { why: seen.why.or(why), is_sorted: false, ..seen }
        });
        Some(Wait::Read(Read { object, key, seen, has_getter: false }))
    }
    // Whether an object that is the prototype of another one has a field of this name
    fn shows_behind(&self, key: Key) -> bool {
        self.parents.iter().any(|id| self.written.contains(&Place::new(*id, key)) || self.with_any.contains(id))
    }
    fn was_read(&mut self, s: &mut State, read: Read, v: Val, by: u32) {
        let Read { object, key, seen, has_getter } = read;
        let Some(id) = s.id_of(object) else { return };
        if let (LENGTH, Some(What::Array), Val::Number(length)) = (key, s.what(object), v) {
            self.writers.measure(id, length);
        }
        if s.object(v).is_some() {
            if key == self.names.prototype || key == self.names.proto {
                self.is_parent(s, v);
            }
            if key == self.names.proxy && self.has_proxies {
                self.loose.extend(s.id_of(v));
            }
            if key == self.names.buffer {
                if let Some((object, buffer)) = shows(s, object).zip(shows(s, v)) {
                    let lost = self.views.behind(object, buffer);
                    self.change_each(lost, by, self.whys.bytes);
                }
            }
        }
        let Some(mut seen) = seen else { return };
        if seen.is_sorted && Keys::index(key).is_some() && !has_getter {
            if let Some(by) = self.writers.writer_of(s, id, v) {
                seen = Seen { by, why: None, v: None, is_sorted: false };
            }
        }
        if has_getter {
            seen.why = seen.why.or(Some(self.whys.getter));
        }
        let is_another = |put: &Val| !put.is_other() && !v.is_other() && !s.is_same(*put, v);
        if seen.why.is_none() && seen.v.as_ref().is_some_and(is_another) {
            seen.why = Some(self.whys.another);
        }
        self.answer(s, Place::new(id, key), v, seen);
    }
    // The first read in the steps of a question that gave its value. Later ones can see what the VM itself wrote.
    fn answer(&mut self, s: &mut State, place: Place, v: Val, seen: Seen) {
        let at = s.steps - 1; // The bytecode that runs now did not read it.
        let Some(queue) = self.wanted.get_mut(&place) else { return };
        while queue.all.get(queue.next).is_some_and(|n| self.asked[*n].to < at) {
            queue.next += 1;
        }
        // A step can have found several values there, and not all of them were read by a bytecode.
        for n in queue.all[queue.next..].iter().copied().take_while(|n| self.asked[*n].from <= at) {
            let is_it = match (&self.asked[n].v, v) {
                (Found::Object(id), Val::Object(_)) | (Found::Cut(id), Val::Cut(_)) => s.id_of(v) == Some(*id),
                (Found::Plain(_), _) => s.is_same(self.values[n], v),
                (Found::Text(_), Val::Text(text)) => {
                    matches!(self.values[n], Val::Text(own) if s.texts.is_equal(own, text))
                }
                (Found::Other, Val::Other | Val::Thing(_) | Val::BigInt(_)) => true,
                _ => false,
            };
            if is_it && self.answers[n].is_none() {
                self.answers[n] = Some(seen);
                return;
            }
        }
    }
    fn write(&mut self, s: &mut State, object: Val, key: Val, v: Val, by: u32) -> Option<Wait> {
        let (what, id) = (s.what(object)?, s.id_of(object)?);
        let Some(name) = s.key(key) else {
            if key.is_ref() {
                self.with_any.insert(id);
            }
            self.change_bytes(id, by, self.whys.unknown, &mut Vec::new());
            return Some(Wait::Wrote(id));
        };
        let v = if what == What::Typed { kept(s.about(object), v) } else { v };
        let length = self.length_of(s, object, id).filter(|_| what == What::Array);
        let index = Keys::index(name);
        let place = self.place(id, name, what == What::Typed);
        self.writers.write(place, matches!(what, What::Array | What::Typed), length, v, by);
        if self.wanted_names.contains(&name) {
            self.written.insert(Place::new(id, name));
        }
        if index.is_some() && what != What::Typed {
            self.with_entries.insert(id);
            self.has_inherited_entries |= self.parents.contains(&id);
        }
        if name == self.names.proto {
            self.is_parent(s, v);
        }
        if what == What::Typed && index.is_some() {
            let others = self.views.others(id, true);
            self.change_each(others, by, self.whys.bytes);
        }
        if what == What::Array {
            if name == LENGTH {
                if !self.writers.cut(id, v) {
                    self.writers.change(id, by, self.whys.length);
                }
            } else if let Some(n) = s.keys.entry_of(name).map(|n| n as f64) {
                if length.is_none_or(|length| n >= length) {
                    self.writers.grow(id, length.map(|_| n + 1.0), by);
                }
            }
        } else if name == LENGTH && what == What::Else {
            self.writers.change(id, by, self.whys.length);
        }
        Some(Wait::Wrote(id))
    }
    fn delete(&mut self, s: &mut State, object: Val, key: Val, by: u32) {
        let Some((what, id)) = s.what(object).zip(s.id_of(object)) else { return };
        let Some(key) = s.key(key) else {
            self.writers.change(id, by, self.whys.unknown);
            return;
        };
        let is_list = matches!(what, What::Array | What::Typed);
        let place = self.place(id, key, what == What::Typed);
        self.writers.write(place, is_list, None, Val::Other, by);
        self.writers.doubt(place, is_list); // It can have failed, and a prototype can show behind it.
    }
    fn is_parent(&mut self, s: &State, v: Val) {
        if let Some(id) = s.object(v).map(|o| o.id) {
            self.parents.insert(id);
            self.has_inherited_entries |= self.with_entries.contains(&id);
        }
    }

    // ---- Calls
    fn rules(&mut self, s: &State, v: Val) -> Rules {
        let about = s.object(v).map_or(0, |o| o.about);
        *self.rules.entry(about).or_insert_with(|| Rules::of(s.words.text(about)))
    }
    fn call(&mut self, s: &mut State, of: &Function, i: &Instruction, how: Called, by: u32) -> Option<Wait> {
        let target = held(s, of, i, 0);
        if matches!(s.what(target)?, What::Function) {
            return None;
        }
        // The short forms name each register, and they need not stand next to each other.
        let mut given: Vec<Val> = match how.count {
            Some(count) => (1..=u32::from(count)).map(|n| held(s, of, i, n)).collect(),
            None => of.row(i, 1, 2).ok()?.map(|slot| value_in(s, slot)).collect(),
        };
        let more = if how.is_spread { given.pop().map(|list| self.values_in(s, list)) } else { Some(Some(Vec::new())) };
        let is_known = more.flatten().map(|more| given.extend(more)).is_some();
        let rules = self.rules(s, target);
        let list = given.first().copied().filter(|v| how.has_receiver && s.what(*v) == Some(What::Array));
        if let Some(list) = list.filter(|_| rules.moves && s.what(target) == Some(What::Native)) {
            let (name, id) = (s.object(target)?.about, s.id_of(list)?);
            let given = is_known.then(|| given[1..].to_vec());
            let (before, since) = (self.length_of(s, list, id), self.writers.now());
            return Some(Wait::Moving(Moving { name, list: id, before, given, since }));
        }
        let mut ran = Ran::default();
        if how.is_new && is_known {
            self.constructs(s, target, &given, &mut ran);
        }
        let on = given.first().copied().filter(|_| how.has_receiver);
        self.runs(s, target, on, is_known.then_some(given), by, &mut ran, 0);
        Some(Wait::Ran(ran))
    }
    fn constructs(&mut self, s: &State, target: Val, given: &[Val], ran: &mut Ran) {
        let Some(first) = given.first().copied() else { return };
        let about = s.about(target);
        if about == "Proxy" {
            self.loose.extend(given.iter().filter_map(|v| s.id_of(*v)));
            ran.made = Some(Made::Closed);
        } else if matches!(s.what(first), Some(What::Object | What::Else)) && (about == "DataView" || is_typed(about)) {
            ran.made = Some(Made::View { buffer: first, start: given.get(1).copied().unwrap_or(Val::Undefined) });
        }
    }
    /// A function runs that nobody sees at work. `on`: what it is called on. `given`: that and the arguments, if all of
    /// it is known
    #[allow(clippy::too_many_arguments)]
    fn runs(
        &mut self,
        s: &mut State,
        target: Val,
        on: Option<Val>,
        given: Option<Vec<Val>>,
        by: u32,
        ran: &mut Ran,
        depth: u32,
    ) {
        if is_of_script(s, target) {
            return; // Its steps are in the trace.
        }
        let (rules, name) = (self.rules(s, target), s.about(target).to_owned());
        let is_native = s.what(target) == Some(What::Native);
        let given = given.filter(|_| depth < DEEPEST);
        let (true, Some(given)) = (is_native, given) else {
            if is_native && !rules.calls_back && rules.is_quiet {
                return;
            }
            if let Some(on) = on.filter(|_| is_native && !rules.calls_back && rules.only_own) {
                if let Some(id) = s.object(on).map(|o| o.id) {
                    let why = s.words.of(&name);
                    self.change_bytes(id, by, why, &mut ran.changed);
                }
                return;
            }
            let what = if is_native { "native" } else { "bound" };
            let why = s.words.of(format!("{what} {name}").trim_end());
            self.change_all(s, by, why, ran);
            return;
        };
        if on.is_some() && rules.calls_on {
            self.runs_on(s, &name, given, by, ran, depth);
            return;
        }
        if name == "bind" {
            return; // What comes out of it is a bound function, which is not known when it is called.
        }
        self.learn_from(s, &name, rules, &given, ran);
        let values = &given[usize::from(on.is_some())..];
        let is_hidden = |v: &Val| match s.what(*v) {
            Some(What::Bound) => !is_of_script(s, *v),
            Some(What::Native) => !Rules::of(s.about(*v)).is_quiet,
            _ => false,
        };
        if values.iter().any(is_hidden) {
            let why = s.words.of(&format!("{name} of a built-in"));
            self.change_all(s, by, why, ran);
        }
        if rules.is_quiet {
            return;
        }
        let why = s.words.of(&name);
        let count = if on.is_some() && rules.only_own { 1 } else { given.len() };
        for id in given.iter().take(count).filter_map(|v| s.object(*v)).map(|o| o.id) {
            self.change_bytes(id, by, why, &mut ran.changed);
        }
    }
    // f.call(self, ...values), f.apply(self, list), Reflect.apply(f, self, list) and Reflect.construct(f, list)
    fn runs_on(&mut self, s: &mut State, name: &str, given: Vec<Val>, by: u32, ran: &mut Ran, depth: u32) {
        let mut given = given.into_iter();
        let on_it = given.next().filter(|v| s.is_code(*v));
        let Some(target) = on_it.or_else(|| given.next()).filter(|v| s.is_code(*v)) else { return };
        let on = if name == "construct" { Val::Undefined } else { given.next().unwrap_or(Val::Undefined) };
        let values = match name {
            "call" => Some(given.collect()),
            _ => given.next().map_or(Some(Vec::new()), |list| self.values_in(s, list)),
        };
        let given = values.map(|values: Vec<Val>| [on].into_iter().chain(values).collect());
        self.runs(s, target, Some(on), given, by, ran, depth + 1);
    }
    // What is in a list, if all of it is known
    fn values_in(&self, s: &State, list: Val) -> Option<Vec<Val>> {
        if matches!(list, Val::Undefined | Val::Null) {
            return Some(Vec::new());
        }
        let id = s.object(list).filter(|o| o.what == What::Array).map(|o| o.id)?;
        let length = self.length_of(s, list, id).filter(|length| *length <= MOST_GIVEN && !self.loose.contains(&id))?;
        self.writers.values_in(id, length)
    }
    // What some functions say about the objects that they are given
    fn learn_from(&mut self, s: &State, name: &str, rules: Rules, given: &[Val], ran: &mut Ran) {
        if rules.closes {
            self.loose.extend(given.iter().filter_map(|v| s.id_of(*v)));
        }
        match name {
            "create" | "setPrototypeOf" => given.iter().for_each(|v| self.is_parent(s, *v)),
            "revocable" => {
                self.has_proxies = true;
                self.loose.extend(given.iter().filter_map(|v| s.id_of(*v)));
            }
            "subarray" => {
                let first = given.get(1).copied().unwrap_or(Val::Undefined);
                ran.made = given.first().map(|from| Made::Part { from: *from, first });
            }
            _ => {}
        }
    }
    fn change_all(&mut self, s: &State, by: u32, why: Word, ran: &mut Ran) {
        self.writers.change_all(by, why, s.newest);
        ran.changed_all = Some(why);
    }
    // All that show the bytes of an object change with it.
    fn change_bytes(&mut self, id: Holder, by: u32, why: Word, changed: &mut Vec<(Holder, Word)>) {
        for id in [id].into_iter().chain(self.views.others(id, false)) {
            self.writers.change(id, by, why);
            changed.push((id, why));
        }
    }
}

#[derive(Clone, Copy)]
struct Called {
    has_receiver: bool,
    is_spread: bool,
    is_new: bool,
    /// How many registers the bytecode names one by one
    count: Option<u8>,
}
const PLAIN: Called = Called { has_receiver: false, is_spread: false, is_new: false, count: None };
const ON: Called = Called { has_receiver: true, ..PLAIN };

fn value_in(s: &State, slot: super::code::Slot) -> Val {
    s.top().and_then(|f| f.register(slot)).map_or(Val::Other, |register| s.v(register.node))
}
fn held(s: &State, of: &Function, i: &Instruction, n: u32) -> Val {
    of.register(i, n).map_or(Val::Other, |slot| value_in(s, slot))
}
fn shows(s: &State, v: Val) -> Option<Shows> {
    let of = s.object(v)?;
    Some(Shows { id: of.id, size: size_of(s.about(v)).filter(|_| of.what == What::Typed) })
}
// A function whose steps are in the trace, bound or not. Of other bound ones V8 does not say what they call.
fn is_of_script(s: &State, v: Val) -> bool {
    match s.what(v) {
        Some(What::Function) => true,
        Some(What::Bound) => !s.about(v).is_empty(),
        _ => false,
    }
}
fn is_typed(name: &str) -> bool {
    let kinds = ["Int8", "Uint8", "Uint8Clamped", "Int16", "Uint16", "Int32", "Uint32", "Float32", "Float64"];
    name.strip_suffix("Array").is_some_and(|kind| kinds.contains(&kind))
}
