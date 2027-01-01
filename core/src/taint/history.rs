//! What happened to values and objects while the script ran, in order, for whoever wants the calculations behind a
//! text: `slice.rs`. Before that it was `History` of src/source-slice.js.

use super::at::At;
use super::hand::Piece;
use super::lists::MapKey;
use super::ordered::Ordered;
use super::store::{Of, Store};
use crate::value::{Sign, Val};
use crate::walk::book::Book;
use crate::walk::code::{Code, Operand};
use crate::walk::host::Asker;
use crate::walk::node::{Node, Nodes, Op, N, NONE};
use crate::walk::place::{Holder, Table};
use crate::walk::state::{Frame, State};
use crate::walk::words::What as Class;
use std::rc::Rc;

const FRACTION: f64 = 1.0 / (1 << 20) as f64; // Between two things that happen in one step
const MOST_LOOPS: usize = 50; // Inside each other, at one place in the code

/// Something that changed an object
#[derive(Clone, Copy)]
pub(super) struct Event {
    pub time: f64,
    pub what: Happened,
}
#[derive(Clone, Copy)]
pub(super) enum Happened {
    Wrote {
        key: N,
        node: N,
    },
    /// A function of the language changed it.
    Called(N),
    /// It was given to one that nobody knows.
    Unknown(N),
}
/// Where the same condition is asked again and again
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Asks {
    Code(u32, u32),
    /// The function that a built-in runs for each entry of a list, by the time when that began
    Callback(u64),
    Iterator(Holder),
}
#[derive(Clone, Copy)]
pub(super) enum Limit {
    Value(N),
    /// The length of this list or text
    Length(N),
}
pub(super) struct Ask {
    pub time: f64,
    pub count: f64,
    pub counter: N,
    pub answer: bool,
    pub decision: Option<usize>,
}
/// A condition that ended a loop: with one more each time, about the same limit, until the answer was another one
pub(super) struct Bound {
    pub op: Sign,
    pub limit: Limit,
    pub all: Vec<Ask>,
}
/// A branch that did not hang on a constant alone
pub(super) struct Decision {
    pub node: N,
    pub answer: bool,
    /// The function, by its place in `Code`, and the bytecode
    pub code: u32,
    pub at: u32,
    pub time: f64,
}
/// Something that was handed out and is looked for
pub(super) struct Found {
    /// Of a reading, and not a constant
    pub is_made: bool,
    pub to: Vec<u16>,
    pub of: Of,
    pub time: f64,
    pub pieces: Vec<Piece>,
}
/// Buffers and views that show the same bytes, in the order in which they came
pub(super) struct Shown {
    pub number: u32,
    pub all: Vec<Holder>,
}
/// A buffer or view that something outside was given
pub(super) struct Sent {
    pub to: Vec<u16>,
    pub of: Of,
    pub id: Holder,
    pub time: f64,
}
/// What the functions gave that a built-in ran for the entries of a list
struct Gave {
    all: Vec<N>,
    of: N,
    first: usize,
    place: Asks,
}
/// What went through an iterator
struct Round {
    of: N,
    at: usize,
    place: Asks,
}

/// What was written at each number of a list, or nothing if something else changed it
type Stands = Option<Table<u64, N>>;
fn stand(stands: &mut Stands, s: &State, event: &Event) {
    let Happened::Wrote { key, node } = event.what else {
        *stands = None;
        return;
    };
    if let (Some(all), Some(at)) = (stands, number(s.v(key))) {
        all.insert(bits(at), node);
    }
}

pub(super) struct History {
    asks: Asker,
    now: f64, // The step of V8, with a fraction for what happens in the same one
    /// When a node was first there, and the same for one beside the walk
    time: Book<f64>,
    own_time: Table<Of, f64>,
    pub events: Ordered<Holder, Vec<Event>>,
    /// The node that made an object: a call, a read of a buffer, or the entries of something, see `step`
    pub makers: Table<Holder, N>,
    /// What was read there and nobody wrote, for lists written in the code
    pub seen: Table<Holder, Ordered<MapKey, (Val, N)>>,
    /// Of a list whose entries a built-in handed to a function
    stands: Table<Holder, Stands>,
    pub found: Vec<Found>,
    pub bounds: Vec<Bound>,
    pub decisions: Vec<Decision>,
    /// What will be asked next at a place: the sign, the limit and the count. And the conditions until then
    asked: Table<Asks, Ordered<(Sign, u64, u64), Bound>>,
    callbacks: Table<N, Gave>,
    iterators: Table<Holder, (N, usize)>,
    rounds: Table<Holder, Round>,
    pub memory: Table<Holder, Rc<Shown>>,
    groups: u32,
    /// Typed arrays that a function filled, and how long they are
    pub sizes: Table<Holder, usize>,
    pub bytes: Vec<Sent>,
    /// A function, by the position of its call, in which the last bytecode went through this. And whether it made a
    /// list
    waiting: Table<u64, (N, bool)>,
    spreads: u32, // The names of two bytecodes
    iterates: u32,
}

