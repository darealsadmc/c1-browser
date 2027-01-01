//! What a walk knows at a step: the functions that run with their registers, the places of memory, how long lists are.
//! `eyes` (see eyes.rs) look at it while it changes.

use super::by_name::{ByName, Found};
use super::closures::Boxed;
use super::code::{Code, Does, Function, Inner, Instruction, Kept, Literal, Slot};
use super::forms::{Forms, FrameForms};
use super::iterated::Iterated;
use super::node::{Call, Kind, Node, Nodes, Op, N, NONE};
use super::place::{
    Holder, Key, Keys, Place, Set, Table, ASSIGN, BEFORE, COPIES, EVAL, GLOBAL, LENGTH, MODULES, PIECES, SCOPE, SLICE,
    UNNUMBERED,
};
use super::remembered::Remembered;
use super::words::{What, Word, Words};
use crate::fault::Fault;
use crate::regexp::RegExp;
use crate::value::{CutText, Texts, Val};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

pub(super) const MOST_CELLS: usize = 50_000; // Places that are known before the old ones are looked through
const MOST_PASSED: f64 = 50.0; // Entries of a list that apply() passes on
pub(super) const MOST_WHOLE: usize = 5000; // Entries of a list and of what lies in it that are told at once
const MOST_KEYED: usize = 20_000; // Objects whose names are kept
pub(super) const NEVER: i64 = -1;

/// An object, a text that was cut, or a scope
#[derive(Clone, Copy)]
pub struct Object {
    pub id: Holder,
    pub what: What,
    pub what_word: Word,
    pub about: Word,
}
/// What a place or a register holds: a node, or only a value when `node` is NONE
#[derive(Clone, Copy)]
pub struct Held {
    pub node: N,
    pub v: Val,
    pub epoch: i64,
    pub at: u64,
}
#[derive(Clone, Copy)]
pub struct Register {
    pub node: N, // NONE when it was never written
    pub epoch: i64,
    pub since: u32, // In which order they were written first
}
/// What a place holds now, for whoever only asks for the value
#[derive(Clone, Copy)]
pub struct Now {
    pub v: Val,
    pub node: N,
    pub epoch: i64,
    /// A function of the language wrote into this object since: where it is from is not known
    pub is_over: bool,
}
#[derive(Clone)]
pub struct Called {
    pub callee: N,
    pub receiver: N, // NONE behind `new`
    pub args: Vec<N>,
    pub name: Word,
    /// The last argument is a list, and its entries are what is passed.
    pub is_spread: bool,
    pub newest: Holder,
    /// Behind `super()`: the constructors above, from the nearest one on
    pub parents: Rc<[N]>,
    pub boxed: Option<Boxed>,
}
/// What becomes of the value that V8 gives for the last bytecode
#[derive(Clone)]
pub enum Pending {
    Slot {
        object: N,
        key: N,
        context: Holder,
    },
    AsText(N),
    Text(N),
    Undetectable(N),
    Within {
        object: N,
        key: N,
    },
    Lookup {
        name: N,
        slot: Option<Key>,
        is_lost: bool,
    },
    Global(N),
    Read {
        object: N,
        key: N,
    },
    Delete {
        object: N,
        key: N,
        cell: Place,
    },
    Asked {
        op: Op,
        key: N,
        object: N,
    },
    RegExp(Source),
    Literal {
        kind: Literal,
        constants_at: Option<u32>,
    },
    With(N),
    Resume(Slot),
    Made {
        field: Option<Val>,
        does: Does,
        is_class: bool,
    },
    Closure,
    Constant,
    /// `{ ...x }` and what is like it, made of these
    Makes {
        kind: Kind,
        args: Vec<N>,
    },
    Iterates(N),
    /// `[...x]`
    ListOf(N),
    /// `{ a: 1, ...x }`: the object, and all that V8's function got
    CopiesInto(Vec<N>),
    NextName {
        names: N,
        at: N,
        since: Option<u64>,
    },
    Super,
    /// A setter of the script that perhaps was not seen to run
    Sets {
        object: N,
        key: N,
        node: N,
    },
    /// A read or a write that can run a function of the program
    GetsAsStep {
        object: N,
        key: N,
    },
    SetsAsStep {
        object: N,
        key: N,
        node: N,
        is_known: bool,
    },
    New(Rc<Called>),
    Call(Rc<Called>),
    Joins {
        a: N,
        b: N,
        is_first: bool,
    },
}
#[derive(Clone, Copy)]
pub struct Setting {
    pub by: u32, // Offset of the bytecode
    pub object: N,
    pub node: N, // NONE for a read
}
#[derive(Clone, Copy)]
pub struct Caught {
    pub node: N,
    pub epoch: i64,
}
/// Stands for all runs of a function that stopped where nobody followed it
const UNSEEN_RUN: u64 = u64::MAX;

