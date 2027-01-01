//! Follows a value of a VM through the instructions of its program: back to what it was made of, and forward to what it
//! was used for. Every link is a formula that gave exactly the value that was seen, or it is told as unknown.
//! src/vm-follow.js.
//!
//! A node is one write of one place by a part of a step. A step has parts when its handler has loops of its own.

use super::browser::BrowserUses;
use super::moments::{apart, digits, At, Called, Moments, Part};
use crate::formula::builtin::is_of_language;
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::lifted::{is_it, Id, Place, Run};
use crate::value::Val;
use crate::walk::vm_states::{How as By, PlaceId};
use crate::walk::words::is_pure_name;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

const MOST: usize = 100_000; // Nodes. A hash over a long text has some for each character

/// How something went into a value
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum How {
    /// It was calculated with.
    Value,
    /// It only picked something, such as the cell that was read.
    Choice,
}
impl How {
    pub fn name(self) -> &'static str {
        if self == How::Value {
            "value"
        } else {
            "choice"
        }
    }
}
#[derive(Clone, Copy)]
enum Input {
    Operand(Val),
    Key(Id),
    Result(usize),
    Global(Id),
    Unknown,
}
/// What one write, one call or one return gave
pub struct Node {
    pub step: usize,
    part: usize,
    pub key: Option<Id>,
    pub v: Val,
    pub f: F,
    pub at: At,
    pub how: How,
    /// The name of the function, if it was called
    pub call: Option<String>,
    pub from: Vec<(Link, How)>,
}
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Link {
    Node(usize),
    End(usize),
}
/// What the VM did not make
pub struct End {
    /// A reading of the browser, a constant, an input that was there from the beginning, outside or unknown
    pub kind: &'static str,
    pub how: How,
    pub step: usize,
    pub name: Option<String>,
    pub key: Option<Id>,
    pub v: Val,
}
impl End {
    fn new(kind: &'static str, step: usize) -> Self {
        End { kind, how: How::Choice, step, name: None, key: None, v: Val::Undefined }
    }
}
pub struct Found {
    /// The first one is the value itself.
    pub nodes: Vec<Node>,
    /// With their places among all that `nodes` name
    pub ends: Vec<(usize, End)>,
    pub is_cut: bool,
}
/// Something that became of a value
pub struct Use {
    pub step: usize,
    part: usize,
    pub kind: &'static str,
    pub how: How,
    pub key: Option<Id>,
    pub name: Option<String>,
    /// Which one it was of a call. -1 is `this`, nothing inside of a list that it got
    pub argument: Option<i32>,
    pub f: F,
    pub v: Val,
    pub is_outside: bool,
    pub at: At,
}

/// The write that a part of a step finds at a place
struct Write {
    step: usize,
    /// Nothing for a step without a formula
    by: Option<Writer>,
}
enum Writer {
    Part(usize),
    Outside,
}