pub(super) fn is_object(s: &State, v: Val) -> bool {
    s.object(v).is_some_and(|object| !matches!(object.what, Class::Scope | Class::Copied)) && !s.is_code(v)
}
pub(super) fn is_text(v: Val) -> bool {
    matches!(v, Val::Text(_) | Val::Cut(_))
}
/// Whether it is the very same value, and not only one that JavaScript calls the same
fn is_it(a: Val, b: Val) -> bool {
    match (a, b) {
        (Val::Number(a), Val::Number(b)) => a.to_bits() == b.to_bits(),
        (Val::Bool(a), Val::Bool(b)) => a == b,
        (Val::Text(a), Val::Text(b))
        | (Val::BigInt(a), Val::BigInt(b))
        | (Val::Object(a), Val::Object(b))
        | (Val::Cut(a), Val::Cut(b))
        | (Val::Thing(a), Val::Thing(b)) => a == b,
        (Val::Other, Val::Other) | (Val::Undefined, Val::Undefined) | (Val::Null, Val::Null) => true,
        _ => false,
    }
}
/// What was written there, for a value that was read from an object or a variable
pub(super) fn plain(s: &State, mut n: N) -> N {
    loop {
        let node = s.nodes.get(n);
        if node.op != Op::Cell || node.from == NONE {
            return n;
        }
        n = node.from;
    }
}
fn turned(op: Sign) -> Option<Sign> {
    Some(match op {
        Sign::Less => Sign::More,
        Sign::More => Sign::Less,
        Sign::AtMost => Sign::AtLeast,
        Sign::AtLeast => Sign::AtMost,
        _ => return None,
    })
}
fn bits(n: f64) -> u64 {
    if n.is_nan() {
        f64::NAN.to_bits()
    } else {
        (n + 0.0).to_bits() // -0 is the same text as 0
    }
}
fn number(v: Val) -> Option<f64> {
    match v {
        Val::Number(n) => Some(n),
        _ => None,
    }
}

