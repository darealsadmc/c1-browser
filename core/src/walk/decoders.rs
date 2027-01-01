//! Which functions of a script only turn constants into texts. Obfuscated code keeps its texts and names encoded and
//! calls such a function wherever one is used.
//!
//! A function counts if it was given nothing but plain values, always gave a text, the same one for the same values,
//! and if whatever it changed was used by no other code. A cache of what was decoded already is fine.
//!
//! The numbers and texts of such a script often stand in one long list. It counts as a list of constants if nothing was
//! written into it after the first time it was read and every place that reads it names the position in the code. A
//! function that makes lists out of plain values in the same way, such as the pages of a program that is decoded piece
//! by piece, is left out as well, and what it gives is known by what it was asked for.
//!
//! Asking whether an object that the script found by its name has a certain property says nothing if nobody ever wrote
//! into that object: that is a disguise for true or false.
//!
//! A search goes through the whole trace. src/decoders.js is the same search for a browser without the core.

use super::eyes::{Eyes, Glanced};
use super::given::Given;
use super::node::{Op, N, NONE};
use super::own::OwnConstants;
use super::place::{Holder, Key, Place, Set, Table};
use super::state::{Frame, Gives, Skipped, State};
use super::ways::{named, Named};
use super::words::{What, Word};
use crate::fault::Fault;
use crate::value::Val;
use std::collections::{HashMap, HashSet};
use std::hash::Hash;

const CALLS: u64 = 8; // Fewer calls say too little: any function that makes a text looks like this once
const DIFFERENT: usize = 4; // Different texts it gave
const REPEATED: u32 = 3; // Times the same was decoded with the same result
const POSITIONS: usize = 8; // Different positions of a list of constants that were read
const READERS: usize = 3; // Different functions that read it
const PART: f64 = 0.1; // Of all steps, for a function that was called less often
const MANY: usize = 20_000; // Different calls of one function that are kept

// What is known of every object
const USED: u8 = 1; // By code that is no decoder
const CHANGED: u8 = 2; // By such code
const WRITTEN: u8 = 4; // By any code
const NO_LIST: u8 = 8; // Of constants
#[derive(Default)]
struct Marks(Vec<u8>);
impl Marks {
    fn has(&self, id: Holder, mark: u8) -> bool {
        self.0.get(id as usize).is_some_and(|marks| marks & mark != 0)
    }
    fn add(&mut self, id: Holder, mark: u8) {
        if id as usize >= self.0.len() {
            self.0.resize((id as usize + 1).max(self.0.len() * 2), 0);
        }
        self.0[id as usize] |= mark;
    }
}

/// A set that remembers in which order its entries came, as those of JavaScript do
pub(super) struct Ordered<K> {
    pub all: Vec<K>,
    known: Option<HashSet<K>>, // When there are many
}
impl<K> Default for Ordered<K> {
    fn default() -> Self {
        Ordered { all: Vec::new(), known: None }
    }
}
const FEW: usize = 16;
impl<K: Copy + Eq + Hash> Ordered<K> {
    pub fn has(&self, key: K) -> bool {
        match &self.known {
            Some(known) => known.contains(&key),
            None => self.all.contains(&key),
        }
    }
    pub fn add(&mut self, key: K) {
        if self.all.last() == Some(&key) || self.has(key) {
            return;
        }
        self.all.push(key);
        match &mut self.known {
            Some(known) => {
                known.insert(key);
            }
            None if self.all.len() > FEW => self.known = Some(self.all.iter().copied().collect()),
            None => {}
        }
    }
}