#[derive(PartialEq, Eq, Hash)]
enum Name {
    Write(usize, usize, Id),
    Argument(usize, usize, usize, usize),
    Result(usize, usize, usize),
    Returned(usize),
    Start,
}
/// What a search has found, each thing once
#[derive(Default)]
struct Search {
    nodes: Vec<Node>,
    ends: Vec<End>,
    seen: HashMap<Name, usize>,
    seen_ends: HashMap<(&'static str, usize, String), usize>,
}
impl Search {
    /// The node, and whether it is new
    fn add(&mut self, name: Name, node: impl FnOnce() -> Node) -> (Link, bool) {
        let next = self.nodes.len();
        let at = *self.seen.entry(name).or_insert(next);
        if at == next {
            self.nodes.push(node());
        }
        (Link::Node(at), at == next)
    }
    fn end(&mut self, all: &mut Formulas, end: End) -> Link {
        let what = match (end.key, &end.name, end.v) {
            (Some(key), ..) => format!("key {key}"),
            (_, Some(name), _) => name.clone(),
            (.., Val::Object(_) | Val::Cut(_)) => "[object]".into(),
            (.., v) => {
                let text = all.texts.text_of(v);
                all.written(text)
            }
        };
        let next = self.ends.len();
        let at = *self.seen_ends.entry((end.kind, end.step, what)).or_insert(next);
        if at == next {
            self.ends.push(end);
        }
        Link::End(at)
    }
}

/// Where a value lies that is being followed
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Lies {
    In(Id),
    /// What a call of the part gave
    Result(usize),
}
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
struct Spot {
    lies: Lies,
    /// Nothing for what was there from the beginning
    from: Option<usize>,
    /// What follows is behind this part of that step. -1 is before all of them.
    part: i32,
}
/// What is left to follow. Everything that the value went into comes first; only then what it picked. So a place that
/// both lead to counts as made of the value.
struct Forward {
    uses: Vec<Use>,
    at: HashMap<(usize, usize, &'static str, String, Option<i32>), usize>,
    values: Vec<Spot>,
    choices: Vec<Spot>,
    seen: HashSet<Spot>,
    /// How the place that is being followed was reached
    how: How,
}
impl Forward {
    fn next(&mut self, spot: Spot, how: How) {
        let is_value = self.how == How::Value && how == How::Value;
        if is_value { &mut self.values } else { &mut self.choices }.push(spot);
    }
    fn take(&mut self) -> Option<Spot> {
        for how in [How::Value, How::Choice] {
            self.how = how;
            let list = if how == How::Value { &mut self.values } else { &mut self.choices };
            while let Some(spot) = list.pop() {
                if self.seen.insert(spot) {
                    return Some(spot);
                }
            }
        }
        None
    }
    fn add(&mut self, mut one: Use) {
        let what = match (one.key, &one.name) {
            (Some(key), _) => format!("key {key}"),
            (_, Some(name)) => name.clone(),
            _ => format!("formula {}", one.f),
        };
        if self.how == How::Choice {
            one.how = How::Choice;
        }
        let next = self.uses.len();
        let at = *self.at.entry((one.step, one.part, one.kind, what, one.argument)).or_insert(next);
        if at == next {
            self.uses.push(one);
        } else if self.uses[at].how == How::Choice {
            self.uses[at] = one;
        }
    }
}

/// The parts of a step, and one of their calls
type Parts = Rc<Vec<Part>>;
struct CallAt {
    step: usize,
    part: usize,
}

pub struct Follower {
    moments: Rc<Moments>,
    browser: HashMap<u32, String>,
    /// The cells of each object
    cells: Rc<HashMap<u32, Vec<PlaceId>>>,
    /// The runs that a step started
    started: HashMap<usize, Vec<usize>>,
    /// Of each run
    last_steps: HashMap<usize, usize>,
    parts: HashMap<usize, Option<Parts>>,
    /// Place -> the steps that read it, in order
    readers: Option<HashMap<Id, Vec<usize>>>,
    /// Cell -> the calls that were given the list it is in, also inside another list
    given: Option<HashMap<Id, Vec<[usize; 3]>>>,
}
impl Follower {
    pub fn new(all: &mut Formulas, moments: Rc<Moments>, cells: Rc<HashMap<u32, Vec<PlaceId>>>) -> Self {
        let browser = BrowserUses::of(all, &moments.lifted).names;
        let mut started: HashMap<usize, Vec<usize>> = HashMap::new();
        for (n, run) in moments.lifted.runs.iter().enumerate() {
            if let Some(step) = run.caller.as_ref().and_then(|caller| caller.step) {
                started.entry(moments.numbers[step]).or_default().push(n);
            }
        }
        let states = &moments.held().states;
        let last_steps = (0..states.len()).map(|n| (states.run(n) as usize, n)).collect();
        let (parts, readers, given) = (HashMap::new(), None, None);
        Follower { moments, browser, cells, started, last_steps, parts, readers, given }
    }
    pub fn parts(&mut self, all: &mut Formulas, n: usize) -> Option<Parts> {
        if let Some(parts) = self.parts.get(&n) {
            return parts.clone();
        }
        let parts = self.moments.parts(all, n).map(Rc::new);
        self.parts.insert(n, parts.clone());
        parts
    }
    fn part(&mut self, all: &mut Formulas, step: usize, part: usize) -> Option<(Parts, usize)> {
        let parts = self.parts(all, step)?;
        (part < parts.len()).then_some((parts, part))
    }
    fn is_ref_to_code(&self, all: &Formulas, v: Val) -> bool {
        self.moments.is_code(all, v)
    }