/// A run of a function that stopped, until it goes on
pub(super) struct Suspended {
    pub since: i64, // The step in which it stopped, below zero for one that waited where the walk began
    pub registers: Vec<(Slot, Register)>,
}
pub struct Frame {
    pub code: u32, // Its place in `Code`
    pub registers: Vec<Register>,
    pub count: u32, // Of the registers that were written first
    pub acc: N,
    pub next: i64,
    pub last: Option<Instruction>,
    pub pending: Option<Pending>,
    /// Position of its call in the trace
    pub id: u64,
    pub given: Vec<Val>,
    pub passed: Vec<N>,
    /// The list whose entries were passed one by one, and which of `passed` is the first of them
    pub spread: Option<(N, usize)>,
    /// How many arguments it really got, if the call shows it. In `given` V8 has undefined for each missing parameter.
    pub brought: Option<usize>,
    pub itself: Val, // Undefined if nobody saw which function it is
    pub newest: Holder,
    pub since: i64,
    pub ghosts: i64,
    /// How many scopes of its own are around what runs now, if anybody saw it begin
    pub inner: Option<i64>,
    pub scopes: Vec<(Slot, Option<i64>)>,
    pub withs: Vec<(i64, N)>,
    pub catches: Vec<(i64, Caught)>,
    pub thrown: Option<Caught>,
    pub call: Option<Rc<Called>>,
    pub entry: i64, // Which entry of a list the function that it calls got last
    pub failed: Option<Rc<Called>>,
    pub returned: N,
    pub was: N, // The accumulator before the last bytecode
    pub entered: bool,
    pub is_ghost: bool,
    pub set: Option<Setting>,
    pub(super) forms: FrameForms,
}
impl Default for Frame {
    fn default() -> Self {
        Frame {
            code: 0,
            registers: Vec::new(),
            count: 0,
            acc: NONE,
            next: 0,
            last: None,
            pending: None,
            id: 0,
            given: Vec::new(),
            passed: Vec::new(),
            spread: None,
            brought: None,
            itself: Val::Undefined,
            newest: 0,
            since: 0,
            ghosts: 0,
            inner: Some(0),
            scopes: Vec::new(),
            withs: Vec::new(),
            catches: Vec::new(),
            thrown: None,
            call: None,
            entry: -1,
            failed: None,
            returned: NONE,
            was: NONE,
            entered: false,
            is_ghost: false,
            set: None,
            forms: FrameForms::default(),
        }
    }
}
/// Different values, in the order in which they came
#[derive(Default)]
pub struct Unseen {
    pub all: Vec<Val>,
    known: HashSet<(u8, u64)>,
}
/// The names in an object that are known, in the order in which they came
#[derive(Default)]
pub(super) struct Names {
    pub all: Vec<Key>,
    known: Set<Key>,
}
impl Names {
    fn add(&mut self, key: Key) {
        if self.known.insert(key) {
            self.all.push(key);
        }
    }
}
/// What was thrown last, by `throw` or by an operation that failed
#[derive(Clone, Copy)]
pub(super) struct Thrown {
    pub node: N, // NONE if nobody knows what failed
    pub step: u64,
    pub is_outside: bool, // Whether the function counts as outside
    /// `node` is the operation, and what it gives is the error.
    pub is_step: bool,
}
fn put_in<K: PartialEq, V>(list: &mut Vec<(K, V)>, key: K, v: V) {
    match list.iter_mut().find(|(other, _)| *other == key) {
        Some(held) => held.1 = v,
        None => list.push((key, v)),
    }
}
fn found_in<K: PartialEq, V: Copy>(list: &[(K, V)], key: K) -> Option<V> {
    list.iter().find(|(other, _)| *other == key).map(|(_, v)| *v)
}
impl Frame {
    pub fn register(&self, slot: Slot) -> Option<&Register> {
        self.registers.get(slot as usize).filter(|r| r.node != NONE)
    }
    pub fn scope_in(&self, slot: Slot) -> Option<i64> {
        found_in(&self.scopes, slot).flatten()
    }
    pub fn with_at(&self, level: i64) -> Option<N> {
        found_in(&self.withs, level)
    }
    pub fn caught_at(&self, level: i64) -> Option<Caught> {
        found_in(&self.catches, level)
    }
    pub fn forget_caught(&mut self, level: i64) {
        self.catches.retain(|(other, _)| *other != level);
    }
    /// A new scope begins, and the one before is in a register.
    pub fn push_scope(&mut self, slot: Slot, within: N) {
        put_in(&mut self.scopes, slot, self.inner);
        let thrown = self.thrown.take();
        let Some(inner) = self.inner.as_mut() else { return };
        let level = *inner;
        *inner += 1;
        self.withs.retain(|(other, _)| *other != level + 1);
        if within != NONE {
            self.withs.push((level + 1, within));
        }
        self.forget_caught(level);
        if let Some(thrown) = thrown {
            self.catches.push((level, thrown));
        }
    }
    /// The scope in this register is the current one again.
    pub fn pop_scope(&mut self, slot: Slot) {
        self.inner = found_in(&self.scopes, slot).unwrap_or(self.inner.and(Some(0)));
    }
}

/// The object that `globalThis` is
#[derive(Clone)]
pub struct Page {
    pub id: Holder,
    what: What,
    pub what_text: String,
    pub about: String,
}
impl Page {
    pub fn new(id: Holder, what_text: String, about: String) -> Self {
        Page { id, what: What::of(what_text.as_bytes()), what_text, about }
    }
}
/// What one walk leaves for the next one through the same trace
#[derive(Clone, Default)]
pub struct Shared {
    pub keys: Keys,           // Only between two walks
    pub words: Option<Words>, // The same, for a walk that takes names from the one before it
    pub page: Option<Page>,
    pub page_names: Set<Key>,
    pub found: Found,
    pub refuted: Vec<Vec<u16>>, // Long texts that were not what the program read
}
/// What the search for decoders found, for the walks behind it
#[derive(Default)]
pub struct Settings {
    pub is_precise: bool,
    pub calls: HashMap<u64, Skipped>,
    pub definitions: Vec<u64>,
    pub lists: Set<Holder>,
    pub answers: Table<(Holder, Key), bool>,
    pub own: Option<Rc<Own>>,
}
/// A call that is left out, since what it gives is known
#[derive(Clone, Copy)]
pub struct Skipped {
    pub to: u64,
    pub gone: i64,
    pub is_ghost: bool,
    pub steps: u64,
    pub gives: Gives,
}
#[derive(Clone, Copy)]
pub enum Gives {
    Text(u32),
    List(u32),
}
/// What the script gives names to and never changes, see src/own-constants.js
#[derive(Default)]
pub struct Own {
    pub places: Set<Place>,
    pub objects: Vec<Option<u64>>, // By number: the step from which on it is one
}

/// The source and the flags of a regular expression, the flags as V8 writes `gimyusldv` down
pub(super) type Source = (u32, u16);
#[derive(Clone, Copy)]
pub(super) struct Pattern {
    pub is_lost: bool, // Where it goes on
    pub of: Source,
}
/// What a new list, `[a, ...list]`, took of another one: all of its entries, from the place `at` on
#[derive(Clone, Copy)]
pub struct Copied {
    pub from: Holder,
    pub at: Key,
    pub epoch: i64,
}
/// The letters of a program in a list that exec() gave: what lies in there, by its number or name
pub(super) struct Match {
    pub pieces: Vec<(Val, N)>,
    pub named: Vec<(Val, N)>,
    pub epoch: i64,
}

