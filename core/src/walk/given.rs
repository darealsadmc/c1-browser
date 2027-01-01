//! Values that stand in the code and all the same can be others the next time: src/given-values.js. What a function was
//! called with, what was calculated from it, and what came out of a branch that could have gone the other way.

use super::code::Slot;
use super::node::{Op, N, NONE};
use super::place::{Holder, Key, Set};
use super::state::State;
use super::ways::{Site, Ways, Writers, ACC};
use super::words::{What, Word, Words};
use crate::fault::Fault;
use crate::value::Val;
use std::collections::HashMap;
use std::rc::Rc;

// Built-in functions that give the same for the same plain values each time, beside those that always do
const SAME: &str = "repeat padStart padEnd toUpperCase toLowerCase trim trimStart trimEnd lastIndexOf atob btoa \
decodeURI encodeURI decodeURIComponent encodeURIComponent";

/// The call that a value was given to: its place in `Calls`, or NOBODY if more than such a call is in it
pub type Source = u32;
pub const NOBODY: Source = 0;
/// All calls that a trace has: how deep each one is, and in the lowest bit whether it is over
struct Calls(Vec<u32>);
impl Calls {
    fn begin(&mut self, depth: usize) -> Source {
        self.0.push((depth as u32) << 1);
        self.0.len() as Source - 1
    }
    fn depth(&self, call: Source) -> usize {
        (self.0[call as usize] >> 1) as usize
    }
    fn end(&mut self, call: Source) {
        self.0[call as usize] |= 1;
    }
    fn is_over(&self, call: Source) -> bool {
        self.0[call as usize] & 1 == 1
    }
    /// Of calls that values come from: the one that is over last. None if there are none.
    fn outermost(&self, sources: impl IntoIterator<Item = Source>) -> Option<Source> {
        let mut last = None;
        for source in sources {
            if source == NOBODY {
                return Some(NOBODY);
            }
            let is_later = |last: Source| {
                !self.is_over(source) && (self.is_over(last) || self.0[source as usize] < self.0[last as usize])
            };
            if last.is_none_or(is_later) {
                last = Some(source);
            }
        }
        last
    }
}

/// A branch whose ways have not met again
struct Choice {
    from: u32,
    end: u32,
    newest: Holder,
    puts: Vec<Slot>,
    others: Rc<[Slot]>, // What the other way writes
    source: Source,     // Where what it asked for comes from, or the function that it stands in
    by: Option<Source>, // The same for a branch alone, and nothing if the code says all that it asked for
}
/// What is kept for a function that runs
#[derive(Default)]
struct Ran {
    frame: u64,
    /// The newest object there was when a function above it chose for the last time
    before: f64,
    choices: Vec<Choice>, // The first to end is the last
    earlier: Option<u32>,
    now: Option<u32>,
    call: Source,
    chosen_by: Option<Source>, // One of its ends hangs on a branch, which asked for something from there
    went_on_by: Option<Source>, // The same as `by` for the branches that could have ended it, and did not
}
impl Ran {
    fn newest_before(&self) -> f64 {
        self.choices.iter().fold(self.before, |most, choice| most.max(choice.newest as f64))
    }
}

// What is known of a node
const GIVEN: u8 = 1;
const PICKED: u8 = 2; // By a branch
const SETTLED: u8 = 4; // is_open() said no when it was put somewhere. A later choice is about its parts
const SAID: u8 = 8; // is_said() was asked,
const IS_SAID: u8 = 16; // and this is what it found

pub struct Given<'a> {
    /// Objects that another way would have put another one in the place of
    pub chosen: Set<Holder>,
    pub writers: Writers,
    /// Function, by its number -> where it stands when what is asked about begins. A `try` around that place was not
    /// left before.
    pub until: HashMap<u32, u32>,
    ways: Ways<'a>,
    standard: Set<Key>, // What every page has, by its name
    same: Vec<Word>,
    calls: Calls,
    notes: Vec<u8>,       // Of each node
    sources: Vec<Source>, // Of each that is given
    asked: Vec<u32>,      // By node: the last question that came by
    question: u32,
    /// Objects that such a value was put into, and the call that it was given to
    holding: HashMap<Holder, Source>,
    /// The functions that run, also those that ended while nobody told this of it: a run of the VM began in them
    frames: Vec<Ran>,
    current: Option<u64>, // The one that was heard of last when it began, or that went on when another one ended
    passed_over: Option<f64>, // For a function that is not followed, what is asked about it until the next one begins
}
fn is_object(s: &State, v: Val) -> Option<Holder> {
    s.id_of(v).filter(|_| s.what(v) != Some(What::Scope))
}