    // ---- What a formula was made of
    // The places and results a formula needs, each once
    fn inputs(&self, all: &mut Formulas, f: F, at: &At) -> Vec<(Input, How)> {
        enum Task {
            Visit(F),
            Give(Input),
        }
        let values = self.moments.evaluate_all(all, f, at);
        let value = |f: F| values.get(&f).copied().flatten();
        // Which register an instruction names is no part of the value: no operands of a key
        let mut open = vec![(Task::Visit(f), How::Value, false)];
        let (mut seen, mut out) = (HashSet::new(), Vec::new());
        while let Some((task, how, is_key)) = open.pop() {
            let f = match task {
                Task::Give(input) => {
                    out.push((input, how));
                    continue;
                }
                Task::Visit(f) => f,
            };
            if !seen.insert((f, how, is_key)) {
                continue;
            }
            let (first, second) = (all.part(f, 0), all.part(f, 1));
            let word = if let Some(Item::Value(Val::Text(name))) = all.item(f, 0) { Some(name) } else { None };
            match all.kind(f) {
                Kind::OP | Kind::NEXT | Kind::AT | Kind::PC | Kind::TO | Kind::OPCODE | Kind::HERE => {
                    if !is_key {
                        out.push((Input::Operand(value(f).unwrap_or(Val::Other)), how));
                    }
                }
                Kind::VAR => {
                    let Some(name) = word else { continue };
                    let place = place_of_variable(all, name);
                    out.push((Input::Key(self.moments.key_of(all, place, at.run)), how));
                }
                Kind::RESULT => {
                    if let Some(Item::Value(Val::Number(n))) = all.item(f, 0) {
                        out.push((Input::Result(n as usize), how));
                    }
                }
                Kind::GLOBAL => out.extend(word.map(|name| (Input::Global(name), how))),
                Kind::GIVEN => out.push((Input::Unknown, how)),
                Kind::FRESH if word.is_some_and(|what| all.is_word(what, "unknown")) => {
                    out.push((Input::Unknown, how));
                }
                // Which list it is says nothing about a value.
                Kind::NUM | Kind::OBJECT | Kind::FRESH | Kind::GUEST | Kind::THREW => {}
                Kind::CELL | Kind::CHAR => {
                    let (Some(list), Some(index)) = (first, second) else { continue };
                    let after =
                        match (value(list), value(index)) {
                            (Some(holder @ (Val::Object(_) | Val::Cut(_))), Some(key)) => {
                                let place = Place::of(all, holder, key);
                                Task::Give(place.map_or(Input::Unknown, |place| {
                                    Input::Key(self.moments.key_of(all, place, at.run))
                                }))
                            }
                            (Some(Val::Text(_)), _) => Task::Visit(list),
                            _ => Task::Give(Input::Unknown),
                        };
                    open.push((after, how, is_key));
                    open.push((Task::Visit(index), How::Choice, true));
                }
                Kind::INVOKE | Kind::NEW => {
                    // Which function was called picks how the value was made.
                    let others: Vec<F> = all.parts(f).skip(1).collect();
                    open.extend(others.into_iter().rev().map(|part| (Task::Visit(part), how, is_key)));
                    open.extend(first.map(|function| (Task::Visit(function), How::Choice, is_key)));
                }
                _ => {
                    let parts: Vec<F> = all.parts(f).collect();
                    open.extend(parts.into_iter().rev().map(|part| (Task::Visit(part), how, is_key)));
                }
            }
        }
        out
    }
    // Nothing for what was there before
    fn before(&mut self, all: &mut Formulas, key: Id, step: usize, part: usize) -> Option<Write> {
        let last = |parts: &Parts, end: usize| {
            parts[..end.min(parts.len())].iter().rposition(|part| part.effects.iter().any(|e| e.key == key))
        };
        if let Some(own) = self.parts(all, step).and_then(|parts| last(&parts, part)) {
            return Some(Write { step, by: Some(Writer::Part(own)) });
        }
        let by = self.moments.held().states.writer(self.moments.id(key)?, step)?;
        if by.how != By::Own {
            return Some(Write { step: by.step, by: Some(Writer::Outside) });
        }
        let parts = self.parts(all, by.step);
        let by_part = parts.map(|parts| last(&parts, parts.len()).map_or(Writer::Outside, Writer::Part));
        Some(Write { step: by.step, by: by_part })
    }
    // Functions, and objects of the language or the browser such as Math and navigator themselves: they say how a value
    // was made and not what of.
    fn is_machinery(&self, all: &mut Formulas, end: &End) -> bool {
        let Val::Object(id) = end.v else { return false };
        if end.kind == "unknown" {
            return false;
        }
        let name = self.moments.lifted.globals.get(&id).map(|name| all.written(*name));
        self.is_ref_to_code(all, end.v)
            || self.browser.contains_key(&id)
            || name.is_some_and(|name| is_of_language(&name))
    }