/// What bind() made a function of
#[derive(Clone)]
pub(super) struct Bound {
    pub target: N,
    /// `this` and what was bound behind it
    pub args: Vec<N>,
    pub epoch: i64,
    /// Whether it holds for any input
    pub is_fixed: bool,
}

pub struct State<'a> {
    pub code: &'a Code,
    pub settings: &'a Settings,
    pub shared: &'a mut Shared,
    pub texts: Texts,
    pub keys: Keys,
    pub words: Words,
    pub nodes: Nodes,
    pub cuts: Vec<CutText>,
    pub(super) objects: Vec<Object>,
    pub(super) by_object: Vec<Val>, // By number, or Undefined
    pub(super) by_text: Vec<Val>,
    pub(super) contexts: Table<Holder, Val>,
    pub frames: Vec<Frame>,
    pub(super) cells: Table<Place, Held>,
    pub(super) rewritten: Table<Holder, u64>,
    pub(super) sweep_at: usize,
    pub(super) lengths: Table<Holder, f64>,
    pub(super) literals: Table<Holder, (N, u32)>,
    pub(super) sized: Table<Holder, i64>,
    /// Lists that were made empty before an instruction ran: none that came in
    pub(super) stacks: Set<Holder>,
    /// The places in a list that were written since anybody asked how long it is, and in which stretch
    pub(super) reached: Table<Holder, (i64, Vec<N>)>,
    pub(super) worked: Set<Holder>,
    /// Lists of what a call brought, with the stretch that began with them
    pub(super) of_call: Table<Holder, i64>,
    pub(super) copied: Table<Holder, Copied>,
    pub(super) maps: Set<Holder>,
    pub(super) iterated: Iterated,
    pub(super) privates: Table<N, Val>,
    pub(super) private_places: Table<Place, Val>,
    pub(super) fields: HashMap<Vec<u16>, Vec<(u32, u32)>>,
    pub(super) bound: Table<Holder, Bound>,
    pub(super) inners: Table<Place, u32>,
    pub(super) named: Table<Holder, Names>,
    pub(super) suspended: Table<u32, Table<u64, Suspended>>,
    pub(super) patterns: Table<Holder, Pattern>, // Regular expressions that go on at their lastIndex
    pub(super) regexps: HashMap<Source, Rc<RegExp>>,
    pub(super) matches: Table<Holder, Match>,
    pub(super) remembered: Option<Remembered>,
    pub(super) thrown: Option<Thrown>,
    pub(super) by_name: Option<ByName>,
    pub(super) epoch: i64,
    pub(super) epochs: i64,
    /// All objects and texts of the trace were told before, for a walk that begins in the middle of it.
    pub(super) is_told: bool,
    pub(super) rounds: bool,
    /// The rule by which nodes of earlier stretches stay known, or 0. What it says is asked of `keeps` of the eyes.
    pub(super) keep: u32,
    /// Places in the code where `++` adds one to what another input makes a text: a function and a bytecode
    pub as_texts: HashSet<(u32, u32)>,
    pub(super) set_aside: Vec<(i64, u32)>, // Stretches that go on later, each with its rule
    /// Variables of the page that a VM wrote while it ran: no constants, although it wrote them once
    pub results: Set<Place>,
    /// Values that stood in a place which held another one, and nobody was seen writing them
    pub unseen: Unseen,
    pub(super) unnumbered: u32, // Lists that have a number of their own here
    pub newest: Holder,
    pub(super) ghosts: i64,
    pub steps: u64,
    pub skipped: u64,
    /// Values of the trace that the same calculation here was compared with
    pub compared: u64,
    /// Jumps that went where the values here say
    pub decided: u64,
    /// Values and jumps that were not the same
    pub odd: u64,
    pub unhandled: HashMap<u32, u64>,
    /// Functions of the page that ran without a step in the trace, as script:start, and how often
    pub unwatched: HashMap<Word, (usize, u64)>, // Which one it is, in the order in which they ran, and how often
    pub position: u64,
    pub defined: Vec<u64>,
    pub is_in_literal: bool,
    /// What is noted now is no part of the instruction.
    pub is_aside: bool,
    pub(super) forms: Forms,
    /// The name `length` as a constant
    pub(super) length: N,
    pub(super) length_text: Val,
    pub(super) page: Val, // Undefined until it is known
    pub(super) slots: Table<Key, Val>,
    pub(super) codes: Vec<Word>, // What the trace calls each function
    pub(super) names: Vec<Word>, // Of the bytecodes
    pub(super) long: LongTexts,
    pub(super) letters: Table<u16, u32>, // Texts of one letter
    pub(super) parameters: Vec<Word>,    // What a parameter is called
}

/// Whole texts for those that a trace holds only the beginning of, see src/long-texts.js
#[derive(Default)]
pub struct LongTexts {
    by_length: HashMap<usize, Vec<u32>>,
    in_source: Vec<u32>, // Until one is looked for that is not among the constants
}
impl LongTexts {
    pub fn new(constants: &[u32], in_source: Vec<u32>, shared: &Shared, texts: &mut Texts) -> Self {
        let mut long = LongTexts { by_length: HashMap::new(), in_source: Vec::new() };
        long.add(constants, shared, texts);
        long.in_source = in_source;
        long
    }
    fn add(&mut self, all: &[u32], shared: &Shared, texts: &mut Texts) {
        for n in all {
            if shared.refuted.iter().any(|text| text == texts.units(*n)) {
                continue;
            }
            let same = self.by_length.entry(texts.length(*n)).or_default();
            if !same.iter().any(|other| texts.is_equal(*other, *n)) {
                same.push(*n);
            }
        }
    }
    pub fn whole(&mut self, beginning: u32, length: u64, shared: &Shared, texts: &mut Texts) -> Option<u32> {
        let length = usize::try_from(length).ok()?;
        let mut fitting = self.fitting(beginning, length, texts);
        if fitting.is_empty() && !self.in_source.is_empty() {
            let more = std::mem::take(&mut self.in_source);
            self.add(&more, shared, texts);
            fitting = self.fitting(beginning, length, texts);
        }
        if let [only] = fitting[..] {
            Some(only)
        } else {
            None
        }
    }
    fn fitting(&self, beginning: u32, length: usize, texts: &mut Texts) -> Vec<u32> {
        let all = self.by_length.get(&length).into_iter().flatten();
        all.copied().filter(|n| texts.starts_with(*n, beginning)).collect()
    }
    pub fn refute(&mut self, n: u32, shared: &mut Shared, texts: &mut Texts) {
        if let Some(same) = self.by_length.get_mut(&texts.length(n)) {
            same.retain(|other| !texts.is_equal(*other, n));
        }
        let text = texts.units(n).to_vec();
        if !shared.refuted.contains(&text) {
            shared.refuted.push(text);
        }
    }
}

