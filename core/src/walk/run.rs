//! Reads the records of a trace: `run` of src/shadow.js and the functions that run in it.

use super::calls::Passed;
use super::code::{Does, Instruction, Question, Slot, THIS};
use super::execute::holder_of_scope;
use super::eyes::{Eyes, Glanced};
use super::forms::FrameForms;
use super::host::{Host, Steps};
use super::node::{Op, N, NONE, OPEN};
use super::place::{small_id, Holder};
use super::state::{Frame, Gives, Object, Skipped, State, CALL};
use super::words::{What, Word};
use super::Walk;
use crate::fault::Fault;
use crate::steps::{varint, zigzag, MOST_PIECES};
use crate::value::big::Big;
use crate::value::{number_of_text, CutText, Val, BEGINNING};

const EXACT: u64 = 1 << 53;
const LONGEST: usize = 9; // Bytes of a number
const LOOKS: usize = 1 << 16; // Bytes of the trace after which the host is asked whether to go on

struct Running {
    code: u32,
    next: i64,
    last: Option<bool>, // Whether the last bytecode ends the function
}

impl<'a, E: Eyes> Walk<'a, E> {
    /// `size`: how many bytes the steps have that `host` reads
    pub fn new(state: State<'a>, eyes: E, host: &'a dyn Host, size: usize) -> Self {
        Walk { state, eyes, steps: Steps::new(host, size), at: 0, gone: 0, look: 0, looks_at: 0 }
    }
    // ---- Numbers and values
    #[inline]
    fn varint(&mut self) -> Result<u64, Fault> {
        if let Some(b) = self.steps.byte(self.at).filter(|b| *b < 128) {
            self.at += 1;
            return Ok(b as u64);
        }
        let (value, size) = varint(self.steps.part(self.at, LONGEST))?;
        self.at += size;
        // JavaScript rounds what is larger, so the two would read another number. No trace of V8 has one.
        if value > EXACT {
            return Err(Fault::Wrong("a number that is too large"));
        }
        Ok(value)
    }
    fn value(&mut self) -> Result<Val, Fault> {
        Ok(match self.varint()? {
            0 => Val::Undefined,
            1 => Val::Null,
            2 => Val::Bool(false),
            3 => Val::Bool(true),
            4 => Val::Number(zigzag(self.varint()?) as f64),
            5 => {
                let (high, low) = (self.varint()? as u32 as u64, self.varint()? as u32 as u64);
                Val::Number(f64::from_bits(high << 32 | low))
            }
            6 => {
                let id = self.varint()? as usize;
                self.state.by_text.get(id).copied().unwrap_or(Val::Undefined)
            }
            7 => {
                let id = self.varint()? as usize;
                self.state.by_object.get(id).copied().unwrap_or(Val::Undefined)
            }
            8 => self.big_int()?,
            _ => Val::Other,
        })
    }
    // How many pieces of 32 bits times 2, and 1 more for one below 0; then the pieces, the lowest first.
    fn big_int(&mut self) -> Result<Val, Fault> {
        let head = self.varint()?;
        if head > MOST_PIECES * 2 + 1 {
            return Err(Fault::Wrong("the length of a BigInt"));
        }
        let mut pieces = Vec::new();
        for _ in 0..head / 2 {
            pieces.push(self.varint()? as u32);
        }
        Ok(self.state.texts.big(Big::new(head % 2 == 1, pieces)))
    }
    fn word(&mut self) -> Result<Word, Fault> {
        let size = usize::try_from(self.varint()?).map_err(|_| Fault::Ends)?;
        let end = self.at.checked_add(size).filter(|end| *end <= self.steps.size).ok_or(Fault::Ends)?;
        let word = self.state.words.of_bytes(self.steps.part(self.at, size));
        self.at = end;
        Ok(word)
    }
    fn define(&mut self) -> Result<(), Fault> {
        let is_text = self.varint()? != 0;
        let id = small_id(self.varint()?)?;
        // Numbers go up by one, so there are no more of them than bytes in the trace.
        if id as usize > self.steps.size + (1 << 16) {
            return Err(Fault::Wrong("the number of a text or an object"));
        }
        if is_text {
            return self.define_text(id);
        }
        let (what_word, about) = (self.word()?, self.word()?);
        let s = &mut self.state;
        let what = What::of(s.words.text(what_word).as_bytes());
        if !s.is_known(&s.by_object, id) {
            s.objects.push(Object { id, what, what_word, about });
            set(&mut s.by_object, id, Val::Object(s.objects.len() as u32 - 1));
        }
        s.newest = s.newest.max(id);
        if what == What::Array {
            let length = number_of_text(s.words.text(about));
            if length.is_nan() {
                return Err(Fault::Wrong("the length of a list"));
            }
            s.lengths.insert(id, length);
        }
        Ok(())
    }
    fn define_text(&mut self, id: Holder) -> Result<(), Fault> {
        let length = self.varint()?;
        let count = self.varint()?;
        if count > BEGINNING as u64 {
            return Err(Fault::Wrong("the length of a text"));
        }
        let mut units = Vec::with_capacity(count as usize);
        for _ in 0..count {
            units.push(self.varint()? as u16);
        }
        let s = &mut self.state;
        let beginning = s.texts.add(units);
        // One that is not here whole must not be calculated with.
        let v = if count == length {
            Val::Text(beginning)
        } else if let Some(whole) = s.long.whole(beginning, length, s.shared, &mut s.texts) {
            Val::Text(whole)
        } else {
            s.cuts.push(CutText { id: id as u64, length, beginning });
            Val::Cut(s.cuts.len() as u32 - 1)
        };
        if !s.is_known(&s.by_text, id) {
            set(&mut s.by_text, id, v);
        }
        Ok(())
    }