    // ---- Back
    /// What the value was made of that a place held when a step began. What only picked something, such as the steps
    /// that moved the top of a stack, and all that went into them, is a choice.
    pub fn back(&mut self, all: &mut Formulas, key: Id, step: usize) -> Found {
        let mut search = Search::default();
        let write = self.before(all, key, step, 0);
        let v = self.held(key, step);
        self.back_to(all, &mut search, write, key, step, v);
        self.searched(all, search)
    }
    /// The same for a formula of one step, such as what a call was given
    pub fn back_from(&mut self, all: &mut Formulas, f: F, step: usize, part: usize) -> Option<Found> {
        let mut search = Search::default();
        let (parts, part) = self.part(all, step, part)?;
        let at = parts[part].at.clone();
        let v = self.moments.evaluate(all, f, &at).unwrap_or(Val::Other);
        search.add(Name::Start, || node(step, part, v, f, at));
        Some(self.searched(all, search))
    }
    fn searched(&mut self, all: &mut Formulas, mut search: Search) -> Found {
        let mut n = 0;
        while n < search.nodes.len() && n < MOST {
            let (f, at) = (search.nodes[n].f, search.nodes[n].at.clone());
            for (input, how) in self.inputs(all, f, &at) {
                let link = self.link(all, &mut search, n, input);
                if !self.leads_to_machinery(all, &search, link) {
                    search.nodes[n].from.push((link, how));
                }
            }
            n += 1;
        }
        // What can be reached without passing a place that only picked something went into the value itself.
        let mut is_direct = vec![false; search.nodes.len()];
        let mut open: Vec<usize> = (0..search.nodes.len().min(1)).collect();
        while let Some(n) = open.pop() {
            if std::mem::replace(&mut is_direct[n], true) {
                continue;
            }
            for (link, how) in &search.nodes[n].from {
                match (link, how) {
                    (_, How::Choice) => {}
                    (Link::End(end), _) => search.ends[*end].how = How::Value,
                    (Link::Node(node), _) => open.push(*node),
                }
            }
        }
        for (node, is_direct) in search.nodes.iter_mut().zip(is_direct) {
            node.how = if is_direct { How::Value } else { How::Choice };
        }
        let is_cut = search.nodes.len() > MOST;
        search.nodes.truncate(MOST);
        let ends = search.ends.into_iter().enumerate();
        let ends = ends.filter(|(_, end)| !self.is_machinery(all, end)).collect();
        Found { nodes: search.nodes, ends, is_cut }
    }
    fn leads_to_machinery(&self, all: &mut Formulas, search: &Search, link: Link) -> bool {
        matches!(link, Link::End(end) if self.is_machinery(all, &search.ends[end]))
    }
    fn link(&mut self, all: &mut Formulas, search: &mut Search, n: usize, input: Input) -> Link {
        let (step, part) = (search.nodes[n].step, search.nodes[n].part);
        match input {
            Input::Operand(v) => search.end(all, End { v, ..End::new("constant", step) }),
            Input::Global(name) => {
                let name = Some(all.written(name));
                search.end(all, End { name, ..End::new("reading", step) })
            }
            Input::Unknown => search.end(all, End::new("unknown", step)),
            Input::Result(call) => self.called_by(all, search, step, part, call),
            Input::Key(key) => {
                let write = self.before(all, key, step, part);
                let v = self.held(key, step);
                self.back_to(all, search, write, key, step, v)
            }
        }
    }
    fn held(&self, key: Id, step: usize) -> Val {
        let known = self.moments.id(key).and_then(|id| self.moments.held().states.value(id, step));
        known.unwrap_or(Val::Undefined)
    }
    fn back_to(
        &mut self,
        all: &mut Formulas,
        search: &mut Search,
        write: Option<Write>,
        key: Id,
        step: usize,
        v: Val,
    ) -> Link {
        let Some(Write { step: at, by }) = write else { return self.at_first(all, search, key, step, v) };
        let end = |kind| End { key: Some(key), v, ..End::new(kind, at) };
        let part = match by {
            None => return search.end(all, end("unknown")),
            Some(Writer::Outside) => return search.end(all, end("outside")),
            Some(Writer::Part(part)) => part,
        };
        let parts = self.parts(all, at).expect("a part of it wrote");
        let e = parts[part].effects.iter().rfind(|e| e.key == key).expect("this part wrote it");
        let made = || Node { key: Some(key), ..node(at, part, e.v, e.f, parts[part].at.clone()) };
        search.add(Name::Write(at, part, key), made).0
    }
    // What was there before the VM wrote anything: a field of the browser, a constant, or what a run was given
    fn at_first(&mut self, all: &mut Formulas, search: &mut Search, key: Id, step: usize, v: Val) -> Link {
        let text = all.written(key);
        let holder = apart(&text);
        if let Some((path, field)) = holder.and_then(|(id, field)| Some((self.browser.get(&id)?, field))) {
            let name = Some(format!("{path}.{field}"));
            return search.end(all, End { name, v, ..End::new("reading", step) });
        }
        let moments = self.moments.clone();
        let index = moments.held().states.run(step) as usize;
        let run = &moments.lifted.runs[index];
        // A run inside another one: go on in the instruction that called it.
        let given = run.caller.as_ref().and_then(|_| argument_of(run, &text, v));
        let called = given.and_then(|given| Some((given, self.call_of(all, run)?)));
        let called = called.and_then(|(given, (at, n))| {
            let parts = self.parts(all, at.step)?;
            let f = *arguments_of(all, parts[at.part].calls[n].f).get(given)?;
            Some((given, at, parts, f))
        });
        let Some((given, at, parts, f)) = called else {
            let is_program = given.is_none() && holder.is_some_and(|(id, _)| Some(id) == run.program);
            let kind = if is_program { "constant" } else { "input" };
            return search.end(all, End { key: Some(key), v, ..End::new(kind, step) });
        };
        let name = Name::Argument(at.step, at.part, given, index);
        search.add(name, || node(at.step, at.part, v, f, parts[at.part].at.clone())).0
    }
    // The call that started a run
    fn call_of(&mut self, all: &mut Formulas, run: &Run) -> Option<(CallAt, usize)> {
        let caller = run.caller.as_ref()?;
        let step = self.moments.numbers[caller.step?];
        let parts = self.parts(all, step)?;
        (caller.call < parts.get(caller.stretch)?.calls.len())
            .then_some((CallAt { step, part: caller.stretch }, caller.call))
    }
    // What a call gave: made of its arguments if it is a function of the language, else a reading or another run
    fn called_by(&mut self, all: &mut Formulas, search: &mut Search, step: usize, part: usize, n: usize) -> Link {
        let parts = self.parts(all, step).expect("a part of it is a node");
        let call = parts[part].calls.get(n).copied();
        let moments = self.moments.clone();
        let gave = |run: &Run| if run.got.is_nothing() { run.gave } else { run.got };
        let is_inner = |run: &&usize| {
            let v = gave(&moments.lifted.runs[**run]);
            is_it(all.settled(v), all.settled(call.map_or(Val::Undefined, |call| call.v)))
        };
        let inner = self.started.get(&step).and_then(|runs| runs.iter().find(is_inner)).copied();
        if let Some(last) = inner.and_then(|run| self.last_of(all, run)) {
            return search.add(Name::Returned(last.step), || last).0;
        }
        let Some(call) = call else { return search.end(all, End::new("unknown", step)) };
        let name = self.name_of(all, &call, step);
        let at = parts[part].at.clone();
        let made = || Node { call: Some(name.clone()), ..node(step, part, call.v, call.f, at.clone()) };
        let (link, is_new) = search.add(Name::Result(step, part, n), made);
        let (Link::Node(own), true) = (link, is_new) else { return link };
        // What stands in the lists and objects it was given is part of what it made of them.
        for key in self.contents_of(all, &call, &at) {
            let write = self.before(all, key, step, part);
            let v = self.held(key, step);
            let inside = self.back_to(all, search, write, key, step, v);
            if !self.leads_to_machinery(all, search, inside) {
                search.nodes[own].from.push((inside, How::Value));
            }
        }
        let is_browser = matches!(call.callee, Some(Val::Object(id)) if self.browser.contains_key(&id));
        if all.is(call.f, Kind::INVOKE) && call.callee.is_none() {
            let unknown = search.end(all, End::new("unknown", step));
            search.nodes[own].from.push((unknown, How::Value));
        } else if is_browser || !self.is_language(all, &call) {
            let reading = End { name: Some(format!("{name}()")), v: call.v, ..End::new("reading", step) };
            let reading = search.end(all, reading);
            search.nodes[own].from.push((reading, How::Value));
        }
        link
    }
    // The cells of everything a call was given, also of lists in lists
    fn contents_of(&self, all: &mut Formulas, call: &Called, at: &At) -> Vec<Id> {
        if !self.is_native(all, call) {
            return Vec::new();
        }
        let states = &self.moments.held().states;
        let given: Vec<F> = self_of(all, call.f).into_iter().chain(arguments_of(all, call.f)).collect();
        let mut open: Vec<Option<Val>> = Vec::new();
        for f in given {
            open.push(self.moments.evaluate(all, f, at));
        }
        let (mut out, mut seen) = (Vec::new(), HashSet::new());
        while let Some(v) = open.pop() {
            if out.len() >= MOST {
                break;
            }
            let Some(Val::Object(id)) = v else { continue };
            let is_known = self.browser.contains_key(&id) || self.is_ref_to_code(all, Val::Object(id));
            if is_known || !seen.insert(id) {
                continue;
            }
            for cell in self.cells.get(&id).into_iter().flatten() {
                let key = states.places()[*cell as usize].name.key;
                let Some(v) = states.value(*cell, at.step) else { continue };
                if !all.written(key).ends_with(".length") {
                    out.push(key);
                    open.push(Some(v));
                }
            }
        }
        out
    }
    // The return of a run, as a node
    fn last_of(&mut self, all: &mut Formulas, run: usize) -> Option<Node> {
        let step = *self.last_steps.get(&run)?;
        let parts = self.parts(all, step)?;
        let last = parts.last()?;
        Some(node(step, parts.len() - 1, self.moments.lifted.runs[run].gave, last.returns()?, last.at.clone()))
    }
    fn kind_of(&self, all: &mut Formulas, v: Option<Val>) -> Option<(String, String)> {
        let Some(Val::Object(id)) = v else { return None };
        let kind = self.moments.held().kinds.get(&id).or_else(|| self.moments.lifted.kinds.get(&id))?;
        Some((all.written(kind.what), all.written(kind.about)))
    }
    fn is_native(&self, all: &mut Formulas, call: &Called) -> bool {
        self.kind_of(all, call.callee).is_some_and(|(what, _)| what == "native")
    }
    // navigator.sendBeacon, or what is known of the function that was called
    fn name_of(&self, all: &mut Formulas, call: &Called, step: usize) -> String {
        if let Some(path) = call.callee.and_then(|v| if let Val::Object(id) = v { self.browser.get(&id) } else { None })
        {
            return path.clone();
        }
        if all.is(call.f, Kind::CALL) {
            if let Some(name) = all.name(call.f, 0) {
                return name;
            }
        }
        let about = self.kind_of(all, call.callee).map(|(_, about)| about);
        if all.is(call.f, Kind::NEW) {
            let class = all.part(call.f, 0).filter(|class| all.is(*class, Kind::GLOBAL));
            let class = class.and_then(|class| all.name(class, 0));
            return format!("new {}", class.or(about).unwrap_or_else(|| "?".into()));
        }
        about.filter(|about| !about.is_empty()).unwrap_or_else(|| format!("a function at step {step}"))
    }
    fn is_language(&self, all: &mut Formulas, call: &Called) -> bool {
        if all.is(call.f, Kind::NEW) {
            let class = all.part(call.f, 0).filter(|class| all.is(*class, Kind::GLOBAL));
            let class = class.and_then(|class| all.name(class, 0)).unwrap_or_default();
            return class.ends_with("Array") || matches!(&*class, "Map" | "Set" | "Object" | "String" | "Number");
        }
        let Some((what, about)) = self.kind_of(all, call.callee) else { return false };
        let is_changing =
            matches!(&*about, "push" | "pop" | "shift" | "unshift" | "splice" | "join" | "apply" | "call");
        what == "native" && (is_changing || is_pure_name(&about))
    }

