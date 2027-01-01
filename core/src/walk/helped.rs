//! For test/core-helped.test.js: what the helpers of the lift say to everything that a walk hears. test/core-walk.js
//! asks those of src/ the same. Which object is the program and what was never written, numbers decide here.

use super::before_run::{BeforeRun, Spot};
use super::code::Code;
use super::code_literals::CodeLiterals;
use super::counted::counted_from;
use super::ends::ListEnds;
use super::flows::PossibleFlows;
use super::from_input::{FromInput, Source};
use super::in_text::InText;
use super::kept::{About, KeptByInstruction, KeptFormulas, MadeOfProgram, Rewritten, Run, Tables};
use super::list_changes::{Change, ListChanges};
use super::made_functions::MadeFunctions;
use super::moved::{changer_of, CopiedLists};
use super::names::{place_name, Names, Pieces, PlaceName, Program, Unit};
use super::node::{Kind, Op, N, NONE};
use super::place::{Holder, Key, Place, BOXES};
use super::scope_copies::ScopeCopies;
use super::state::{Frame, State};
use super::unproven::UnprovenNumbers;
use super::views::ViewsOfBytes;
use super::words::What;
use crate::value::Val;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

const OUTSIDE: usize = 2; // Functions in one another until the VM would run

#[derive(Default)]
pub struct Said {
    pub nodes: Vec<N>,
    pub values: Vec<Val>,
    pub numbers: Vec<f64>,
    pub places: Vec<Place>,
}
pub struct Helped {
    unproven: UnprovenNumbers,
    input: FromInput,
    flows: [PossibleFlows<(u32, u32)>; 2],
    // These two begin anew with each round of a loop, as they do with each stretch in the lift.
    ends: ListEnds,
    calls: Vec<N>,
    copied: CopiedLists,
    views: ViewsOfBytes,
    rules: Rules,
    changes: ListChanges,
    lengths: HashMap<Holder, Val>, // Of a list, how long it was when somebody asked last
    literals: CodeLiterals,
    done: Vec<Done>, // Since the last round of a loop
    before: BeforeRun,
    loads: u64, // The program begins with one of them
    copies: ScopeCopies,
    met: Met,
    functions: MadeFunctions,
}
/// Whom the copies of scopes are asked about at the end, in the order in which they were met
#[derive(Default)]
struct Met {
    scopes: Vec<(u32, i64, Holder)>, // With the function that used it, and the level
    made: Vec<Val>,
}
/// What the lift would find in a stretch
enum Done {
    Put(N),
    Wrote([N; 3]),
    Asked(N),
    Called(N),
}
/// What decides which formulas an instruction keeps. Every fourth read of an entry begins one here.
#[derive(Default)]
struct Rules {
    names: Names,
    seen: Vec<Val>, // All objects and scopes that have a name, in the order in which they were met
    pieces: Pieces,
    rewritten: Rewritten,
    kept: KeptFormulas,
    now: Option<KeptByInstruction>,
    made: Option<MadeOfProgram>,
    programs: Vec<Program>,
    as_written: HashMap<(Holder, Key), Val>, // Variables that hold a text of the code, and their scope
    reads: u64,
    puts: u64,
    last: Option<N>,
}
impl Helped {
    pub fn new(code: &Code, in_text: Rc<[InText]>) -> Self {
        let flows = [PossibleFlows::new(true), PossibleFlows::new(false)];
        Helped {
            unproven: UnprovenNumbers::default(),
            input: FromInput::default(),
            flows,
            ends: ListEnds::default(),
            calls: Vec::new(),
            copied: CopiedLists::default(),
            views: ViewsOfBytes::default(),
            rules: Rules::default(),
            changes: ListChanges::default(),
            lengths: HashMap::new(),
            literals: CodeLiterals::default(),
            done: Vec::new(),
            before: BeforeRun::default(),
            loads: 0,
            copies: ScopeCopies::default(),
            met: Met::default(),
            functions: MadeFunctions::new(code, in_text),
        }
    }
}
fn is_program(s: &State, object: Val, _: N) -> bool {
    match object {
        Val::Text(n) => s.texts.length(n) % 5 == 1,
        _ => s.id_of(object).is_some_and(|id| id < BOXES && id % 7 == 3),
    }
}
// One number for a text
fn of_units(units: impl IntoIterator<Item = u16>) -> f64 {
    f64::from(units.into_iter().fold(7u32, |h, unit| h.wrapping_mul(31).wrapping_add(u32::from(unit))))
}
fn is_unwritten(_: &State, _: Val, key: Val) -> bool {
    matches!(key, Val::Number(n) if n % 3.0 == 1.0)
}
const ASKS: (&super::unproven::IsProgram, &super::flows::IsUnwritten) = (&is_program, &is_unwritten);