type Code = u32; // The place of a function in `Code`
type Stack = u32; // Which functions are running
struct Running {
    codes: Vec<Code>, // The outermost first
    next: Table<Code, Stack>,
    checked: u32,
    answer: bool,
}
/// What a function was given, so that the same can be found again
type Arguments = Box<[u8]>;
/// What a function was given and gave
#[derive(Default)]
struct Function {
    calls: u64,
    steps: u64,
    texts: HashMap<Arguments, u32>, // Its place in `gave`
    gave: Vec<(Vec<Val>, u32)>,
    lists: Ordered<Holder>, // Those it gave, if it gives lists
    times: HashMap<Arguments, u32>,
    ranges: Vec<(u64, Skipped)>,
    is_none: bool,           // It is known to be no decoder
    callers: Ordered<Stack>, // Those that called it since its texts are these, and those before
    before: Ordered<Stack>,
    from: Ordered<Stack>, // All that called it
}
/// Under which functions a place or an object was used. Only those under which something runs that can still be a
/// decoder: what other code does is in the marks, and for the variables of closures in `used_outside`.
#[derive(Default)]
struct Thing {
    used: Ordered<Stack>,
    changed: Ordered<Stack>,
}
#[derive(Default)]
struct List {
    values: Table<Named, Val>,
    readers: Ordered<Option<Code>>,
}
struct Ran {
    stack: Stack,
    given: Option<Arguments>,
    is_fixed: bool,
    from: u64,
    began: u64,
}

pub struct Decoders<'a> {
    functions: Vec<Function>, // By the place in `Code`
    order: Ordered<Code>,     // As they were called first
    stacks: Vec<Running>,
    by_codes: HashMap<Vec<Code>, Stack>,
    things: Table<Place, u32>,
    all_things: Vec<(Place, Thing)>,
    used_outside: Set<Place>,
    marks: Marks,
    lists: Table<Holder, List>, // As long as they can be lists of constants
    asked: Table<Holder, Vec<(Named, bool)>>,
    given: Given<'a>,
    own: OwnConstants,
    stack: Stack,
    ending: Option<u64>, // The record in which the last function ended
    gone: i64,           // How many did in it
    refused: u32,
    ran: Vec<Ran>,
    passing: Option<(Code, bool, u32)>, // The function that is passed over, whether it was given constants, its text
    fault: Option<Fault>,
}
fn is_list(s: &State, v: Val) -> bool {
    matches!(s.what(v), Some(What::Array | What::Typed))
}
fn is_plain(v: Val) -> bool {
    matches!(v, Val::Text(_) | Val::Number(_) | Val::Bool(_) | Val::Undefined | Val::Null)
}
// An object has no name, so that no place of a scope is taken for it.
fn whole(id: Holder) -> Place {
    Place::new(id, 0)
}
fn written(s: &mut State, values: &[Val]) -> Arguments {
    let mut out = Vec::new();
    for v in values {
        match *v {
            Val::Text(n) => {
                let units = s.texts.units(n);
                out.push(0);
                out.extend((units.len() as u32).to_le_bytes());
                out.extend(units.iter().flat_map(|unit| unit.to_le_bytes()));
            }
            Val::Number(x) => {
                out.push(1);
                out.extend(if x.is_nan() { f64::NAN } else { x }.to_bits().to_le_bytes());
            }
            Val::Bool(is) => out.push(2 + is as u8),
            Val::Null => out.push(4),
            _ => out.push(5),
        }
    }
    out.into()
}
// `Object.is`
pub(super) fn is_identical(s: &mut State, a: Val, b: Val) -> bool {
    match (a, b) {
        (Val::Text(a), Val::Text(b)) => s.texts.is_equal(a, b),
        (Val::Number(a), Val::Number(b)) => a.to_bits() == b.to_bits() || (a.is_nan() && b.is_nan()),
        (Val::Object(a), Val::Object(b)) | (Val::Cut(a), Val::Cut(b)) | (Val::Thing(a), Val::Thing(b)) => a == b,
        (Val::Bool(a), Val::Bool(b)) => a == b,
        (Val::BigInt(a), Val::BigInt(b)) => a == b,
        _ => std::mem::discriminant(&a) == std::mem::discriminant(&b), // Those with one value
    }
}