    // ---- Records
    /// Reads all of it.
    pub fn run(&mut self) -> Result<(), Fault> {
        self.run_to(u64::MAX)
    }
    /// Reads on until there were so many steps, without those that are left out. Asked again, it goes on from there.
    pub fn run_to(&mut self, steps: u64) -> Result<(), Fault> {
        while self.at < self.steps.size && self.state.steps - self.state.skipped < steps {
            self.record()?;
            if self.at >= self.looks_at {
                self.looks_at = self.at + LOOKS;
                if !self.steps.host.goes_on(self.look, self.at, self.state.steps) {
                    return Err(Fault::Stopped);
                }
            }
            if self.state.texts.is_full {
                return Err(Fault::TooMuch("texts that are put together"));
            }
            if self.state.nodes.is_full() {
                let more = self.eyes.nodes();
                self.state.collect(&more, |n, left| self.eyes.hangs_on(n, left));
                self.eyes.swept(&mut self.state);
            }
        }
        Ok(())
    }
    fn record(&mut self) -> Result<(), Fault> {
        self.state.position = self.at as u64;
        let head = self.varint()?;
        let (kind, rest) = (head & 3, head >> 2);
        if kind == 0 {
            self.gone = 0;
            return self.step(zigzag(rest >> 1), rest & 1 == 1);
        }
        if kind == 3 {
            self.state.defined.push(self.state.position);
            return self.define();
        }
        let rest = rest as i64 - self.gone;
        self.gone = 0;
        if kind == 2 {
            return if rest != 0 { self.leave(rest) } else { Ok(()) };
        }
        let settings = self.state.settings;
        if let Some(skipped) = settings.calls.get(&self.state.position) {
            if rest != 0 {
                self.leave(rest)?;
            }
            self.end_finished()?;
            self.skip(skipped)?;
            self.gone = skipped.gone;
            return Ok(());
        }
        let Some(text) = self.enter(rest)? else { return Ok(()) };
        let from = self.state.position;
        let frame = self.state.frames.pop().ok_or(Fault::Outside)?;
        self.state.ghosts = frame.ghosts;
        let Glanced { to, gone, is_ghost, steps, moves_runs, .. } = self.glance(frame.code)?;
        self.skip(&Skipped { to, gone, is_ghost, steps: 0, gives: Gives::Text(text) })?;
        self.gone = gone;
        self.eyes.glanced(&mut self.state, &frame, Glanced { from, to, gone, is_ghost, steps, moves_runs });
        Ok(())
    }
    // Passes a function without following what it calculates, for one whose result is known.
    fn glance(&mut self, code: u32) -> Result<Glanced, Fault> {
        let mut running = vec![Running { code, next: 0, last: None }];
        let mut moves_runs = self.state.loses_runs(code);
        let before = self.state.steps;
        loop {
            let to = self.at as u64;
            let over = |walk: &Self, gone: usize, is_ghost: bool| {
                let steps = walk.state.steps - before;
                Ok(Glanced { from: 0, to, gone: gone as i64, is_ghost, steps, moves_runs })
            };
            if self.at >= self.steps.size {
                return over(self, running.len(), false); // The recording ends in here
            }
            let head = self.varint()?;
            let (kind, rest) = (head & 3, head >> 2);
            if kind == 3 {
                self.state.defined.push(to);
                self.define()?;
                continue;
            }
            if kind != 0 {
                if rest >= running.len() as u64 {
                    return over(self, running.len(), false);
                }
                let left = running.len() - rest as usize;
                if kind == 1 && left == 1 && running[0].last == Some(true) {
                    return over(self, rest as usize, true);
                }
                running.truncate(left);
                if kind == 2 {
                    continue;
                }
                let code = self.code()?;
                moves_runs |= self.state.loses_runs(code);
                running.push(Running { code, next: 0, last: None });
                for _ in 0..self.varint()? {
                    self.value()?;
                }
                continue;
            }
            let moved = zigzag(rest >> 1);
            if rest & 1 == 1 {
                self.value()?;
            }
            let code = self.state.code;
            let f = running.last_mut().ok_or(Fault::Outside)?;
            let of = &code.functions[f.code as usize];
            let offset = f.next + moved;
            let i = of.at(offset).ok_or(Fault::NoBytecode { code: of.number, offset })?;
            f.next = i.next as i64;
            f.last = Some(i.ends);
            self.state.steps += 1;
            if code.names[i.name as usize].scope.is_some() {
                self.varint()?;
            }
        }
    }
    fn skip(&mut self, skipped: &Skipped) -> Result<(), Fault> {
        let settings = self.state.settings;
        if skipped.is_ghost {
            self.state.ghosts += 1;
        }
        let end = (skipped.to as usize).min(self.steps.size); // A part of a trace can end in there
        let first = settings.definitions.partition_point(|at| *at <= self.state.position);
        for at in &settings.definitions[first..] {
            if *at >= end as u64 {
                break;
            }
            self.at = *at as usize;
            self.varint()?;
            self.define()?;
        }
        self.at = end;
        let s = &mut self.state;
        s.steps += skipped.steps;
        s.skipped += skipped.steps;
        let Some(call) = s.top().map(|f| f.call.clone()) else { return Ok(()) };
        let returned = match skipped.gives {
            Gives::Text(text) => s.constant(Val::Text(text)),
            // What a function gave that was left out and does nothing but hand out lists, such as pages of a program.
            Gives::List(id) => {
                let call = call.ok_or(Fault::Wrong("a function that nobody called"))?;
                let v = s.by_object.get(id as usize).copied().unwrap_or(Val::Undefined);
                let name = if call.name == 0 { s.object(s.v(call.callee)).map_or(0, |o| o.about) } else { call.name };
                let mut args = vec![call.receiver];
                args.extend(&call.args);
                s.add_call(name, call.callee, args, v, super::node::Call { is_pure: true, ..CALL })
            }
        };
        let f = s.frame()?;
        f.entered = true;
        f.returned = returned;
        Ok(())
    }
    fn code(&mut self) -> Result<u32, Fault> {
        let number = u32::try_from(self.varint()?).map_err(|_| Fault::Wrong("the number of a function"))?;
        self.state.code.by_number.get(&number).copied().ok_or(Fault::NoCode(number))
    }