impl Helped {
    // What both say about a value
    fn about(&mut self, s: &mut State, n: N) -> Said {
        let mut said = Said { numbers: vec![f64::from(self.unproven.has(s, &is_program, n))], ..Said::default() };
        match self.input.source_of(s, &is_program, n) {
            Source::Nowhere => said.numbers.push(0.0),
            Source::Outside => said.numbers.push(1.0),
            Source::Of(v) => said.values.push(v),
        }
        said.numbers.push(f64::from(self.input.has(s, &is_program, n)) + 2.0 * f64::from(self.input.was_passed(n)));
        said
    }
    pub fn load(&mut self, s: &mut State, node: N, object: N, key: N) -> Said {
        self.unproven.read(s, &is_program, node);
        let mut said = self.about(s, node);
        for is_here in [false, true] {
            let counted = counted_from(&s.nodes, key, is_here);
            said.nodes.push(counted.node);
            said.numbers.push(counted.by);
        }
        self.rules.load(s, node, object, key, &mut said);
        self.loads += 1;
        if self.loads == SET_UP {
            self.before.end(s, &is_program);
        }
        said.numbers.push(self.of_setup(s, node, object));
        self.of_made(s, node, object, &mut said);
        if let Some(entries) = self.literals.table(s, object) {
            said.numbers.push(entries.len() as f64);
            said.values.extend(entries.iter().flat_map(|(key, v)| [*key, *v]));
        }
        self.changes.saw(s, s.v(object), s.v(key), s.v(node));
        let Some(id) = s.id_of(s.v(object)) else { return said };
        if s.is_length(s.v(key)) {
            self.lengths.insert(id, s.v(node));
            said.numbers.push(f64::from(self.ends.is_fixed(s, id, s.v(node), &self.calls)));
        } else if let Some(length) = self.ends.cut_to(s, id, key) {
            said.nodes.push(length);
        }
        said.numbers.push(self.copied.site_of(id).map_or(0.0, |site| of_units(site.iter().copied())));
        said
    }
    // All that is known of a place and of its object from before the program began
    fn of_setup(&mut self, s: &State, node: N, object: N) -> f64 {
        let (cell, before) = (s.nodes.get(node).cell, &self.before);
        let spot = Spot::Cell(cell);
        let mut all = vec![before.is_own(spot), before.is_of_code(spot), before.is_said(spot)];
        all.extend([before.is_chosen(spot), before.is_fixed(spot)]);
        if let Some(id) = s.id_of(s.v(object)) {
            let picked = HashSet::from([2, 9, 17, 23]);
            let passed = before.is_passed(id) as u32;
            all.extend([before.is_made(id), before.is_empty_map(id), before.is_set_up_with(s, id)]);
            all.extend([before.is_picked(id, &picked), passed & 1 != 0, passed & 2 != 0]);
        }
        all.into_iter().rev().fold(0.0, |sum, is| sum * 2.0 + f64::from(is))
    }
    pub fn branch(&mut self, s: &mut State, node: N, at: u32) {
        let Some(frame) = s.top().map(|f| f.id) else { return };
        let is_over = self.loads >= SET_UP;
        self.before.branch(s, &mut self.input, &is_program, node, [frame, at.into()], is_over);
    }
    pub fn write(&mut self, s: &mut State, cell: Place, [node, object, key]: [N; 3]) -> Said {
        let is_outside = s.frames.len() <= OUTSIDE;
        self.unproven.write(s, &is_program, cell, [node, object, key], is_outside);
        self.input.write(s, &is_program, cell, [node, object], is_outside);
        self.flows.iter_mut().for_each(|flow| flow.write(s, ASKS, [node, object, key]));
        let mut said = self.about(s, node);
        self.copied.write(s, [node, object, key]);
        self.rules.write(s, [node, object, key], cell);
        self.done.push(Done::Wrote([node, object, key]));
        if cell.is_some() && self.loads < SET_UP {
            self.before.write(s, &mut self.input, &is_program, cell, [node, object, key]);
        }
        if cell.is_some() {
            self.wrote(s, [node, object, key]);
            if self.loads < FIRST_WALK && s.what(s.v(object)) == Some(What::Scope) {
                self.functions.wrote(s, cell, node);
            }
        }
        let list = s.v(object);
        let Some(id) = s.id_of(list).filter(|_| cell.is_some() && s.what(list) == Some(What::Array)) else {
            return said;
        };
        if matches!(s.v(key), Val::Number(_)) {
            let length = s.length_of(list);
            self.ends.put(s, id, cell, key, length);
        } else if s.is_length(s.v(key)) {
            said.places = self.ends.cut(s, id, node, &self.calls);
        }
        said
    }
    pub fn head(&mut self, s: &mut State) {
        self.literals.begin();
        let done = std::mem::take(&mut self.done);
        for one in &done {
            match *one {
                Done::Put(n) => self.literals.written(s, n, None, true),
                Done::Wrote([node, object, key]) => self.literals.written(s, node, Some([object, key]), false),
                _ => {}
            }
        }
        for one in &done {
            if let Done::Asked(n) = *one {
                self.literals.look(s, n);
            }
        }
        for one in &done {
            if let Done::Called(n) = *one {
                self.literals.called(s, n);
            }
        }
        self.ends = ListEnds::default();
        self.calls.clear();
    }
    pub fn numbered(&mut self, s: &State, was: Val, v: Val) {
        if let (Some(was), Some(id)) = (s.id_of(was), s.id_of(v)) {
            self.ends.numbered(was, id);
        }
    }
    // Who shows the same bytes now, and of whom nothing is certain any more
    fn beside(&self, s: &State, v: Val, lost: Vec<Val>) -> Said {
        let count = lost.len() as f64;
        Said {
            values: self.views.others(s, v).into_iter().chain(lost).collect(),
            numbers: vec![count],
            ..Said::default()
        }
    }
    pub fn view(&mut self, s: &State, v: Val, buffer: Val, start: Val, about: &str) -> Said {
        let lost = self.views.made(s, v, buffer, start, about);
        self.beside(s, v, lost)
    }
    pub fn buffer_of(&mut self, s: &State, view: Val, buffer: Val) -> Said {
        let lost = self.views.behind(s, view, buffer);
        self.beside(s, buffer, lost)
    }
    pub fn part(&mut self, s: &State, from: Val, first: Val, v: Val) -> Said {
        let lost = self.views.part(s, from, first, v);
        self.beside(s, v, lost)
    }
    /// The nodes that they still ask about
    pub fn nodes(&self) -> Vec<N> {
        let kept = self.rules.now.iter().flat_map(KeptByInstruction::nodes);
        let done = self.done.iter().flat_map(|one| match one {
            Done::Put(n) | Done::Asked(n) | Done::Called(n) => [*n, NONE, NONE],
            Done::Wrote(nodes) => *nodes,
        });
        let all = self.ends.nodes().chain(self.calls.iter().copied());
        all.chain(self.rules.last).chain(kept).chain(done.filter(|n| *n != NONE)).collect()
    }
    pub fn put(&mut self, s: &mut State, register: u32, node: N) -> Said {
        let Some((frame, code)) = s.top().map(|f| (f.id, f.code)) else { return Said::default() };
        self.unproven.put(s, &is_program, frame, register, node);
        self.input.put(s, &is_program, frame, register, node);
        if self.loads < SET_UP {
            let function = s.top().map_or(0, |f| s.function(f).number);
            self.before.put(s, &mut self.input, &is_program, [frame, function.into()], register, node);
        }
        self.flows.iter_mut().for_each(|flow| flow.put(s, ASKS, code, register, node));
        let mut said = self.about(s, node);
        self.rules.put(s, node, &mut said);
        self.done.push(Done::Put(node));
        said
    }
    pub fn folded(&mut self, s: &mut State, node: N, a: N, b: N) -> Said {
        self.input.folded(s, &is_program, node, a, b);
        self.about(s, node)
    }
    pub fn enter(&mut self, s: &mut State) {
        self.enters(s);
        if self.loads < FIRST_WALK {
            self.functions.enter(s);
        } else {
            self.functions.marks(s);
        }
        let is_outside = s.frames.len() <= OUTSIDE + 1;
        let caller = s.frames.len().checked_sub(2).map(|n| s.frames[n].id);
        let Some(frame) = s.frames.pop() else { return };
        self.unproven.enter(s, &is_program, &frame, is_outside);
        self.input.enter(s, &is_program, &frame, caller, is_outside);
        if self.loads < SET_UP {
            let caller = s.frames.len().checked_sub(1);
            self.before.enter(s, &mut self.input, &is_program, &frame, caller);
        }
        self.flows.iter_mut().for_each(|flow| flow.enter(s, ASKS, &frame, is_outside));
        s.frames.push(frame);
    }
    fn run(&self) -> usize {
        (self.loads / SCOPED) as usize
    }
    /// The function `code` is called.
    pub fn calls_from(&mut self, s: &State, code: u32) {
        if let Some(caller) = s.top() {
            let site = (s.function(caller).number, caller.last.map_or(0, |i| i.offset));
            self.copies.called_from(site, s.code.functions[code as usize].number);
        }
    }
    pub fn uses_scope(&mut self, s: &State, level: i64, scope: Val) {
        let (Some(f), Some(scope)) = (s.top(), s.id_of(scope)) else { return };
        let of = s.function(f);
        self.copies.found(s, self.run(), of, f.forms.from, level, scope);
        self.met.scopes.push((of.number, level, scope));
    }
    pub fn uses_own_scope(&mut self, s: &State, level: Option<i64>, scope: Val) {
        if let (Some(scope), true) = (s.id_of(scope), s.top().is_some_and(|f| s.function(f).number % 2 == 1)) {
            self.copies.is_of_loop(self.run(), level, scope);
        }
    }
    pub fn finds_scope(&mut self, s: &mut State, level: Option<i64>, scope: Holder) {
        if self.loads < FIRST_WALK {
            self.functions.found(s, level, scope);
        }
    }
    // One read is the end of the first walk through the program, and the rest is the second one.
    fn of_made(&mut self, s: &mut State, node: N, object: N, said: &mut Said) {
        let made = &mut self.functions;
        if self.loads < FIRST_WALK {
            if s.what(s.v(object)) == Some(What::Scope) {
                made.reads(s, node);
            }
            if self.loads % 64 == 63 {
                made.refuse_running(s);
            }
            if let Some(function) = made.number_of(s, s.v(node)).filter(|function| function % 6 == 5) {
                made.refuse(function);
            }
        } else if self.loads == FIRST_WALK {
            made.settle(s.code, |of| of.start % 7 == 3);
        }
        said.numbers.push(made.running(s).map_or(0.0, |function| f64::from(function) + 1.0));
        if self.loads >= FIRST_WALK {
            self.of_function(s, s.v(node), said);
        }
    }
    fn of_function(&self, s: &mut State, v: Val, said: &mut Said) {
        let made = &self.functions;
        if s.what(v) != Some(What::Function) {
            return;
        }
        said.numbers.extend([made.calls_stay(s, v), made.is_written(s, v)].map(f64::from));
        let Some(takes) = made.takes_of(s, v) else { return };
        for one in takes.iter() {
            let scope = one.scope.map_or(-1.0, |scope| f64::from(super::digest::scope_number(s, scope)));
            let name = of_units(s.words.text(one.name).encode_utf16());
            let is = [one.is_fixed, one.is_written].map(f64::from);
            said.numbers.extend([one.level as f64, f64::from(one.slot), is[0], is[1], scope, name]);
        }
    }
    pub fn makes(&mut self, s: &mut State, v: Val) {
        self.copies.makes(s, self.run(), v);
        self.functions.makes(s, v);
        self.met.made.push(v);
    }
    // Which functions run the interpreter again and which are busy, their numbers decide.
    fn enters(&mut self, s: &State) {
        let [.., caller, f] = s.frames.as_slice() else { return };
        let (caller, of) = (s.function(caller).number, s.function(f));
        if caller % 2 == 0 {
            self.copies.is_busy(caller);
        }
        if of.number % 5 == 3 {
            self.copies.is_guest(of);
        }
    }
    fn of_copies(&mut self, s: &State) -> impl Iterator<Item = f64> {
        self.copies.settle();
        let (copies, mut all) = (&self.copies, vec![self.copies.is_any()]);
        for (function, level, scope) in &self.met.scopes {
            all.extend([copies.is_several(*function, *level), copies.has(*scope)]);
        }
        for of in &s.code.functions {
            all.extend([copies.is_copied(&of.about), copies.is_accessor(of.number)]);
        }
        all.extend(self.met.made.iter().map(|v| copies.is_one_of_many(s, *v)));
        all.into_iter().map(f64::from)
    }
    pub fn call(&mut self, s: &mut State, node: N) -> Said {
        self.unproven.collects(s, node);
        self.unproven.call(s, node, &|_, _| Vec::new());
        self.copied.call(s, node);
        if self.loads < SET_UP {
            self.before.call(s, &mut self.input, &is_program, node);
        }
        let site = s.top().map(|f| (s.function(f).number, f.last.map_or(0, |i| i.offset)));
        if let Some(site) = site {
            self.literals.made(s, node, site);
        }
        self.done.push(Done::Called(node));
        let Some(call) = s.nodes.call(node) else { return Said::default() };
        if s.words.text(call.name) == "fresh" && call.kind == Kind::Array && call.args.is_empty() {
            if let Some(id) = s.id_of(s.v(node)) {
                self.ends.made(id, call.length);
            }
        }
        if !call.is_pure {
            self.calls.push(node);
        }
        let name = changer_of(s, call, |id| id < BOXES && id % 3 == 1).unwrap_or_default();
        let mut said = Said { numbers: vec![of_units(name.encode_utf16())], ..Said::default() };
        if let Some(change) = self.changes.of(s, node) {
            said.change(s, change);
        }
        said
    }
    fn wrote(&mut self, s: &mut State, [node, object, key]: [N; 3]) {
        self.changes.saw(s, s.v(object), s.v(key), s.v(node));
        let Some(id) = s.id_of(s.v(object)).filter(|_| s.is_length(s.v(key))) else { return };
        let was = self.lengths.insert(id, s.v(node));
        if let (Val::Number(now), Some(Val::Number(was))) = (s.v(node), was) {
            if now < was {
                self.changes.shortened(s, id, now, was);
            }
        }
    }
    pub fn surprise(&mut self, s: &mut State, object: N, key: N) {
        self.unproven.spoil(s, s.v(object), s.v(key));
        self.literals.aside(s, s.v(object));
        if let Some(id) = s.id_of(s.v(object)) {
            self.ends.lose(id);
        }
    }
    pub fn lost(&mut self) {
        self.unproven.forget();
    }
    pub fn asks(&mut self, s: &mut State, node: N) {
        let site = s.top().map_or((0, 0), |f: &Frame| (s.function(f).number, f.last.map_or(0, |i| i.offset + 1)));
        self.flows.iter_mut().for_each(|flow| flow.asks(s, ASKS, site, &[node]));
        self.done.push(Done::Asked(node));
    }
    pub fn swept(&mut self, s: &State) {
        self.unproven.swept(s);
        self.input.swept(s);
        self.before.swept(s);
        self.rules.swept(s);
    }
    /// At the end: the places in the code that something from outside could reach, and all names
    pub fn ends(&mut self, s: &mut State) -> Said {
        let sites = self.flows.iter().flat_map(|flow| flow.reached().into_iter().chain([(0, 0)]));
        let mut numbers: Vec<f64> = sites.flat_map(|(code, at)| [f64::from(code), f64::from(at)]).collect();
        let Rules { names, seen, rewritten, programs, .. } = &mut self.rules;
        names.settle(s, |function| function % 2 == 1);
        for v in seen.iter() {
            let name = names.of(s, *v);
            numbers.push(of_units(s.words.text(name).encode_utf16()));
            numbers.push(s.id_of(*v).map_or(0, |id| names.runs_of(id).len()) as f64);
        }
        numbers.extend(programs.iter().map(|program| f64::from(rewritten.has(*program))));
        numbers.extend(self.of_copies(s));
        let mut said = Said { numbers, ..Said::default() };
        if self.loads < FIRST_WALK {
            self.functions.settle(s.code, |of| of.start % 7 == 3);
        }
        for v in &self.met.made {
            self.of_function(s, *v, &mut said);
        }
        let texts = self.functions.texts(s.code);
        let mut texts: Vec<_> = texts.map(|(about, text)| (about, of_units(text.iter().copied()))).collect();
        texts.sort_unstable_by_key(|(about, _)| *about);
        said.numbers.extend(texts.iter().map(|(_, text)| *text));
        said
    }
}
impl Said {
    // What a call wrote and what was there before, as far as anybody knows
    fn change(&mut self, s: &State, Change { id, name, before, after }: Change) {
        let count = after.as_ref().map_or(-1.0, |after| after.len() as f64);
        let id = s.id_text(id).map_or(0.0, f64::from);
        self.numbers.extend([id, of_units(name.encode_utf16()), before.len() as f64, count]);
        for (key, v) in before.into_iter().chain(after.unwrap_or_default()) {
            self.values.push(key);
            self.values.extend(v);
            self.numbers.push(f64::from(v.is_none()));
        }
    }
}
const SET_UP: u64 = 40; // Reads until the program begins
const SCOPED: u64 = 16; // Reads until the next run, for the copies of scopes
const FIRST_WALK: u64 = 150; // Reads until what it found of functions is asked for
const EACH: u64 = 4; // Reads of an entry until the next instruction begins
const RUN: u64 = 32; // Reads until the next run
const SETTLED: u64 = 50; // Reads until the names are given once more
impl Rules {
    // Something is asked of a value that was read or put somewhere.
    fn ask(&mut self, s: &mut State, n: N, cell: Place, said: &mut Said) {
        let mut tables = Tables { names: &self.names, pieces: &mut self.pieces, rewritten: &self.rewritten };
        if let Some(now) = &mut self.now {
            said.numbers.push(f64::from(self.kept.keeps(s, &mut tables, now, n, cell)));
        }
        if let Some(made) = &mut self.made {
            said.numbers.push(f64::from(made.has(s, &mut tables, n)));
        }
    }
    fn see(&mut self, s: &State, v: Val) {
        let Some(f) = s.top().filter(|_| s.id_of(v).is_some()) else { return };
        let site = (s.function(f).number, f.last.map_or(0, |i| i.offset));
        let within = Some(s.function(f).number).filter(|number| number % 3 == 1);
        if self.names.is_new(s, v) {
            self.seen.push(v);
        }
        self.names.see(s, v, site, (self.reads / RUN) as i64, self.reads % 3 != 0, within);
    }
    fn load(&mut self, s: &mut State, n: N, object: N, key: N, said: &mut Said) {
        self.see(s, s.v(object));
        let is_cell = s.nodes.get(n).op == Op::Cell;
        let is_entry =
            is_cell && matches!((s.v(n), s.v(key)), (Val::Number(_) | Val::Text(_), Val::Number(x)) if x >= 0.0);
        if is_cell {
            self.ask(s, n, s.nodes.get(n).cell, said);
        }
        if !is_entry {
            return;
        }
        self.reads += 1;
        let Unit { program, address } = self.pieces.unit_of(s, n);
        said.nodes.push(address);
        if let Program::Pieces(number) = program {
            said.numbers.push(f64::from(number));
        }
        if self.reads % SETTLED == 0 {
            self.names.settle(s, |function| function % 2 == 1);
        }
        if self.reads % EACH != 0 {
            return;
        }
        let origin = counted_from(&s.nodes, address, false);
        let pc = place_name(s, &self.names, origin.node);
        let variables = self.as_written.iter();
        let as_written: HashSet<PlaceName> =
            variables.map(|((_, key), v)| PlaceName::Variable(self.names.of(s, *v), *key)).collect();
        let run = Run { program, pc, by: origin.by, as_written: Rc::new(as_written) };
        if let Val::Number(at) = s.v(address) {
            self.rewritten.begins(program, at);
        }
        self.programs.push(program);
        let now = self.reads;
        let position = self.last.unwrap_or(NONE);
        let read_ahead = Some(origin).filter(|_| self.reads % (3 * EACH) != 0);
        self.made = Some(MadeOfProgram::new(run.clone(), read_ahead));
        let about = About { run, value: n, read: n, key: address, origin: read_ahead, position, now };
        self.now = Some(self.kept.of_instruction(s, &self.names, about));
    }
    fn write(&mut self, s: &mut State, [n, object, key]: [N; 3], cell: Place) {
        self.see(s, s.v(object));
        let (v, at) = (s.v(object), s.v(key));
        if s.what(v) == Some(What::Scope) {
            if let (Some(id), Some(key)) = (s.id_of(v), s.key(at)) {
                if s.is_const(n) {
                    self.as_written.insert((id, key), v);
                } else {
                    self.as_written.remove(&(id, key));
                }
            }
        }
        // What was put there before any instruction began is the program itself.
        if let (true, Some(id), Val::Number(at)) = (cell.is_some(), s.id_of(v), at) {
            if self.programs.contains(&Program::Object(id)) {
                self.rewritten.put(Program::Object(id), at);
            }
        }
    }
    fn put(&mut self, s: &mut State, n: N, said: &mut Said) {
        self.puts += 1;
        self.ask(s, n, Place::NONE, said);
        if self.puts % 3 == 0 {
            self.kept.was_put(n, self.reads);
        }
        if self.puts % 5 == 0 {
            self.last = Some(n);
        }
    }
    fn swept(&mut self, s: &State) {
        self.kept.swept(s);
        if let Some(now) = &mut self.now {
            now.swept(s);
        }
        if let Some(made) = &mut self.made {
            made.swept(s);
        }
    }
}