impl History {
    pub fn new(asks: Asker, code: &Code) -> Self {
        let named = |name: &str| code.names.iter().position(|one| one.text == name).map_or(u32::MAX, |n| n as u32);
        History {
            asks,
            now: 0.0,
            time: Book::default(),
            own_time: Table::default(),
            events: Ordered::default(),
            makers: Table::default(),
            seen: Table::default(),
            stands: Table::default(),
            found: Vec::new(),
            bounds: Vec::new(),
            decisions: Vec::new(),
            asked: Table::default(),
            callbacks: Table::default(),
            iterators: Table::default(),
            rounds: Table::default(),
            memory: Table::default(),
            groups: 0,
            sizes: Table::default(),
            bytes: Vec::new(),
            waiting: Table::default(),
            spreads: named("CreateArrayFromIterable"),
            iterates: named("GetIterator"),
        }
    }
    fn tick(&mut self, s: &State) -> f64 {
        let steps = s.steps as f64;
        self.now = if steps > self.now { steps } else { self.now + FRACTION };
        self.now
    }
    pub fn meets(&mut self, s: &State, n: N) {
        if self.time.get(n).is_none() {
            let now = self.tick(s);
            self.time.set(n, now);
        }
    }
    /// The same for one beside the walk that a node of it stands for
    fn meets_own(&mut self, s: &State, of: Of) {
        if !self.own_time.contains_key(&of) {
            let now = self.tick(s);
            self.own_time.insert(of, now);
        }
    }
    pub fn time_of(&self, of: Of) -> Option<f64> {
        of.in_walk().map_or_else(|| self.own_time.get(&of).copied(), |n| self.time.get(n))
    }
    pub fn swept(&mut self, nodes: &Nodes, store: &Store) {
        self.time.swept(nodes);
        self.own_time.retain(|of, _| store.is_marked(*of));
    }
    fn add(&mut self, s: &State, id: Holder, event: Event) {
        if let Some(stands) = self.stands.get_mut(&id) {
            stand(stands, s, &event);
        }
        match self.events.get_mut(id) {
            Some(all) => all.push(event),
            None => self.events.set(id, vec![event]),
        }
    }
    pub fn is_bytes(&self, s: &State, v: Val) -> bool {
        is_object(s, v)
            && (s.what(v) == Some(Class::Typed) || s.id_of(v).is_some_and(|id| self.memory.contains_key(&id)))
    }
    fn share(&mut self, a: Holder, b: Holder) {
        let known = [a, b].map(|id| self.memory.get(&id).cloned());
        let mut all = vec![a];
        for id in [b].iter().chain(known.iter().flatten().flat_map(|shown| &shown.all)) {
            if !all.contains(id) {
                all.push(*id);
            }
        }
        self.groups += 1;
        let shown = Rc::new(Shown { number: self.groups, all });
        for id in &shown.all {
            self.memory.insert(*id, shown.clone());
        }
    }
    /// What stands in a list now, if only the script itself wrote into it
    fn at(&mut self, s: &State, id: Holder, at: f64) -> Option<N> {
        let all = self.events.get(id).map_or(&[][..], |all| all);
        let stands = self.stands.entry(id).or_insert_with(|| {
            let mut stands = Some(Table::default());
            all.iter().for_each(|event| stand(&mut stands, s, event));
            stands
        });
        let written = stands.as_ref()?.get(&bits(at)).copied();
        written.or_else(|| self.seen.get(&id)?.get(MapKey::Number(bits(at))).map(|(_, node)| *node))
    }

    // ---- Conditions
    /// `i < length`. Which of the two depends on an input is only known later, so both ways round are kept.
    pub fn branch(&mut self, s: &State, asked: N, mut answer: bool, at: u32) {
        let time = self.tick(s);
        let code = s.top().map_or(0, |frame| frame.code);
        let decision = (s.nodes.get(asked).op != Op::Const).then(|| {
            self.decisions.push(Decision { node: asked, answer, code, at, time });
            self.decisions.len() - 1
        });
        let mut condition = plain(s, asked);
        while let op @ (Op::Not | Op::Bool) = s.nodes.get(condition).op {
            answer ^= op == Op::Not;
            condition = plain(s, s.nodes.arg(condition, 0));
        }
        let Op::Two(op) = s.nodes.get(condition).op else { return };
        let (Some(other), [left, right]) = (turned(op), [0, 1].map(|n| s.nodes.arg(condition, n))) else { return };
        if number(s.v(left)).is_none() || number(s.v(right)).is_none() {
            return;
        }
        let place = Asks::Code(code, at);
        let (left, right) = (plain(s, left), plain(s, right));
        if s.nodes.get(right).op != Op::Const {
            self.bound(s, place, left, Limit::Value(right), op, answer, decision);
        }
        if s.nodes.get(left).op != Op::Const {
            self.bound(s, place, right, Limit::Value(left), other, answer, decision);
        }
    }
    #[allow(clippy::too_many_arguments)] // Each is one thing that the condition has
    fn bound(&mut self, s: &State, place: Asks, counter: N, limit: Limit, op: Sign, answer: bool, by: Option<usize>) {
        let (Some(count), Some(most)) = (
            number(s.v(counter)),
            match limit {
                Limit::Value(n) => number(s.v(n)),
                Limit::Length(_) => Some(0.0),
            },
        ) else {
            return;
        };
        let time = self.tick(s);
        // In a VM all loops ask at the same place, so several go on there at once.
        let open = self.asked.entry(place).or_default();
        let now = (op, bits(most), bits(count));
        let mut run = open.take(now).unwrap_or(Bound { op, limit, all: Vec::new() });
        let was = run.all.last().map(|ask| ask.answer);
        run.all.push(Ask { time, count, counter, answer, decision: by });
        if was.is_some_and(|was| was != answer) {
            if run.all.len() > 2 {
                self.bounds.push(run);
            }
        } else {
            open.set((op, bits(most), bits(count + 1.0)), run);
        }
        if open.len() > MOST_LOOPS {
            let first = open.iter().next().map(|(key, _)| key);
            if let Some(first) = first {
                open.delete(first);
            }
        }
    }
    fn through(&mut self, s: &mut State, place: Asks, count: usize, list: N, answer: bool) {
        let counter = s.constant(Val::Number(count as f64));
        self.bound(s, place, counter, Limit::Length(list), Sign::Less, answer, None);
    }

