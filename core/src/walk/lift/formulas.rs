//! The formula of a value: what it was made of, down to the operands of the instruction and the places that were there
//! before it. This is the one place where a `Node` of the walk becomes a formula of the program.

use super::super::before_run::Spot;
use super::super::counted::counted_from;
use super::super::kept::steps_of_position;
use super::super::names::{is_index, place_name, PlaceName, Unit};
use super::super::node::{Call, Kind as Made, Op, CHAR, MADE, N, NONE};
use super::super::place::Set;
use super::super::state::State;
use super::super::words::{What, Word};
use super::{At, Lift};
use crate::formula::builtin::{is_standard, is_static};
use crate::formula::kind::Kind;
use crate::formula::{Item, F};
use crate::lifted::{is_it, GivenList, Id};
use crate::value::{Sign, Val};
use std::collections::HashMap;

const MOST_PARTS: usize = 12_000; // Of a formula: eight reads with a key that moves on at each need about 8,000
const MOST_TOGETHER: usize = 100_000; // Of all formulas of one step. A loop of a page that is no VM can make millions
const DEEPEST: usize = 200;

#[derive(Clone, Copy)]
struct Known {
    f: F,
    parts: usize,
    height: usize,
}
/// How much the formulas of a stretch are so far
#[derive(Default)]
pub(super) struct Sizes {
    size: usize,
    together: usize, // Of all formulas of this stretch before this one
    deepest: usize,
    is_too_long: bool,
    // By the node and the next instruction. A value that is used many times is worked out once, but counts each time.
    worked: HashMap<(N, N), Known>,
    /// Name the places that a value was read from, not what was written there before
    pub is_as_read: bool,
}
impl Sizes {
    pub fn begin(&mut self) {
        *self = Sizes { is_as_read: self.is_as_read, ..Sizes::default() };
    }
}