impl<'a> Given<'a> {
    pub fn new(ways: Ways<'a>, writers: Writers, standard: Set<Key>, words: &mut Words) -> Self {
        Given {
            chosen: Set::default(),
            writers,
            until: HashMap::new(),
            ways,
            standard,
            same: SAME.split_ascii_whitespace().map(|name| words.of(name)).collect(),
            calls: Calls(vec![0]),
            notes: Vec::new(),
            sources: Vec::new(),
            asked: Vec::new(),
            question: 0,
            holding: HashMap::new(),
            frames: Vec::new(),
            current: None,
            passed_over: None,
        }
    }
    fn is(&self, n: N, notes: u8) -> bool {
        self.notes.get(n as usize).is_some_and(|known| known & notes != 0)
    }
    /// Whether another way of a branch would have left another value there
    pub fn is_picked(&self, n: N) -> bool {
        self.is(n, PICKED)
    }
    fn is_given(&self, n: N) -> bool {
        self.is(n, GIVEN | PICKED)
    }
    fn set(&mut self, n: N, notes: u8) {
        if self.notes.len() <= n as usize {
            self.notes.resize(n as usize + 1, 0);
        }
        self.notes[n as usize] |= notes;
    }
    fn source(&self, n: N) -> Source {
        self.sources.get(n as usize).copied().unwrap_or(NOBODY)
    }
    fn set_source(&mut self, n: N, source: Source) {
        if self.sources.len() <= n as usize {
            self.sources.resize(n as usize + 1, NOBODY);
        }
        self.sources[n as usize] = source;
    }
    // Goes to the given values that one is made of, until `found` says that it is enough. Calculations share their
    // parts, so each part is asked once.
    fn any(&mut self, s: &State, n: N, without: u8, mut found: impl FnMut(&Self, N) -> bool) -> bool {
        if n == NONE {
            return false;
        }
        if self.is_given(n) {
            return found(self, n);
        }
        if s.nodes.args(n).is_empty() {
            return false;
        }
        self.question += 1;
        let mut open = vec![n];
        while let Some(n) = open.pop() {
            if n == NONE {
                continue;
            }
            if self.is_given(n) {
                if found(self, n) {
                    return true;
                }
                continue;
            }
            let parts = s.nodes.args(n);
            if parts.is_empty() || self.is(n, without) {
                continue;
            }
            if self.asked.len() <= n as usize {
                self.asked.resize(n as usize + 1, 0);
            }
            if std::mem::replace(&mut self.asked[n as usize], self.question) != self.question {
                open.extend(parts);
            }
        }
        false
    }
    pub fn has(&mut self, s: &State, n: N) -> bool {
        self.any(s, n, 0, |_, _| true)
    }
    /// The same without what only calls were given that are over: `const seed = hash('text')`. The script called hash()
    /// with a text of its own, so what came back is its own as well.
    pub fn is_open(&mut self, s: &State, n: N) -> bool {
        self.any(s, n, SETTLED, |this, part| {
            let source = this.source(part);
            source == NOBODY || !this.calls.is_over(source)
        })
    }
    /// Where it comes from if is_open() says yes: as soon as that call is over, it is the script's own.
    pub fn opened_by(&mut self, s: &State, n: N) -> Option<Source> {
        let mut last = None;
        self.any(s, n, SETTLED, |this, part| {
            last = this.calls.outermost(last.into_iter().chain([this.source(part)]));
            last == Some(NOBODY)
        });
        last.filter(|source| self.is_still_open(*source))
    }
    pub fn is_still_open(&self, source: Source) -> bool {
        source == NOBODY || !self.calls.is_over(source)
    }
    /// Of two such calls, the one that is over last
    pub fn later(&self, one: Source, other: Source) -> Source {
        self.calls.outermost([one, other]).unwrap_or(NOBODY)
    }
    // Where a value comes from that was given: None if it was not.
    fn source_of(&mut self, s: &State, n: N) -> Option<Source> {
        let mut last = None;
        self.any(s, n, 0, |this, part| {
            last = this.calls.outermost(last.into_iter().chain([this.source(part)]));
            last == Some(NOBODY)
        });
        last
    }
    // `'ab'.repeat(3)`, `atob('Zm9v')`: a built-in function that got nothing but plain values and gives the same for
    // them each time. What is in an object can be something else the next time.
    fn gives_the_same(&self, s: &mut State, n: N) -> bool {
        let Some(call) = s.nodes.call(n) else { return false };
        let (callee, is_same) = (call.callee, call.is_pure || self.same.contains(&call.name));
        if !is_same || callee == NONE || !s.is_native(s.v(callee)) {
            return false;
        }
        let count = call.args.len();
        (0..count).all(|k| {
            let a = s.nodes.arg(n, k);
            a == NONE || s.v(a).is_plain() || self.is_standard(s, a)
        })
    }
    fn answer(&self, s: &mut State, n: N) -> Option<bool> {
        if s.is_fixed(n) {
            return Some(true);
        }
        self.is(n, SAID).then(|| self.is(n, IS_SAID))
    }
    /// Whether the code says all that it was made of, also in an earlier round of a loop, or got it as an argument.
    pub fn is_said(&mut self, s: &mut State, n: N) -> bool {
        if n == NONE {
            return true;
        }
        let mut left = vec![n];
        while let Some(part) = left.last().copied() {
            if self.answer(s, part).is_some() {
                left.pop();
                continue;
            }
            let op = s.nodes.get(part).op;
            let is_letter = op == Op::Cell && matches!(s.v(s.nodes.arg(part, 0)), Val::Text(_));
            let is_kept = matches!(op, Op::Cell | Op::Given | Op::Reg | Op::Call);
            let count = s.nodes.args(part).len();
            let is_other = count == 0 || (is_kept && !is_letter && !self.gives_the_same(s, part));
            let mut next = None;
            for k in 0..if is_other { 0 } else { count } {
                let a = s.nodes.arg(part, k);
                if a == NONE {
                    continue;
                }
                let answer = self.answer(s, a);
                if answer != Some(true) && !self.is_standard(s, a) {
                    next = Some((a, answer));
                    break;
                }
            }
            match next {
                Some((a, None)) => left.push(a),
                _ => self.set(part, if is_other || next.is_some() { SAID } else { SAID | IS_SAID }),
            }
        }
        self.answer(s, n) == Some(true)
    }
    fn give(&mut self, s: &State, n: N, source: Source) {
        // Also of what it was made of
        let before = self.source_of(s, n);
        let source = self.calls.outermost(before.into_iter().chain([source])).unwrap_or(NOBODY);
        self.set_source(n, source);
        self.set(n, GIVEN);
    }
    fn pick(&mut self, s: &State, n: N, source: Source) {
        self.give(s, n, source);
        self.set(n, PICKED);
    }
    /// Whether an object was there before a branch that decided about what is done now
    pub fn is_chosen(&self, id: f64) -> bool {
        id <= self
            .passed_over
            .unwrap_or_else(|| self.of(self.current).map_or(0.0, |at| self.frames[at].newest_before()))
    }