    // ---- Functions begin and end
    /// A built-in runs a function with the elements of a list. Nobody saw them being passed, but where they stand is
    /// known. Gives what stands for them.
    fn enter(&mut self, s: &mut State) -> Option<(Vec<N>, Vec<(N, N)>)> {
        let count = s.frames.len();
        let frame = s.frames.last().filter(|frame| frame.passed.is_empty())?;
        let given = [1, 2].map(|n| frame.given.get(n).copied().unwrap_or(Val::Undefined));
        let call = s.frames.get(count.checked_sub(2)?)?.call.clone()?;
        let name = s.words.text(call.name);
        let is_from = name == "from" && call.args.len() > 1;
        if !(is_from || runs(name)) {
            return None;
        }
        let has_sum = name == "reduce";
        let list = if is_from { call.args[0] } else { call.receiver };
        let v = if list == NONE { Val::Undefined } else { s.v(list) };
        if !is_object(s, v) && !(is_from && is_text(v)) {
            return None;
        }
        let first = usize::from(has_sum && call.args.len() < 2);
        let known = self.callbacks.get(&call.callee);
        let place = known.map(|gave| gave.place);
        let (n, last) = known.map_or((first, None), |gave| (gave.all.len() + first, gave.all.last().copied()));
        let place = place.unwrap_or_else(|| Asks::Callback(self.tick(s).to_bits()));
        let gave = self.callbacks.entry(call.callee).or_insert(Gave { all: Vec::new(), of: list, first, place });
        (gave.of, gave.first) = (list, first);
        self.through(s, place, n, list, true);
        let mut made = Vec::new();
        let mut element = |history: &mut Self, s: &mut State, at: usize, v: Val| {
            let key = s.constant(Val::Number(at as f64));
            let id = if is_text(s.v(list)) { None } else { s.id_of(s.v(list)) };
            let from = id.and_then(|id| history.at(s, id, at as f64)).filter(|from| s.is_same(s.v(*from), v));
            let mut node = Node::two(Op::Cell, list, key, v);
            node.from = from.unwrap_or(NONE);
            let node = s.add(node);
            if from.is_none() {
                made.push((node, list));
            }
            history.meets(s, node);
            node
        };
        let mut passed = vec![NONE];
        if has_sum {
            let sum = last.or_else(|| call.args.get(1).copied());
            passed.push(sum.unwrap_or_else(|| element(self, s, 0, given[0])));
        }
        passed.push(element(self, s, n, given[usize::from(has_sum)]));
        passed.push(s.constant(Val::Number(n as f64)));
        Some((passed, made))
    }
    fn leave(&mut self, s: &State, gone: &Frame) {
        self.waiting.remove(&gone.id);
        let Some(call) = s.frames.last().and_then(|caller| caller.call.as_ref()) else { return };
        let is_return = gone.last.is_some_and(|i| s.code.names[i.name as usize].text == "Return");
        if let Some(gave) = self.callbacks.get_mut(&call.callee).filter(|_| is_return) {
            gave.all.push(gone.acc);
        }
    }
    /// Two bytecodes go through what they are given without a call that anybody could see.
    fn step(&mut self, s: &mut State) {
        let Some(frame) = s.frames.last() else { return };
        let (id, acc, last, code) = (frame.id, frame.acc, frame.last, frame.code);
        if let Some((of, is_spread)) = self.waiting.remove(&id) {
            let v = s.v(acc);
            if let Some(made) = s.id_of(v).filter(|_| is_object(s, v)) {
                if is_spread {
                    let maker = s.add(Node::one(Op::Spread, of, v));
                    self.makers.insert(made, maker);
                    self.meets(s, maker);
                } else {
                    self.iterators.insert(made, (of, 0));
                }
            }
        }
        let Some(i) = last else { return };
        if i.name == self.spreads {
            self.waiting.insert(id, (acc, true));
        }
        if i.name == self.iterates {
            let first = s.code.functions[code as usize].operands(&i).first().copied();
            let Some(Operand::Register(slot)) = first else { return };
            let of = s.frames.last().and_then(|frame| frame.register(slot)).map_or(NONE, |register| register.node);
            self.waiting.insert(id, (of, false));
        }
    }