impl<'a> State<'a> {
    pub fn new(
        code: &'a Code,
        settings: &'a Settings,
        shared: &'a mut Shared,
        mut texts: Texts,
        long: LongTexts,
    ) -> Self {
        let mut nodes = Nodes::default();
        let length_text = Val::Text(texts.add_str("length"));
        let length = nodes.add(Node::new(Op::Const, length_text));
        let mut words = shared.words.take().unwrap_or_default();
        let (what_word, about) = (words.of("scope"), words.of("global"));
        let global = Object { id: GLOBAL, what: What::Scope, what_word, about };
        let keys = std::mem::take(&mut shared.keys);
        let mut state = State {
            code,
            settings,
            shared,
            texts,
            keys,
            words,
            nodes,
            cuts: Vec::new(),
            objects: vec![global],
            by_object: Vec::new(),
            by_text: Vec::new(),
            contexts: Table::default(),
            frames: Vec::new(),
            cells: Table::default(),
            rewritten: Table::default(),
            sweep_at: MOST_CELLS,
            lengths: Table::default(),
            literals: Table::default(),
            sized: Table::default(),
            stacks: Set::default(),
            reached: Table::default(),
            worked: Set::default(),
            of_call: Table::default(),
            copied: Table::default(),
            maps: Set::default(),
            iterated: Iterated::default(),
            privates: Table::default(),
            private_places: Table::default(),
            fields: HashMap::new(),
            bound: Table::default(),
            inners: Table::default(),
            named: Table::default(),
            suspended: Table::default(),
            patterns: Table::default(),
            regexps: HashMap::new(),
            matches: Table::default(),
            remembered: None,
            thrown: None,
            by_name: code.by_name.then(ByName::default),
            epoch: 0,
            epochs: 0,
            is_told: false,
            rounds: false,
            keep: 0,
            as_texts: HashSet::new(),
            set_aside: Vec::new(),
            results: Set::default(),
            unseen: Unseen::default(),
            unnumbered: 0,
            newest: 0,
            ghosts: 0,
            steps: 0,
            skipped: 0,
            compared: 0,
            decided: 0,
            odd: 0,
            unhandled: HashMap::new(),
            unwatched: HashMap::new(),
            position: 0,
            defined: Vec::new(),
            is_in_literal: false,
            is_aside: false,
            forms: Forms::default(),
            length,
            length_text,
            page: Val::Undefined,
            slots: Table::default(),
            codes: Vec::new(),
            names: Vec::new(),
            long,
            letters: Table::default(),
            parameters: Vec::new(),
        };
        state.contexts.insert(GLOBAL, Val::Object(0));
        state.codes = code.functions.iter().map(|f| state.words.of(&f.about)).collect();
        state.names = code.names.iter().map(|name| state.words.of(&name.text)).collect();
        if let Some(Page { id, what, what_text, about }) = &state.shared.page {
            let (what_word, about) = (state.words.of(what_text), state.words.of(about));
            state.objects.push(Object { id: *id, what: *what, what_word, about });
            state.page = Val::Object(1);
        }
        state
    }