    fn of(&self, frame: Option<u64>) -> Option<usize> {
        self.frames.iter().rposition(|ran| Some(ran.frame) == frame)
    }
    // What is kept for the function on top
    fn top(&self, s: &State) -> Option<usize> {
        self.of(s.top().map(|f| f.id))
    }
    pub fn enter(&mut self, s: &mut State) {
        let passed = s.top().map_or(Vec::new(), |f| f.passed.clone());
        self.enter_with(s, passed);
    }
    /// The same, where only these of the values that the function got count as given
    pub fn enter_with(&mut self, s: &mut State, passed: Vec<N>) {
        let around = s.frames.len().saturating_sub(1);
        while self.frames.last().is_some_and(|ran| !s.frames[..around].iter().rev().any(|f| f.id == ran.frame)) {
            self.frames.pop();
        }
        let caller = self.of(s.frames[..around].last().map(|f| f.id));
        let before = caller.map_or(0.0, |at| self.frames[at].newest_before());
        let call = self.calls.begin(caller.map_or(0, |at| self.calls.depth(self.frames[at].call)) + 1);
        let source = if caller.is_none() { NOBODY } else { call };
        self.passed_over = None;
        let frame = s.top().map_or(0, |f| f.id);
        self.current = Some(frame);
        self.frames.push(Ran { frame, before, call, ..Ran::default() });
        for n in passed {
            if n == NONE || self.is_standard(s, n) {
                continue;
            }
            let from = if self.is_open(s, n) { self.source_of(s, n) } else { None };
            self.give(s, n, from.unwrap_or(source));
        }
    }
    /// The function that began just now is not followed.
    pub fn pass_over(&mut self, s: &State) {
        self.current = s.frames.iter().nth_back(1).map(|f| f.id);
        self.passed_over = self.frames.pop().map(|ran| ran.before);
    }
    // `Math` in `(function (m) { … })(Math)`: the script itself says which object it is.
    pub fn is_standard(&self, s: &mut State, n: N) -> bool {
        let node = *s.nodes.get(n);
        if node.op != Op::Cell || !node.v.is_ref() {
            return false;
        }
        let [object, key] = node.args;
        if s.about(s.v(object)) != "global" || s.nodes.get(key).op != Op::Const {
            return false;
        }
        let name = s.v(key);
        matches!(name, Val::Text(_)) && s.key(name).is_some_and(|key| self.standard.contains(&key))
    }
    /// What a function gives was chosen if one of its other ends hangs on a branch.
    pub fn leave(&mut self, s: &State, frame: u64, acc: N) {
        self.passed_over = None;
        self.current = s.top().map(|f| f.id);
        let Some(ran) = self.of(Some(frame)).map(|at| self.frames.remove(at)) else { return };
        let sources = ran.choices.iter().map(|c| c.source).chain(ran.chosen_by);
        if let Some(source) = self.calls.outermost(sources) {
            self.choose(s, acc, source);
        }
        self.calls.end(ran.call);
    }
    pub fn at(&mut self, s: &State) -> Result<(), Fault> {
        let Some((frame, code, i, acc)) = s.top().and_then(|f| Some((f.id, f.code, f.last?, f.acc))) else {
            return Ok(());
        };
        if self.top(s).is_none() {
            // It began in a run of the VM that is over.
            let call = self.calls.begin(1);
            self.frames.push(Ran { frame, call, ..Ran::default() });
            self.current = Some(frame);
        }
        let Some(top) = self.top(s) else { return Ok(()) };
        while let Some(choice) = self.frames[top].choices.pop_if(|c| i.offset >= c.end) {
            self.settle(s, choice, acc);
        }
        let ran = &mut self.frames[top];
        (ran.earlier, ran.now) = (ran.now, Some(i.offset));
        if s.code.names[i.name as usize].text != "Mov" {
            return Ok(());
        }
        let Some(attempt) = self.ways.tries(code)?.get(&i.offset).copied() else { return Ok(()) };
        let until = self.until.get(&s.code.functions[code as usize].number);
        if until.is_some_and(|until| (i.offset + 1..attempt.end).contains(until)) {
            return Ok(());
        }
        if attempt.returns {
            ran.chosen_by = Some(NOBODY);
        }
        self.open(s, i.offset, i.next, attempt.end, NOBODY)
    }
    pub fn branch(&mut self, s: &mut State, asked: N) -> Result<(), Fault> {
        self.parts(s, Some(asked))
    }
    /// Something that came in decided here.
    pub fn branch_by_input(&mut self, s: &mut State) -> Result<(), Fault> {
        self.parts(s, None)
    }
    // `asked`: nothing if it came from outside
    fn parts(&mut self, s: &mut State, asked: Option<N>) -> Result<(), Fault> {
        let Some((code, i)) = s.top().and_then(|f| Some((f.code, f.last?))) else { return Ok(()) };
        let choice = self.ways.choice(code, &i);
        let Some(top) = self.top(s) else { return Ok(()) };
        let ran = &self.frames[top];
        let call = ran.call;
        let known = ran.choices.iter().position(|c| c.from == i.offset);
        let is_known = known.is_some_and(|at| ran.choices[at].source == NOBODY);
        if is_known && (ran.chosen_by.is_some() || !choice.returns) {
            return Ok(());
        }
        if let Some(asked) = asked {
            let is_sure = s.is_fixed(asked) && !self.has(s, asked);
            if is_sure || self.is_first(s, asked, code, i.next, choice.end) {
                return Ok(());
            }
        }
        // That it came from outside is an answer as well.
        let by = match asked.filter(|asked| self.is_said(s, *asked)) {
            Some(asked) => self.source_of(s, asked),
            None => Some(NOBODY),
        };
        let source = by.unwrap_or(call);
        let (calls, ran) = (&self.calls, &mut self.frames[top]);
        if choice.returns {
            ran.chosen_by = calls.outermost(ran.chosen_by.into_iter().chain([source]));
            ran.went_on_by = calls.outermost(ran.went_on_by.into_iter().chain(by));
            if crate::repairs::are_on() {
                ran.before = ran.before.max(s.newest as f64); // All that is done behind it was chosen
            }
        }
        if let Some(at) = known {
            let known = &mut ran.choices[at];
            known.source = calls.outermost([known.source, source]).unwrap_or(NOBODY);
            known.by = calls.outermost(known.by.into_iter().chain(by));
            return Ok(());
        }
        if choice.end <= i.next {
            return Ok(());
        }
        self.open(s, i.offset, i.next, choice.end, source)?;
        if let Some(opened) = self.frames[top].choices.iter_mut().find(|c| c.from == i.offset) {
            opened.by = by;
        }
        Ok(())
    }
    // `E || (E = {})`, as enums and namespaces begin: nothing but this branch gives the variable a value, so it is
    // empty the first time, whatever the input was.
    fn is_first(&self, s: &State, asked: N, code: u32, from: u32, end: u32) -> bool {
        let node = s.nodes.get(asked);
        if !matches!(node.v, Val::Undefined) || node.op != Op::Cell {
            return false;
        }
        let Some(earlier) = self.top(s).and_then(|at| self.frames[at].earlier) else { return false };
        let Some(slot) = self.writers.variables.get(&(code, earlier)) else { return false };
        let writers = &self.writers.slots[*slot as usize];
        let is_inside = |site: &Option<Site>| site.is_some_and(|(of, at)| of == code && at >= from && at < end);
        !writers.is_empty() && writers.iter().all(is_inside)
    }
    fn open(&mut self, s: &State, from: u32, next: u32, end: u32, source: Source) -> Result<(), Fault> {
        let Some(code) = s.top().map(|f| f.code) else { return Ok(()) };
        let Some(ran) = self.top(s).map(|at| &mut self.frames[at]) else { return Ok(()) };
        if ran.choices.iter().any(|c| c.from == from) {
            return Ok(());
        }
        let others = self.ways.written_between(code, next, end)?;
        // Before all that end earlier
        let at = ran.choices.iter().position(|c| c.end < end).unwrap_or(ran.choices.len());
        ran.choices.insert(at, Choice { from, end, newest: s.newest, puts: Vec::new(), others, source, by: None });
        Ok(())
    }
    pub fn put(&mut self, s: &State, slot: Slot) {
        let top = self.top(s).map(|at| &mut self.frames[at]);
        for choice in top.into_iter().flat_map(|ran| &mut ran.choices) {
            if choice.puts.last() != Some(&slot) && !choice.puts.contains(&slot) {
                choice.puts.push(slot);
            }
        }
    }
    /// A register is read that was written in an earlier step: it holds what it held.
    pub fn aged(&mut self, s: &mut State, node: N, was: N) {
        if self.is_said(s, was) {
            self.set(node, SAID | IS_SAID);
        }
        if let Some(source) = self.source_of(s, was) {
            self.set_source(node, source);
            self.set(node, if self.is(was, PICKED) { GIVEN | PICKED } else { GIVEN });
        }
    }
    /// Two constants that were calculated with, and the constant that came out
    pub fn folded(&mut self, s: &State, node: N, a: N, b: N) {
        let given = [a, b].into_iter().filter(|n| self.is_given(*n)).map(|n| self.source(n));
        if let Some(source) = self.calls.outermost(given) {
            self.give(s, node, source);
        }
    }
    /// Who decided in a branch that is not over, or that could have ended the function before, that what is done now is
    /// done at all. Also of a function that called this one. Nothing if the code says it.
    pub fn led_by(&self) -> Option<Source> {
        let frames = self.frames.iter();
        let deciders = frames.flat_map(|ran| ran.choices.iter().filter_map(|c| c.by).chain(ran.went_on_by));
        let source = self.calls.outermost(deciders);
        source.filter(|source| self.is_still_open(*source))
    }
    pub fn write(&mut self, s: &State, node: N, object: N) {
        // What a call leaves behind says what it was given, `init(7)`. A choice that is open can have led here as well.
        let current = self.of(self.current).filter(|_| self.passed_over.is_none());
        let choices = current.map_or(&[][..], |at| &self.frames[at].choices);
        let led = self.calls.outermost(choices.iter().map(|c| c.source)).filter(|source| self.is_still_open(*source));
        let is_left = led.is_some() || self.is_open(s, node);
        if !is_left {
            self.set(node, SETTLED);
        }
        if !self.has(s, node) {
            return;
        }
        // Until that call is over, as it is for the value itself (#636)
        let source = if !is_left {
            self.source_of(s, node).unwrap_or(NOBODY)
        } else if crate::repairs::are_on() {
            let sources = led.into_iter().chain(self.opened_by(s, node));
            self.calls.outermost(sources).unwrap_or(NOBODY)
        } else {
            NOBODY
        };
        if is_left {
            self.give(s, node, source);
        }
        if let Some(id) = is_object(s, s.v(object)) {
            self.holds(id, source);
        }
    }
    fn holds(&mut self, id: Holder, source: Source) {
        let known = self.holding.get(&id).copied();
        let source = if crate::repairs::are_on() { source } else { NOBODY };
        self.holding.insert(id, known.map_or(source, |known| self.later(known, source)));
    }
    /// `tables[n]`: another input finds another object there, and another one in that. The clock can choose one too,
    /// `tables[Date.now() % 2]`.
    /// Without a `key` nobody asks which objects are chosen.
    pub fn load(&mut self, s: &mut State, [node, object, key]: [N; 3]) {
        let Some(id) = is_object(s, s.v(object)) else { return };
        if let Some(source) = self.holding.get(&id) {
            self.give(s, node, *source);
        }
        if let Some(found) = is_object(s, s.v(node)) {
            if key != NONE && (self.chosen.contains(&id) || self.is_open(s, key) || !self.is_said(s, key)) {
                self.chosen.insert(found);
            }
        }
    }
    /// It was taken out of an object in which something given is, and nobody knows where.
    pub fn taken_out(&mut self, s: &State, node: N, source: Source) {
        self.give(s, node, source);
    }
    // Both ways met again: what was put somewhere since could be something else, and so could what the other way puts.
    fn settle(&mut self, s: &State, Choice { puts, others, source, .. }: Choice, acc: N) {
        if others.contains(&ACC) {
            self.choose(s, acc, source);
        } else {
            self.pick(s, acc, source);
        }
        for slot in puts.iter().chain(others.iter()) {
            let Some(node) = s.top().and_then(|f| f.register(*slot)).map(|held| held.node) else { continue };
            if others.contains(slot) {
                self.choose(s, node, source);
            } else {
                self.pick(s, node, source);
            }
        }
    }
    // One that another way would have put another object in the place of
    fn choose(&mut self, s: &State, node: N, source: Source) {
        self.pick(s, node, source);
        if let Some(id) = is_object(s, s.v(node)) {
            self.chosen.insert(id);
            self.holds(id, source);
        }
    }
    pub fn swept(&mut self, s: &State) {
        for (n, notes) in self.notes.iter_mut().enumerate() {
            if s.nodes.get(n as N).op == Op::Free {
                *notes = 0;
            }
        }
    }
}