impl Lift<'_> {
    // ---- Names and values, as the formulas have them
    pub(super) fn id_of_word(&mut self, s: &State, word: Word) -> Id {
        let all = &mut self.all;
        *self.ids.entry(word).or_insert_with(|| all.word(s.words.text(word)))
    }
    /// The name of a register in the formulas, `f12.r3`
    fn register_id(&mut self, s: &State, function: u32, register: u32) -> Id {
        let all = &mut self.all;
        *self.register_ids.entry((function, register)).or_insert_with(|| {
            let name = s.code.numbered.get(&function).map(|n| s.code.functions[*n as usize].name_of(register));
            all.word(&format!("f{function}.{}", name.unwrap_or_default()))
        })
    }
    pub(super) fn id_of_name(&mut self, s: &State, name: PlaceName) -> Id {
        let (word, key) = match name {
            PlaceName::Register(function, register) => return self.register_id(s, function, register),
            PlaceName::Variable(word, key) | PlaceName::Entry(word, key) => (word, key),
        };
        if let Some(id) = self.name_ids.get(&name) {
            return *id;
        }
        let is_entry = matches!(name, PlaceName::Entry(..));
        let mut units: Vec<u16> = s.words.text(word).encode_utf16().collect();
        units.push(if is_entry { b'[' } else { b'.' }.into());
        units.extend(s.keys.text_of(key));
        units.extend(is_entry.then_some(u16::from(b']')));
        let id = self.all.text_of(&units);
        self.name_ids.insert(name, id);
        id
    }
    /// A value of the walk as a value of the lift: texts are those of the formulas, and objects have their own number.
    pub(super) fn value(&mut self, s: &mut State, v: Val) -> Val {
        match v {
            Val::Text(n) => {
                let all = &mut self.all;
                Val::Text(*self.texts.entry(n).or_insert_with(|| all.text_of(s.texts.units(n))))
            }
            Val::Object(_) => told_id(s, v).map_or(Val::Other, Val::Object),
            Val::Cut(n) => Val::Cut(s.cuts[n as usize].id as u32),
            Val::BigInt(n) => self.all.texts.big(s.texts.big_of(n).clone()),
            v => v,
        }
    }
    pub(super) fn constant(&mut self, s: &mut State, v: Val) -> F {
        if let Val::BigInt(n) = v {
            let digits = self.all.word(&s.texts.big_of(n).text());
            return self.all.make_as(Kind::NUM, &[Item::BigInt(digits)]);
        }
        let v = self.value(s, v);
        self.all.constant(v)
    }
    pub(super) fn given(&mut self, what: &str) -> F {
        let what = self.all.word(what);
        self.of_name(Kind::GIVEN, what)
    }
    fn of_name(&mut self, kind: Kind, name: Id) -> F {
        self.all.make_as(kind, &[Item::Value(Val::Text(name))])
    }
    fn number_in(&mut self, kind: Kind, n: f64) -> F {
        self.all.make_as(kind, &[Item::Value(Val::Number(n))])
    }
    fn of(&mut self, kind: Kind, parts: &[F]) -> F {
        let items: Vec<Item> = parts.iter().map(|f| Item::Formula(*f)).collect();
        self.all.make_as(kind, &items)
    }
    pub(super) fn thing(&mut self, s: &mut State, v: Val) -> F {
        let name = self.name_of(s, v);
        self.named_thing(s, name, v)
    }
    fn named_thing(&mut self, s: &mut State, name: Id, v: Val) -> F {
        let v = self.value(s, v);
        self.run_mut().things.set(name, v);
        self.of_name(Kind::OBJECT, name)
    }
    /// What an object is called in formulas
    pub(super) fn name_of(&mut self, s: &mut State, v: Val) -> Id {
        if let Val::Cut(n) = v {
            let mut units: Vec<u16> = "text:".encode_utf16().collect();
            units.extend(s.texts.units(s.cuts[n as usize].beginning));
            return self.all.text_of(&units);
        }
        let word = self.about.names.of(s, v);
        self.id_of_word(s, word)
    }
    /// The same outside of a run: what it left behind
    pub(super) fn left_in(&mut self, name: Id) -> F {
        self.of_name(Kind::VAR, name)
    }
    pub(super) fn left_at(&mut self, s: &mut State, holder: Id, key: Val) -> F {
        let parts = [self.of_name(Kind::OBJECT, holder), self.constant(s, key)];
        self.of(Kind::CELL, &parts)
    }
    // What gives a function that uses variables of a handler, see core/src/walk/made_functions.rs.
    fn maker(&mut self, s: &mut State, v: Val) -> F {
        let name = self.all.word(&format!("maker:{}", s.about(v)));
        self.named_thing(s, name, v)
    }
    fn variable(&mut self, s: &mut State, name: PlaceName, v: Val) -> F {
        self.stretch_mut().reads.set(At::Variable(name), v);
        let name = self.id_of_name(s, name);
        self.of_name(Kind::VAR, name)
    }

    // ---- Where a value is, counted from the instruction
    /// How many places of the program a value moves when the program counter makes one step. 0 for all that was not
    /// counted from it.
    pub(super) fn steps_in(&mut self, s: &mut State, n: N) -> f64 {
        let Some(run) = &self.run else { return 0.0 };
        steps_of_position(s, &self.about.names, n, &self.runs[*run].kept, self.keyed)
    }
    fn is_relative(&mut self, s: &mut State, n: N) -> bool {
        self.steps_in(s, n) == self.by()
    }
    // An address, counted from the instruction, or in a loop from where the counter was when this round began.
    fn address(&mut self, v: f64, own: Kind, in_loop: Kind) -> F {
        match self.stretch().here {
            None => self.number_in(own, v - self.step().pc),
            Some(here) => self.number_in(in_loop, v - here),
        }
    }
    // What the program counter holds: the address itself, or a part of it if it counts whole instructions.
    pub(super) fn position(&mut self, v: f64) -> F {
        let by = self.by();
        let f = self.address(v * by, Kind::PC, Kind::HERE);
        if by == 1.0 {
            return f;
        }
        let by = self.all.number(by);
        self.of(Kind::DIVIDE, &[f, by])
    }
    /// Where the counter is when a stretch ends. `ip = -1` is no way from here to there: it is -1 wherever that was.
    /// One that was kept in memory, `ip = handlers.pop()`, is what lay there.
    pub(super) fn stands_at(&mut self, s: &mut State) -> F {
        let counter = self.counter.unwrap_or(f64::NAN);
        let moved = self.stretch().moved;
        let op = if moved == NONE { Op::Free } else { s.nodes.get(moved).op };
        match op {
            Op::Const => self.all.number(counter),
            Op::Cell if self.by() == 1.0 && self.steps_in(s, moved) == 0.0 => self.formula(s, moved, NONE, 0),
            _ => self.address(counter, Kind::PC, Kind::HERE),
        }
    }
    // The address of the next instruction. `C[p++]` makes a number of it first, which it is anyway, unless the program
    // is a list of texts.
    pub(super) fn goal_of(&mut self, s: &mut State, next: N) -> N {
        let Unit { address, .. } = self.unit_at(s, next);
        let node = s.nodes.get(address);
        if node.op == Op::Number && matches!(s.v(node.args[0]), Val::Number(_)) {
            node.args[0]
        } else {
            address
        }
    }
    // An address that the instruction went to, or the position that it set for that. Otherwise nothing.
    fn gone_to(&mut self, s: &mut State, node: N, goal: N) -> Option<F> {
        if s.is_const(goal) || self.is_relative(s, goal) {
            return None;
        }
        let to = self.all.make_as(Kind::TO, &[]);
        if node == goal {
            return Some(to);
        }
        let (by, Val::Number(v)) = (self.by(), s.v(node)) else { return None };
        if by == 1.0 {
            return None;
        }
        let [mine, its] = [node, goal].map(|n| counted_from(&s.nodes, n, false));
        if mine.node != its.node || s.is_const(its.node) {
            return None;
        }
        let Val::Number(goal) = s.v(goal) else { return None };
        let mut from = |v: f64| {
            if v == goal {
                return to;
            }
            let more = self.all.number(v - goal);
            self.all.sum(to, more)
        };
        if mine.by == its.by {
            return Some(from(v));
        }
        if mine.by * by != its.by {
            return None;
        }
        let parts = [from(v * by), self.all.number(by)];
        Some(self.of(Kind::DIVIDE, &parts))
    }

    // ---- Formulas
    /// `next`: the read that fetched the next opcode, when the stretch ends with one, or NONE.
    pub(super) fn formula(&mut self, s: &mut State, node: N, next: N, depth: usize) -> F {
        // A value that is used twice doubles its formula, so few steps can make one that fills the memory.
        let sizes = &mut self.sizes;
        if depth == 0 {
            sizes.together += std::mem::take(&mut sizes.size);
            sizes.deepest = 0;
        } else {
            sizes.size += 1;
            sizes.deepest = sizes.deepest.max(depth);
        }
        if depth > DEEPEST || sizes.size > MOST_PARTS || sizes.together > MOST_TOGETHER {
            sizes.is_too_long = true;
            return self.given("too long");
        }
        if sizes.is_as_read || !has_parts(s, node) {
            return self.formula_of(s, node, next, depth);
        }
        if let Some(Known { f, parts, height }) = sizes.worked.get(&(node, next)).copied() {
            if sizes.size + parts <= MOST_PARTS && depth + height <= DEEPEST {
                sizes.size += parts;
                sizes.deepest = sizes.deepest.max(depth + height);
                return f;
            }
        }
        let before = (sizes.size, sizes.deepest, sizes.is_too_long);
        (sizes.deepest, sizes.is_too_long) = (depth, false);
        let f = self.formula_of(s, node, next, depth);
        let sizes = &mut self.sizes;
        if !sizes.is_too_long {
            let known = Known { f, parts: sizes.size - before.0, height: sizes.deepest - depth };
            sizes.worked.insert((node, next), known);
        }
        sizes.deepest = sizes.deepest.max(before.1);
        sizes.is_too_long |= before.2;
        f
    }
    fn formula_of(&mut self, s: &mut State, n: N, next: N, depth: usize) -> F {
        if n == self.opcode_node {
            return self.all.make_as(Kind::OPCODE, &[]);
        }
        if next != NONE {
            let goal = self.goal_of(s, next);
            if let Some(gone) = self.gone_to(s, n, goal) {
                return gone;
            }
        }
        let node = *s.nodes.get(n);
        let v = node.v;
        let by = self.steps_in(s, n);
        if by != 0.0 {
            if node.op == Op::Cell && s.what(s.v(node.args[0])) == Some(What::Scope) {
                self.found_scope(s, n);
            }
            if let Val::Number(v) = v {
                if by == self.by() {
                    return self.address(v, Kind::PC, Kind::HERE);
                }
                if by == 1.0 {
                    return self.position(v);
                }
            }
        }
        match node.op {
            Op::Const => match v {
                Val::Object(_) | Val::Cut(_) => self.thing(s, v),
                Val::Other => self.given("other"),
                _ => self.constant(s, v),
            },
            Op::Given if v.is_ref() && !node.is(MADE) => self.thing(s, v),
            Op::Given => {
                let what = self.id_of_word(s, node.p);
                self.of_name(Kind::GIVEN, what)
            }
            Op::Reg => {
                let name = place_name(s, &self.about.names, n);
                let steady = name.and_then(|name| self.stretch().same_as.get(&name).copied());
                let steady = steady.filter(|other| is_it(s.v(*other), v));
                let name = steady.and_then(|other| place_name(s, &self.about.names, other)).or(name);
                match name {
                    Some(name) => self.variable(s, name, v),
                    None => self.given("other"),
                }
            }
            Op::Cell => self.cell(s, n, next, depth),
            Op::Call => {
                let is_step = self.stretch().as_steps.contains(&n);
                match s.nodes.call(n).cloned() {
                    Some(call) if call.is_pure && !is_step => self.called(s, n, &call, (next, depth + 1), true),
                    _ => self.result(self.stretch().calls.iter().position(|c| *c == n)),
                }
            }
            Op::Global => {
                let name = self.id_of_word(s, node.p);
                self.of_name(Kind::GLOBAL, name)
            }
            Op::Threw => {
                let at = self.stretch().calls.iter().position(|c| *c == node.from);
                self.number_in(Kind::THREW, at.map_or(-1.0, |at| at as f64))
            }
            Op::Two(Sign::Add) => {
                if self.may_be_text(s, n) {
                    let opcode = self.step().opcode;
                    let is_text = matches!(v, Val::Text(_));
                    if is_text {
                        self.joined.insert(opcode);
                    } else if !self.added.contains(&opcode) {
                        self.added.push(opcode);
                    }
                }
                let [a, b] = node.args.map(|a| self.formula(s, a, next, depth + 1));
                let f = self.all.sum(a, b);
                self.of_object(s, n, f)
            }
            op => {
                let args = s.nodes.args(n).to_vec();
                let parts: Vec<F> = args.iter().map(|a| self.formula(s, *a, next, depth + 1)).collect();
                let f = self.of(self.kind_of(op), &parts);
                if matches!(op, Op::In | Op::InstanceOf) {
                    self.note(s, f, v);
                    return f;
                }
                self.of_object(s, n, f)
            }
        }
    }
    fn result(&mut self, at: Option<usize>) -> F {
        self.number_in(Kind::RESULT, at.map_or(-1.0, |at| at as f64))
    }
    fn note(&mut self, s: &mut State, f: F, v: Val) {
        let v = self.value(s, v);
        self.stretch_mut().known.insert(f, v);
    }
    // `-Math`, or `list ^ 5`: which number an object gives is not in the formula, only in the recording.
    fn of_object(&mut self, s: &mut State, n: N, f: F) -> F {
        if s.nodes.args(n).iter().any(|a| s.v(*a).is_ref()) {
            self.note(s, f, s.v(n));
        }
        f
    }
    fn found_scope(&mut self, s: &mut State, n: N) -> Option<PlaceName> {
        let name = place_name(s, &self.about.names, n)?;
        let holder = s.id_of(s.v(s.nodes.arg(n, 0)))?;
        self.run_mut().scopes.set(name, holder);
        Some(name)
    }
    fn cell(&mut self, s: &mut State, n: N, next: N, depth: usize) -> F {
        let node = *s.nodes.get(n);
        let [object, key] = node.args;
        let (v, of, at) = (node.v, s.v(object), s.v(key));
        let is_as_read = self.sizes.is_as_read;
        let holder = s.id_of(of);
        // push() and pop() count on from a copy of the length that they found.
        if holder.is_some_and(|id| self.stretch().shifted.contains_key(&id)) {
            let serial = s.nodes.serial_of(n);
            let calls = self.stretch().calls.clone();
            if let Some(turn) = calls.iter().position(|c| s.nodes.serial_of(*c) == serial) {
                return self.result(Some(turn));
            }
        }
        if s.what(of) == Some(What::Scope) {
            return match self.found_scope(s, n) {
                Some(name) => self.variable(s, name, v),
                None => self.given("other"),
            };
        }
        if let Some(entries) = self.about.literals.table(s, object).map(<[_]>::to_vec) {
            let mut items = vec![Item::Formula(self.formula(s, key, next, depth + 1))];
            for v in entries.into_iter().flat_map(|(key, v)| [key, v]) {
                items.push(Item::Formula(self.constant(s, v)));
            }
            return self.all.make_as(Kind::PICK, &items);
        }
        let Unit { program, address: from } = self.unit_at(s, n);
        if program == self.run().kept.program && is_index(s.v(from)) {
            let Val::Number(place) = s.v(from) else { return self.given("other") };
            let cell = self.cell_in(s, program, place, node.cell);
            // The operand of the instruction behind this one, which this one has written right before.
            let is_read = n == self.step().read;
            if node.from != NONE && !is_read && !is_as_read && self.stretch().writes.has(cell) {
                return self.formula(s, node.from, next, depth + 1);
            }
            if next != NONE && contains(s, n, next) {
                self.stretch_mut().reads.set(cell, v);
                let Unit { address, .. } = self.unit_at(s, next);
                let Val::Number(begins) = s.v(address) else { return self.given("other") };
                return self.number_in(Kind::NEXT, place - begins);
            }
            if is_read || self.is_relative(s, from) {
                self.stretch_mut().reads.set(cell, v);
                return if is_read { self.number_in(Kind::OP, 0.0) } else { self.address(place, Kind::OP, Kind::AT) };
            }
        }
        if self.fixed_lengths.has(n) && !is_as_read {
            return self.constant(s, v);
        }
        if self.taken_away.has(n) {
            return self.all.constant(Val::Undefined);
        }
        if self.unclear.has(n) {
            return self.given("written before");
        }
        if node.from != NONE && !is_as_read {
            return self.formula(s, node.from, next, depth + 1);
        }
        // A value that was decoded from the program has no place of its own.
        let cell = At::Cell(node.cell);
        if node.cell.is_some() && !(self.stretch().reads.has(cell) && self.was_taken(holder, at)) {
            self.stretch_mut().reads.set(cell, v);
        }
        let parts = [object, key].map(|a| self.formula(s, a, next, depth + 1));
        let f = self.of(if node.is(CHAR) { Kind::CHAR } else { Kind::CELL }, &parts);
        let is_named_by_object = at.is_ref() || matches!(at, Val::Thing(_));
        if is_named_by_object || (matches!(of, Val::Text(_)) && matches!(at, Val::Text(_))) {
            self.note(s, f, v);
        }
        f
    }

    // ---- Calls
    // `const f = Object.keys; f(x)`: nothing stands before the call, and the name alone says nothing.
    fn is_without_owner(&self, s: &State, call: &Call, name: &str) -> bool {
        let has_owner = is_static(name) || matches!(name, "assign" | "asIntN" | "asUintN");
        let Some(first) = call.args.first().filter(|_| !has_owner && !is_standard(name)) else { return false };
        let home = s.nodes.args(call.callee).first().map_or(Val::Undefined, |a| s.v(*a));
        s.is_native(s.v(call.callee))
            && s.is_const(*first)
            && matches!(s.v(*first), Val::Undefined)
            && s.about(home) != "global"
    }
    fn is_borrowed(&self, s: &State, call: &Call) -> bool {
        let is_cell = s.nodes.get(call.callee).op == Op::Cell;
        if !is_cell || !s.is_native(s.v(call.callee)) {
            return false;
        }
        let receiver = call.args.first().filter(|a| **a != NONE).and_then(|a| s.id_of(s.v(*a)));
        let home = s.id_of(s.v(s.nodes.arg(call.callee, 0)));
        matches!((receiver, home), (Some(receiver), Some(home)) if receiver != home)
    }
    fn owner_of(&mut self, s: &mut State, v: Val) -> F {
        let home = s.id_of(v).and_then(|id| self.homes.get(&id).copied());
        let Some(home) = home else { return self.given("where a function lives") };
        let page = self.about.names.of(s, home.page);
        self.variable(s, PlaceName::Variable(page, home.name), home.v)
    }
    // A function is called by its name, unless the VM found it through its own memory: then how it found it is what
    // matters.
    pub(super) fn is_chosen_callee(&self, s: &State, callee: N) -> bool {
        !self.is_first && variable_of(s, callee).is_some_and(|spot| self.about.chosen.contains(&spot))
    }
    /// The call as a formula. `at`: the next instruction, and how deep its parts are
    pub(super) fn called(&mut self, s: &mut State, n: N, call: &Call, at: (N, usize), is_pure: bool) -> F {
        let (next, depth) = at;
        let name = s.words.text(call.name).to_string();
        let of_all = |this: &mut Self, s: &mut State, args: &[N]| {
            args.iter().map(|a| this.formula(s, *a, next, depth)).collect::<Vec<F>>()
        };
        if name == "tried" {
            return self.formula(s, call.args[0], next, depth);
        }
        if call.kind == Made::Closure {
            let mut parts = vec![self.maker(s, s.v(call.args[0]))];
            parts.extend(of_all(self, s, &call.args[1..]));
            return self.of(Kind::CLOSURE, &parts);
        }
        if name == "fresh" {
            if !call.args.is_empty() {
                let parts = of_all(self, s, &call.args); // Made of what is in others
                let kind = Kind(self.all.word(call.kind.name()));
                return self.of(kind, &parts);
            }
            let kind = if self.is_complete(s, n, call) { call.kind.name() } else { "unknown" };
            let kind = self.all.word(kind);
            return self.of_name(Kind::FRESH, kind);
        }
        let callee = call.callee;
        let made_by = *s.nodes.get(callee);
        if name == "new" {
            let is_global = made_by.op == Op::Cell && s.about(s.v(made_by.args[0])) == "global";
            let mut items = vec![if is_global {
                let key = s.v(made_by.args[1]);
                let Val::Text(key) = self.value(s, key) else { return self.given("other") };
                Item::Formula(self.of_name(Kind::GLOBAL, key))
            } else {
                Item::Formula(self.formula(s, callee, next, depth))
            }];
            items.extend(of_all(self, s, &call.args).into_iter().map(Item::Formula));
            return self.all.make_as(Kind::NEW, &items);
        }
        let v = s.v(callee);
        let is_closure = s.nodes.call(callee).is_some_and(|call| call.kind == Made::Closure);
        let calls_stay = self.about.functions.calls_stay(s, v);
        if is_closure || (!v.is_other() && !s.is_code(v)) || calls_stay {
            let mut parts = vec![self.formula(s, callee, next, depth)];
            parts.extend(of_all(self, s, &call.args));
            return self.of(Kind::INVOKE, &parts);
        }
        // One of the script that only hands out lists was not followed. Its name says nothing outside of the script.
        if is_pure && s.what(v) == Some(What::Function) && crate::repairs::are_on() {
            let mut items = vec![Item::Value(Val::Text(self.all.word("call"))), Item::Formula(self.thing(s, v))];
            items.extend(of_all(self, s, &call.args).into_iter().map(Item::Formula));
            let f = self.all.make_as(Kind::CALL, &items);
            self.note(s, f, s.v(n));
            if let Some(list) = s.id_of(s.v(n)) {
                let place = self.name_of(s, v);
                let args = call.args.iter().skip(1).map(|arg| self.value(s, s.v(*arg))).collect();
                self.beside.given_lists.push(GivenList { place, args, list });
            }
            return f;
        }
        let key = if matches!(made_by.op, Op::Cell) { s.v(made_by.args[1]) } else { Val::Undefined };
        // What bind() gave has no name of its own: `f.bind(on)(x)`.
        let is_named = match made_by.op {
            Op::Cell => s.is_const(made_by.args[1]) && matches!(key, Val::Text(_)),
            _ => s.what(v) != Some(What::Bound),
        };
        let is_by_name = !call.is_namesake && is_named && !self.is_chosen_callee(s, callee);
        if !is_by_name {
            let mut parts = vec![self.formula(s, callee, next, depth)];
            parts.extend(of_all(self, s, &call.args));
            let f = self.of(Kind::INVOKE, &parts);
            if is_pure {
                self.note(s, f, s.v(n));
            }
            return f;
        }
        // `parseInt = parseFloat`: the name of the place is not that of the function which ran.
        let place = if let Val::Text(text) = key { Some(String::from_utf16_lossy(s.texts.units(text))) } else { None };
        let is_replaced = place.as_ref().is_some_and(|key| *key != name && is_static(key) && is_static(&name));
        let known = place.filter(|_| !is_replaced).unwrap_or(name);
        let id = match key {
            Val::Text(_) if !is_replaced => self.value(s, key),
            _ => Val::Text(self.all.word(&known)),
        };
        let mut parts = of_all(self, s, &call.args);
        let mut items = vec![Item::Value(id)];
        if self.is_without_owner(s, call, &known) {
            parts[0] = self.owner_of(s, v);
        } else if self.is_borrowed(s, call) {
            // `const o = { k: Object.keys }; o.k(x)`: it was read from one object, and is called on another.
            items = vec![
                Item::Value(Val::Text(self.all.word("call"))),
                Item::Formula(self.formula(s, callee, next, depth)),
            ];
        }
        items.extend(parts.into_iter().map(Item::Formula));
        let f = self.all.make_as(Kind::CALL, &items);
        if is_pure {
            self.note(s, f, s.v(n));
        }
        f
    }
    // The recording does not say what a literal such as [1, 2] holds, only what was put into it afterwards.
    fn is_complete(&self, s: &State, n: N, call: &Call) -> bool {
        if call.kind == Made::Filled {
            return false;
        }
        let v = s.v(n);
        let is_entry = |target: [N; 2]| is_it(s.v(target[0]), v) && is_index(s.v(target[1]));
        let count = self.stretch().writes.iter().filter(|(_, w)| w.target.is_some_and(is_entry)).count();
        count as f64 >= call.length
    }

    // ---- Which place a read is
    pub(super) fn unit_at(&mut self, s: &mut State, n: N) -> Unit {
        if let Some(unit) = self.units.get(n) {
            return unit;
        }
        let unit = self.about.pieces.unit_of(s, n);
        self.units.set(n, unit);
        unit
    }
    fn kind_of(&self, op: Op) -> Kind {
        Kind::named(op.name()).unwrap_or(Kind::GIVEN)
    }
    pub(super) fn may_be_text(&self, s: &mut State, n: N) -> bool {
        let mut left = vec![n];
        while let Some(n) = left.pop() {
            let node = *s.nodes.get(n);
            if node.op == Op::Two(Sign::Add) {
                left.extend(node.args);
                continue;
            }
            let is_in_memory = node.op == Op::Cell && {
                let of = s.v(node.args[0]);
                of.is_ref() && s.what(of) != Some(What::Scope)
            };
            if is_in_memory && !s.is_numeric(n) {
                return true;
            }
        }
        false
    }
}
fn has_parts(s: &State, n: N) -> bool {
    !s.nodes.args(n).is_empty()
}
/// A variable of the interpreter whatever its scope is called: what the first pass finds holds for the second.
pub(super) fn variable_of(s: &State, n: N) -> Option<Spot> {
    if n == NONE {
        return None;
    }
    let node = s.nodes.get(n);
    match node.op {
        Op::Reg => Some(Spot::Register(s.code.functions[node.p as usize].number, node.q)),
        Op::Cell if s.what(s.v(node.args[0])) == Some(What::Scope) => Some(Spot::Cell(node.cell)),
        _ => None,
    }
}
pub(super) fn contains(s: &State, n: N, what: N) -> bool {
    let (mut left, mut seen) = (vec![n], Set::default());
    while let Some(n) = left.pop() {
        if n == what {
            return true;
        }
        if n != NONE && seen.insert(n) {
            left.extend(s.nodes.args(n));
        }
    }
    false
}
/// The object that a built-in function was read from, such as `Object` or `JSON`
#[derive(Clone, Copy)]
pub(super) struct Home {
    pub page: Val,
    pub name: u32,
    pub v: Val,
}
/// The number that an answer has for an object. Scopes that there are copies of are numbered behind all others.
pub(super) fn told_id(s: &State, v: Val) -> Option<u32> {
    s.id_of(v).map(|id| s.id_text(id).unwrap_or(id))
}
