//! Which values of an interpreter came in, or were made of something that came in: what a function was called with
//! before the VM began, everything in such an object, what is calculated from it, and what is found with it. The
//! program of the VM can come in the same way and does not count. What an input only decides, by a branch, is not
//! followed.

use super::book::Book;
use super::counted::counted_from;
use super::node::{Op, N, NONE};
use super::place::{Holder, Place, Set, Table};
use super::state::{Frame, State};
use super::unproven::IsProgram;
use super::words::What;
use crate::formula::builtin::{is_function_of_language, is_standard};
use crate::value::Val;
use std::collections::HashSet;

/// Where a value came in
#[derive(Clone, Copy, Debug)]
pub enum Source {
    Nowhere,
    Outside,
    /// It was read out of this object, which may turn out to be the program.
    Of(Val),
}
impl PartialEq for Source {
    fn eq(&self, other: &Source) -> bool {
        match (self, other) {
            (Source::Nowhere, Source::Nowhere) | (Source::Outside, Source::Outside) => true,
            (Source::Of(Val::Object(a)), Source::Of(Val::Object(b)))
            | (Source::Of(Val::Cut(a)), Source::Of(Val::Cut(b))) => a == b,
            _ => false,
        }
    }
}
#[derive(Default)]
pub struct FromInput {
    registers: Table<(u64, u32), Source>,
    cells: Table<Place, Source>,
    within: Table<Holder, Table<Place, Val>>, // What was put into an object before the VM ran
    known: Book<Source>,
    inside: HashSet<u64>, // Runs of functions that got arguments, or that run inside of one that did
    passed: Book<()>,
    position: Option<Place>, // Where the address of the instruction that runs lies
}
impl FromInput {
    pub fn has(&mut self, s: &State, is_program: &IsProgram, n: N) -> bool {
        let source = self.source_of(s, is_program, n);
        is_in(s, is_program, source)
    }
    /// Whether the outermost call was made with this value.
    pub fn was_passed(&self, n: N) -> bool {
        self.passed.get(n).is_some()
    }
    pub fn source_of(&mut self, s: &State, is_program: &IsProgram, n: N) -> Source {
        if n == NONE {
            return Source::Nowhere;
        }
        if let Some(known) = self.known.get(n) {
            return known;
        }
        let node = s.nodes.get(n);
        match node.op {
            Op::Given => return Source::Outside, // Nobody knows where it comes from
            Op::Const => return Source::Nowhere,
            Op::Reg => return self.registers.get(&(node.frame(), node.q)).copied().unwrap_or(Source::Nowhere),
            _ => {}
        }
        let source = self.find(s, is_program, n);
        self.known.set(n, source);
        source
    }
    fn find(&mut self, s: &State, is_program: &IsProgram, n: N) -> Source {
        let node = *s.nodes.get(n);
        if node.op != Op::Cell {
            return if is_answer(s, n) { Source::Outside } else { self.of_all(s, is_program, n) };
        }
        let [holder, key] = node.args;
        let object = s.v(holder);
        let by_key = self.source_of(s, is_program, key);
        if is_program(s, object, n) {
            return by_key;
        }
        let held = self.cells.get(&node.cell).copied();
        if self.position == Some(node.cell) {
            return held.unwrap_or(Source::Nowhere);
        }
        if is_in(s, is_program, by_key) {
            return Source::Outside;
        }
        let held = held.unwrap_or_else(|| self.source_of(s, is_program, holder));
        if !is_in(s, is_program, held) {
            return Source::Nowhere;
        }
        let is_list = object.is_ref() && s.what(object) != Some(What::Scope);
        if is_list && !matches!(held, Source::Of(_)) {
            Source::Of(object)
        } else {
            held
        }
    }
    fn of_all(&mut self, s: &State, is_program: &IsProgram, n: N) -> Source {
        let mut all = Source::Nowhere;
        for arg in s.nodes.args(n) {
            let source = self.source_of(s, is_program, *arg);
            if !is_in(s, is_program, source) {
                continue;
            }
            if source == Source::Outside || (all != Source::Nowhere && all != source) {
                return Source::Outside;
            }
            all = source;
        }
        all
    }
    /// Two constants were calculated with, `f(7)` and in it `n * 2`: what comes out is no constant if one came in.
    pub fn folded(&mut self, s: &State, is_program: &IsProgram, node: N, a: N, b: N) {
        if self.has(s, is_program, a) || self.has(s, is_program, b) {
            self.known.set(node, Source::Outside);
        }
        if self.was_passed(a) || self.was_passed(b) {
            self.passed.set(node, ());
        }
    }
    pub fn put(&mut self, s: &State, is_program: &IsProgram, frame: u64, register: u32, n: N) {
        let source = self.source_of(s, is_program, n);
        self.registers.insert((frame, register), source);
    }
    /// The same for an entry of an object. `is_outside`: the VM did not run yet.
    pub fn write(&mut self, s: &State, is_program: &IsProgram, cell: Place, [n, object]: [N; 2], is_outside: bool) {
        let source = self.source_of(s, is_program, n);
        self.cells.insert(cell, source);
        let object = s.v(object);
        if !is_outside || !object.is_ref() || s.what(object) == Some(What::Scope) {
            return;
        }
        if let Some(id) = s.id_of(object) {
            self.within.entry(id).or_default().insert(cell, s.v(n));
        }
    }
    // What is in it came in too, and what is in that.
    fn pass(&mut self, s: &State, object: Val) {
        let (mut seen, mut left) = (Set::<Holder>::default(), vec![object]);
        while let Some(v) = left.pop() {
            let Some(id) = s.id_of(v).filter(|id| seen.insert(*id)) else { continue };
            for (place, v) in self.within.get(&id).into_iter().flatten() {
                self.cells.insert(*place, Source::Outside);
                left.push(*v);
            }
        }
    }
    /// A function of the script begins. `is_outside`: the VM did not run yet. What the outermost call with arguments
    /// got came in. A call inside of it is work of the interpreter, which hands its own memory around the same way:
    /// there each value is what it was. `caller`: the run that called it.
    pub fn enter(
        &mut self,
        s: &mut State,
        is_program: &IsProgram,
        frame: &Frame,
        caller: Option<u64>,
        is_outside: bool,
    ) {
        let is_inside = caller.is_some_and(|id| self.inside.contains(&id));
        let passed = || frame.passed.iter().enumerate().skip(1).filter(|(_, node)| **node != NONE);
        if is_inside || passed().any(|(_, node)| !is_standard_object(s, *node)) {
            self.inside.insert(frame.id);
        }
        let is_given = is_outside && !is_inside;
        for (n, node) in passed() {
            let register = s.function(frame).argument(n - 1);
            let source = if is_given { Source::Outside } else { self.source_of(s, is_program, *node) };
            self.registers.insert((frame.id, register), source);
            if is_given {
                self.known.set(*node, Source::Outside);
                self.passed.set(*node, ());
                self.pass(s, s.v(*node));
            }
        }
    }
    /// An opcode was read at `key`. Which instruction comes next is asked where the program goes on, so on this way its
    /// address is known, whatever it was calculated from and wherever it lies.
    pub fn stands_at(&mut self, s: &State, key: N) {
        let n = counted_from(&s.nodes, key, true).node;
        let node = s.nodes.get(n);
        self.position = None;
        match node.op {
            Op::Reg => _ = self.registers.insert((node.frame(), node.q), Source::Nowhere),
            Op::Cell if node.cell.is_some() => {
                self.cells.insert(node.cell, Source::Nowhere);
                self.position = Some(node.cell);
            }
            _ => return,
        }
        self.known.set(n, Source::Nowhere);
        self.known.set(key, Source::Nowhere);
    }
    pub fn swept(&mut self, s: &State) {
        self.known.swept(&s.nodes);
        self.passed.swept(&s.nodes);
    }
}
pub(super) fn is_in(s: &State, is_program: &IsProgram, source: Source) -> bool {
    match source {
        Source::Nowhere => false,
        Source::Outside => true,
        Source::Of(object) => !is_program(s, object, NONE),
    }
}
/// What a function that is not of the language said: the next time it may say something else, such as Date.now().
fn is_answer(s: &State, n: N) -> bool {
    let Some(call) = s.nodes.call(n).filter(|call| s.nodes.get(n).op == Op::Call && !call.is_pure) else {
        return false;
    };
    let of = if call.callee == NONE { Val::Undefined } else { s.v(call.callee) };
    s.is_native(of) && !s.v(n).is_ref() && !is_function_of_language(s.about(of))
}
/// `Math` in `(function (m) { … })(Math)`: the script itself says which object it is.
pub(super) fn is_standard_object(s: &mut State, n: N) -> bool {
    let node = *s.nodes.get(n);
    if node.op != Op::Cell || !node.v.is_ref() {
        return false;
    }
    let [object, key] = node.args;
    s.about(s.v(object)) == "global"
        && s.nodes.get(key).op == Op::Const
        && matches!(s.v(key), Val::Text(n) if is_standard(&String::from_utf16_lossy(s.texts.units(n))))
}
