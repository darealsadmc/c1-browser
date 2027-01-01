//! Where an instruction begins.

use super::super::counted::counted_from;
use super::super::cutting::{interpreter_among, Loops, Site};
use super::super::dispatch::{Kind, Paths};
use super::super::kept::{self, About, MadeOfProgram};
use super::super::names::{place_name, PlaceName, Program, Unit};
use super::super::node::{Node, Op, N, NONE};
use super::super::place::{Place, Set};
use super::super::remembered::is_memory;
use super::super::state::{Object, State};
use super::super::values_before::Name as ValueName;
use super::around::Began;
use super::close::Ending;
use super::order::InOrder;
use super::{Lift, Moving, Parent, Position, Rule, Run, SinceEnd, Step, Stretch, Waiting};
use crate::lifted::{self, Things};
use crate::value::Val;
use std::collections::{HashMap, HashSet};
use std::num::NonZeroU32;
use std::rc::Rc;

const MOST_COUNTERS: usize = 1000; // Addresses of a run by which its position is found

/// Every moment at which a number read from memory picks code, whether it is the place that was found or not
#[derive(Default)]
pub(super) struct Selections {
    pub paths: Paths,
    pub claimed: Set<u32>,
    pub loops: Loops,
}

impl Lift<'_> {
    /// A number picked code here. Says whether an instruction began with it.
    pub(super) fn offer(&mut self, s: &mut State, kind: Kind, value: N) -> bool {
        let reads = self.selections.paths.reads(s, value);
        let Some((first, _)) = reads.first().copied() else { return false };
        if kind == Kind::Compare && self.chosen.checks.contains(&self.site(s)) {
            return false;
        }
        // Of a chain of comparisons with one number only the first counts.
        if kind == Kind::Compare && !self.selections.claimed.insert(s.nodes.serial_of(first)) {
            return false;
        }
        if !self.chosen.places.contains(&(kind, self.site(s))) {
            return false;
        }
        let mut read = value;
        for n in self.chosen.path.iter() {
            let args = s.nodes.args(read);
            read = args.get(*n as usize).copied().unwrap_or(NONE);
            if read == NONE {
                return false;
            }
        }
        if s.nodes.get(read).op != Op::Cell || !is_memory(s, read) {
            return false;
        }
        let Unit { program, address } = self.unit_at(s, read);
        let object = s.v(s.nodes.arg(read, 0));
        if let (Program::Pieces(_), Some(id)) = (program, s.id_of(object)) {
            Rc::make_mut(&mut self.part_of).insert(id, program);
        }
        self.select(s, value, read, program, address, object, s.v(value));
        true
    }
    /// The place that calls the handlers is known, see call_sites.rs.
    pub(super) fn select_by_call(&mut self, s: &mut State) {
        let Some(by) = self.chosen.by_call.as_ref().filter(|by| by.site == self.site(s)) else { return };
        let Some((of, frame, i)) = s.top().and_then(|f| Some((s.function(f), f, f.last?))) else { return };
        let called = of.register(&i, 0).ok().and_then(|slot| frame.register(slot)).map(|held| held.node);
        let key = match by.position {
            Position::Register(slot) => frame.register(slot).map(|held| held.node),
            Position::Entry(id, _, key) => self.moved.holder.or(id).and_then(|id| s.peek(s.object_with(id), key)),
        };
        let (Some(value), Some(key)) = (called, key) else { return };
        let Some(id) = s.id_of(s.v(value)).filter(|_| s.is_code(s.v(value))) else { return };
        if !matches!(s.v(key), Val::Number(_)) {
            return;
        }
        // Nothing moved the position: the instruction before put this handler in place, so it belongs to that one.
        if self.moved.has_stayed && self.step.is_some() {
            self.moved.joined += 1;
            return;
        }
        self.moved.has_stayed = true;
        self.moved.position = Some(key);
        let name = by.names.as_ref().and_then(|names| names.get(&id).copied()).unwrap_or(id);
        let next = self.moved.opcodes.len() as u32;
        let opcode = Val::Number(f64::from(*self.moved.opcodes.entry(name).or_insert(next)));
        let memory = s.object_with(by.program);
        let list = s.constant(memory);
        let read = s.add(Node::two(Op::Cell, list, key, opcode));
        self.select(s, value, read, Program::Object(by.program), key, memory, opcode);
        self.picked(s, value, NONE);
    }
    /// Whether this write moves the position of such a place
    pub(super) fn moves_in(&mut self, s: &mut State, object: Val, key: Val) {
        let Some(Position::Entry(id, what, slot)) = self.chosen.by_call.as_ref().map(|by| by.position) else { return };
        let Some(Object { id: of, what_word, .. }) = s.object(object).copied() else { return };
        let is_it = if let Some(id) = id { of == id } else { what_word == what };
        // `m[1.5]` and `m['1.5']` are one place, but the reader of values tells them apart, and so does this.
        let is_same = matches!(key, Val::Number(_)) == matches!(slot, Val::Number(_)) && s.key(key) == s.key(slot);
        if is_it && is_same {
            self.moved.holder = Some(of);
            self.moved.has_stayed = false;
        }
    }
    // An instruction begins. `value` is what picked its code, `read` how that was read at the address `key`.
    #[allow(clippy::too_many_arguments)]
    fn select(&mut self, s: &mut State, value: N, read: N, program: Program, key: N, memory: Val, opcode: Val) {
        let Val::Number(pc) = s.v(key) else { return };
        if self.is_first {
            self.about.functions.refuse_running(s);
            self.incoming.stands_at(s, key);
        }
        // Behind a call that left the VM, the interpreter that runs now is another one.
        let frame = self.run.map(|run| self.runs[run].frame).filter(|_| self.step.is_some());
        let from = frame.and_then(|id| s.frames.iter().position(|f| f.id == id));
        let entered = from.and_then(|from| (from + 1..s.frames.len()).find(|n| s.frames[*n].forms.outside));
        // Without a loop the handlers call each other, all inside the first of them.
        let first = from.unwrap_or(0).max(entered.unwrap_or(0));
        let running: Vec<(u32, Option<u32>)> =
            s.frames[first..].iter().map(|f| (f.code, f.last.map(|i| i.offset))).collect();
        let loops = &mut self.selections.loops;
        let found = interpreter_among(&running, &self.chosen.heads, false, |f| loops.of(s.code, f).to_vec());
        let is_top = !self.chosen.heads.is_empty() || from.is_none() || entered.is_some();
        let outer = found.map_or(if is_top { s.frames.len() - 1 } else { first }, |n| first + n);
        let outer_id = s.frames[outer].id;
        let guests: Vec<u64> = entered.map_or(Vec::new(), |n| s.frames[n..].iter().map(|f| f.id).collect());
        let parent = match (&self.step, &self.stretch, self.run) {
            (Some(step), Some(stretch), Some(run)) if entered.is_some() => Some(Parent {
                run,
                step: step.n,
                stretch: step.stretches.len(),
                call: stretch.calls.len(),
                callee: self.leaving,
                through: self.through,
            }),
            _ => None,
        };
        if parent.is_some() {
            let next = self.runs.len();
            self.stretch_mut().parents.push(next);
            for n in entered.filter(|_| self.is_first).unwrap_or(s.frames.len())..s.frames.len() {
                self.about.copies.is_guest(s.function(&s.frames[n]));
            }
            self.pause(s, guests.clone());
        } else if self.run.is_some_and(|n| self.runs[n].kept.program != program || self.runs[n].frame != outer_id) {
            self.finish(s, Ending::Open);
        }
        if self.step.is_some() {
            self.close(s, &Ending::Next(read));
            if let Some(step) = &mut self.step {
                step.out.next = Some(pc);
            }
            self.push();
        }
        if self.run.is_none() {
            self.begin_run(s, key, program, memory, outer, entered, parent);
        }
        let run = self.run.unwrap_or_default();
        if self.is_first {
            let counted = counted_from(&s.nodes, key, false);
            let places = [Moving::Yes, Moving::Fresh].map(|moving| self.position_of(s, key, moving));
            let [at, home] = places.map(|n| n.map(|n| s.nodes.get(n).cell).filter(|cell| cell.is_some()));
            let run = &mut self.runs[run];
            if run.counters.len() < MOST_COUNTERS {
                run.counters.push(counted);
            }
            run.fetches += 1;
            for (all, cell) in [(&mut run.positions, at), (&mut run.homes, home)] {
                if let Some(cell) = cell {
                    let count = all.get(cell).copied().unwrap_or(0);
                    all.set(cell, count + 1);
                }
            }
        }
        let kind = self.text_of(s, opcode);
        let opcode = self.value(s, opcode);
        let read_value = self.value(s, s.v(read));
        self.step = Some(Step {
            read,
            pc,
            opcode: kind,
            n: self.total,
            out: lifted::Step {
                kind,
                opcode,
                read: Some(read_value),
                pc,
                next: None,
                run,
                at: s.steps as f64,
                from: None,
                puts: Vec::new(),
                stretches: Box::default(),
            },
            stretches: Vec::new(),
        });
        self.begins_step(pc, kind, run, s.steps);
        self.has_formulas = self.is_first || self.total < self.most_formulas;
        if !self.is_first && self.has_formulas {
            self.adds_address(s, read, run);
        }
        self.total += 1;
        self.stretch = Some(Stretch::new(None, None, HashMap::new()));
        self.same_as.clear();
        if self.is_first {
            self.about.each_step.begins();
        }
        let moving = self.about.moving;
        if moving != Moving::No {
            let position = self.position_of(s, key, moving);
            self.stand(s, position);
        }
        self.opcode_node = value;
        if self.is_first {
            self.about.rewritten.begins(program, pc);
        }
        let is_known = !self.is_first
            && self.chosen.by_call.is_none()
            && moving == Moving::No
            && !self.about.rewritten.has(program);
        self.keyed = is_known.then(|| counted_from(&s.nodes, key, false));
        // The numbers of this instruction stay known as what they are; everything else is now what was there before.
        let about = About {
            run: self.runs[run].kept.clone(),
            value,
            read,
            key,
            origin: self.keyed,
            position: self.written,
            now: self.total as u64,
        };
        let by = self.kept.of_instruction(s, &self.about.names, about);
        self.cut(s, Rule::Instruction(Box::new(by)));
    }
    /// Everything but what `rule` keeps is from now on what was there before.
    pub(super) fn cut(&mut self, s: &mut State, rule: Rule) {
        self.last_rule += 1;
        let waiting: Vec<u32> = self.waiting.iter().map(|one| one.rule).collect();
        self.rules.retain(|n, _| waiting.contains(n));
        self.rules.insert(self.last_rule, rule);
        s.cut_keeping(self.last_rule, |s, rule, node| self.keeps_by(s, rule, node, Place::NONE));
    }
    pub(super) fn keeps_by(&mut self, s: &mut State, rule: u32, node: N, cell: Place) -> bool {
        match self.rules.get_mut(&rule) {
            None => false,
            Some(Rule::Node(only)) => *only == node,
            Some(Rule::Instruction(by)) => {
                let super::About { names, rewritten, pieces, .. } = &mut *self.about;
                let mut tables = kept::Tables { names, pieces, rewritten };
                self.kept.keeps(s, &mut tables, by, node, cell)
            }
        }
    }
    fn begin_run(
        &mut self,
        s: &mut State,
        key: N,
        program: Program,
        memory: Val,
        outer: usize,
        entered: Option<usize>,
        parent: Option<Parent>,
    ) {
        let index = self.runs.len();
        let (values, newest) = entered.map(|n| (s.frames[n].given.clone(), s.frames[n].newest)).unzip();
        let first = entered.unwrap_or(s.frames.len());
        if let Some(f) = s.frames.get(first) {
            self.started.insert(f.id, index);
        }
        s.frames[first..].iter_mut().for_each(|f| f.forms.outside = false);
        let names = &self.about.names;
        self.outside.begin(|cell| names.runs_of(cell.holder()).contains(&(index as i64)));
        self.counter = self.upcoming;
        let frame = s.frames[outer].id;
        let all: Vec<(ValueName, N)> = self.outside.iter().collect();
        let home = self.position_of(s, key, Moving::Fresh).map(|n| s.nodes.get(n).cell).filter(|cell| cell.is_some());
        let began = Began { outer, entered: entered.filter(|_| parent.is_some()).map(|n| s.frames[n].id) };
        let mut run = Run {
            home,
            memory,
            kept: kept::Run {
                program,
                pc: self.first_position(s, key, index),
                by: self.about.factors.get(index).copied().unwrap_or(1.0),
                as_written: Rc::new(HashSet::new()),
            },
            is_child: parent.is_some(),
            parent,
            frame,
            entry: if let Val::Number(pc) = s.v(key) { pc } else { 0.0 },
            from: s.steps,
            until: None,
            values,
            brought: entered.and_then(|n| s.frames[n].brought),
            newest,
            made: self.made_in.iter().filter(|(_, by)| **by == frame).map(|(id, _)| *id).collect(),
            before: s.newest,
            gave: Val::Undefined,
            got: Val::Undefined,
            end: None,
            scopes: InOrder::default(),
            things: Things::default(),
            written: HashSet::new(),
            outputs: InOrder::default(),
            lengths: HashMap::new(),
            unsaid: Vec::new(),
            said: Vec::new(),
            constants: Vec::new(),
            named: Vec::new(),
            ahead: Vec::new(),
            calls: Vec::new(),
            position: None,
            handlers: Val::Undefined,
            looks: 0,
            wholes: HashSet::new(),
            homes: InOrder::default(),
            positions: InOrder::default(),
            fetches: 0,
            counters: Vec::new(),
            began: None,
            goes_on: None,
            around: self.around(s, &all, &began),
        };
        run.around.brought = entered.map_or(Vec::new(), |n| s.frames[n].forms.brought.clone());
        for (name, node) in &all {
            let (name, node) = (*name, *node);
            if self.is_unsaid(s, node) {
                run.unsaid.push(name);
            }
            if self.inputs.is_open(s, node) {
                continue;
            }
            let is_said = self.inputs.is_said(s, node);
            if is_said {
                run.said.push(name);
            }
            // Numbers that its code sets, and the length of the program.
            let is_number = matches!(s.v(node), Val::Number(_));
            if is_number && (is_said || super::super::names::is_length_of(s, node, program)) {
                run.constants.push(name);
            }
            if super::super::from_input::is_standard_object(s, node) {
                run.named.push(name);
            }
        }
        let of_name = |name: &ValueName| match name {
            ValueName::Of(word, key) => Some(PlaceName::Variable(*word, *key)),
            ValueName::Register(function, register) => Some(PlaceName::Register(*function, *register)),
            ValueName::Cell(_) => None,
        };
        run.kept.as_written = Rc::new(run.said.iter().filter_map(of_name).collect());
        // What a function of the program was called with can be something else in the next call.
        if !run.is_child && !self.about.rewritten.has(program) {
            let mut made = MadeOfProgram::new(run.kept.clone(), self.keyed);
            let super::About { names, rewritten, pieces, .. } = &mut *self.about;
            let mut tables = kept::Tables { names, pieces, rewritten };
            let is_there = |(_, node): &&(ValueName, N)| made.has(s, &mut tables, *node);
            run.ahead = all.iter().filter(is_there).map(|(name, _)| *name).collect();
        }
        if self.is_first && !run.is_child {
            run.goes_on = self.goes_on(s, &mut run, outer, key);
        }
        self.runs.push(run);
        self.run = Some(index);
        // Only now it is known which object is the program.
        if self.is_first && index == 0 {
            let asks = self.program_asked();
            self.about.before.end(s, &|s, v, _| asks.is(s, v));
        }
    }
    // The variable that is the position, as far as it is known when a run begins
    fn first_position(&mut self, s: &mut State, key: N, index: usize) -> Option<PlaceName> {
        let moving = self.about.moving;
        if moving != Moving::No {
            let at = self.position_of(s, key, moving).unwrap_or(key);
            if let Some(name) = place_name(s, &self.about.names, at) {
                return Some(name);
            }
        }
        let by_call = self.chosen.by_call.as_ref().filter(|_| !self.is_first);
        let own = by_call.and_then(|_| place_name(s, &self.about.names, key));
        own.or_else(|| self.about.counters.get(index).copied().flatten())
    }
    // Something was done while no instruction ran. What the loop does before its first one is a part of it.
    pub(super) fn was_busy(&mut self, s: &State) {
        let Some(SinceEnd { run, is_busy, .. }) = &mut self.since_end else { return };
        let code = self.runs[*run].began.map(|(_, code)| code);
        *is_busy |= !s.frames.iter().any(|f| Some(f.code) == code);
    }
    // Whether a run goes on where the last one stopped, and nothing was done in between but to call the interpreter
    // again: the beginnings of the loops around it that were passed on the way. Nothing if it is a run of its own.
    fn goes_on(&self, s: &State, run: &mut Run, outer: usize, key: N) -> Option<Vec<Site>> {
        let caller = outer.checked_sub(1).map(|n| (s.frames[n].id, s.frames[n].code));
        let began = (caller.map(|(id, _)| id), s.frames[outer].code);
        run.began = Some(began);
        let since = self.since_end.as_ref()?;
        let last = &self.runs[since.run];
        let node = s.nodes.get(counted_from(&s.nodes, key, false).node);
        let is_same = last.began == Some(began) && last.kept.program == run.kept.program;
        if !is_same || since.is_busy || node.op != Op::Cell || !node.cell.is_some() {
            return None;
        }
        let (_, code) = caller?;
        let own: Vec<Site> = since.heads.iter().copied().filter(|(function, _)| *function == code).collect();
        (!own.is_empty()).then_some(own)
    }

    // ---- The end of an instruction and of a run
    pub(super) fn push(&mut self) {
        let Some(step) = self.step.take() else { return };
        if !self.is_first && step.n < self.most_formulas {
            self.steps.push(lifted::Step { stretches: step.stretches.into(), ..step.out });
            self.step_at.resize(self.step_at.len().max(step.n + 1), None);
            self.step_at[step.n] = NonZeroU32::new(self.steps.len() as u32);
        }
    }
    pub(super) fn finish(&mut self, s: &mut State, ending: Ending) {
        let Some(run) = self.run.filter(|_| self.step.is_some()) else { return };
        self.close(s, &ending);
        self.push();
        self.ended = Some(run);
        self.runs[run].until = Some(s.steps);
        if self.is_first {
            self.since_end = Some(SinceEnd { run, heads: Vec::new(), is_busy: false });
        }
        (self.step, self.stretch, self.run) = (None, None, None);
    }
    // An instruction called a function that runs the interpreter again: a run inside a run.
    fn pause(&mut self, s: &mut State, left: Vec<u64>) {
        s.set_aside();
        let (Some(run), Some(step), Some(stretch)) = (self.run.take(), self.step.take(), self.stretch.take()) else {
            return;
        };
        let Lift { opcode_node, handler, counter, keyed, last_rule: rule, .. } = *self;
        self.waiting.push(Waiting { run, step, stretch, opcode_node, handler, counter, keyed, left, rule });
    }
    pub(super) fn resume(&mut self, s: &mut State) -> Vec<u64> {
        let Some(one) = self.waiting.pop() else { return Vec::new() };
        s.go_on();
        self.has_formulas = self.is_first || one.step.n < self.most_formulas;
        (self.run, self.step, self.stretch) = (Some(one.run), Some(one.step), Some(one.stretch));
        (self.opcode_node, self.handler, self.counter, self.keyed) =
            (one.opcode_node, one.handler, one.counter, one.keyed);
        one.left
    }
    /// The run in which an input or a function of the program is asked for
    pub(super) fn starts_again(&self, s: &State, run: usize, code: u32) -> bool {
        let number = s.code.functions[code as usize].number;
        self.about.is_apart
            || match self.runs[run].kept.pc {
                None => true,
                Some(PlaceName::Register(function, _)) => function == number,
                Some(_) => false,
            }
    }
    /// An opcode or another value as its text
    pub(super) fn text_of(&mut self, s: &mut State, v: Val) -> lifted::Id {
        if let Some(id) = s.id_of(v) {
            return self.all.word(&format!("[{id}]"));
        }
        let text = s.texts.text_of(v);
        let units = s.texts.units(text);
        self.all.text_of(units)
    }
}