    // ---- Forward
    fn readers(&mut self, all: &mut Formulas, key: Id) -> Vec<usize> {
        if self.readers.is_none() {
            let mut readers: HashMap<Id, Vec<usize>> = HashMap::new();
            let steps = self.moments.numbers.iter().zip(&self.moments.lifted.steps);
            let mut steps: Vec<_> = steps.collect();
            steps.sort_by_key(|(n, _)| **n);
            for (n, step) in steps {
                for (place, _) in step.stretches.iter().flat_map(|s| &s.reads) {
                    let list = readers.entry(self.moments.key_of(all, *place, step.run)).or_default();
                    if list.last() != Some(n) {
                        list.push(*n);
                    }
                }
            }
            self.readers = Some(readers);
        }
        self.readers.as_ref().and_then(|readers| readers.get(&key)).cloned().unwrap_or_default()
    }
    /// What became of the value that a place held when a step began, in the order of the steps, and whether that can be
    /// less than all. What it made is followed too. What is made of something that it only picked was not calculated
    /// with it either, so that is all a choice.
    pub fn forward(&mut self, all: &mut Formulas, key: Id, step: usize) -> (Vec<Use>, bool) {
        let mut found = Forward {
            uses: Vec::new(),
            at: HashMap::new(),
            values: Vec::new(),
            choices: Vec::new(),
            seen: HashSet::new(),
            how: How::Value,
        };
        let first = self.before(all, key, step, 0);
        let part = match first {
            Some(Write { by: Some(Writer::Part(part)), .. }) => part as i32,
            Some(Write { by: Some(Writer::Outside), .. }) => -1,
            _ => 0,
        };
        found.next(Spot { lies: Lies::In(key), from: first.map(|write| write.step), part }, How::Value);
        let mut count = 0;
        while count < MOST {
            let Some(spot) = found.take() else { break };
            self.uses_of(all, &mut found, spot);
            count += 1;
        }
        let mut uses = found.uses;
        uses.sort_by_key(|one| one.step);
        let has_all = self.moments.lifted.steps.len() >= self.moments.held().states.len();
        (uses, count >= MOST || !has_all)
    }
    // Everything that read one write of a place, until something else was written there
    fn uses_of(&mut self, all: &mut Formulas, found: &mut Forward, Spot { lies, from, part }: Spot) {
        let key = match (lies, from) {
            (Lies::In(key), _) => key,
            (Lies::Result(n), Some(step)) => {
                let part = part as usize;
                return self.uses_in(
                    all,
                    found,
                    step,
                    &|input| matches!(input, Input::Result(own) if *own == n),
                    part..part + 1,
                );
            }
            _ => return,
        };
        let last = self.gone(key, from);
        self.inside_of(all, found, key, from, last);
        let first = from.unwrap_or(0);
        for n in self.readers(all, key).into_iter().filter(|n| (first..=last).contains(n)) {
            let Some(parts) = self.parts(all, n) else { continue };
            let own = parts.iter().position(|part| part.effects.iter().any(|e| e.key == key));
            let start = if Some(n) == from { (part + 1) as usize } else { 0 };
            let end = own.filter(|own| *own >= start).map_or(parts.len(), |own| own + 1);
            self.uses_in(all, found, n, &|input| matches!(input, Input::Key(own) if *own == key), start..end);
        }
    }
    // A value in a list goes wherever the list is given to a function of the browser or the language.
    fn inside_of(&mut self, all: &mut Formulas, found: &mut Forward, key: Id, from: Option<usize>, last: usize) {
        if self.given.is_none() {
            self.given = Some(self.calls_with_objects(all));
        }
        let given = self.given.as_ref().and_then(|given| given.get(&key)).cloned().unwrap_or_default();
        for [step, part, n] in given {
            if step < from.unwrap_or(0) || step > last {
                continue;
            }
            let Some(parts) = self.parts(all, step) else { continue };
            let (call, at) = (parts[part].calls[n], parts[part].at.clone());
            let is_language = self.is_language(all, &call);
            let name = Some(self.name_of(all, &call, step));
            let (f, v) = (call.f, call.v);
            let one = Use { name, is_outside: !is_language, ..used(step, part, "call", How::Value, f, v, at) };
            found.add(one);
            if is_language {
                found.next(Spot { lies: Lies::Result(n), from: Some(step), part: part as i32 }, How::Value);
            }
        }
    }
    fn calls_with_objects(&mut self, all: &mut Formulas) -> HashMap<Id, Vec<[usize; 3]>> {
        let mut out: HashMap<Id, Vec<[usize; 3]>> = HashMap::new();
        for step in self.moments.numbers.clone() {
            let Some(parts) = self.parts(all, step) else { continue };
            for (part, of) in parts.iter().enumerate() {
                for (n, call) in of.calls.iter().enumerate() {
                    for key in self.contents_of(all, call, &of.at) {
                        out.entry(key).or_default().push([step, part, n]);
                    }
                }
            }
        }
        out
    }
    // The step that writes to a place next, or the last one of all
    fn gone(&self, key: Id, from: Option<usize>) -> usize {
        let states = &self.moments.held().states;
        let last = states.len() - 1;
        let begin = from.map_or(0, |from| from + 1);
        if begin > last {
            return last;
        }
        let next = self.moments.id(key).and_then(|id| states.following(id, begin));
        next.map_or(last, |write| write.step)
    }
    fn uses_in(
        &mut self,
        all: &mut Formulas,
        found: &mut Forward,
        step: usize,
        is_it: &dyn Fn(&Input) -> bool,
        those: std::ops::Range<usize>,
    ) {
        let Some(parts) = self.parts(all, step) else { return };
        for p in those.start..those.end.min(parts.len()) {
            let part = &parts[p];
            let at = &part.at;
            let mut known: HashMap<F, Option<How>> = HashMap::new();
            let moments = self.moments.clone();
            let this = &*self;
            let mut how = |all: &mut Formulas, f: F| {
                *known.entry(f).or_insert_with(|| {
                    let inputs = this.inputs(all, f, at);
                    let mut hits = inputs.iter().filter(|(input, _)| is_it(input)).map(|(_, how)| *how).peekable();
                    hits.peek()?;
                    Some(if hits.any(|how| how == How::Value) { How::Value } else { How::Choice })
                })
            };
            for (f, answer) in &part.conditions {
                if let Some(how) = how(all, *f) {
                    found.add(used(step, p, "branch", how, *f, Val::Bool(*answer), at.clone()));
                }
            }
            if let Some((f, how)) = part.next.and_then(|f| Some((f, how(all, f)?))) {
                let to = at.next.map_or(Val::Undefined, Val::Number);
                found.add(used(step, p, "branch", how, f, to, at.clone()));
            }
            let mut inside: Vec<(usize, i32, Val, How)> = Vec::new();
            for (n, call) in part.calls.iter().enumerate() {
                let mut given: Vec<(i32, F)> = (0..).zip(arguments_of(all, call.f)).collect();
                given.extend(self_of(all, call.f).map(|f| (-1, f)));
                let given = given.into_iter().filter_map(|(argument, f)| Some((argument, f, how(all, f)?)));
                let given: Vec<(i32, F, How)> = given.collect();
                if given.is_empty() {
                    continue;
                }
                let is_inner = |run: &&usize| {
                    let caller = moments.lifted.runs[**run].caller.as_ref();
                    caller.is_some_and(|caller| (caller.stretch, caller.call) == (p, n))
                };
                let inner = this.started.get(&step).into_iter().flatten().filter(is_inner).copied();
                let inner: Vec<usize> = inner.collect();
                let is_language = this.is_language(all, call);
                for (argument, f, how) in &given {
                    let v = moments.evaluate(all, *f, at).map_or(Val::Other, |v| all.settled(v));
                    let name = Some(this.name_of(all, call, step));
                    let is_outside = inner.is_empty() && !is_language;
                    let one = used(step, p, "call", *how, *f, v, at.clone());
                    found.add(Use { name, argument: Some(*argument), is_outside, ..one });
                    inside.extend(inner.iter().map(|run| (*run, *argument, v, *how)));
                }
                for (run, argument, v, how) in inside.drain(..) {
                    this.into_run(all, found, run, argument, v, how);
                }
                // What a function of the language gives is made of what it was given.
                if inner.is_empty() && is_language {
                    let is_value = given.iter().any(|(.., how)| *how == How::Value);
                    let spot = Spot { lies: Lies::Result(n), from: Some(step), part: p as i32 };
                    found.next(spot, if is_value { How::Value } else { How::Choice });
                }
            }
            for e in &part.effects {
                let Some(how) = how(all, e.f) else { continue };
                found.add(Use { key: Some(e.key), ..used(step, p, "made", how, e.f, e.v, at.clone()) });
                found.next(Spot { lies: Lies::In(e.key), from: Some(step), part: p as i32 }, how);
            }
            if let Some((f, how)) = part.returns().and_then(|f| Some((f, how(all, f)?))) {
                self.returned(all, found, step, p, how, f, at);
            }
        }
    }
    // An argument inside the run that the call started
    fn into_run(&self, all: &mut Formulas, found: &mut Forward, run: usize, argument: i32, v: Val, how: How) {
        let states = &self.moments.held().states;
        let of = &self.moments.lifted.runs[run];
        let begin = states.step_at(of.time.0).unwrap_or(0);
        for (id, place) in states.places().iter().enumerate() {
            if states.beginning(id as u32).is_none() {
                continue;
            }
            let text = all.written(place.name.key);
            let is_here = match apart(&text) {
                Some((holder, _)) => of.newest.is_some_and(|newest| holder > newest),
                None => text.starts_with(&format!("{run}:")),
            };
            if is_here && argument_of(of, &text, v).is_some_and(|n| n as i32 == argument) {
                let from = begin.checked_sub(1);
                found.next(Spot { lies: Lies::In(place.name.key), from, part: 0 }, how);
            }
        }
    }
    // Out of a run into the instruction that called it
    #[allow(clippy::too_many_arguments)]
    fn returned(&mut self, all: &mut Formulas, found: &mut Forward, step: usize, part: usize, how: How, f: F, at: &At) {
        let moments = self.moments.clone();
        let run = &moments.lifted.runs[at.run];
        found.add(used(step, part, "returned", how, f, run.gave, at.clone()));
        if let Some((CallAt { step, part }, n)) = self.call_of(all, run) {
            found.next(Spot { lies: Lies::Result(n), from: Some(step), part: part as i32 }, how);
        }
    }
    /// What the first call of a step was given at a place, from 0 on, and the part that made it
    pub fn given_to(&mut self, all: &mut Formulas, step: usize, n: usize) -> Option<(F, usize)> {
        let parts = self.parts(all, step)?;
        let part = parts.iter().position(|part| !part.calls.is_empty())?;
        let f = *arguments_of(all, parts[part].calls[0].f).get(n)?;
        Some((f, part))
    }
}
fn node(step: usize, part: usize, v: Val, f: F, at: At) -> Node {
    Node { step, part, key: None, v, f, at, how: How::Choice, call: None, from: Vec::new() }
}
fn used(step: usize, part: usize, kind: &'static str, how: How, f: F, v: Val, at: At) -> Use {
    Use { step, part, kind, how, key: None, name: None, argument: None, f, v, is_outside: false, at }
}
pub fn place_of_variable(all: &mut Formulas, name: Id) -> Place {
    if all.written(name).starts_with("global.") {
        Place::Named(name)
    } else {
        Place::Variable(name)
    }
}
// `call(name, self, ...arguments)`, `invoke(function, self, ...arguments)` and `new(class, ...arguments)`
fn arguments_of(all: &Formulas, f: F) -> Vec<F> {
    let first = if all.is(f, Kind::NEW) { 1 } else { 2 };
    let items = all.items(f).iter().skip(first);
    items.filter_map(|item| if let Item::Formula(part) = item { Some(*part) } else { None }).collect()
}
fn self_of(all: &Formulas, f: F) -> Option<F> {
    if all.is(f, Kind::NEW) {
        None
    } else {
        all.part(f, 1)
    }
}
// Which argument of its call a run finds at a place
fn argument_of(run: &Run, key: &str, v: Val) -> Option<usize> {
    let values = run.values.as_ref()?;
    let own = key.rsplit_once(".a").map(|(_, n)| n).filter(|n| digits(n)).and_then(|n| n.parse().ok());
    let field = apart(key).filter(|(holder, _)| run.newest.is_some_and(|newest| *holder > newest));
    let field = field.filter(|(_, name)| digits(name)).and_then(|(_, name)| name.parse().ok());
    let n: usize = own.or(field)?;
    if is_it(values.get(n + 1).copied().unwrap_or(Val::Undefined), v) {
        return Some(n);
    }
    // The interpreter often takes other things as well, and the arguments somewhere behind them.
    let mut same = values.iter().enumerate().skip(1).filter(|(_, x)| is_it(**x, v)).map(|(k, _)| k - 1);
    let (only, more) = (same.next(), same.next());
    only.filter(|_| own.is_some() && more.is_none())
}