impl<'a> Decoders<'a> {
    pub fn new(count: usize, given: Given<'a>, own: OwnConstants) -> Self {
        let nobody = Running { codes: Vec::new(), next: Table::default(), checked: 0, answer: false };
        Decoders {
            functions: (0..count).map(|_| Function::default()).collect(),
            order: Ordered::default(),
            stacks: vec![nobody],
            by_codes: HashMap::from([(Vec::new(), 0)]),
            things: Table::default(),
            all_things: Vec::new(),
            used_outside: Set::default(),
            marks: Marks::default(),
            lists: Table::default(),
            asked: Table::default(),
            given,
            own,
            stack: 0,
            ending: None,
            gone: 0,
            refused: 0,
            ran: Vec::new(),
            passing: None,
            fault: None,
        }
    }
    // Nothing makes it a decoder again.
    fn refuse(&mut self, code: Code) {
        let f = &mut self.functions[code as usize];
        if f.is_none {
            return;
        }
        self.refused += 1;
        *f = Function { is_none: true, from: std::mem::take(&mut f.from), ..Function::default() };
    }
    fn can_decode(&mut self) -> bool {
        let refused = self.refused + 1; // 0 stands for never
        let stack = &mut self.stacks[self.stack as usize];
        if stack.checked != refused {
            stack.checked = refused;
            stack.answer = stack.codes.iter().any(|code| !self.functions[*code as usize].is_none);
        }
        stack.answer
    }
    fn note(&mut self, s: &mut State, object: N, key: N, is_change: bool) {
        let v = s.v(object);
        let Some(id) = s.id_of(v) else { return };
        let in_scope = s.what(v) == Some(What::Scope);
        if is_change && !in_scope {
            self.marks.add(id, WRITTEN);
        }
        let place = if in_scope {
            let name = s.v(key);
            let Some(key) = s.key(name) else { return };
            Place::new(id, key)
        } else {
            whole(id)
        };
        if !self.can_decode() {
            if !in_scope {
                self.marks.add(id, if is_change { CHANGED } else { USED });
            } else if !is_change && (self.is_changed(place) || !crate::repairs::are_on()) {
                self.used_outside.insert(place);
            }
            return;
        }
        let at = *self.things.entry(place).or_insert_with(|| {
            self.all_things.push((place, Thing::default()));
            self.all_things.len() as u32 - 1
        });
        let thing = &mut self.all_things[at as usize].1;
        if is_change { &mut thing.changed } else { &mut thing.used }.add(self.stack);
    }
    // `const names = decode` before decode() replaces itself saw nothing of what that changes.
    fn is_changed(&self, place: Place) -> bool {
        self.things.get(&place).is_some_and(|at| !self.all_things[*at as usize].1.changed.all.is_empty())
    }
    // The functions that run, with one more
    fn under(&mut self, code: Code) -> Stack {
        let above = &self.stacks[self.stack as usize];
        if let Some(known) = above.next.get(&code) {
            return *known;
        }
        let mut codes = above.codes.clone();
        if !codes.contains(&code) {
            codes.push(code);
        }
        let mut sorted = codes.clone();
        sorted.sort_unstable();
        let stacks = &mut self.stacks;
        let stack = *self.by_codes.entry(sorted).or_insert_with(|| {
            stacks.push(Running { codes, next: Table::default(), checked: 0, answer: false });
            stacks.len() as u32 - 1
        });
        self.stacks[self.stack as usize].next.insert(code, stack);
        stack
    }
    fn no_list(&mut self, id: Holder) {
        self.lists.remove(&id);
        self.marks.add(id, NO_LIST);
    }
    fn hold(&mut self, done: Result<(), Fault>) {
        if let Err(fault) = done {
            self.fault.get_or_insert(fault);
        }
    }
    // What a function gave, if it can still be a decoder.
    fn gave(&mut self, s: &mut State, gone: &Frame, ran: Ran) {
        let f = &mut self.functions[gone.code as usize];
        if f.is_none {
            return;
        }
        let is_return = gone.last.is_some_and(|i| s.code.names[i.name as usize].text == "Return");
        let v = if is_return { s.v(gone.acc) } else { Val::Undefined };
        let ending = s.position;
        let steps = s.steps - ran.began;
        f.steps += steps;
        let range = |gives: Gives| {
            let counted = if gone.is_ghost { 0 } else { self.gone };
            (ran.from, Skipped { to: ending, gone: counted, is_ghost: gone.is_ghost, steps, gives })
        };
        if let Some(id) = s.id_of(v).filter(|_| is_list(s, v) && f.gave.is_empty()) {
            // One that was there before belongs to somebody else.
            if !f.lists.has(id) && id <= gone.newest {
                self.refuse(gone.code);
                return;
            }
            f.lists.add(id);
            f.ranges.push(range(Gives::List(id)));
            return;
        }
        let (Val::Text(text), Some(given), true) = (v, ran.given, f.lists.all.is_empty()) else {
            self.refuse(gone.code);
            return;
        };
        // Some scripts first bring their list of texts into the right order. What was decoded before is no constant.
        let known = f.texts.get(&given).map(|at| f.gave[*at as usize].1);
        if known.is_some_and(|known| !s.texts.is_equal(known, text)) {
            for stack in std::mem::take(&mut f.callers).all {
                f.before.add(stack);
            }
            f.texts.clear();
            f.gave.clear();
            f.times.clear();
            f.ranges.clear();
            f.calls = 1;
        }
        f.callers.add(self.stack);
        if f.gave.len() < MANY && !f.texts.contains_key(&given) {
            f.texts.insert(given, f.gave.len() as u32);
            f.gave.push((gone.given.iter().skip(1).copied().collect(), text));
        }
        if ran.is_fixed {
            f.ranges.push(range(Gives::Text(text)));
        }
    }
}