    // ---- What is kept
    /// With a node stays what is known of it, so the sets of the pieces in `found` are safe as well.
    pub fn nodes(&self) -> Vec<Of> {
        let mut all: Vec<N> = self.makers.values().copied().collect();
        for event in self.events.iter().flat_map(|(_, all)| all) {
            match event.what {
                Happened::Wrote { key, node } => all.extend([key, node]),
                Happened::Called(n) | Happened::Unknown(n) => all.push(n),
            }
        }
        all.extend(self.seen.values().flat_map(|own| own.iter().map(|(_, (_, node))| *node)));
        all.extend(self.decisions.iter().map(|one| one.node));
        for bound in self.bounds.iter().chain(self.asked.values().flat_map(|open| open.iter().map(|(_, run)| run))) {
            let (Limit::Value(limit) | Limit::Length(limit)) = bound.limit;
            all.push(limit);
            all.extend(bound.all.iter().map(|ask| ask.counter));
        }
        for (callee, gave) in &self.callbacks {
            all.extend(gave.all.iter().chain([callee, &gave.of]));
        }
        all.extend(self.iterators.values().map(|(of, _)| *of));
        all.extend(self.rounds.values().map(|round| round.of));
        all.extend(self.waiting.values().map(|(of, _)| *of));
        let given = self.bytes.iter().map(|one| one.of).chain(self.found.iter().map(|one| one.of));
        all.into_iter().filter(|n| *n != NONE).map(Of::walk).chain(given).collect()
    }
    /// The entry of a list or text that an iterator gave in this object
    pub fn round_of(&self, id: Holder) -> Option<(N, usize)> {
        self.rounds.get(&id).map(|round| (round.of, round.at)).filter(|(of, _)| *of != NONE)
    }
}