    // ---- Who runs
    pub fn top(&self) -> Option<&Frame> {
        self.frames.last()
    }
    pub(super) fn frame(&mut self) -> Result<&mut Frame, Fault> {
        self.frames.last_mut().ok_or(Fault::Outside)
    }
    pub fn function(&self, frame: &Frame) -> &'a Function {
        &self.code.functions[frame.code as usize]
    }

    // ---- What is forgotten
    pub fn cut(&mut self) {
        self.cut_keeping(0, |_, _, _| false);
    }
    /// `keeps(state, rule, node)`: what the eyes say of nodes that are looked through now
    pub fn cut_keeping(&mut self, rule: u32, keeps: impl FnMut(&mut Self, u32, N) -> bool) {
        self.epochs += 1;
        (self.epoch, self.keep) = (self.epochs, rule);
        self.sweep_when_full(keeps);
    }
    /// For what runs in the middle of a stretch and is cut on its own: what was calculated before goes on after it,
    /// with go_on().
    pub fn set_aside(&mut self) {
        self.set_aside.push((self.epoch, self.keep));
    }
    pub fn go_on(&mut self) {
        if let Some(before) = self.set_aside.pop() {
            (self.epoch, self.keep) = before;
        }
    }
    /// For a new round of a loop in the function that runs now: only this one and those it calls forget.
    pub fn cut_round(&mut self) {
        self.cut_round_keeping(|_, _, _| false);
    }
    pub fn cut_round_keeping(&mut self, keeps: impl FnMut(&mut Self, u32, N) -> bool) {
        self.rounds = true;
        self.epochs += 1;
        self.epoch = self.epochs;
        if let Some(top) = self.frames.last_mut() {
            top.since = self.epochs;
        }
        self.sweep_when_full(keeps);
    }
    pub(super) fn is_old(&self, epoch: i64) -> bool {
        if self.rounds {
            return self.frames.last().is_some_and(|top| epoch < top.since);
        }
        epoch != self.epoch
    }
    fn sweep_when_full(&mut self, keeps: impl FnMut(&mut Self, u32, N) -> bool) {
        if self.cells.len() > self.sweep_at {
            self.sweep(keeps);
        }
    }
    fn sweep(&mut self, mut keeps: impl FnMut(&mut Self, u32, N) -> bool) {
        let since = self.frames.first().map_or(0, |f| f.since);
        // In rounds the rule of now says nothing.
        let own = [self.keep].into_iter().filter(|_| !self.rounds);
        let rules: Vec<u32> = own.chain(self.set_aside.iter().map(|(_, rule)| *rule)).filter(|n| *n != 0).collect();
        let State { rounds, epoch, set_aside, .. } = self;
        let (is_rounds, now) = (*rounds, *epoch);
        let aside: Vec<i64> = set_aside.iter().map(|(epoch, _)| *epoch).collect();
        let is_needed = |epoch: i64| (if is_rounds { epoch >= since } else { epoch == now }) || aside.contains(&epoch);
        let mut kept: Set<N> = Set::default();
        if !rules.is_empty() {
            let old = self.cells.values().filter(|held| held.node != NONE && !is_needed(held.epoch));
            for node in old.map(|held| held.node).collect::<Vec<N>>() {
                if rules.iter().any(|rule| keeps(self, *rule, node)) {
                    kept.insert(node);
                }
            }
        }
        let State { cells, lengths, named, keys, nodes, .. } = self;
        cells.retain(|cell, held| {
            if held.node == NONE || is_needed(held.epoch) || kept.contains(&held.node) {
                return true;
            }
            let holder = cell.holder();
            let is_kept = lengths.contains_key(&holder) && keys.number_before_point(cell.key()) < MOST_PASSED;
            if !is_kept && !named.contains_key(&holder) {
                return false;
            }
            *held = Held { node: NONE, v: nodes.v(held.node), epoch: NEVER, at: held.at };
            true
        });
        self.sweep_at = MOST_CELLS.max(self.cells.len() * 2);
    }

    // ---- Values
    pub fn is_same(&mut self, mine: Val, v: Val) -> bool {
        self.texts.is_same(mine, v, &self.cuts)
    }
    pub fn object(&self, v: Val) -> Option<&Object> {
        match v {
            Val::Object(n) => self.objects.get(n as usize),
            _ => None,
        }
    }
    pub fn what(&self, v: Val) -> Option<What> {
        self.object(v).map(|o| o.what)
    }
    /// `v.id`, also of a text that was cut
    pub(super) fn is_known(&self, all: &[Val], id: Holder) -> bool {
        self.is_told && !matches!(all.get(id as usize), None | Some(Val::Undefined))
    }
    pub fn id_of(&self, v: Val) -> Option<Holder> {
        match v {
            Val::Object(n) => self.objects.get(n as usize).map(|o| o.id),
            Val::Cut(n) => self.cuts.get(n as usize).map(|cut| cut.id as Holder),
            _ => None,
        }
    }
    pub(super) fn is_native(&self, v: Val) -> bool {
        self.what(v) == Some(What::Native)
    }
    /// Whether a value can be called
    pub fn is_code(&self, v: Val) -> bool {
        matches!(self.what(v), Some(What::Function | What::Native | What::Bound))
    }
    pub(super) fn makes_code(&self, v: Val) -> bool {
        self.object(v).is_some_and(|o| o.what == What::Native && self.words.about(o.about).makes_code)
    }
    /// This was called, and no function of the trace ran for it.
    pub(super) fn ran_unseen(&mut self, callee: Val) {
        if let Some(o) = self.object(callee).filter(|o| o.what == What::Function).copied() {
            let n = self.unwatched.len();
            self.unwatched.entry(o.about).or_insert((n, 0)).1 += 1;
        }
    }
    /// Functions of the page that ran without a step in the trace, as `script:start`, and how often. The first one to run
    /// is the first.
    pub fn unwatched_in_order(&self) -> Vec<(String, u64)> {
        let mut all: Vec<_> = self.unwatched.iter().collect();
        all.sort_unstable_by_key(|(_, (n, _))| *n);
        all.into_iter().map(|(word, (_, count))| (self.words.text(*word).to_string(), *count)).collect()
    }
    pub fn about(&self, v: Val) -> &str {
        self.object(v).map_or("", |o| self.words.text(o.about))
    }
    pub fn is_length(&mut self, v: Val) -> bool {
        match (v, self.length_text) {
            (Val::Text(n), Val::Text(length)) => self.texts.length(n) == 6 && self.texts.is_equal(n, length),
            _ => false,
        }
    }
    pub(super) fn context(&mut self, holder: Holder) -> Val {
        if let Some(v) = self.contexts.get(&holder) {
            return *v;
        }
        let what_word = self.words.of("scope");
        self.objects.push(Object { id: holder, what: What::Scope, what_word, about: 0 });
        let v = Val::Object(self.objects.len() as u32 - 1);
        self.contexts.insert(holder, v);
        v
    }
    /// The object for a scope that there are copies of
    pub(super) fn copy_of(&mut self, scope: Holder) -> Result<Val, Fault> {
        let id = scope ^ SCOPE;
        if id >= PIECES - COPIES {
            return Err(Fault::Wrong("the number of a scope"));
        }
        if let Some(v) = self.contexts.get(&(COPIES + id)) {
            return Ok(*v);
        }
        let (what_word, about) = (self.words.of("copied scope"), self.words.of(&format!("c{id}")));
        self.objects.push(Object { id: COPIES + id, what: What::Copied, what_word, about });
        let v = Val::Object(self.objects.len() as u32 - 1);
        self.contexts.insert(COPIES + id, v);
        Ok(v)
    }
    /// A function of the language that no script named here
    pub(super) fn built_in(&mut self, holder: Holder, name: &str) -> N {
        let v = match self.contexts.get(&holder) {
            Some(v) => *v,
            None => {
                let (what_word, about) = (self.words.of("native"), self.words.of(name));
                self.objects.push(Object { id: holder, what: What::Native, what_word, about });
                let v = Val::Object(self.objects.len() as u32 - 1);
                self.contexts.insert(holder, v);
                v
            }
        };
        self.constant(v)
    }
    /// An object that only the formulas have
    pub(super) fn box_of(&mut self, what_text: &str, about: &str) -> Val {
        let id = self.forms.next_box();
        let (what_word, about) = (self.words.of(what_text), self.words.of(about));
        self.objects.push(Object { id, what: What::of(what_text.as_bytes()), what_word, about });
        Val::Object(self.objects.len() as u32 - 1)
    }
    pub(super) fn is_unseen(&mut self, v: Val) {
        let key = match v {
            Val::Number(x) => (0, if x.is_nan() { u64::MAX } else { (x + 0.0).to_bits() }),
            Val::Text(_) => (1, self.key(v).map_or(0, |key| key as u64)),
            Val::Bool(is) => (2, is as u64),
            Val::BigInt(n) => (4, n as u64),
            _ => (3, matches!(v, Val::Null) as u64),
        };
        if self.unseen.known.len() < MOST_CELLS && self.unseen.known.insert(key) {
            self.unseen.all.push(v);
        }
    }
    // What a list or an object in a literal has in it, now that it has a number
    pub(super) fn has_inner(&mut self, id: Holder, inner: u32) {
        let code = self.code;
        for entry in &code.inners[inner as usize].entries {
            let Some(key) = self.key(entry.key) else { continue };
            match entry.kept {
                Kept::Inner(inner) => {
                    self.inners.insert(Place::new(id, key), inner);
                }
                Kept::Plain(value) => self.put_value(Place::new(id, key), value),
            }
            self.name_in(id, Some(key));
        }
    }
    // One that only a built-in function looks into never gets a number in the trace, so it gets one here.
    fn is_unnumbered(&mut self, cell: Place, inner: u32) {
        let Inner { is_list, entries } = &self.code.inners[inner as usize];
        self.unnumbered += 1;
        let id = UNNUMBERED + self.unnumbered;
        let (text, about) = if *is_list { ("Array", entries.len().to_string()) } else { ("object", String::new()) };
        let (what_word, about) = (self.words.of(text), self.words.of(&about));
        self.objects.push(Object { id, what: What::of(text.as_bytes()), what_word, about });
        if *is_list {
            self.lengths.insert(id, entries.len() as f64);
        }
        let v = Val::Object(self.objects.len() as u32 - 1);
        self.put_value(cell, v);
        self.inners.remove(&cell);
        self.name_in(id, None);
        self.has_inner(id, inner);
    }
    /// What lies in a list or an object now, and in those that lie in it unless it `is_flat`, as far as it is known
    pub fn contents_of(&mut self, whole: Val, is_flat: bool) -> Vec<(Place, Val)> {
        let (mut found, mut left, mut seen) = (Vec::new(), vec![whole], Set::default());
        while let Some(v) = left.pop().filter(|_| found.len() < MOST_WHOLE) {
            let Some(Object { id, what, .. }) = self.object(v).copied() else { continue };
            if !matches!(what, What::Array | What::Object | What::Typed) || !seen.insert(id) {
                continue;
            }
            let length = self.count_in(id).map_or(0, |length| length.min(MOST_WHOLE as f64) as Key);
            let mut keys: Vec<Key> = (0..length).collect();
            keys.extend(self.named.get(&id).into_iter().flat_map(|names| &names.all).filter(|key| **key >= length));
            for key in keys {
                let cell = Place::new(id, key);
                if let Some(inner) = self.inners.get(&cell).copied().filter(|_| !self.forms.filled.contains_key(&cell))
                {
                    self.is_unnumbered(cell, inner);
                }
                let held = self.held_now(cell).map(|held| held.v).or_else(|| self.argument_now(id, key));
                let Some(held) = held else { continue };
                let at = self.cells.get(&cell).map_or(self.steps, |held| held.at);
                if self.rewritten.get(&id).is_some_and(|step| at < *step) {
                    continue; // Something else can lie there by now
                }
                found.push((cell, held));
                if !is_flat {
                    left.push(held);
                }
            }
        }
        found
    }
    /// The number of an object, or the text that it has instead, such as `c12`
    pub fn id_text(&self, holder: Holder) -> Result<u32, String> {
        match holder {
            GLOBAL => Err("global".into()),
            EVAL => Err("ceval".into()),
            ASSIGN => Err("assign".into()),
            SLICE => Err("slice".into()),
            MODULES.. => Err(format!("cmodule{}", holder - MODULES)),
            BEFORE.. => Err(format!("cbefore{}", holder - BEFORE)),
            SCOPE.. => Err(format!("c{}", holder - SCOPE)),
            PIECES.. => Ok(1_000_000_000 + holder - PIECES),
            COPIES.. => Ok(2_000_000_000 + holder - COPIES),
            UNNUMBERED.. => Ok(1_500_000_000 + holder - UNNUMBERED),
            _ => Ok(holder),
        }
    }

    // ---- Nodes
    pub fn add(&mut self, node: Node) -> N {
        self.nodes.add(node)
    }
    pub fn constant(&mut self, v: Val) -> N {
        self.nodes.add(Node::new(Op::Const, v))
    }
    /// A run of this function begins or goes on, and nobody follows it. Which one it is, is not known: what each of them
    /// held until now can be another value, and there can be one more that waits. Gives whether one was known that did.
    pub(super) fn loses_runs(&mut self, code: u32) -> bool {
        let of = &self.code.functions[code as usize];
        if of.all.first().is_none_or(|i| self.code.names[i.name as usize].text != "SwitchOnGeneratorState") {
            return false;
        }
        let runs = self.suspended.entry(code).or_default();
        runs.values_mut().for_each(|run| run.registers.clear());
        runs.insert(UNSEEN_RUN, Suspended { since: self.steps as i64, registers: Vec::new() });
        runs.len() > 1
    }
    /// Whether one of this function can wait that nobody has seen
    pub(super) fn has_unseen_run(&self, code: u32) -> bool {
        self.suspended.get(&code).is_some_and(|runs| runs.contains_key(&UNSEEN_RUN))
    }
    pub(super) fn given(&mut self, v: Val, what: Word) -> N {
        self.nodes.add(Node { p: what, ..Node::new(Op::Given, v) })
    }
    #[inline]
    pub fn v(&self, n: N) -> Val {
        self.nodes.v(n)
    }
    pub(super) fn is_const(&self, n: N) -> bool {
        self.nodes.get(n).op == Op::Const
    }
    /// The text of a letter that was made of its number
    pub(super) fn letter(&mut self, char: N, unit: u16) -> N {
        let text = match self.letters.get(&unit) {
            Some(text) => *text,
            None => {
                let text = self.texts.add(vec![unit]);
                self.letters.insert(unit, text);
                text
            }
        };
        let [receiver, callee] = [self.constant(Val::Undefined), self.constant(Val::Other)];
        let name = self.words.of("fromCharCode");
        self.add_call(name, callee, vec![receiver, char], Val::Text(text), Call { is_pure: true, ..CALL })
    }
    pub(super) fn add_call(&mut self, name: Word, callee: N, args: Vec<N>, v: Val, more: Call) -> N {
        self.nodes.add_call(Op::Call, Call { args, callee, name, ..more }, v)
    }

    // ---- Places
    pub fn key(&mut self, v: Val) -> Option<Key> {
        self.keys.of(v, &mut self.texts)
    }
    pub(super) fn place(&mut self, object: N, key: N) -> Place {
        let (Some(holder), key) = (self.id_of(self.v(object)), self.v(key)) else { return Place::NONE };
        self.key(key).map_or(Place::NONE, |key| Place::new(holder, key))
    }
    pub fn held_now(&self, cell: Place) -> Option<Now> {
        let Held { node, v, epoch, at } = *self.cells.get(&cell)?;
        if self.forms.is_spoiled(cell.holder(), at) {
            return None;
        }
        let is_over = node != NONE && self.rewritten.get(&cell.holder()).is_some_and(|step| at < *step);
        if is_over {
            return Some(Now { v: self.v(node), node: NONE, epoch: NEVER, is_over });
        }
        Some(Now { v: if node == NONE { v } else { self.v(node) }, node, epoch, is_over })
    }
    /// What a place of an object holds now, as a read of it: `peek` of src/shadow.js
    pub(super) fn peek(&mut self, object: Val, key: Val) -> Option<N> {
        let cell = Place::new(self.id_of(object)?, self.key(key)?);
        let held = self.held_now(cell)?;
        let from = if held.node != NONE && !self.is_old(held.epoch) { held.node } else { NONE };
        let (object, key) = (self.constant(object), self.constant(key));
        Some(self.add(Node { cell, from, ..Node::two(Op::Cell, object, key, held.v) }))
    }
    /// The object with this number, or Undefined
    pub(super) fn object_with(&self, id: Holder) -> Val {
        self.by_object.get(id as usize).copied().unwrap_or(Val::Undefined)
    }
    pub(super) fn held_entry(&mut self, holder: Holder, n: f64) -> Option<Now> {
        let key = self.key(Val::Number(n))?;
        self.held_now(Place::new(holder, key))
    }
    pub(super) fn put_cell(&mut self, cell: Place, node: N) {
        // What a call that stays one did to an object is no part of the formulas behind it: they read what is there then.
        let epoch = if self.top().is_some_and(|f| f.forms.outside) { NEVER } else { self.epoch };
        self.cells.insert(cell, Held { node, v: Val::Other, epoch, at: self.steps });
    }
    pub(super) fn put_value(&mut self, cell: Place, v: Val) {
        self.cells.insert(cell, Held { node: NONE, v, epoch: NEVER, at: self.steps });
    }
    /// How long a list is now, if that is known
    pub fn length_of(&self, v: Val) -> Option<f64> {
        self.lengths.get(&self.id_of(v)?).copied()
    }
    /// How many entries a list or `arguments` has now, if that is known. Of another list whose length was written by
    /// hand it is not: who reads it may come behind a function that changed it in the same step.
    pub(super) fn count_in(&self, id: Holder) -> Option<f64> {
        let brought = || {
            let count = *self.forms.counts.get(&id)?;
            let held = self.held_now(Self::length_cell(id));
            held.map_or(Some(count as f64), |held| super::formula::number(held.v))
        };
        self.lengths.get(&id).copied().or_else(brought)
    }
    /// An entry of a match or of `arguments` is not any more what it was made with.
    pub(super) fn forget_piece(&mut self, id: Option<Holder>, name: Val) {
        if let Some(mut own) = id.filter(|_| !self.matches.is_empty()).and_then(|id| self.matches.remove(&id)) {
            own.pieces.retain(|(key, _)| !self.is_same(*key, name));
            self.matches.insert(id.unwrap_or_default(), own);
        }
    }
    /// What lies in an entry of `arguments` that is another name for a variable, or that only the call says
    fn argument_now(&self, id: Holder, key: Key) -> Option<Val> {
        // `[].shift.call(arguments)` moves them, and nothing tells of each.
        let is_changed = self.forms.was_spoiled(id) || self.rewritten.contains_key(&id);
        if is_changed || !self.forms.counts.contains_key(&id) {
            return None;
        }
        if let Some((object, name)) = self.forms.variable_of(id, key) {
            let cell = Place::new(self.id_of(self.v(object))?, self.keys.known(self.v(name))?);
            return self.held_now(cell).map(|held| held.v);
        }
        let own = self.matches.get(&id).filter(|own| !self.is_old(own.epoch))?;
        let is_it = |name: &Val| matches!(name, Val::Number(n) if *n == f64::from(key));
        own.pieces.iter().find(|(name, _)| is_it(name)).map(|(_, piece)| self.v(*piece))
    }
    pub(super) fn is_page(&self, id: Holder) -> bool {
        self.shared.page.as_ref().is_some_and(|page| page.id == id)
    }
    pub(super) fn set_page(&mut self, v: Val) {
        if self.shared.page.is_some() {
            return;
        }
        if let Some(Object { id, what, what_word, about }) = self.object(v).copied() {
            let [what_text, about] = [what_word, about].map(|word| self.words.text(word).to_string());
            self.shared.page = Some(Page { id, what, what_text, about });
            self.page = v;
        }
    }
    /// The name of a place as a value
    pub(super) fn slot(&mut self, key: Key) -> Val {
        if let Some(n) = Keys::index(key) {
            return Val::Number(n as f64);
        }
        if let Some(v) = self.slots.get(&key) {
            return *v;
        }
        let v = Val::Text(self.texts.add(self.keys.text_of(key)));
        self.slots.insert(key, v);
        v
    }
    pub(super) fn length_cell(holder: Holder) -> Place {
        Place::new(holder, LENGTH)
    }
    pub(super) fn name_in(&mut self, holder: Holder, key: Option<Key>) {
        if let Some(keys) = self.named.get_mut(&holder) {
            key.into_iter().for_each(|key| keys.add(key));
        } else if self.named.len() < MOST_KEYED {
            let mut keys = Names::default();
            key.into_iter().for_each(|key| keys.add(key));
            self.named.insert(holder, keys);
        }
    }
    pub(super) fn is_own(&mut self, object: N, key: N) -> bool {
        let Some(own) = &self.settings.own else { return false };
        let (object, key) = (self.v(object), self.v(key));
        let Some(Object { id, what, .. }) = self.object(object).copied() else { return false };
        if what == What::Scope {
            let place = self.key(key).map(|key| Place::new(id, key));
            return place.is_some_and(|place| own.places.contains(&place) && !self.results.contains(&place));
        }
        if self.worked.contains(&id) || self.is_page(id) {
            return false;
        }
        // Only by name: a number that is known now can be the address of the next instruction.
        let from = own.objects.get(id as usize).copied().flatten();
        matches!(key, Val::Text(_)) && from.is_some_and(|step| step < self.steps)
    }

    // ---- What nobody can reach any more
    pub(super) fn collect(&mut self, more: &[N], mut hangs_on: impl FnMut(N, &mut Vec<N>)) {
        // What was set aside goes on later.
        let aside: Vec<i64> = self.set_aside.iter().map(|(epoch, _)| *epoch).collect();
        let now = self.epoch;
        let is_open = |epoch: i64| epoch == now || aside.contains(&epoch);
        self.reached.retain(|_, (epoch, _)| is_open(*epoch));
        // What was found in another stretch is not asked for again.
        if !self.rounds {
            self.matches.retain(|_, own| is_open(own.epoch));
        }
        self.nodes.begin_marks();
        let mut all: Vec<N> = more.to_vec();
        all.push(self.length);
        for f in &self.frames {
            all.extend([f.acc, f.was, f.returned]);
            all.extend(f.registers.iter().map(|r| r.node));
            all.extend(&f.passed);
            all.extend(f.spread.iter().map(|(list, _)| *list));
            all.extend(f.withs.iter().map(|(_, n)| *n));
            all.extend(f.catches.iter().map(|(_, caught)| caught.node));
            all.extend(f.thrown.iter().map(|caught| caught.node));
            all.extend(f.set.iter().flat_map(|set| [set.object, set.node]));
            for call in f.call.iter().chain(&f.failed) {
                all.extend(call.nodes());
            }
            all.extend(f.pending.iter().flat_map(Pending::nodes));
            all.extend(f.forms.nodes());
        }
        all.extend(self.cells.values().map(|held| held.node));
        all.extend(self.literals.values().map(|(node, _)| *node));
        all.extend(self.privates.keys());
        all.extend(self.bound.values().flat_map(|made| made.args.iter().chain([&made.target])));
        all.extend(
            self.suspended.values().flat_map(|runs| runs.values()).flat_map(|run| &run.registers).map(|(_, r)| r.node),
        );
        all.extend(self.thrown.map(|thrown| thrown.node));
        all.extend(self.reached.values().flat_map(|(_, keys)| keys));
        all.extend(self.forms.nodes());
        all.extend(self.iterated.nodes());
        all.extend(self.matches.values().flat_map(|m| m.pieces.iter().chain(&m.named)).map(|(_, node)| *node));
        all.extend(self.by_name.iter().flat_map(ByName::nodes));
        all.extend(self.remembered.iter().flat_map(Remembered::nodes));
        for n in all {
            self.nodes.mark(n, &mut hangs_on);
        }
        self.forms.forget_unmarked(&mut self.nodes, &mut hangs_on);
        self.nodes.sweep();
    }
}
impl Called {
    fn nodes(&self) -> impl Iterator<Item = N> + '_ {
        let all = [self.callee, self.receiver].into_iter().chain(self.args.iter().chain(self.parents.iter()).copied());
        all.chain(self.boxed.iter().flat_map(Boxed::nodes))
    }
}
impl Pending {
    fn nodes(&self) -> Vec<N> {
        match self {
            Pending::Slot { object, key, .. } | Pending::Within { object, key } | Pending::Read { object, key } => {
                vec![*object, *key]
            }
            Pending::AsText(n)
            | Pending::Text(n)
            | Pending::Undetectable(n)
            | Pending::Global(n)
            | Pending::With(n) => vec![*n],
            Pending::Lookup { name, .. } => vec![*name],
            Pending::Delete { object, key, .. } | Pending::Asked { key, object, .. } => vec![*object, *key],
            Pending::Joins { a, b, .. } => vec![*a, *b],
            Pending::New(call) | Pending::Call(call) => call.nodes().collect(),
            Pending::Makes { args, .. } | Pending::CopiesInto(args) => args.clone(),
            Pending::Iterates(n) | Pending::ListOf(n) => vec![*n],
            Pending::NextName { names, at, .. } => vec![*names, *at],
            Pending::GetsAsStep { object, key } => vec![*object, *key],
            Pending::Sets { object, key, node } | Pending::SetsAsStep { object, key, node, .. } => {
                vec![*object, *key, *node]
            }
            Pending::RegExp(_)
            | Pending::Literal { .. }
            | Pending::Resume(_)
            | Pending::Made { .. }
            | Pending::Closure
            | Pending::Constant
            | Pending::Super => Vec::new(),
        }
    }
}
/// What is the same in most calls
pub(super) const CALL: Call = Call {
    args: Vec::new(),
    callee: NONE,
    name: 0,
    is_pure: false,
    is_namesake: false,
    is_literal: false,
    is_passed: false,
    is_spread: false,
    kind: Kind::Plain,
    length: 0.0,
    site: 0,
};