    // ---- Functions
    // Gives the text that it will return if it need not be followed.
    fn enter(&mut self, ended: i64) -> Result<Option<u32>, Fault> {
        if ended != 0 {
            self.leave(ended)?;
        }
        self.end_finished()?;
        let code = self.code()?;
        let count = usize::try_from(self.varint()?).ok().filter(|count| *count <= self.steps.size - self.at);
        let count = count.ok_or(Fault::Ends)?;
        let mut values = Vec::with_capacity(count);
        for _ in 0..count {
            values.push(self.value()?);
        }
        self.picks_parent(code)?;
        let Passed { nodes: passed, spread, count: brought } = match self.to_accessor(&values) {
            Some(passed) => Passed::whole(passed),
            None => self.passed(code, &values),
        };
        for (node, v) in passed.iter().zip(&values) {
            self.is_seen(*node, *v);
        }
        let from = self.callee_of(code);
        let itself = self.itself(from);
        let mut forms = FrameForms::default();
        (forms.from, forms.formals, forms.found_at) = (from, values.len(), self.state.epoch);
        if let Some(caller) = self.state.top() {
            let call = caller.call.clone();
            let is_outside = caller.forms.outside;
            forms.outside =
                is_outside || call.as_ref().is_some_and(|call| self.eyes.outside(&mut self.state, call, code));
            if let Some(call) = call.filter(|_| forms.outside && !is_outside) {
                self.names_callee(&call, code);
            }
        }
        let s = &mut self.state;
        // `this` and every argument, also those without a parameter, which only the caller shows.
        let more = passed.iter().skip(values.len()).map(|n| if *n == NONE { Val::Other } else { s.nodes.v(*n) });
        let given: Vec<Val> = values.iter().copied().chain(more).collect();
        let acc = s.constant(Val::Undefined);
        let since = s.top().map_or(0, |f| f.since);
        if let Some(caller) = s.frames.last_mut() {
            caller.entered = true;
        }
        s.frames.push(Frame {
            code,
            acc,
            id: s.position,
            given,
            passed: passed.clone(),
            spread,
            brought,
            itself,
            newest: s.newest,
            since,
            ghosts: s.ghosts,
            forms,
            ..Frame::default()
        });
        s.ghosts = 0;
        let text = self.eyes.enter(&mut self.state);
        // They can know what a built-in gives to a function that it runs.
        let passed = self.state.frame()?.passed.clone();
        let built = self.built_by(values.first().copied())?;
        self.state.frame()?.forms.got = built;
        let of = &self.state.code.functions[code as usize];
        for (n, v) in values.into_iter().enumerate() {
            let s = &mut self.state;
            let own = passed.get(n).copied().unwrap_or(NONE);
            let node: N = if n == 0 && built != NONE {
                built
            } else if own != NONE && s.is_same(s.v(own), v) {
                own
            } else if v.is_ref() || matches!(v, Val::Undefined) {
                s.constant(v)
            } else if own != NONE && s.nodes.get(own).is(OPEN) {
                s.nodes.with_value(own, v)
            } else {
                while s.parameters.len() <= n {
                    let word = s.words.of(&format!("parameter {}", s.parameters.len()));
                    s.parameters.push(word);
                }
                s.given(v, s.parameters[n])
            };
            let slot: Slot = if n == 0 { THIS } else { of.argument(n - 1) };
            self.put(slot, node)?;
        }
        Ok(text)
    }
    // Another function begins. One that has run its last bytecode did not call it.
    fn end_finished(&mut self) -> Result<(), Fault> {
        let above = self.state.ghosts;
        let Some(top) = self.state.frames.last_mut().filter(|f| f.last.is_some_and(|i| i.ends)) else { return Ok(()) };
        top.is_ghost = true;
        let ghosts = top.ghosts;
        self.leave(above + 1)?;
        self.state.ghosts = ghosts + 1 + above;
        Ok(())
    }
    fn leave(&mut self, count: i64) -> Result<(), Fault> {
        let mut left = count;
        let mut gave = None;
        while left > 0 && !self.state.frames.is_empty() {
            left -= 1;
            if self.state.ghosts != 0 {
                self.state.ghosts -= 1;
                continue;
            }
            let last =
                self.state.top().and_then(|f| f.last).map(|i| self.state.code.names[i.name as usize].text.as_str());
            // It ended in the middle of something: that threw, and it is still this function that did it.
            if !matches!(last, Some("Return" | "SuspendGenerator" | "Throw" | "ReThrow")) {
                self.fails()?;
            }
            let Some(mut gone) = self.state.frames.pop() else { break };
            self.state.ghosts = gone.ghosts;
            self.eyes.leave(&mut self.state, &mut gone);
            // What a generator gives when it stops is what the call gives.
            let is_given = matches!(last, Some("Return" | "SuspendGenerator"));
            gave = Some((if is_given { gone.acc } else { NONE }, gone));
        }
        let Some((gave, gone)) = gave else { return Ok(()) };
        // A loop in the constructor has made a stretch of its own: from there on the new object is in a variable.
        let got = gone.forms.got;
        if got != NONE && self.state.top().is_some_and(|top| top.forms.built == got) {
            let built = self.get_in(Some(&gone), THIS);
            self.state.frame()?.forms.built = built;
        }
        if let Some(top) = self.state.frames.last_mut() {
            top.returned = if gone.forms.outside == top.forms.outside { gave } else { NONE };
        }
        Ok(())
    }