// ---- Functions, by what they are called on, and whether one gives the same for the same
pub(super) fn is_of_values(name: &str) -> bool {
    matches!(
        name,
        "at" | "charAt"
            | "charCodeAt"
            | "codePointAt"
            | "concat"
            | "endsWith"
            | "includes"
            | "indexOf"
            | "lastIndexOf"
            | "padEnd"
            | "padStart"
            | "repeat"
            | "replaceAll"
            | "slice"
            | "split"
            | "startsWith"
            | "substr"
            | "substring"
            | "toFixed"
            | "toLowerCase"
            | "toPrecision"
            | "toString"
            | "toUpperCase"
            | "trim"
            | "trimEnd"
            | "trimStart"
            | "valueOf"
    )
}
/// A method of a DataView, such as `getUint16`: whether it writes
fn of_view(name: &str) -> Option<bool> {
    let (writes, kind) = match (name.strip_prefix("get"), name.strip_prefix("set")) {
        (Some(kind), _) => (false, kind),
        (_, Some(kind)) => (true, kind),
        _ => return None,
    };
    let kind = kind.strip_prefix("Big").unwrap_or(kind);
    let size = ["Int", "Uint", "Float"].into_iter().find_map(|one| kind.strip_prefix(one))?;
    matches!(size, "8" | "16" | "32" | "64").then_some(writes)
}
pub(super) fn is_changing(name: &str) -> bool {
    matches!(name, "copyWithin" | "fill" | "pop" | "push" | "reverse" | "set" | "shift" | "splice" | "unshift")
        || of_view(name) == Some(true)
}
fn is_of_any_list(name: &str) -> bool {
    matches!(
        name,
        "at" | "concat"
            | "includes"
            | "indexOf"
            | "join"
            | "keys"
            | "lastIndexOf"
            | "slice"
            | "subarray"
            | "toReversed"
            | "values"
    )
}
pub(super) fn is_of_list(name: &str) -> bool {
    is_of_any_list(name) || of_view(name) == Some(false)
}
pub(super) fn is_of_math(name: &str) -> bool {
    matches!(
        name,
        "abs"
            | "acos"
            | "acosh"
            | "asin"
            | "asinh"
            | "atan"
            | "atan2"
            | "atanh"
            | "cbrt"
            | "ceil"
            | "clz32"
            | "cos"
            | "cosh"
            | "exp"
            | "expm1"
            | "floor"
            | "fround"
            | "hypot"
            | "imul"
            | "log"
            | "log10"
            | "log1p"
            | "log2"
            | "max"
            | "min"
            | "pow"
            | "round"
            | "sign"
            | "sin"
            | "sinh"
            | "sqrt"
            | "tan"
            | "tanh"
            | "trunc"
    )
}
pub(super) fn is_alone(name: &str) -> bool {
    matches!(
        name,
        "Array"
            | "Boolean"
            | "Number"
            | "String"
            | "atob"
            | "btoa"
            | "decodeURI"
            | "decodeURIComponent"
            | "encodeURI"
            | "encodeURIComponent"
            | "escape"
            | "isFinite"
            | "isNaN"
            | "parseFloat"
            | "parseInt"
            | "unescape"
    )
}
pub(super) fn is_owned(owner: &str, name: &str) -> bool {
    matches!(
        (owner, name),
        ("Array", "from" | "of")
            | ("JSON", "stringify")
            | ("Number", "parseFloat" | "parseInt")
            | ("Object", "keys" | "values")
            | ("String", "fromCharCode" | "fromCodePoint")
    )
}
pub(super) fn is_class(name: &str) -> bool {
    matches!(
        name,
        "Array"
            | "ArrayBuffer"
            | "DataView"
            | "Int8Array"
            | "Uint8Array"
            | "Uint8ClampedArray"
            | "Int16Array"
            | "Uint16Array"
            | "Int32Array"
            | "Uint32Array"
            | "Float32Array"
            | "Float64Array"
    )
}
fn runs(name: &str) -> bool {
    matches!(name, "every" | "filter" | "find" | "findIndex" | "flatMap" | "forEach" | "map" | "reduce" | "some")
}
/// The object of a function such as Math.floor. The steps do not name objects of the language, but these functions
/// exist only there; and what one gives is compared anyway.
pub(super) fn owner_of<'s>(s: &'s State, receiver: Val, name: &str) -> &'s str {
    if s.what(receiver) == Some(Class::Native) {
        s.about(receiver)
    } else if name == "stringify" {
        "JSON"
    } else if is_of_math(name) {
        "Math"
    } else {
        ""
    }
}
pub(super) fn is_encoder(s: &State, name: &str, receiver: Val) -> bool {
    name == "encode" && receiver.is_ref() && s.about(receiver) == "TextEncoder"
}
fn is_known(s: &State, name: &str, receiver: Val) -> bool {
    is_of_any_list(name)
        || is_of_values(name)
        || runs(name)
        || is_alone(name)
        || is_of_math(name)
        || of_view(name).is_some()
        || is_encoder(s, name, receiver)
        || is_owned(owner_of(s, receiver, name), name)
}

/// Whether something handed to this left the script, and was not only written in another way, as by JSON.stringify: the
/// same as isWayOut() of src/equal-requests.js
pub(super) fn is_way_out(to: &[u16]) -> bool {
    let to = String::from_utf16_lossy(to);
    let name = to.trim_end_matches(|c: char| c.is_ascii_alphanumeric() || c == '_');
    let ways = ["fetch", "sendBeacon", "send", "open", "Request", "Blob", "postMessage"];
    ways.iter().any(|way| to.ends_with(way)) || (name.len() < to.len() && name.ends_with("set "))
}