impl Eyes for Decoders<'_> {
    fn at(&mut self, s: &mut State) {
        self.own.at(s);
        let done = self.given.at(s);
        self.hold(done);
    }
    fn head(&mut self, s: &mut State, _: u32) {
        s.cut();
    }
    fn branch(&mut self, s: &mut State, node: N, _: bool, _: u32) {
        let done = self.given.branch(s, node);
        self.hold(done);
    }
    fn pick(&mut self, s: &mut State, node: N) {
        let done = self.given.branch(s, node);
        self.hold(done);
    }
    fn put(&mut self, s: &mut State, register: u32, _: N) {
        if self.passing.is_none() {
            self.given.put(s, register);
        }
    }
    fn folded(&mut self, s: &mut State, node: N, a: N, b: N) {
        self.given.folded(s, node, a, b);
    }
    fn aged(&mut self, s: &mut State, node: N, was: N) {
        self.given.aged(s, node, was);
    }
    fn surprise(&mut self, s: &mut State, object: N, key: N, v: Val, is_new: bool) {
        self.own.surprise(s, object, key, v, is_new);
    }
    fn lost(&mut self, _: &mut State, _: Option<Word>) {
        self.own.lose();
    }
    fn call(&mut self, s: &mut State, node: N) {
        self.own.call(s, node);
    }
    fn enter(&mut self, s: &mut State) -> Option<u32> {
        self.given.enter(s);
        self.own.enter(s);
        let frame = s.top()?;
        let (code, passed) = (frame.code, frame.passed.clone());
        let given: Vec<Val> = frame.given.iter().skip(1).copied().collect();
        self.order.add(code);
        let f = &mut self.functions[code as usize];
        f.calls += 1;
        f.from.add(self.stack);
        // Without a parameter there is nothing to decode.
        if given.is_empty() || !given.iter().all(|v| is_plain(*v)) {
            self.refuse(code);
        }
        let mut ran = Ran { stack: 0, given: None, is_fixed: false, from: s.position, began: s.steps };
        let f = &mut self.functions[code as usize];
        if !f.is_none {
            let key = written(s, &given);
            ran.is_fixed = passed.iter().skip(1).all(|n| s.is_fixed(*n));
            // What it was asked many times already is not followed again.
            let times = f.times.get(&key).map_or(1, |times| times + 1);
            if times > 1 || f.times.len() < MANY {
                f.times.insert(key.clone(), times);
            }
            if let Some(at) = f.texts.get(&key).filter(|_| times > REPEATED) {
                let text = f.gave[*at as usize].1;
                self.passing = Some((code, ran.is_fixed, text));
                self.given.pass_over(s);
                return Some(text);
            }
            ran.given = Some(key);
        }
        self.stack = self.under(code);
        ran.stack = self.stack;
        self.ran.push(ran);
        None
    }
    fn glanced(&mut self, _: &mut State, _: &Frame, range: Glanced) {
        let Some((code, is_fixed, text)) = self.passing.take() else { return };
        if range.moves_runs {
            self.refuse(code);
        } else if is_fixed {
            let Glanced { from, to, gone, is_ghost, steps, .. } = range;
            let skipped = Skipped { to, gone, is_ghost, steps, gives: Gives::Text(text) };
            self.functions[code as usize].ranges.push((from, skipped));
        }
    }
    // Who lets a generator go on that was there before does more than to give a text, and cannot be left out.
    fn resumed(&mut self, s: &mut State, run: Option<u64>) {
        for f in s.frames.iter().rev().skip(1) {
            if run.is_none_or(|run| run <= f.newest.into()) {
                self.refuse(f.code);
            }
        }
    }
    fn leave(&mut self, s: &mut State, gone: &mut Frame) {
        self.given.leave(s, gone.id, gone.acc);
        let ran = self.ran.pop();
        self.stack = self.ran.last().map_or(0, |ran| ran.stack);
        // V8 counts a ghost later.
        if !gone.is_ghost {
            self.gone = if self.ending == Some(s.position) { self.gone + 1 } else { 1 };
        }
        self.ending = Some(s.position);
        if let Some(ran) = ran {
            self.gave(s, gone, ran);
        }
    }
    fn touch(&mut self, s: &mut State, object: N, key: N) {
        self.note(s, object, key, false);
    }
    fn write(&mut self, s: &mut State, _: Place, node: N, object: N, key: N, _: Option<f64>) {
        self.given.write(s, node, object);
        self.own.write(s, &mut self.given, node, object, key);
        if let Some(id) = s.id_of(s.v(object)).filter(|id| self.lists.contains_key(id)) {
            self.no_list(id);
        }
        self.note(s, object, key, true);
    }
    fn load(&mut self, s: &mut State, node: N, object: N, key: N) {
        self.given.load(s, [node, object, NONE]);
        self.own.load(s, node, object, key);
        let (list, name) = (s.v(object), s.v(key));
        let Some(id) = s.id_of(list).filter(|_| s.what(list) == Some(What::Array)) else { return };
        if self.marks.has(id, NO_LIST) {
            return;
        }
        let known = self.lists.entry(id).or_default();
        if s.is_length(name) {
            return;
        }
        known.readers.add(self.stacks[self.stack as usize].codes.last().copied());
        let v = s.v(node);
        let place = named(name, &mut s.keys, &mut s.texts);
        let before = place.and_then(|place| known.values.get(&place)).copied();
        let has_moved = before.is_some_and(|before| !is_identical(s, before, v));
        match place.filter(|_| !has_moved && s.is_fixed(key)) {
            Some(place) => {
                known.values.insert(place, v);
            }
            None => self.no_list(id),
        }
    }
    fn asked(&mut self, s: &mut State, node: N) {
        let [key, object] = [s.nodes.arg(node, 0), s.nodes.arg(node, 1)];
        if key == NONE || object == NONE || s.nodes.get(object).op != Op::Cell {
            return;
        }
        let holder = s.v(s.nodes.arg(object, 0));
        let Some(id) = s.id_of(s.v(object)).filter(|_| s.what(holder) == Some(What::Scope)) else { return };
        let (name, answer) = (s.v(key), matches!(s.v(node), Val::Bool(true)));
        let Some(name) = named(name, &mut s.keys, &mut s.texts) else { return };
        let answers = self.asked.entry(id).or_default();
        match answers.iter_mut().find(|(other, _)| *other == name) {
            Some(known) => known.1 = answer,
            None => answers.push((name, answer)),
        }
    }
    fn swept(&mut self, s: &mut State) {
        self.given.swept(s);
    }
}