    // ---- Steps
    fn step(&mut self, moved: i64, has_value: bool) -> Result<(), Fault> {
        if self.state.frames.is_empty() {
            return Err(Fault::Outside);
        }
        let v = if has_value { Some(self.value()?) } else { None };
        let f = self.state.frame()?;
        let offset = f.next + moved;
        let code = f.code;
        self.jumped(moved != 0)?;
        self.finish(v, offset)?;
        let of = &self.state.code.functions[code as usize];
        let i = of.at(offset).ok_or(Fault::NoBytecode { code: of.number, offset })?;
        self.state.steps += 1;
        let f = self.state.frame()?;
        f.last = Some(i);
        f.next = i.next as i64;
        f.was = f.acc;
        self.eyes.at(&mut self.state);
        if i.is_head {
            self.eyes.head(&mut self.state, i.offset);
        }
        let has_context = self.state.code.names[i.name as usize].scope.is_some();
        let context = if has_context { self.varint()? } else { 0 };
        self.execute(i, if context == 0 { None } else { Some(holder_of_scope(context)?) })
    }
    /// What a jump found whose question nobody can answer: the next step shows which way it went.
    pub(super) fn way_taken(&mut self, i: &Instruction) -> bool {
        let next = varint(self.steps.part(self.at, LONGEST)).map_or(0, |(head, _)| head);
        let has_moved = next % 4 == 0 && zigzag(next / 4 / 2) != 0;
        has_moved != self.state.code.names[i.name as usize].is_not
    }
    // A wrong table of what is true shows nowhere else: V8 does not write down what a jump asks.
    fn jumped(&mut self, has_moved: bool) -> Result<(), Fault> {
        let f = self.state.frame()?;
        let (acc, is_unsure) = (f.acc, f.forms.parents != NONE);
        let Some((i, question)) = f.last.and_then(|i| match i.does {
            Does::JumpIf(question) => Some((i, question?)),
            _ => None,
        }) else {
            return Ok(());
        };
        let s = &mut self.state;
        let v = s.v(acc);
        if is_unsure || v.is_other() {
            return Ok(());
        }
        let answer = match question {
            Question::Itself => s.texts.truth(v),
            Question::Null => matches!(v, Val::Null),
            Question::Undefined => matches!(v, Val::Undefined),
            Question::Nothing => v.is_nothing(),
            Question::Receiver => v.is_ref(),
        };
        let is_right = (answer != s.code.names[i.name as usize].is_not) == has_moved;
        s.decided += is_right as u64;
        s.odd += !is_right as u64;
        Ok(())
    }
    // What the last bytecode of this function gave is known now.
    fn finish(&mut self, given: Option<Val>, offset: i64) -> Result<(), Fault> {
        let between = self.between(offset)?;
        let v = given.unwrap_or(Val::Undefined);
        self.names_are_over(offset)?;
        let f = self.state.frame()?;
        let pending = f.pending.take();
        let last = f.last;
        let what = last.map_or(NONE, |i| self.state.names[i.name as usize]);
        // The function goes on somewhere else, and no jump took it there.
        let f = self.state.frame()?;
        let is_caught = last.is_some_and(|i| offset != f.next && !i.moves && between.is_none());
        if is_caught {
            self.fails()?;
            let s = &mut self.state;
            // Behind `throw x` it is no question whether something was thrown, and it is known what.
            let (by, is_step) = s.thrown.map_or((NONE, false), |thrown| (thrown.node, thrown.is_step));
            if is_step {
                s.nodes.get_mut(by).v = v;
            }
            let node = if by != NONE && s.is_same(s.v(by), v) {
                by
            } else {
                let what = s.words.of("error");
                self.made_of(v, what)
            };
            let f = self.state.frame()?;
            f.acc = node;
            f.call = None;
            self.eyes.caught(&mut self.state, by != NONE && !is_step, by);
        } else if last.is_some_and(|i| self.is_behind_parents(&i)) {
            if offset != self.state.frame()?.next {
                self.builds()?;
            }
            self.state.frame()?.forms.parents = NONE;
        } else if let Some(pending) = pending {
            let node = self.gave(pending, v, what)?;
            let f = self.state.frame()?;
            f.acc = node;
            f.call = None;
        } else if given.is_some() {
            self.compare(v, last.is_some(), what)?;
        }
        let f = self.state.frame()?;
        f.returned = NONE;
        f.failed = None;
        f.entered = false;
        // V8 ran a short store itself, right after the bytecode before it.
        if let Some(slot) = between {
            let acc = f.acc;
            self.put(slot, acc)?;
        }
        Ok(())
    }
    // The jump that asks whether a constructor above is to be called
    fn is_behind_parents(&self, i: &Instruction) -> bool {
        self.state.top().is_some_and(|f| f.forms.parents != NONE)
            && self.state.code.names[i.name as usize].text.starts_with("JumpIfTrue")
    }
    fn compare(&mut self, v: Val, has_last: bool, what: u32) -> Result<(), Fault> {
        let acc = self.state.frame()?.acc;
        self.is_seen(acc, v);
        let s = &mut self.state;
        let acc = s.frame()?.acc;
        let mine = s.v(acc);
        let same = s.is_same(mine, v);
        // The trace has only the beginning of a long text, and now it is known whole.
        if let (true, Val::Text(_), Val::Cut(n)) = (same, mine, v) {
            let id = s.cuts[n as usize].id as Holder;
            set(&mut s.by_text, id, mine);
        }
        if has_last && !v.is_other() && !mine.is_other() {
            s.compared += 1;
            s.odd += !same as u64;
        }
        if same {
            return Ok(());
        }
        let is_known =
            mine.is_other() && !s.nodes.args(acc).is_empty() && !matches!(s.nodes.get(acc).op, Op::Cell | Op::Call);
        let node = if is_known { s.nodes.with_value(acc, v) } else { s.given(v, what) };
        s.frame()?.acc = node;
        Ok(())
    }
    // Gives the register that it stored into.
    fn between(&self, offset: i64) -> Result<Option<Slot>, Fault> {
        let f = self.state.top().ok_or(Fault::Outside)?;
        if offset == f.next || f.last.is_some_and(|i| i.moves) {
            return Ok(None);
        }
        let i = self.state.function(f).at(f.next).filter(|i| i.next as i64 == offset);
        Ok(i.and_then(|i| match i.does {
            super::code::Does::PutShort(slot) => Some(slot),
            _ => None,
        }))
    }
}
pub(super) fn set(list: &mut Vec<Val>, id: u32, v: Val) {
    let at = id as usize;
    if at >= list.len() {
        list.resize(at + 1, Val::Undefined);
    }
    list[at] = v;
}