// ---- What the eyes hear
impl At<'_, '_, '_> {
    /// The same node where one of the walk only stands for one beside it, with the same value
    pub fn itself(&self, of: Of) -> Of {
        let real = self.real(of);
        if real == of || is_it(self.v(real), self.v(of)) {
            real
        } else {
            of
        }
    }
    fn is_named(&mut self, key: N, name: &str) -> bool {
        let v = self.s.v(key);
        matches!(v, Val::Text(_)) && self.s.key(v) == Some(self.s.keys.named(name))
    }
    pub fn history_meets(&mut self, n: N) {
        if self.t.history.is_none() {
            return;
        }
        let of = self.itself(Of::walk(n));
        if let Some(history) = &mut self.t.history {
            match of.in_walk() {
                Some(n) => history.meets(self.s, n),
                None => history.meets_own(self.s, of),
            }
        }
    }
    pub fn history_load(&mut self, node: N, object: N, key: N) {
        self.history_meets(node);
        let Some(mut history) = self.t.history.take() else { return };
        let (v, of) = (self.s.v(node), self.s.v(object));
        let id = self.s.id_of(of).filter(|_| self.s.object(of).is_some());
        if let Some((id, buffer)) = id.zip(self.s.id_of(v)).filter(|_| is_object(self.s, v)) {
            if history.is_bytes(self.s, of) && self.is_named(key, "buffer") {
                history.makers.entry(buffer).or_insert(node);
                history.share(id, buffer);
            }
        }
        if let Some(id) = id {
            let round = history.rounds.get(&id).map(|round| (round.place, round.at, round.of));
            if let Some((place, at, of)) = round.filter(|_| self.is_named(key, "done")) {
                let is_over = self.s.texts.truth(v);
                history.through(self.s, place, at, of, !is_over);
            }
            let read = *self.s.nodes.get(node);
            if read.op == Op::Cell && read.from == NONE && is_object(self.s, of) {
                let key = self.s.v(key);
                let name = self.map_key(key);
                let all = history.seen.entry(id).or_default();
                if !all.has(name) {
                    all.set(name, (key, node));
                }
            }
        }
        self.t.history = Some(history);
    }
    pub fn history_write(&mut self, node: N, object: N, key: N) {
        self.history_meets(node);
        let Some(history) = &mut self.t.history else { return };
        if let Some(object) = self.s.object(self.s.v(object)).filter(|object| object.what != Class::Scope) {
            let time = history.tick(self.s);
            history.add(self.s, object.id, Event { time, what: Happened::Wrote { key, node } });
        }
    }
    pub fn history_step(&mut self) {
        if let Some(history) = &mut self.t.history {
            history.step(self.s);
        }
    }
    pub fn history_enter(&mut self) {
        let Some(history) = &mut self.t.history else { return };
        let Some((passed, made)) = history.enter(self.s) else { return };
        for (node, list) in made {
            let by = self.made(vec![Of::walk(list)]);
            self.set_by(Of::walk(node), by);
        }
        if let Some(frame) = self.s.frames.last_mut() {
            frame.passed = passed;
        }
    }
    pub fn history_leave(&mut self, gone: &Frame) {
        if let Some(history) = &mut self.t.history {
            history.leave(self.s, gone);
        }
    }
    pub fn history_branch(&mut self, node: N, answer: bool, at: u32) {
        if let Some(history) = &mut self.t.history {
            history.branch(self.s, node, answer, at);
        }
    }
    /// Bytes are in `bytes`, with the buffer they stood in, and do not come here.
    pub fn history_hand(&mut self, to: &[u16], of: Of, is_constant: bool) {
        let Some(asks) = self.t.history.as_ref().map(|history| history.asks) else { return };
        if is_constant && !is_way_out(to) {
            return;
        }
        let pieces = self.pieces(of);
        let text: Vec<u16> = pieces.iter().flat_map(|piece| piece.text.iter().copied()).collect();
        if asks(to, &text, false, is_constant).is_none() {
            return;
        }
        if let Some(history) = &mut self.t.history {
            let time = history.tick(self.s);
            history.found.push(Found { is_made: !is_constant, to: to.to_vec(), of, time, pieces });
        }
    }
    pub fn history_call(&mut self, node: N) {
        self.history_meets(node);
        let Some(mut history) = self.t.history.take() else { return };
        self.called(&mut history, node);
        self.t.history = Some(history);
    }
    fn called(&mut self, history: &mut History, node: N) {
        let v = self.s.v(node);
        let made = self.s.id_of(v).filter(|_| is_object(self.s, v));
        if let Some(id) = made.filter(|id| !history.makers.contains_key(id) && !history.events.has(*id)) {
            history.makers.insert(id, node);
        }
        let Some(call) = self.s.nodes.call(node).filter(|call| call.callee != NONE) else { return };
        let (callee, args) = (call.callee, call.args.clone());
        let word = self.s.words.text(call.name);
        let is_new = word == "new";
        let target = self.target(node);
        let Some(time) = history.time.get(node).filter(|_| self.is_native(target.code)) else { return };
        let (name, receiver) = (&*target.name, self.v_of(target.receiver));
        if let Some(id) = made {
            let first = args.first().map_or(Val::Undefined, |n| self.s.v(*n));
            let new = is_new.then(|| (self.s.v(callee), first));
            self.made_bytes(history, id, new, name, receiver);
        }
        let on = self.s.id_of(receiver).filter(|_| is_object(self.s, receiver));
        let round = on.filter(|_| name == "next").and_then(|id| Some((id, history.iterators.get_mut(&id)?)));
        if let (Some((id, (of, next))), Some(made)) = (round, made) {
            history.rounds.insert(made, Round { of: *of, at: *next, place: Asks::Iterator(id) });
            *next += 1;
            return;
        }
        if let Some(id) = on.filter(|_| is_changing(name)) {
            history.add(self.s, id, Event { time, what: Happened::Called(node) });
        } else if !is_known(self.s, name, receiver) && !(is_new && is_class(self.s.about(target.code))) {
            let all = if is_new { self.of_walk(&args) } else { target.given.clone() };
            self.sent(history, node, &all, time);
            for v in target.given.iter().map(|of| self.v(*of)).filter(|v| is_object(self.s, *v)) {
                if let Some(id) = self.s.id_of(v) {
                    history.add(self.s, id, Event { time, what: Happened::Unknown(node) });
                }
            }
        }
        let Some(gave) = history.callbacks.remove(&callee) else { return };
        if let Some(id) = made.filter(|_| matches!(name, "map" | "from")) {
            if name == "from" && self.s.what(v) == Some(Class::Typed) {
                history.sizes.insert(id, gave.all.len());
            }
            for (n, node) in gave.all.iter().enumerate() {
                let key = self.s.constant(Val::Number(n as f64));
                history.add(self.s, id, Event { time, what: Happened::Wrote { key, node: *node } });
            }
        }
        history.through(self.s, gave.place, gave.first + gave.all.len(), gave.of, false);
    }
    /// Which buffers and views show the same bytes. A copy, such as slice() makes, shows its own. `new`: the class, if
    /// a constructor was called, and what it was given first.
    fn made_bytes(&mut self, history: &mut History, id: Holder, new: Option<(Val, Val)>, name: &str, on: Val) {
        let about = new.map_or("", |(class, _)| self.s.about(class));
        let is_shown = |v: Val| history.is_bytes(self.s, v);
        let first = new.map(|(_, first)| first).filter(|v| self.s.what(*v) != Some(Class::Typed) && is_shown(*v));
        let other = if about == "ArrayBuffer" {
            Some(id)
        } else if let Some(buffer) = first.filter(|_| is_class(about)) {
            self.s.id_of(buffer)
        } else if !is_shown(on) {
            None
        } else if name == "subarray" {
            self.s.id_of(on)
        } else {
            (name == "slice").then_some(id)
        };
        if let Some(other) = other {
            history.share(id, other);
        }
    }
    /// What a call outside was given, also inside a list or an object such as the options of fetch
    fn sent(&mut self, history: &mut History, node: N, given: &[Of], time: f64) {
        let target = self.target(node);
        let to = self.title(&target);
        let mut left: Vec<(Of, usize)> = given.iter().rev().map(|of| (*of, 2)).collect();
        while let Some((of, deep)) = left.pop() {
            let v = self.v(of);
            let Some(id) = self.s.id_of(v).filter(|_| is_object(self.s, v)) else { continue };
            if history.is_bytes(self.s, v) {
                history.bytes.push(Sent { to: to.clone(), of, id, time });
            } else if deep > 0 {
                let inside = history.events.get(id).map_or(&[][..], |all| all).iter().rev();
                left.extend(inside.filter_map(|event| match event.what {
                    Happened::Wrote { node, .. } => Some((Of::walk(node), deep - 1)),
                    _ => None,
                }));
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::{is_way_out, of_view};

    #[test]
    fn ways_out() {
        let is = |to: &str| is_way_out(&to.encode_utf16().collect::<Vec<_>>());
        for to in ["fetch", "Navigator.sendBeacon", "XMLHttpRequest.send", "new Request", "Image.set src", "reset src"]
        {
            assert!(is(to), "{to}");
        }
        for to in ["JSON.stringify", "fetchLater", "btoa", "set ", "set a.b", "set \u{e9} a", ""] {
            assert!(!is(to), "{to}");
        }
    }
    #[test]
    fn methods_of_a_view() {
        assert_eq!(of_view("getUint8"), Some(false));
        assert_eq!(of_view("setBigInt64"), Some(true));
        for name in ["get", "set", "getUint", "getUint24", "setBig8", "gettUint8"] {
            assert_eq!(of_view(name), None, "{name}");
        }
    }
}
