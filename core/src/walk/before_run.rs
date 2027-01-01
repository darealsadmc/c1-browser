//! What an interpreter set up before the first instruction of its program ran: src/before-run.js. Which places got
//! something that it made itself, and which got what its own code says, so that every other run begins with the same.

use super::book::Book;
use super::from_input::{is_in, FromInput, Source};
use super::node::{Kind, Op, N, NONE};
use super::place::{Holder, Key, Place, Table};
use super::state::{Frame, State};
use super::unproven::IsProgram;
use super::words::What;
pub use crate::before::Passed;
use crate::before::{Object, Put};
use crate::value::Val;
use std::collections::{HashMap, HashSet};

/// A place of the interpreter
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Spot {
    Cell(Place),
    /// By the number of its function
    Register(u32, u32),
}
// What is known of a place
const OWN: u8 = 1; // Every write to it was seen, and it holds nothing that came in
const FIXED: u8 = 2; // Its value stands in the code
const OF_CODE: u8 = 4; // What the code of the page worked out of its own numbers alone
const WRITTEN: u8 = 8; // Something was put into it

#[derive(Default)]
pub struct BeforeRun {
    cells: Table<Holder, HashMap<Key, u8>>,
    registers: HashMap<(u32, u32), u8>,
    of_code: HashSet<(u64, u32)>, // The registers of each call that hold what the code worked out
    asked: Book<bool>,
    made: HashSet<Holder>,                           // Objects that the code made
    passed: HashMap<Holder, Vec<u64>>,               // An object that an outermost call got -> these calls
    literals: HashSet<Holder>,                       // Stand in the code with all that is in them, `{ PC: 4 }`
    maps: HashSet<Holder>,                           // Nobody used them so far
    choosing: HashMap<u64, Vec<(u32, Vec<Source>)>>, // A call -> place in the code -> what decided about a way there
    chosen: HashMap<Spot, Vec<u64>>,                 // The calls of these that ran when it was written to
    around: Vec<u64>,                                // Those that the program runs in
    running: Vec<u64>,                               // All calls that the program runs in
    brought: HashMap<u64, Vec<Val>>,                 // A call that the script itself makes -> what it was made with
    held: HashMap<Holder, Vec<Holder>>,              // All that ever lay in an object, and its copies
    within: HashMap<Holder, Holder>, // Stands in a literal, `{ a: [1] }`, or is a copy -> what it is out of
    lost: HashSet<Holder>,           // A function of the browser got it
    deciding: HashMap<u64, HashSet<u32>>, // A call -> the places in it where an input decided
}
fn add<T: PartialEq>(all: &mut Vec<T>, one: T) {
    if !all.contains(&one) {
        all.push(one);
    }
}
fn is_index(s: &mut State, key: Val) -> bool {
    match key {
        Val::Number(_) => true,
        Val::BigInt(n) => !s.texts.big_of(n).is_below(),
        Val::Text(n) => {
            let units = s.texts.units(n);
            !units.is_empty() && units.iter().all(|u| (48..58).contains(u))
        }
        _ => false,
    }
}
// `[...list]`, `list.slice()`: the list that is copied as it is.
fn copied_by(s: &State, call: N) -> N {
    let Some(about) = s.nodes.call(call) else { return NONE };
    let args = s.nodes.args(call);
    if s.words.text(about.name) == "fresh" {
        let is_spread = about.kind == Kind::List && args.len() == 1 && s.nodes.get(args[0]).op == Op::Spread;
        return if is_spread { s.nodes.arg(args[0], 0) } else { NONE };
    }
    let callee = if about.callee == NONE { Val::Undefined } else { s.v(about.callee) };
    match (s.is_native(callee), s.about(callee), args) {
        (true, "slice" | "concat", [list]) | (true, "from", [_, list]) => *list,
        _ => NONE,
    }
}
impl BeforeRun {
    fn choosing_now(&self, s: &State) -> Vec<u64> {
        if self.choosing.is_empty() {
            return Vec::new();
        }
        s.frames.iter().map(|f| f.id).filter(|id| self.choosing.contains_key(id)).collect()
    }
    fn flags(&self, spot: Spot) -> u8 {
        match spot {
            Spot::Cell(cell) => self.cells.get(&cell.holder()).and_then(|all| all.get(&cell.key())),
            Spot::Register(function, register) => self.registers.get(&(function, register)),
        }
        .copied()
        .unwrap_or(0)
    }
    fn flags_mut(&mut self, spot: Spot) -> &mut u8 {
        match spot {
            Spot::Cell(cell) => self.cells.entry(cell.holder()).or_default().entry(cell.key()).or_default(),
            Spot::Register(function, register) => self.registers.entry((function, register)).or_default(),
        }
    }
    /// `register` of the function that runs now or, as `frame`, of the one that was just called
    pub fn put(
        &mut self,
        s: &mut State,
        input: &mut FromInput,
        is_program: &IsProgram,
        [frame, function]: [u64; 2],
        register: u32,
        node: N,
    ) {
        if self.is_of_node(s, input, node) {
            self.of_code.insert((frame, register));
        } else {
            self.of_code.remove(&(frame, register));
        }
        self.gets(s, input, is_program, Spot::Register(function as u32, register), node);
    }
    fn gets(&mut self, s: &mut State, input: &mut FromInput, is_program: &IsProgram, spot: Spot, node: N) {
        self.unpacks(s, node);
        let is_given = input.has(s, is_program, node);
        let choosing = self.choosing_now(s);
        if choosing.is_empty() {
            self.chosen.remove(&spot);
        } else {
            self.chosen.insert(spot, choosing);
        }
        let is_fixed = !is_given && s.is_fixed(node);
        let is_of_code = self.is_of_node(s, input, node);
        let flags = self.flags_mut(spot);
        *flags &= WRITTEN;
        *flags |= OWN * u8::from(!is_given) | FIXED * u8::from(is_fixed) | OF_CODE * u8::from(is_of_code);
    }
    // Also what came in in an object, but nothing that a function was called with itself: `run({ size: 7 }, 5)`.
    fn is_of_node(&mut self, s: &State, input: &FromInput, n: N) -> bool {
        if n == NONE || input.was_passed(n) {
            return false;
        }
        let node = *s.nodes.get(n);
        match node.op {
            Op::Const => return true,
            Op::Reg => return self.of_code.contains(&(node.frame(), node.q)),
            Op::Cell => return self.flags(Spot::Cell(node.cell)) & OF_CODE != 0 || self.is_in_literal(node.cell),
            op if !op.is_calculation() => return false,
            _ => {}
        }
        if let Some(known) = self.asked.get(n) {
            return known;
        }
        let is_it = s.nodes.args(n).iter().all(|arg| self.is_of_node(s, input, *arg));
        self.asked.set(n, is_it);
        is_it
    }
    pub fn write(
        &mut self,
        s: &mut State,
        input: &mut FromInput,
        is_program: &IsProgram,
        cell: Place,
        [node, object, key]: [N; 3],
    ) {
        let (id, inner) = (s.id_of(s.v(object)), s.id_of(s.v(node)));
        self.holds(id, inner);
        self.gets(s, input, is_program, Spot::Cell(cell), node);
        *self.flags_mut(Spot::Cell(cell)) |= WRITTEN;
        if let (Some(id), true) = (id, is_index(s, s.v(key))) {
            *self.flags_mut(Spot::Cell(State::length_cell(id))) &= !FIXED;
        }
    }
    fn unpacks(&mut self, s: &State, n: N) {
        if n != NONE && s.nodes.get(n).op == Op::Cell {
            let node = s.nodes.get(n);
            self.finds(s, node.cell, node.v);
        }
    }
    /// What lies in a place. V8 makes the lists in a literal together with it, so nothing tells of them before.
    pub fn finds(&mut self, s: &State, place: Place, v: Val) -> bool {
        let Some(id) = s.id_of(v) else { return false };
        if self.made.contains(&id) || self.lost.contains(&id) || !self.is_in_literal(place) {
            return false;
        }
        self.made.insert(id);
        self.literals.insert(id);
        self.within.insert(id, place.holder());
        add(self.held.entry(place.holder()).or_default(), id);
        true
    }
    fn copies(&mut self, from: Holder, to: Holder) {
        if from != to {
            let known = self.cells.get(&from).cloned().unwrap_or_default();
            let own = self.cells.entry(to).or_default();
            known.into_iter().for_each(|(key, flags)| *own.entry(key).or_default() |= flags);
        }
        if self.literals.contains(&from) {
            self.literals.insert(to);
        }
        self.made.insert(to);
        self.within.insert(to, from);
        self.holds(Some(from), Some(to));
    }
    fn holds(&mut self, holder: Option<Holder>, inner: Option<Holder>) {
        if let (Some(holder), Some(inner)) = (holder, inner) {
            add(self.held.entry(holder).or_default(), inner);
        }
    }
    /// A new list is empty, and what a function of the browser gets can hold anything afterwards.
    pub fn call(&mut self, s: &mut State, input: &mut FromInput, is_program: &IsProgram, n: N) {
        let Some(call) = s.nodes.call(n) else { return };
        let (kind, length, callee, is_literal) = (call.kind, call.length, call.callee, call.is_literal);
        let (is_made, name) = (s.words.text(call.name) == "new", s.words.text(call.name));
        let args = s.nodes.args(n).to_vec();
        let (v, callee) = (s.v(n), if callee == NONE { Val::Undefined } else { s.v(callee) });
        let id = s.id_of(v);
        let made = id.filter(|_| is_made || name == "fresh");
        self.made.extend(made);
        for one in args.iter().filter(|one| **one != NONE) {
            self.holds(id, s.id_of(s.v(*one)));
        }
        if let Some(id) = made {
            if is_literal || kind == Kind::Filled || (kind == Kind::Array && length > 0.0) {
                self.literals.insert(id);
            }
            if s.what(v) == Some(What::Array) {
                let is_own = !input.has(s, is_program, n);
                let is_empty = kind == Kind::Array && length == 0.0;
                let flags = self.flags_mut(Spot::Cell(State::length_cell(id)));
                *flags &= WRITTEN;
                *flags |= (OWN | OF_CODE) * u8::from(is_own) | FIXED * u8::from(is_empty);
            }
        }
        if let (Some(id), true, true) = (id, is_made && args.is_empty(), matches!(s.about(callee), "Map" | "WeakMap")) {
            self.maps.insert(id);
        }
        if s.what(callee) == Some(What::Function) {
            return; // What it writes is seen
        }
        let copied = copied_by(s, n);
        self.unpacks(s, copied);
        args.iter().for_each(|one| self.unpacks(s, *one));
        let is_list = |v| s.what(v) == Some(What::Array);
        if copied != NONE && is_list(s.v(copied)) && is_list(v) {
            if let (Some(from), Some(to)) = (s.id_of(s.v(copied)), id) {
                self.copies(from, to);
            }
        } else {
            args.iter().filter(|one| **one != NONE).filter_map(|one| s.id_of(s.v(*one))).for_each(|id| self.loses(id));
        }
    }
    fn loses(&mut self, id: Holder) {
        self.lost.insert(id);
        self.maps.remove(&id);
        self.literals.remove(&id);
        if let Some(all) = self.cells.get_mut(&id) {
            all.values_mut().for_each(|flags| *flags &= WRITTEN);
        }
    }
    /// A function begins. One that was called with `new` got an object that nobody has yet. `caller`: the frame that
    /// called it, by its place among those that run
    pub fn enter(
        &mut self,
        s: &mut State,
        input: &mut FromInput,
        is_program: &IsProgram,
        frame: &Frame,
        caller: Option<usize>,
    ) {
        let function = s.function(frame).number;
        for (n, node) in frame.passed.iter().enumerate().skip(1).filter(|(_, node)| **node != NONE) {
            let register = s.function(frame).argument(n - 1);
            self.put(s, input, is_program, [frame.id, function.into()], register, *node);
            if let Some(id) = s.id_of(s.v(*node)).filter(|_| input.was_passed(*node)) {
                add(self.passed.entry(id).or_default(), frame.id);
            }
        }
        // `exec(0)` in a method that got nothing says nothing of an input.
        if caller.is_none_or(|n| n == 0 && s.function(&s.frames[0]).start == 0) {
            self.brought.insert(frame.id, frame.given.iter().skip(1).copied().collect());
        }
        let call = caller.and_then(|n| s.frames[n].call.as_ref());
        let is_built = call
            .is_some_and(|call| s.words.text(call.name) == "new" && s.what(s.v(call.callee)) == Some(What::Function));
        if let Some(id) = frame.given.first().filter(|_| is_built).and_then(|v| s.id_of(*v)) {
            self.made.insert(id);
        }
    }
    /// `is_over`: the program runs already. What it goes on with for each instruction set up nothing before the first.
    pub fn branch(
        &mut self,
        s: &State,
        input: &mut FromInput,
        is_program: &IsProgram,
        node: N,
        [frame, offset]: [u64; 2],
        is_over: bool,
    ) {
        let offset = offset as u32;
        if is_over {
            if let Some(places) = self.deciding.get_mut(&frame) {
                places.remove(&offset);
            }
            return;
        }
        let source = input.source_of(s, is_program, node);
        if source == Source::Nowhere || self.is_of_node(s, input, node) {
            return;
        }
        let ways = self.choosing.entry(frame).or_default();
        match ways.iter_mut().find(|(at, _)| *at == offset) {
            Some((_, sources)) => add(sources, source),
            None => ways.push((offset, vec![source])),
        }
    }
    /// The program begins now.
    pub fn end(&mut self, s: &State, is_program: &IsProgram) {
        self.around = self.choosing_now(s);
        self.running = s.frames.iter().map(|f| f.id).collect();
        for (id, ways) in &self.choosing {
            let is_input = |sources: &[Source]| sources.iter().any(|source| is_in(s, is_program, *source));
            let places = ways.iter().filter(|(_, sources)| is_input(sources)).map(|(offset, _)| *offset);
            self.deciding.insert(*id, places.collect());
        }
    }
    /// Whether the interpreter itself put there what is in a place, and made it of nothing that came in.
    pub fn is_own(&self, spot: Spot) -> bool {
        self.flags(spot) & OWN != 0 || self.is_spot_in_literal(spot)
    }
    fn is_in_literal(&self, place: Place) -> bool {
        place.is_some() && self.literals.contains(&place.holder()) && self.flags(Spot::Cell(place)) & WRITTEN == 0
    }
    fn is_spot_in_literal(&self, spot: Spot) -> bool {
        matches!(spot, Spot::Cell(place) if self.is_in_literal(place))
    }
    /// Whether a number was worked out by the code of the page alone, also if it came in.
    pub fn is_of_code(&self, spot: Spot) -> bool {
        self.flags(spot) & OF_CODE != 0
    }
    // An object, and all that it stands in or is a copy of
    fn out_of(&self, id: Holder) -> impl Iterator<Item = Holder> + '_ {
        std::iter::successors(Some(id), |id| self.within.get(id).copied())
    }
    /// Whether an input found an object among others, `tables[n]`, or what it is out of. `picked`: numbers of those
    pub fn is_picked(&self, id: Holder, picked: &HashSet<Holder>) -> bool {
        self.out_of(id).any(|one| picked.contains(&one))
    }
    /// What the interpreter was called with
    pub fn is_passed(&self, id: Holder) -> Passed {
        let mut found = Passed::No;
        for call in self.out_of(id).filter_map(|one| self.passed.get(&one)).flatten() {
            if self.running.contains(call) {
                return Passed::Now;
            }
            found = Passed::Early;
        }
        found
    }
    /// Whether an object is one that the interpreter was made with, while the call that runs the program got something
    /// else, `new VM(code, ['a', 'b']).run(5)`. What that call can reach is what it works on:
    /// in `start(new VM(code, ['a', 'b']))` the list stays an input, because it is one in `start(new VM(code, [4, 8]))`.
    /// These are the objects that it can reach, or nothing if it got none.
    pub fn reached(&self, s: &State) -> Option<HashSet<Holder>> {
        let brought = self.running.iter().filter_map(|call| self.brought.get(call)).flatten();
        let brought: Vec<Val> = brought.copied().filter(|v| !matches!(v, Val::Undefined)).collect();
        if brought.is_empty() {
            return None;
        }
        let mut left: Vec<Holder> = brought.iter().filter_map(|v| s.id_of(*v)).collect();
        let mut reached = HashSet::new();
        while let Some(one) = left.pop() {
            if reached.insert(one) {
                left.extend(self.held.get(&one).into_iter().flatten());
            }
        }
        Some(reached)
    }
    pub fn is_set_up_with(&self, s: &State, id: Holder) -> bool {
        self.reached(s).is_some_and(|reached| !reached.contains(&id))
    }

    // ---- What a lift keeps of it
    /// All places of which something is known
    pub fn spots(&self) -> Vec<Spot> {
        let cells = self.cells.iter();
        let cells = cells.flat_map(|(holder, all)| all.keys().map(|key| Spot::Cell(Place::new(*holder, *key))));
        cells.chain(self.registers.keys().map(|(function, register)| Spot::Register(*function, *register))).collect()
    }
    pub fn put_of(&self, spot: Spot) -> Put {
        Put {
            is_own: self.is_own(spot),
            is_of_code: self.is_of_code(spot),
            is_said: self.is_said(spot),
            is_chosen: self.is_chosen(spot),
            is_fixed: self.is_fixed(spot),
            is_written: self.flags(spot) & WRITTEN != 0,
        }
    }
    /// `reached`: what `reached()` gives
    pub fn object_of(&self, id: Holder, picked: &HashSet<Holder>, reached: Option<&HashSet<Holder>>) -> Object {
        Object {
            is_made: self.is_made(id),
            is_literal: self.literals.contains(&id),
            is_lost: self.lost.contains(&id),
            is_empty_map: self.is_empty_map(id),
            is_picked: self.is_picked(id, picked),
            passed: self.is_passed(id),
            is_set_up_with: reached.is_some_and(|reached| !reached.contains(&id)),
        }
    }
    /// Whether an input decided about a way
    pub fn is_decided(&self) -> bool {
        self.deciding.values().any(|places| !places.is_empty())
    }
    /// Whether one decided about the way to the interpreter
    pub fn is_way_chosen(&self) -> bool {
        self.around.iter().any(|id| self.deciding.get(id).is_some_and(|places| !places.is_empty()))
    }
    /// Whether the code of the interpreter made an object, so that nobody who called it can have it.
    pub fn is_made(&self, id: Holder) -> bool {
        self.made.contains(&id)
    }
    pub fn is_empty_map(&self, id: Holder) -> bool {
        self.maps.contains(&id)
    }
    /// Whether the code says what is in a place: a value of its own stands there.
    pub fn is_said(&self, spot: Spot) -> bool {
        self.flags(spot) & FIXED != 0 || self.is_spot_in_literal(spot)
    }
    /// Whether it looks as if an input decided what is there: it was put there on a way that one chose.
    pub fn is_chosen(&self, spot: Spot) -> bool {
        let calls = self.around.iter().chain(self.chosen.get(&spot).into_iter().flatten());
        calls.into_iter().any(|id| self.deciding.get(id).is_some_and(|places| !places.is_empty()))
    }
    /// Whether it is that in every run. An input that decided about a way can have decided what was written on it.
    pub fn is_fixed(&self, spot: Spot) -> bool {
        // What the code read at a place that it counted itself, `C[p++]`, is as certain as a value that stands there.
        let both = OWN | OF_CODE;
        let is_certain = self.is_said(spot) || self.flags(spot) & both == both;
        is_certain && self.deciding.values().all(HashSet::is_empty)
    }
    /// Another walk numbers its nodes anew.
    pub fn walks_again(&mut self) {
        self.asked = Book::default();
    }
    pub fn swept(&mut self, s: &State) {
        self.asked.swept(&s.nodes);
    }
}