/// A function that turns constants into texts
pub struct Decoder {
    pub code: Code,
    pub is_busy: bool,
    pub texts: Vec<(Vec<Val>, u32)>,
    /// The functions that ran, for each place that called it when it still gave other texts
    pub earlier: Vec<Vec<Code>>,
}
pub struct Found {
    pub numbers: Vec<Code>,
    pub tables: Vec<Decoder>,
    pub calls: Vec<(u64, Skipped)>,
    pub lists: Vec<Holder>,
    pub answers: Vec<(Holder, Key, bool)>,
    pub places: Vec<Place>,
    pub objects: Vec<(Holder, u64)>,
    /// The search came to the end of the trace.
    pub is_whole: bool,
}
impl Decoders<'_> {
    /// `most`: how many steps the walk was told to see. It can go on behind this.
    pub fn found(&mut self, s: &mut State, most: u64) -> Result<Found, Fault> {
        if let Some(fault) = &self.fault {
            return Err(fault.clone());
        }
        let functions = &self.functions;
        let mut able: Vec<bool> =
            functions.iter().map(|f| !f.is_none && !(f.gave.is_empty() && f.lists.all.is_empty())).collect();
        let codes = |stack: &Stack| &self.stacks[*stack as usize].codes;
        // The lists that it gave are there for others, but only it may write into them.
        let is_alone = |code: Code, id: Holder| {
            let by = self.things.get(&whole(id)).map_or(&[][..], |at| &self.all_things[*at as usize].1.changed.all);
            !self.marks.has(id, CHANGED) && by.iter().all(|stack| codes(stack).contains(&code))
        };
        for code in &self.order.all {
            let lists = &functions[*code as usize].lists.all;
            able[*code as usize] &= lists.iter().all(|id| is_alone(*code, *id));
        }
        let is_inside = |able: &[bool], stack: &Stack| codes(stack).iter().any(|code| able[*code as usize]);
        let owners = self.order.all.iter().filter(|code| able[**code as usize]);
        let lists = owners.flat_map(|code| &functions[*code as usize].lists.all);
        let given: HashSet<Place> = lists.map(|id| whole(*id)).collect();
        // What one of them changes may only be used while one of them runs.
        let changed: Vec<(&Thing, bool)> = self
            .all_things
            .iter()
            .filter(|(place, thing)| {
                !given.contains(place) && thing.changed.all.iter().any(|stack| is_inside(&able, stack))
            })
            .map(|(place, thing)| {
                let is_mine = place.holder() < super::place::SCOPE;
                let is_outside =
                    if is_mine { self.marks.has(place.holder(), USED) } else { self.used_outside.contains(place) };
                (thing, is_outside)
            })
            .collect();
        let mut is_moving = true;
        while is_moving {
            is_moving = false;
            for (thing, is_outside) in &changed {
                if !is_outside && thing.used.all.iter().all(|stack| is_inside(&able, stack)) {
                    continue;
                }
                for code in thing.changed.all.iter().flat_map(codes) {
                    is_moving |= std::mem::replace(&mut able[*code as usize], false);
                }
            }
        }
        let mut busy = vec![false; functions.len()];
        for (f, is) in functions.iter().zip(&mut busy).filter(|(f, _)| f.calls >= CALLS) {
            let mut texts = HashSet::new();
            *is = !f.lists.all.is_empty()
                || f.gave.iter().any(|(_, text)| {
                    texts.insert(s.texts.units(*text).to_vec());
                    texts.len() >= DIFFERENT
                });
        }
        let mut numbers = Ordered::default();
        for code in self.order.all.iter().filter(|code| able[**code as usize] && busy[**code as usize]) {
            numbers.add(*code);
        }
        // One that was called less often is taken for the same if it works with something that these change, or with a
        // helper that only decoders call. A script can also have a copy in each of its functions, and most are hardly
        // used.
        let is_shared = |thing: &Thing| thing.changed.all.iter().flat_map(codes).any(|code| numbers.has(*code));
        let shared: Vec<&Stack> =
            changed.iter().filter(|(thing, _)| is_shared(thing)).flat_map(|(thing, _)| &thing.used.all).collect();
        let helpers = self.order.all.iter().filter(|code| !able[**code as usize]).filter_map(|code| {
            let from = &functions[*code as usize].from.all;
            let is_one = from.iter().all(|stack| is_inside(&able, stack))
                && from.iter().flat_map(codes).any(|code| numbers.has(*code));
            is_one.then_some(from)
        });
        let shared: Vec<&Stack> = shared.into_iter().chain(helpers.flatten()).collect();
        let shape = |code: Code| s.code.functions[code as usize].all.iter().map(|i| i.name).collect::<Vec<u32>>();
        let shapes: HashSet<Vec<u32>> = numbers.all.iter().map(|code| shape(*code)).collect();
        for code in shared.into_iter().flat_map(codes) {
            // One around everything else is the program itself, not a part of the disguise.
            let is_part = (functions[*code as usize].steps as f64) < s.steps as f64 * PART;
            if able[*code as usize] && is_part {
                numbers.add(*code);
            }
        }
        for code in self.order.all.iter().filter(|code| able[**code as usize]) {
            if !numbers.has(*code) && shapes.contains(&shape(*code)) {
                numbers.add(*code);
            }
        }
        let numbers = numbers.all;
        let mut calls: Vec<(u64, Skipped)> =
            numbers.iter().flat_map(|code| &functions[*code as usize].ranges).copied().collect();
        calls.sort_by(|(a, x), (b, y)| a.cmp(b).then(y.steps.cmp(&x.steps)));
        // Those that lie in no other one
        let mut until = 0;
        calls.retain(|(from, skipped)| {
            let is_outermost = *from >= until;
            if is_outermost {
                until = skipped.to;
            }
            is_outermost
        });
        let tables = numbers.iter().filter(|code| !functions[**code as usize].gave.is_empty()).map(|code| {
            let f = &functions[*code as usize];
            let earlier = f.before.all.iter().map(|stack| codes(stack).clone()).collect();
            Decoder { code: *code, is_busy: busy[*code as usize], texts: f.gave.clone(), earlier }
        });
        let tables = tables.collect();
        let is_constants =
            |(_, list): &(&Holder, &List)| list.values.len() >= POSITIONS && list.readers.all.len() >= READERS;
        let mut lists: Vec<Holder> = self.lists.iter().filter(is_constants).map(|(id, _)| *id).collect();
        lists.sort_unstable();
        let mut answers = Vec::new();
        for (id, all) in self.asked.iter().filter(|(id, _)| !self.marks.has(**id, WRITTEN)) {
            answers.extend(all.iter().map(|((_, key), answer)| (*id, *key, *answer)));
        }
        let (places, objects) = self.own.found(&self.given);
        let is_whole = s.steps < most;
        Ok(Found { numbers, tables, calls, lists, answers, places, objects, is_whole })
    }
}
