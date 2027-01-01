//! What a lift hears of the walk: each place that is read or written, each call, each choice of an instruction.

use super::super::before_run::Spot;
use super::super::closures::Taken;
use super::super::code::Instruction;
use super::super::cutting::Site;
use super::super::dispatch::{is_picked, picker_of, Kind};
use super::super::ends::is_from_end;
use super::super::eyes::Eyes;
use super::super::given::{Source, NOBODY};
use super::super::memory::MOST_PASSED;
use super::super::moved::changer_of;
use super::super::names::{is_index, Program};
use super::super::node::{Kind as Made, Node, Op, CHAR, LOOKED_UP, N, NONE};
use super::super::place::{Holder, Key, Keys, Place, BOXES};
use super::super::remembered::is_memory_at;
use super::super::same_code::work_of;
use super::super::state::{Called, Copied, Frame, State};
use super::super::values_before::Name as ValueName;
use super::super::words::{What, Word};
use super::close::{is_register, Ending};
use super::formulas::{variable_of, Home};
use super::order::InOrder;
use super::writes::place_in;
use super::{is_kept, Asked, At, Class, Head, Late, Lift, Look, Mark, Moving, Position, Rule, Stretch, Write};
use crate::lifted::{self, is_it, Id};
use crate::value::{Sign, Val};
use std::rc::Rc;

const TABLE: f64 = 1073741823.0; // V8 first checks whether a number fits a jump table at all
const NOWHERE: usize = usize::MAX; // Not among what a call got
const MOST_MADE: usize = 10_000; // Objects of which is kept who made them
const MOST_LOOKS: usize = 500_000; // Entries of lists that built-in functions got as a whole, in one run

/// Who the program is, for those that ask it with nothing but the state of the walk
pub(super) struct Asks {
    program: Option<Program>,
    part_of: Rc<std::collections::HashMap<Holder, Program>>,
}
impl Asks {
    pub fn is(&self, s: &State, v: Val) -> bool {
        match (self.program, v) {
            (None, _) => false,
            (Some(Program::Text(key)), Val::Text(_)) => s.keys.known(v) == Some(key),
            (Some(program), _) => {
                s.id_of(v).is_some_and(|id| program == Program::Object(id) || self.part_of.get(&id) == Some(&program))
            }
        }
    }
}

impl Lift<'_> {
    // ---- Where it is
    pub(super) fn site(&self, s: &State) -> Site {
        s.top().map_or((0, 0), |f| s.code.site(f.code, f.last.map_or(0, |i| i.offset)))
    }
    /// Inside a function that the VM calls but that is no part of it, nothing belongs to the VM's instruction.
    pub(super) fn is_away(&self, s: &State) -> bool {
        s.is_aside || s.top().is_some_and(|f| f.forms.outside)
    }
    /// Nothing of the VM ran yet in this moment, in the second look.
    pub(super) fn is_before(&self) -> bool {
        !self.is_first && self.run.is_none()
    }
    pub(super) fn program_asked(&self) -> Asks {
        Asks { program: self.run.map(|run| self.runs[run].kept.program), part_of: self.part_of.clone() }
    }
    pub(super) fn is_program(&self, s: &mut State, v: Val) -> bool {
        s.key(v);
        self.program_asked().is(s, v)
    }
    /// The same for the object of a read or write, which tells it of a piece from which no instruction came yet.
    pub(super) fn is_program_at(&mut self, s: &mut State, object: N, key: N) -> bool {
        let Some(run) = self.run else { return false };
        if self.is_program(s, s.v(object)) {
            return true;
        }
        let program = self.runs[run].kept.program;
        matches!(program, Program::Pieces(_)) && self.about.pieces.unit_at(s, object, key).program == program
    }
    fn is_of_program(&mut self, s: &mut State, n: N) -> bool {
        let node = *s.nodes.get(n);
        match node.op {
            Op::Const => true,
            Op::Cell => node.is(CHAR) || self.is_program_at(s, node.args[0], node.args[1]),
            Op::Reg => false,
            _ => {
                let args = s.nodes.args(n).to_vec();
                !args.is_empty() && args.into_iter().all(|a| a != NONE && self.is_of_program(s, a))
            }
        }
    }

    // ---- What hangs on an input
    pub(super) fn is_unsaid(&self, s: &State, n: N) -> bool {
        self.holds_from(s, n).is_some()
    }
    // What lies in an object was given to this call, which still runs. With `make(4)` for `const make = (v) => [v]`
    // the list is the script's own as soon as it has it (#636).
    fn holds_from(&self, s: &State, n: N) -> Option<Source> {
        let source = self.unsaid.get(&s.id_of(s.v(n))?).copied();
        source.filter(|source| !crate::repairs::are_on() || self.inputs.is_still_open(*source))
    }
    fn given_by(&mut self, s: &State, n: N) -> Option<Source> {
        let sources = self.holds_from(s, n).into_iter().chain(self.inputs.opened_by(s, n));
        sources.reduce(|one, other| self.inputs.later(one, other))
    }
    /// Which call gave it, until that is over. NOBODY if the code does not say what it is.
    pub(super) fn unsaid_by(&mut self, s: &mut State, n: N) -> Option<Source> {
        if self.inputs.is_said(s, n) {
            self.given_by(s, n)
        } else {
            Some(NOBODY)
        }
    }
    pub(super) fn is_unsaid_now(&mut self, ids: impl IntoIterator<Item = Holder>, source: Source) {
        for id in ids {
            let known = self.unsaid.get(&id).map_or(source, |known| self.inputs.later(*known, source));
            self.unsaid.insert(id, known);
        }
    }
    // The same for what a call before the first step was given, where something can lie that nobody was told of.
    fn unsaid_in(&mut self, s: &mut State, mut n: N) -> Option<Source> {
        loop {
            let (v, op) = (s.v(n), s.nodes.get(n).op);
            if op == Op::Spread {
                n = s.nodes.arg(n, 0);
                continue;
            }
            if !v.is_ref() {
                return self.unsaid_by(s, n);
            }
            if let Some(source) = self.given_by(s, n) {
                return Some(source);
            }
            if s.what(v) == Some(What::Function) {
                let source = self.unsaid_functions.get(s.about(v)).copied();
                return source.filter(|source| self.inputs.is_still_open(*source));
            }
            let is_known = s.id_of(v).is_some_and(|id| self.made_before.contains(&id));
            if is_known || s.is_native(v) || self.inputs.is_standard(s, n) {
                return None;
            }
            if op != Op::Cell {
                return Some(NOBODY);
            }
            n = s.nodes.arg(n, 0); // A list in a literal comes without a word
        }
    }
    fn given_unsaid(&mut self, s: &mut State, node: N) -> Option<Source> {
        let args = s.nodes.args(node).to_vec();
        let mut last = None;
        for n in args.into_iter().filter(|n| *n != NONE) {
            let source = self.unsaid_in(s, n);
            last = last.into_iter().chain(source).reduce(|one, other| self.inputs.later(one, other));
        }
        last
    }
    // `[x].slice()[0]`: nothing tells which entry of a list that the language made is the input (#637).
    fn takes_out(&mut self, s: &State, node: N, object: N) {
        let read = *s.nodes.get(node);
        if read.op != Op::Cell || read.from != NONE {
            return;
        }
        let Some(source) = self.holds_from(s, object) else { return };
        if read.v.is_plain() {
            self.inputs.taken_out(s, node, source);
        } else if let Some(id) = s.id_of(read.v) {
            // Pairs that nobody tells of
            if s.nodes.call(object).is_some_and(|call| s.words.text(call.name) == "entries") {
                self.is_unsaid_now([id], source);
            }
        }
    }
    // `list.sort()`, where what it gets or that it runs at all can hang on an input
    fn changes_outside(&mut self, s: &mut State, node: N, ids: &[Holder]) {
        let sources = self.given_unsaid(s, node).into_iter().chain(self.inputs.led_by());
        if let Some(source) = sources.reduce(|one, other| self.inputs.later(one, other)) {
            self.is_unsaid_now(ids.iter().copied(), source);
        }
    }
    // A function of the language hands on what it was given, `Array.of(x)`, into what it makes (#621).
    fn hands_on(&mut self, s: &mut State, node: N, callee: N, is_fresh: bool) {
        if s.nodes.call(node).is_some_and(|call| s.words.text(call.name) == "delete []") {
            if let Some(id) = s.id_of(s.v(s.nodes.arg(node, 0))) {
                self.changes_outside(s, node, &[id]);
            }
            return;
        }
        let Some(id) = s.id_of(s.v(node)) else { return };
        self.made_before.insert(id);
        // What a function of the script writes is seen.
        let is_native = callee != NONE && s.is_native(s.v(callee));
        if is_fresh || is_native {
            if let Some(source) = self.given_unsaid(s, node) {
                self.is_unsaid_now([id], source);
            }
        }
    }
    /// What the instructions behind this place mean depends on these values: which handler goes where, or what the
    /// program is from now on. If something that came in is in them, that is known for the recorded ones only. A place
    /// in the code that never got such a value works with numbers of the program, also where a rolling key hides them.
    pub(super) fn asks_if_given(&mut self, s: &mut State, nodes: &[N]) -> bool {
        let site = self.site(s);
        if self.is_first {
            let asks = self.program_asked();
            let is_program = |s: &State, v: Val, _: N| asks.is(s, v);
            if nodes.iter().any(|n| *n != NONE && self.incoming.has(s, &is_program, *n)) {
                self.about.rewriting.insert(site);
            }
            return false;
        }
        if !self.about.rewriting.contains(&site) {
            return false;
        }
        for n in nodes.iter().copied().filter(|n| *n != NONE) {
            let v = s.v(n);
            if self.is_of_program(s, n) || v.is_ref() || matches!(v, Val::Number(x) if x.is_nan()) {
                continue;
            }
            let asked = self.is_that(s, n);
            self.stretch_mut().conditions.push(asked);
        }
        true
    }
    // That a value is the one of the recording.
    fn is_that(&self, s: &mut State, n: N) -> Asked {
        let v = s.v(n);
        let site = self.site(s);
        Asked { node: self.is_value(s, n), outcome: true, mark: Mark::Is(site, v) }
    }
    fn is_value(&self, s: &mut State, n: N) -> N {
        let v = s.v(n);
        let other = s.constant(v);
        s.add(Node::two(Op::Two(Sign::Same), n, other, Val::Bool(true)))
    }

    // ---- Reads
    // What the VM leaves in its memory for whoever started it.
    fn leaves(&mut self, s: &mut State, [node, object, key]: [N; 3]) {
        let Some(ended) = self.ended else { return };
        let (of, at) = (s.v(object), s.v(key));
        let is_variable = s.what(of) == Some(What::Scope) && (s.about(of) == "global" || crate::repairs::are_on());
        let place = if is_variable {
            let Some(name) = self.name_of_cell(s, object, key) else { return };
            At::Variable(name)
        } else {
            At::Cell(s.nodes.get(node).cell)
        };
        if !self.runs[ended].written.contains(&place) {
            return;
        }
        // One that the program names itself, or that a function around the loop has, is one of its variables, and it
        // gives what is in it at the end. Of a list or an object the script reads what it wants behind that.
        if let At::Variable(name) = place {
            if !s.v(node).is_ref() {
                let name = self.id_of_name(s, name);
                let f = self.left_in(name);
                self.runs[ended].outputs.set(place, f);
            }
            return;
        }
        let Some(id) = s.id_of(of) else { return };
        // The length that somebody finds the last entry with, as `s[s.length - 1]` and pop() do, is nothing that was
        // left for them. One that was asked for something else as well stays.
        let asked = self.runs[ended].lengths.get(&id).copied().unwrap_or(0);
        if s.is_length(at) {
            self.runs[ended].lengths.insert(id, asked + 1);
        }
        if asked > 0 && is_from_end(s, id, key) {
            let length = At::Cell(State::length_cell(id));
            self.runs[ended].lengths.insert(id, asked - 1);
            if asked == 1 {
                self.runs[ended].outputs.remove(length);
            }
        }
        if self.runs[ended].outputs.has(place) {
            return;
        }
        let holder = self.name_of(s, of);
        let v = self.value(s, of);
        self.runs[ended].things.set(holder, v);
        let f = self.left_at(s, holder, at);
        self.runs[ended].outputs.set(place, f);
    }
    // Under which name the script found the objects of the browser
    fn finds_by_name(&mut self, s: &mut State, [node, object, key]: [N; 3]) {
        let (v, of, at) = (s.v(node), s.v(object), s.v(key));
        let is_page = s.about(of) == "global";
        let Val::Text(_) = at else { return };
        let (Some(name), holder) = (s.key(at), s.id_of(of)) else { return };
        if is_page && matches!(self.page, Val::Undefined) {
            self.page = of;
        }
        // `globalThis.Math` is the same as `Math`, unless the page put something else there.
        let word = |s: &State| String::from_utf16_lossy(&s.keys.text_of(name));
        let around = holder.and_then(|id| self.globals.get(id).copied());
        let around = around.map(|key| String::from_utf16_lossy(&s.keys.text_of(key)));
        let from = s.nodes.get(node).from;
        let is_named = !is_page
            && from == NONE
            && around.as_deref() == Some("globalThis")
            && crate::formula::builtin::is_of_language(&word(s));
        if let Some(id) = s.id_of(v).filter(|_| (is_page || is_named) && v.is_ref()) {
            if !self.globals.has(id) {
                self.globals.set(id, name);
            }
        }
        let is_its_own = s.what(v) == Some(What::Native) && s.about(v) == word(s);
        let around = holder.and_then(|id| self.globals.get(id).copied());
        let is_home = around.is_some_and(|key| {
            crate::formula::builtin::is_of_language(&String::from_utf16_lossy(&s.keys.text_of(key)))
        });
        if let (Some(id), Some(holder), true) = (s.id_of(v), around, is_home && is_its_own) {
            let page = self.page;
            self.homes.entry(id).or_insert(Home { page, name: holder, v: of });
        }
    }
    // What a function of a handler reads by itself was there before the instruction, unless that wrote it.
    fn reads_place(&mut self, s: &mut State, [node, object, key]: [N; 3]) {
        let (n, of, at) = (*s.nodes.get(node), s.v(object), s.v(key));
        let holder = s.id_of(of);
        let is_in_turn = holder.is_some_and(|id| self.stretch().shifted.contains_key(&id));
        // The place that is read now: a variable can hold what came out of the program before.
        let is_memory = is_memory_at(s, of, at);
        let is_of_object = is_kept(s, of, at);
        if self.has_formulas && (is_memory || is_of_object) {
            self.meet(s, object, key, false);
        }
        if self.has_formulas && is_index(at) {
            self.is_still_there(s, object, key);
        }
        if n.op != Op::Cell || n.from != NONE {
            return;
        }
        // Also what no formula names in the end: another step may need it to try its formula here.
        let is_entry = is_memory || (is_of_object && !s.is_code(n.v));
        if is_entry {
            let serial = s.nodes.serial_of(node);
            let length = s.length_of(of);
            let stretch = self.stretch_mut();
            if is_in_turn {
                let before = stretch.writes.iter().map(|(_, w)| w).chain(stretch.seen.iter().map(|(_, w)| w));
                let written = before.map(|w| w.turn).collect();
                stretch.late.push(Late { node, since: stretch.calls.len(), at: serial, written, is_asked: true });
            } else if let Some(id) = holder {
                let is_written = stretch.writes.iter().any(|(_, w)| w.target.is_some_and(|to| is_it(s.v(to[0]), of)));
                stretch.asked.entry(id).or_insert(if is_written { None } else { length });
            }
        }
        let place = At::Cell(n.cell);
        let is_new = n.cell.is_some() && !(is_in_turn && is_entry) && is_memory;
        if is_new && !self.stretch().writes.has(place) && !self.taken_away.has(node) && !self.was_taken(holder, at) {
            self.stretch_mut().reads.set(place, n.v);
        }
        if let (Some(id), true) = (holder, is_index(at)) {
            self.reads_copied(s, id, n.cell.key(), n.v);
        }
    }
    // `((...all) => all[0])(...list)`: V8 hands over the whole list, so only its copy shows what lay in it.
    fn reads_copied(&mut self, s: &State, copy: Holder, key: Key, v: Val) {
        let Some(Copied { from, at, epoch }) = s.copied.get(&copy).copied() else { return };
        let length = s.lengths.get(&from).copied().unwrap_or(0.0);
        let Some(key) = key.checked_sub(at).filter(|key| epoch == s.epoch && f64::from(*key) < length) else { return };
        let stretch = self.stretch_mut();
        let is_in = |place: At| matches!(place, At::Cell(cell) if [copy, from].contains(&cell.holder()));
        let is_moved = [copy, from].iter().any(|id| stretch.shifted.contains_key(id));
        if is_moved || stretch.writes.iter().any(|(place, _)| is_in(place)) {
            return;
        }
        let place = At::Cell(Place::new(from, key));
        if !stretch.reads.has(place) {
            stretch.reads.set(place, v);
            stretch.began.get_or_insert_with(Default::default).set(place, v);
        }
    }
    // The same for a function that is no part of the VM but whose text the program has
    fn picks_handler(&mut self, s: &mut State, node: N, object: N, key: N) -> bool {
        let v = s.v(node);
        if !s.is_code(v) || s.is_native(v) {
            return false;
        }
        let picker = if is_picked(s, key) { Some(key) } else { picker_of(s, object) };
        picker.is_some_and(|picker| self.offer(s, Kind::Table, picker))
    }
    // The function that runs next. An opcode whose handler was replaced is an opcode of its own from then on.
    pub(super) fn picked(&mut self, s: &mut State, node: N, object: N) {
        self.handler = if node == NONE { Val::Null } else { s.v(node) };
        self.table = if object == NONE { Val::Undefined } else { s.v(object) };
        self.tables.extend(s.id_of(self.table));
        self.run_mut().handlers = self.table;
        if let Some(function) = self.about.functions.number_of(s, self.handler).filter(|_| self.is_first) {
            self.about.functions.refuse(function);
        }
        if let Some(id) = s.id_of(self.handler) {
            self.about.handlers.add(id);
        }
        let content = self.content_of(s, self.handler);
        let Some(opcode) = self.step.as_ref().map(|step| step.opcode) else { return };
        let list = self.versions.entry(opcode).or_default();
        let at = list.iter().position(|other| *other == content).unwrap_or_else(|| {
            list.push(content);
            list.len() - 1
        });
        let is_placed = node != NONE
            && s.nodes.get(node).op == Op::Cell
            && s.nodes.get(node).cell.is_some()
            && s.is_code(self.handler);
        let from = is_placed.then(|| {
            let [object, key] = s.nodes.get(node).args;
            (self.slot_of(s, object, s.v(key)), self.number_of(content))
        });
        let kind = (at > 0).then(|| {
            let mut units = self.all.texts.units(opcode).to_vec();
            units.extend(format!("'{at}").encode_utf16());
            self.all.text_of(&units)
        });
        if let Some(step) = &mut self.step {
            step.out.from = from.or(step.out.from);
            step.out.kind = kind.unwrap_or(step.out.kind);
        }
    }
    // Where a handler lies, and which one it is
    fn slot_of(&mut self, s: &mut State, object: N, key: Val) -> Id {
        let name = self.about.names.of(s, s.v(object));
        let key = s.texts.text_of(key);
        let mut units: Vec<u16> = format!("{}.", s.words.text(name)).encode_utf16().collect();
        units.extend(s.texts.units(key));
        self.all.text_of(&units)
    }
    fn number_of(&mut self, content: u32) -> Id {
        let next = self.numbers.len();
        let n = *self.numbers.entry(content).or_insert(next);
        self.all.word(&n.to_string())
    }
    // What a function does, as a number that all with the same bytecode have
    fn content_of(&mut self, s: &mut State, v: Val) -> u32 {
        let about = s.about(v).to_string();
        if let Some(known) = self.contents.get(&about) {
            return *known;
        }
        let does = match s.code.functions.iter().position(|f| f.about == about) {
            Some(n) => work_of(s.code, &mut s.texts, n),
            None => about.bytes().collect(),
        };
        let next = self.works.len() as u32;
        let content = *self.works.entry(does).or_insert(next);
        self.contents.insert(about, content);
        content
    }
    pub(super) fn puts_handler(&mut self, s: &mut State, cell: Place, object: N, key: Val, v: Val) {
        let was = self.placed.insert(cell, v);
        let handlers = &self.about.handlers;
        let is_handler = |v: Val| s.id_of(v).is_some_and(|id| handlers.was_picked(id));
        let is_one = is_it(s.v(object), self.table) || is_handler(v) || was.is_some_and(is_handler);
        if self.step.is_none() || self.is_away(s) || !is_one {
            return;
        }
        let slot = self.slot_of(s, object, key);
        let contents = [Some(v), was].map(|v| v.map(|v| self.content_of(s, v)));
        let [now, was] = contents.map(|content| content.map(|content| self.number_of(content)));
        if let (Some(now), Some(step)) = (now, &mut self.step) {
            step.out.puts.push((slot, now, was));
        }
    }

    // ---- What moves the position
    /// It was put into a list, a stack or a variable that not every instruction writes.
    pub(super) fn put_elsewhere(&mut self, node: N) {
        if !self.is_first {
            self.kept.was_put(node, self.total as u64);
        }
    }
    pub(super) fn puts(&mut self, spot: Spot, node: N) {
        if self.is_first && self.step.is_some() {
            self.about.each_step.wrote(spot, self.total as u64);
        } else if !self.is_first && !self.about.each_step.has(spot) {
            self.put_elsewhere(node);
        }
    }
    pub(super) fn counted(&mut self, s: &State, name: Option<super::PlaceName>, node: N) {
        let Val::Number(v) = s.v(node) else { return };
        let inside = self.run.filter(|_| !self.is_away(s));
        let coming = self.about.counters.get(self.runs.len()).copied().flatten();
        let pc = inside.map_or(coming, |run| self.runs[run].kept.pc);
        if name == pc {
            self.written = node;
        }
        if let (true, Some(name @ super::PlaceName::Entry(..))) = (self.about.moving != Moving::No, name) {
            self.held.insert(name, v);
        }
        if name.is_none() || name != pc {
            return;
        }
        match inside {
            Some(run) => {
                self.counter = Some(v * self.runs[run].kept.by);
                self.stretch_mut().moved = node;
            }
            None => {
                let by = self.about.factors.get(self.runs.len()).copied().unwrap_or(1.0);
                self.upcoming = Some(v * by);
            }
        }
    }

    // ---- Built-in functions
    // `f(...list)` and `f.apply(on, list)`. What the call itself lists, `f.apply(on, [a, b])`, was nowhere before.
    fn hands_over(&mut self, s: &mut State, list: N) {
        self.reads_all(s, &[list], false);
        let is_listed = s.name_of(list) == "fresh";
        if let Some(id) = s.id_of(s.v(list)).filter(|_| !is_listed && !self.is_program(s, s.v(list))) {
            self.reads_length(s, id);
        }
    }
    // How many there are decides what a function gets, and no bytecode asks for it.
    fn reads_length(&mut self, s: &State, id: Holder) {
        if self.stretch.is_none() || self.is_away(s) {
            return;
        }
        let (place, length) = (At::Cell(State::length_cell(id)), s.count_in(id));
        let stretch = self.stretch_mut();
        if let Some(length) = length.filter(|_| !stretch.reads.has(place) && !stretch.writes.has(place)) {
            stretch.reads.set(place, Val::Number(length));
        }
    }
    // One that gets a list as a whole reads all that lies in it, and no bytecode says so. One that is handed over again
    // and again is looked through as long as that is little work, since more can have come into it.
    fn reads_all(&mut self, s: &mut State, nodes: &[N], is_flat: bool) {
        if self.stretch.is_none() || self.is_away(s) {
            return;
        }
        for v in nodes.iter().filter(|n| **n != NONE).map(|n| s.v(*n)).collect::<Vec<Val>>() {
            let Some(id) = s.id_of(v) else { continue };
            let run = self.run();
            if self.is_program(s, v) || (run.looks > MOST_LOOKS && run.wholes.contains(&id)) {
                continue;
            }
            let mut contents = s.contents_of(v, is_flat);
            self.adds_changed(s, v, is_flat, &mut contents);
            let run = self.run_mut();
            if !is_flat {
                run.wholes.insert(id);
            }
            run.looks += contents.len();
            for (cell, held) in contents {
                let place = At::Cell(cell);
                let at = Keys::index(cell.key()).map_or(Val::Undefined, |n| Val::Number(n.into()));
                if self.stretch().writes.has(place) || self.was_taken(Some(id), at) {
                    continue;
                }
                let stretch = self.stretch_mut();
                if !stretch.reads.has(place) {
                    stretch.reads.set(place, held);
                }
                // One that was read before is read again behind the move, and then holds something else.
                let first = stretch.reads.get(place).copied().unwrap_or(held);
                let began = stretch.began.get_or_insert_with(Default::default);
                if !began.has(place) {
                    began.set(place, first);
                }
            }
            if !is_flat && s.forms.counts.contains_key(&id) {
                self.reads_length(s, id);
            }
            let length = s.count_in(id);
            let place = State::length_cell(id);
            let last = length.and_then(|length| s.key(Val::Number(length - 1.0))).map(|key| Place::new(id, key));
            let stretch = self.stretch_mut();
            // A push() or pop() in front of it made it another one, and asked for the first.
            let is_later = [Some(place), last].into_iter().flatten().any(|cell| stretch.writes.has(At::Cell(cell)));
            let was = if is_later { stretch.asked.get(&id).copied().flatten() } else { length };
            if let (Some(began), Some(was)) = (&mut stretch.began, was) {
                if !began.has(At::Cell(place)) {
                    began.set(At::Cell(place), Val::Number(was));
                }
            }
        }
    }
    // With the same arguments a method leaves the same program. Of an object among them nobody knows that.
    fn rewrites_by_call(&mut self, s: &mut State, node: N) {
        let Some(call) = s.nodes.call(node).cloned() else { return };
        let asks = self.program_asked();
        let is_one = |id: Holder| asks.is_holder(id);
        let Some(name) = changer_of(s, &call, is_one) else { return };
        let args: Vec<N> = call.args.iter().copied().filter(|a| *a != NONE && !asks.is(s, s.v(*a))).collect();
        let is_given = self.asks_if_given(s, &args) && !self.is_first;
        if is_given && args.iter().any(|a| s.v(*a).is_ref() && !s.is_code(s.v(*a))) {
            self.is_rewritten_by(&name);
        }
    }
    pub(super) fn is_rewritten_by(&mut self, what: &str) {
        let what = self.all.word(what);
        if !self.beside.rewritten_by.contains(&what) {
            self.beside.rewritten_by.push(what);
        }
    }
    // A function was put into the list of handlers.
    pub(super) fn makes_handler(&mut self, s: &mut State, key: N, node: N) {
        let Some(f) = s.top() else { return };
        let (function, offset) = (s.function(f), f.last.map_or(0, |i| i.offset));
        let by = (function.number, function.script, offset);
        let texts = s.nodes.args(node).iter().filter(|n| **n != NONE).map(|n| s.v(*n));
        let text = texts.filter(|v| matches!(v, Val::Text(_))).last();
        let text = text.and_then(|v| if let Val::Text(n) = self.value(s, v) { Some(n) } else { None });
        let (code, at) = (self.all.word(s.about(s.v(node))), s.steps as f64);
        let opcode = self.value(s, s.v(key));
        let name = s.top().map_or(&[][..], |f| &s.code.functions[f.code as usize].name);
        let name = self.all.text_of(name);
        let step = self.step();
        let during = (self.steps.len(), step.out.kind, step.pc);
        self.beside.made.push(lifted::Made { opcode, code, text, at, name, by, during });
    }
    /// The outermost function is over: this is what the script gave, or a function that the browser called.
    pub(super) fn ends_with(&mut self, s: &mut State, acc: N, last: Option<Instruction>) {
        if !last.is_some_and(|i| s.code.names[i.name as usize].text == "Return") {
            return;
        }
        let v = if acc == NONE { Val::Undefined } else { self.value(s, s.v(acc)) };
        self.runs.iter_mut().rev().take_while(|run| run.end.is_none()).for_each(|run| run.end = Some(v));
    }
    fn moves_handlers(&mut self, s: &mut State, node: N) {
        let Some(call) = s.nodes.call(node).cloned() else { return };
        let Some(name) = changer_of(s, &call, |id| self.tables.contains(&id)) else { return };
        let args = call.args.iter().skip(1).copied().filter(|a| *a != NONE);
        let args: Vec<N> = args.map(|a| if s.is_code(s.v(a)) { place_in(s, a) } else { a }).collect();
        self.asks_if_given(s, &args);
        if self.is_first {
            return;
        }
        let list = call.args.first().copied().filter(|n| *n != NONE);
        let id = list.and_then(|list| s.id_of(s.v(list)));
        let moved = id.and_then(|id| self.moved_by(s, &call, id));
        let (Some(list), Some(id), Some((before, after))) = (list, id, moved) else {
            let name = self.all.word(&name);
            if !self.beside.unfollowed.contains(&name) {
                self.beside.unfollowed.push(name);
            }
            return;
        };
        for n in 0..before.len().max(after.len()) {
            let (was, now) = (before.get(n), after.get(n));
            let Some(key) = s
                .key(Val::Number(n as f64))
                .filter(|_| !matches!((was, now), (Some(was), Some(now)) if is_it(*was, *now)))
            else {
                continue;
            };
            let cell = Place::new(id, key);
            match now {
                Some(now) => self.puts_handler(s, cell, list, Val::Number(n as f64), *now),
                None => _ = self.placed.remove(&cell),
            }
        }
    }
    // The list before and after such a call, if that is known: everything that it did follows from the list before and
    // from its arguments.
    fn moved_by(&self, s: &mut State, call: &super::super::node::Call, id: Holder) -> Option<(Vec<Val>, Vec<Val>)> {
        if !self.tables.contains(&id) {
            return None;
        }
        let values: Vec<Val> =
            call.args.iter().skip(1).map(|a| if *a == NONE { Val::Undefined } else { s.v(*a) }).collect();
        let is_whole = |v: &Val| matches!(v, Val::Number(x) if x.fract() == 0.0);
        if !values.iter().all(|v| s.is_code(*v) || matches!(v, Val::Undefined) || is_whole(v)) {
            return None;
        }
        let mut before = Vec::new();
        while let Some(v) =
            s.key(Val::Number(before.len() as f64)).and_then(|key| self.placed.get(&Place::new(id, key)))
        {
            before.push(*v);
        }
        let after = super::super::moved::after(s.words.text(call.name), &before, &values)?;
        let length = s.length_of(s.v(call.args[0]));
        let is_it = length == Some(after.len() as f64) && after.iter().all(|v| s.is_code(*v));
        is_it.then_some((before, after))
    }
    // What a function of a handler reads by itself was there before the instruction, unless that wrote it.
    fn sees(&mut self, s: &mut State, [node, object, key]: [N; 3]) {
        let Node { op, cell, from, .. } = *s.nodes.get(node);
        let (of, at, v) = (s.v(object), s.v(key), s.v(node));
        let is_read = op == Op::Cell && cell.is_some() && from == NONE && !v.is_other();
        if !is_read || !is_kept(s, of, at) || self.is_written(cell) || self.was_taken(s.id_of(of), at) {
            return;
        }
        let reads = &mut self.stretch_mut().reads;
        if !reads.has(At::Cell(cell)) {
            reads.set(At::Cell(cell), v);
        }
    }
    // `list.some(f)` reads the list without a word in the trace, but f gets what it read.
    fn sees_entry(&mut self, s: &mut State, call: &Called, given: &[Val], rounds: i64) {
        const OVER: [&str; 13] = [
            "forEach",
            "from",
            "map",
            "flatMap",
            "filter",
            "find",
            "findIndex",
            "findLast",
            "findLastIndex",
            "some",
            "every",
            "reduce",
            "reduceRight",
        ];
        let name = s.words.text(call.name);
        let receiver = if name == "from" { call.args.first().copied().unwrap_or(NONE) } else { call.receiver };
        if receiver == NONE || call.callee == NONE || !s.is_native(s.v(call.callee)) || !OVER.contains(&name) {
            return;
        }
        let list = s.v(receiver);
        let (Some(id), Some(What::Array | What::Typed)) = (s.id_of(list), s.what(list)) else { return };
        let (is_reduce, is_backward) = (name.starts_with("reduce"), name.contains("Last") || name.contains("Right"));
        let is_late = is_reduce && call.args.len() < 2; // The first entry is what it begins with
        let length = s.length_of(list);
        if is_backward && length.is_none() {
            return;
        }
        let given = given.get(1..).unwrap_or_default();
        let turned = |n: f64| if is_backward { length.unwrap_or(0.0) - 1.0 - n } else { n };
        let see = |this: &mut Self, s: &mut State, n: f64, at: usize| {
            let key = Val::Number(turned(n));
            let (Some(v), Some(place)) = (given.get(at).filter(|v| !v.is_other()), s.key(key)) else { return };
            let cell = Place::new(id, place);
            if !this.was_taken(Some(id), key) && !this.is_written(cell) && !this.stretch().reads.has(At::Cell(cell)) {
                this.stretch_mut().reads.set(At::Cell(cell), *v);
            }
        };
        if is_late && rounds == 0 {
            see(self, s, 0.0, 0);
        }
        let at = usize::from(is_reduce); // Of the entry, behind what was gathered so far
        let told = match given.get(at + 1) {
            Some(Val::Number(place)) if place.fract() == 0.0 => turned(*place),
            _ => rounds as f64 + f64::from(is_late),
        };
        see(self, s, told, at);
    }

    // ---- Loops
    // A function with a loop, such as one that reads a number bit by bit, can be called more than once by one handler.
    // What comes behind the loop depends on the call, so the calls that lead to it belong to its name.
    fn called_from(&self, s: &State) -> Rc<[Site]> {
        let mut calls: Vec<Site> = Vec::new();
        let Some(run) = self.run.map(|run| self.runs[run].frame) else { return calls.into() };
        let is_it = s.top().is_some_and(|f| f.id == run);
        for f in s.frames.iter().rev().skip(1).take(if is_it { 0 } else { usize::MAX }) {
            let call = s.code.site(f.code, f.last.map_or(0, |i| i.offset));
            if calls.contains(&call) {
                break; // One that calls itself
            }
            calls.push(call);
            if f.id == run {
                break;
            }
        }
        calls.into()
    }
    // ---- Calls that lead out of the VM
    // A getter or a setter under a name of the program. What else is read or written there is a step as well then: the
    // code of the handler says no more than `object[key]`.
    fn is_accessor(s: &State, n: N) -> bool {
        let node = s.nodes.get(n);
        node.op == Op::Cell && !s.is_const(node.args[1]) && s.is_accessor_name(node.args[1])
    }
    // A handler may call the interpreter itself. One whose address is no variable of its own just goes on that way. But
    // behind its loop the interpreter has nothing to go on with, and then it is always a run of its own.
    fn is_interpreter(&mut self, s: &State, code: u32) -> bool {
        let run = self.run.unwrap_or_default();
        let Some(own) = s.frames.iter().find(|f| f.id == self.runs[run].frame) else { return false };
        if own.code != code {
            return false;
        }
        let heads = &self.chosen.heads;
        let at = own.last.map_or(0, |i| i.offset);
        let has_loop = heads.iter().any(|(function, _)| *function == code);
        let loops = self.selections.loops.of(s.code, code).to_vec();
        let is_in = |(head, end): &(u32, u32)| heads.contains(&(code, *head)) && at >= *head && at < *end;
        self.starts_again(s, run, code) || (has_loop && !loops.iter().any(is_in))
    }
    fn runs_instructions(&self, s: &State, code: u32) -> bool {
        let own = self.run.and_then(|run| s.frames.iter().find(|f| f.id == self.runs[run].frame));
        own.is_some_and(|own| own.code == code) || self.chosen.heads.iter().any(|(function, _)| *function == code)
    }
    /// `f.call(on, x)`, `[x].map(f)` or `f.bind(on)(x)`: the function of the program that runs, by what it was called,
    /// and where that got it: the object that it is called on counts as 0. Nothing if the instruction calls it itself.
    fn passes_on(&self, s: &State, call: &Called, code: u32) -> Option<(Val, (Word, usize))> {
        let is_one =
            |v: &Val| s.object(*v).is_some_and(|o| o.what == What::Function && o.about == s.codes[code as usize]);
        let of = |n: &N| if *n == NONE { Val::Undefined } else { s.v(*n) };
        // What bind() gave stands for what it was made of.
        let meant = |mut v: Val| {
            while let Some(made) = s.id_of(v).filter(|_| s.what(v) == Some(What::Bound)).and_then(|id| s.bound.get(&id))
            {
                v = of(&made.target);
            }
            v
        };
        let by = of(&call.callee);
        let is_bound = s.what(by) == Some(What::Bound);
        if !is_bound && !s.is_native(by) {
            return None;
        }
        let given: Vec<Val> = std::iter::once(&call.receiver).chain(call.args.iter()).map(of).collect();
        let Some(at) = given.iter().position(is_one).filter(|_| !is_bound) else {
            let f = std::iter::once(by).chain(given).map(meant).find(is_one);
            return Some((f.unwrap_or(by), (call.name, NOWHERE)));
        };
        let f = given[at];
        // `f.call.apply(f, [on, x])` is no `Reflect.apply(f, on, [x])`.
        let at = if at == 1 && s.is_code(given[0]) { NOWHERE } else { at };
        // `run.apply(null, [9, list])`: what the script wrote is no value of the program, but where that goes on is.
        let mut root = &self.runs[self.run.unwrap_or_default()];
        while let Some(parent) = &root.parent {
            root = &self.runs[parent.run];
        }
        let frame = s.frames.iter().find(|frame| frame.id == root.frame);
        let is_own = s.id_of(f).is_some_and(|id| id <= root.before) || frame.is_some_and(|one| is_it(one.itself, f));
        Some((if is_own { Val::Undefined } else { f }, (call.name, at)))
    }
    fn goes_out(&mut self, callee: Val, through: Option<(Word, usize)>, s: &State) -> bool {
        self.leaving = callee;
        self.through = through.map(|(name, at)| (self.id_of_word(s, name), at));
        true
    }
    /// A function that others ran does more than to use its variables.
    fn is_busy(&mut self, s: &State, code: u32) {
        self.about.copies.is_busy(s.code.functions[code as usize].number);
    }
    // An instruction made an object of a class of the interpreter, or a function.
    fn makes_object(&mut self, s: &State, node: N, kind: Made) {
        let Some(id) = s.id_of(s.v(node)) else { return };
        // The constructor that runs. One that is a class of the language makes its object without a word in the trace.
        let of =
            s.top().and_then(|f| f.call.as_ref()).filter(|_| id < BOXES).and_then(|call| s.id_of(s.v(call.callee)));
        let class = if kind == Made::Function { Class::Function } else { of.map_or(Class::Unknown, Class::Of) };
        self.class_of.insert(id, class);
        if !self.lacks.has(class) {
            self.lacks.set(class, InOrder::default());
        }
    }
    fn is_looked_up(s: &State, n: N) -> bool {
        let node = s.nodes.get(n);
        if node.op == Op::Cell {
            !s.is_const(node.args[1])
        } else {
            node.is(LOOKED_UP)
        }
    }
}

// Whether an address that the program gave is anywhere on the way to a value: `R[C[p]].get`
fn is_looked_up_on_the_way(s: &State, mut n: N) -> bool {
    while n != NONE && s.nodes.get(n).op == Op::Cell {
        let [object, key] = s.nodes.get(n).args;
        if !s.is_const(key) {
            return true;
        }
        n = object;
    }
    false
}
// What lies in a list now, as far as apply() passes it on
fn entries_of(s: &mut State, list: N) -> Vec<N> {
    if list == NONE {
        return Vec::new();
    }
    let v = s.v(list);
    let (Some(id), Some(length)) = (s.id_of(v), s.length_of(v)) else { return Vec::new() };
    let mut all = Vec::new();
    for n in 0..length.min(MOST_PASSED as f64) as usize {
        let Some(held) = s.held_now(Place::new(id, n as u32)) else { continue };
        all.push(if held.node == NONE { s.constant(held.v) } else { held.node });
    }
    all
}
impl Asks {
    pub fn is_holder(&self, id: Holder) -> bool {
        self.program.is_some_and(|program| program == Program::Object(id) || self.part_of.get(&id) == Some(&program))
    }
}

impl Eyes for Lift<'_> {
    const IS_PROGRAM: bool = true;
    // Before a run begins nobody knows what its program is, so everything can be.
    fn is_program(&self, s: &mut State, v: Val) -> bool {
        self.run.is_none() || Lift::is_program(self, s, v)
    }
    // Where a regular expression that reads the program goes on is a position in it, and nothing that the program made.
    fn finds(&mut self, s: &mut State, expression: Holder, text: Val) {
        if self.run.is_some() && Lift::is_program(self, s, text) {
            self.finders.insert(expression);
        }
    }
    fn is_memory(&self, id: Holder) -> bool {
        self.chosen.memories.as_ref().is_some_and(|memories| memories.notes.all.contains(&id))
    }
    fn keeps(&mut self, s: &mut State, rule: u32, node: N, cell: Place) -> bool {
        self.keeps_by(s, rule, node, cell)
    }
    fn is_for_code(&self) -> bool {
        true
    }
    fn is_iterating(&self, iterator: Holder) -> bool {
        self.about.iterating.contains(&iterator)
    }
    fn iterates_itself(&mut self, iterator: Holder) {
        self.about.iterating.insert(iterator);
    }
    // What an instruction makes with a constructor is a new object each time, and so is a function that nobody called.
    // If it ran it is known by its code: a handler, a function of the program, or one that the interpreter has for
    // itself.
    fn is_new(&self, s: &State, v: Val) -> bool {
        self.stretch.is_some()
            && !self.is_away(s)
            && !(s.what(v) == Some(What::Function)
                && (self.is_first || (self.about.ran.contains(s.about(v)) && !self.about.copies.is_copied(s.about(v)))))
    }
    fn is_in_step(&self, _: &State) -> bool {
        self.step.is_some()
    }
    fn is_at_home(&self, s: &State, found: N, code: u32) -> bool {
        // #602
        crate::repairs::are_on() && !self.runs_instructions(s, code) && self.about.functions.is_at_home(s, found, code)
    }
    fn outside(&mut self, s: &mut State, call: &Called, code: u32) -> bool {
        if self.step.is_none() {
            return false;
        }
        let number = s.code.functions[code as usize].number;
        let is_given = call.callee != NONE
            && s.is_native(s.v(call.callee))
            && s.words.about(call.name).calls_at_once
            && self.about.functions.is_asked(number);
        let stays = !self.is_first && (is_given || self.about.functions.stays_whole(number));
        if stays || self.is_interpreter(s, code) {
            let by = self.passes_on(s, call, code);
            return self.goes_out(by.map_or(Val::Undefined, |(f, _)| f), by.map(|(_, through)| through), s);
        }
        let passes = matches!(s.words.text(call.name), "apply" | "call");
        let first = call.args.first().copied().unwrap_or(NONE);
        let is_receiver = passes && call.receiver != NONE && s.is_code(s.v(call.receiver));
        let target = match (passes, is_receiver) {
            (true, true) => call.receiver,
            (true, false) => first,
            _ => call.callee,
        };
        if target == NONE || !Self::is_looked_up(s, target) {
            return false;
        }
        let v = s.v(target);
        if is_it(v, self.handler) || s.id_of(v).is_some_and(|id| self.about.handlers.was_picked(id)) {
            return false;
        }
        if Self::is_accessor(s, target) {
            let site = self.site(s);
            if self.is_first && s.id_of(v).is_some_and(|id| self.of_handlers.contains(&id)) {
                self.about.accesses.insert(site);
            }
            return self.about.accesses.contains(&site) && self.goes_out(v, None, s);
        }
        if self.is_first {
            let site = self.site(s);
            self.about.copies.called_from(site, number);
        } else if self.about.copies.is_accessor(number) {
            return false;
        }
        self.goes_out(v, passes.then_some((call.name, usize::from(!is_receiver))), s)
    }
    fn is_access(&self, s: &State, object: N) -> bool {
        self.step.is_some()
            && !self.is_away(s)
            && !self.program_asked().is(s, s.v(object))
            && self.about.accesses.contains(&self.site(s))
    }
    fn is_chosen(&self, s: &State, n: N) -> bool {
        self.is_chosen_callee(s, n)
    }
    fn makes(&mut self, s: &mut State, v: Val) {
        if self.is_first && self.step.is_some() && !self.is_away(s) {
            self.of_handlers.extend(s.id_of(v));
            self.about.functions.makes(s, v);
            self.about.copies.makes(s, self.run.unwrap_or_default(), v);
        }
    }
    fn finds_scope(&mut self, s: &mut State, level: Option<i64>, scope: Holder) {
        if self.is_first && self.step.is_some() {
            self.about.functions.found(s, level, scope);
        }
    }
    fn takes_of(&self, s: &mut State, v: Val) -> Option<Rc<[Taken]>> {
        let is_here = !self.is_first && self.step.is_some() && !self.is_away(s);
        is_here.then(|| self.about.functions.takes_of(s, v))?
    }
    fn is_written(&self, s: &State, v: Val) -> bool {
        !self.is_first && self.about.functions.is_written(s, v)
    }
    fn is_one_of_many(&self, s: &State, v: Val) -> bool {
        self.step.is_some() && !self.is_away(s) && !self.is_first && self.about.copies.is_one_of_many(s, v)
    }
    fn is_copy(&self, _: &State, scope: Holder) -> bool {
        !self.is_first && self.about.copies.has(scope)
    }
    fn asks_scopes(&self) -> bool {
        self.is_first || self.about.copies.is_any()
    }
    fn uses_scope(&mut self, s: &mut State, level: i64, scope: Val) {
        let (Some(run), Some(f), true) = (self.run, s.top(), self.step.is_some()) else { return };
        let (of, from) = (s.function(f), f.forms.from);
        if from != NONE && is_it(s.v(from), self.handler) {
            return;
        }
        let copies = &mut self.about.copies;
        if self.is_first {
            if let Some(scope) = s.id_of(scope).filter(|_| from == NONE || !Self::is_accessor(s, from)) {
                copies.found(s, run, of, from, level, scope);
            }
        } else if s.what(scope) == Some(What::Scope) && copies.is_several(of.number, level) {
            copies.is_own_picked |= is_looked_up_on_the_way(s, from);
        }
    }
    fn uses_own_scope(&mut self, s: &mut State, level: Option<i64>, scope: Val) {
        let (Some(run), Some(f), true) = (self.run, s.top(), self.step.is_some() && self.is_first) else { return };
        if let Some(scope) = s.id_of(scope).filter(|_| f.id == self.runs[run].frame) {
            self.about.copies.is_of_loop(run, level, scope);
        }
    }
    fn is_input(&mut self, s: &mut State, at: N, holder: N) -> bool {
        let asks = self.program_asked();
        if self.step.is_none() || asks.is(s, s.v(holder)) {
            return false;
        }
        let site = self.site(s);
        if self.is_first && self.incoming.has(s, &|s, v, _| asks.is(s, v), at) {
            self.about.with_input.insert(site);
        }
        self.about.with_input.contains(&site)
    }
    fn is_given(&mut self, s: &mut State, n: N) -> bool {
        // Of an object which one it is, and not what lies in it
        match s.id_of(s.v(n)) {
            Some(id) => self.inputs.is_picked(n) || self.inputs.chosen.contains(&id),
            None => self.inputs.has(s, n),
        }
    }
    fn is_own_list(&mut self, s: &mut State, list: Val) -> bool {
        let (Some(id), length) = (s.id_of(list), s.length_of(list)) else { return false };
        let is_here = self.stretch.is_some() && !self.is_away(s);
        let length = length.map_or(Val::Undefined, Val::Number);
        is_here && self.stretch().ends.is_fixed(s, id, length, &self.stretch().calls)
    }

    // ---- Every bytecode
    fn at(&mut self, s: &mut State) {
        if self.is_before() {
            if let Err(fault) = self.inputs.at(s) {
                self.fault.get_or_insert(fault);
            }
        }
        self.select_by_call(s);
    }
    fn touch(&mut self, s: &mut State, object: N, _: N) {
        let v = s.v(object);
        if self.is_first && s.id_of(v).is_some() {
            let inside = self.run.filter(|_| !self.is_away(s));
            let site = self.site(s);
            let run = inside.unwrap_or(self.runs.len()) as i64;
            let within = self.about.functions.running(s);
            self.about.names.see(s, v, site, run, inside.is_some(), within);
        }
    }
    fn load(&mut self, s: &mut State, node: N, object: N, key: N) {
        let (of, at) = (s.v(object), s.v(key));
        s.key(of); // A text that is a program is known by it
        let holder = s.id_of(of);
        if self.is_first {
            let asks = self.program_asked();
            self.unproven.read(s, &|s, v, _| asks.is(s, v), node);
        }
        if let (Some(id), Some(stretch)) = (holder, &self.stretch) {
            if s.is_length(at) && stretch.ends.is_fixed(s, id, s.v(node), &stretch.calls) {
                self.fixed_lengths.add(node);
            }
            if stretch.unnamed.contains(&id) {
                self.unclear.add(node);
            }
            // Whether the instruction itself took away what was there. What it finds behind that says nothing of before.
            let is_gone = matches!((at, stretch.shorter.get(id)), (Val::Number(at), Some([from, _])) if at >= *from);
            if is_gone && matches!(s.v(node), Val::Undefined) {
                self.taken_away.add(node);
            }
        }
        self.saw(s, [of, at, s.v(node)], false);
        if self.is_before() {
            self.inputs.load(s, [node, object, key]);
            if self.step.is_none() && crate::repairs::are_on() {
                self.takes_out(s, node, object);
            }
        }
        let is_shared = s.what(of) == Some(What::Scope) && s.about(of) != "global";
        if self.is_first && self.step.is_some() && is_shared {
            self.about.functions.reads(s, node);
        }
        self.finds_by_name(s, [node, object, key]);
        if self.step.is_none() && self.ended.is_some() {
            self.leaves(s, [node, object, key]);
        }
        let is_away = self.is_away(s);
        if !is_away && self.stretch.is_some() {
            self.reads_place(s, [node, object, key]);
        } else if is_away && !self.is_first && self.stretch.is_some() {
            let within = self.about.functions.running(s);
            if within.is_some_and(|function| self.about.functions.is_asked(function)) {
                self.sees(s, [node, object, key]);
            }
        }
        let is_function =
            s.nodes.get(node).op == Op::Cell && s.is_code(s.v(node)) && !s.is_native(s.v(node)) && s.v(object).is_ref();
        if let (true, Some(id)) = (is_function && !is_away && self.is_first && self.run.is_some(), s.id_of(s.v(node))) {
            self.about.handlers.found(id, s.nodes.get(node).cell);
        }
        if self.picks_handler(s, node, object, key) {
            self.picked(s, node, object);
        }
    }
    fn takes(&mut self, s: &mut State, nodes: &[N]) {
        self.reads_all(s, nodes, false);
    }
    fn asked(&mut self, s: &mut State, node: N) {
        let object = s.nodes.arg(node, 1); // Which names it has
        self.reads_all(s, &[object], true);
    }
    fn view(&mut self, s: &mut State, v: Val, buffer: Val, at: [Val; 2], about: Word) {
        let about = s.words.text(about).to_string();
        self.views.made(s, v, buffer, at, &about);
    }
    fn new_bytes(&mut self, s: &mut State, v: Val, size: Option<f64>) {
        self.views.is_new(s, v, size);
    }
    fn buffer_of(&mut self, s: &mut State, view: Val, buffer: Val) {
        self.views.behind(s, view, buffer);
    }
    fn part(&mut self, s: &mut State, of: Val, start: Val, v: Val) {
        self.views.part(s, of, start, v);
    }

    // ---- What picks the code of an instruction, and what is asked
    fn pick(&mut self, s: &mut State, node: N) {
        if self.is_before() {
            let done = self.inputs.branch(s, node);
            self.fault = self.fault.take().or(done.err());
        }
        if self.offer(s, Kind::Switch, node) {
            return self.picked(s, NONE, NONE);
        }
        if self.stretch.is_none() || self.is_away(s) {
            return;
        }
        let (is, site, v) = (self.is_value(s, node), self.site(s), s.v(node));
        self.stretch_mut().conditions.push(Asked { node: is, outcome: true, mark: Mark::Case(site, v) });
    }
    fn branch(&mut self, s: &mut State, node: N, answer: bool, at: u32) {
        use Sign::{AtLeast, AtMost, Equal, Less, More, Same};
        if self.is_before() {
            let done = self.inputs.branch(s, node);
            self.fault = self.fault.take().or(done.err());
        }
        if let (true, Some(frame)) = (self.is_first, s.top().map(|f| f.id)) {
            let asks = self.program_asked();
            let (is_over, input) = (!self.runs.is_empty(), &mut self.incoming);
            self.about.before.branch(s, input, &|s, v, _| asks.is(s, v), node, [frame, at.into()], is_over);
        }
        if matches!(s.nodes.get(node).op, Op::Two(Same | Equal | Less | More | AtMost | AtLeast)) {
            let [a, b] = s.nodes.get(node).args;
            let (value, limit) = if s.is_const(b) { (a, b) } else { (b, a) };
            let is_small = matches!(s.v(limit), Val::Number(x) if x.abs() < TABLE);
            if s.is_const(limit)
                && is_small
                && matches!(s.v(value), Val::Number(_))
                && self.offer(s, Kind::Compare, value)
            {
                return self.picked(s, NONE, NONE);
            }
        }
        let is_away = self.is_away(s);
        if self.stretch.is_some() && is_away && !s.is_fixed(node) {
            self.asks_aside = true;
        }
        if self.stretch.is_none() || !self.has_formulas || is_away {
            return;
        }
        self.asked_of_written(s, node);
        let code = s.top().map_or(0, |f| f.code);
        self.stretch_mut().conditions.push(Asked { node, outcome: answer, mark: Mark::Branch((code, at)) });
    }
    fn caught(&mut self, s: &mut State, is_known: bool, by: N) {
        if self.stretch.is_none() || is_known || s.top().is_some_and(|f| f.forms.outside) {
            return;
        }
        let node = s.add(Node { from: by, ..Node::new(Op::Threw, Val::Bool(true)) });
        let site = self.site(s);
        self.stretch_mut().conditions.push(Asked { node, outcome: true, mark: Mark::Threw(site) });
    }
    // Taking from an empty list leaves its length as it is. That is another way than taking what is there.
    fn empty(&mut self, s: &mut State, length: N) {
        if self.stretch.is_some() && !self.is_away(s) {
            self.stretch_mut().conditions.push(Asked { node: length, outcome: false, mark: Mark::Empty });
        }
    }
    // Another number is another way.
    fn only_for(&mut self, s: &mut State, node: N) {
        if !s.is_const(node) && self.stretch.is_some() && !self.is_away(s) {
            let asked = self.is_that(s, node);
            self.stretch_mut().conditions.push(asked);
        }
    }
    // Code that was made out of an input is known for the recorded one only.
    fn makes_code(&mut self, s: &mut State, nodes: &[N]) {
        if let Some(v @ Val::Text(_)) = nodes.last().filter(|n| **n != NONE).map(|n| s.v(*n)) {
            if let Val::Text(text) = self.value(s, v) {
                self.beside.evaluated.insert(text);
            }
        }
        if let Some(picker) = self.selections.paths.picker_of_text(s, nodes) {
            if self.offer(s, Kind::Text, picker) {
                return self.picked(s, NONE, NONE);
            }
        }
        if self.step.is_some() && !self.is_away(s) {
            self.asks_if_given(s, nodes); // Otherwise the text is the handler that begins
        }
    }

    // ---- What is written
    fn write(&mut self, s: &mut State, cell: Place, node: N, object: N, key: N, was: Option<f64>) {
        self.wrote(s, cell, [node, object, key], was);
    }
    fn put(&mut self, s: &mut State, register: u32, node: N) {
        let Some((frame, code, is_outside)) = s.top().map(|f| (f.id, f.code, f.forms.outside)) else { return };
        let function = s.code.functions[code as usize].number;
        let spot = Spot::Register(function, register);
        if self.is_first {
            let asks = self.program_asked();
            let is_program = |s: &State, v: Val, _: N| asks.is(s, v);
            self.unproven.put(s, &is_program, frame, register, node);
            self.incoming.put(s, &is_program, frame, register, node);
            if self.runs.is_empty() {
                let input = &mut self.incoming;
                self.about.before.put(s, input, &is_program, [frame, function.into()], register, node);
            }
        }
        let position = self.chosen.by_call.as_ref().filter(|by| by.site.0 == code).map(|by| by.position);
        if matches!(position, Some(Position::Register(slot)) if slot == register) {
            self.moved.has_stayed = false;
        }
        if self.is_before() {
            self.inputs.put(s, register);
            self.outside.put(frame, function, ValueName::Register(function, register), node);
        }
        self.puts(spot, node);
        let name = super::PlaceName::Register(function, register);
        if !self.about.counters.is_empty() {
            self.counted(s, Some(name), node);
        }
        let v = s.v(node);
        if self.stretch.is_none() || v.is_other() || is_outside {
            return;
        }
        self.chooses(s, spot, node);
        // `s.push(add(...s.pop(), 1))`: V8 keeps `s` in a register of its own while the loop over the list runs. As
        // long as no instruction writes the variable, that is one more name for the same object.
        let steady = variable_of(s, node).filter(|_| !self.is_first && v.is_ref() && !s.is_code(v));
        if steady.is_some_and(|from| !self.about.each_step.was_written(from)) {
            self.same_as.insert(name, node);
        } else {
            self.same_as.remove(&name);
        }
        let stretch = self.stretch_mut();
        stretch.writes.put_last(At::Variable(name), Write::new(node, None, v, stretch.calls.len()));
    }
    fn aged(&mut self, s: &mut State, node: N, was: N) {
        if self.is_before() {
            self.inputs.aged(s, node, was);
        }
    }
    fn folded(&mut self, s: &mut State, node: N, a: N, b: N) {
        if self.is_before() {
            self.inputs.folded(s, node, a, b);
        }
        if self.is_first {
            let asks = self.program_asked();
            self.incoming.folded(s, &|s, v, _| asks.is(s, v), node, a, b);
        }
        if self.passed_on.get(a).is_some() || self.passed_on.get(b).is_some() {
            self.passed_on.set(node, ());
        }
    }
    fn counts(&mut self, s: &mut State, node: N) {
        if self.is_first {
            let asks = self.program_asked();
            let site = self.site(s);
            self.unproven.counts(s, &|s, v, _| asks.is(s, v), node, site, variable_of(s, node));
        }
    }
    fn surprise(&mut self, s: &mut State, object: N, key: N, v: Val, is_new: bool) {
        if self.is_first && !is_new {
            self.unproven.spoil(s, s.v(object), s.v(key));
        }
        if let (true, Val::Undefined, name @ Val::Text(_)) = (is_new, v, s.v(key)) {
            let class = s.id_of(s.v(object)).and_then(|id| self.class_of.get(&id));
            let Some(class) = class.copied() else { return };
            if let Val::Text(name) = self.value(s, name) {
                if let Some(names) = self.lacks.get_mut(class) {
                    names.set(name, ());
                }
            }
        }
    }
    fn lost(&mut self, s: &mut State, name: Option<Word>) {
        if self.is_first {
            self.unproven.forget();
        }
        let Some(name) = name.filter(|_| self.stretch.is_some() && !self.is_away(s)) else { return };
        let what = format!("where {} is written to", s.words.text(name));
        let what = s.words.of(&what);
        let node = s.given(Val::Other, what);
        let stretch = self.stretch_mut();
        stretch.writes.set(At::With(name), Write::new(node, None, Val::Other, stretch.calls.len()));
    }
    // An object of constants in a literal has no number until it is read.
    fn numbered(&mut self, s: &mut State, was: Val, v: Val) {
        if let (Some(from), Some(to)) = (s.id_of(was), s.id_of(v)) {
            if let Some(frame) = self.made_in.remove(&from) {
                self.made_in.insert(to, frame);
            }
        }
        let (Some(from), Some(to), Some(stretch)) = (s.id_of(was), s.id_of(v), &mut self.stretch) else { return };
        stretch.ends.numbered(from, to);
        let writes = std::mem::take(&mut stretch.writes);
        for (at, w) in writes.iter() {
            let at = match at {
                At::Cell(cell) if cell.holder() == from => At::Cell(Place::new(to, cell.key())),
                At::Unnamed(holder, name) if holder == from => At::Unnamed(to, name),
                at => at,
            };
            stretch.writes.set(at, Write { v: if is_it(w.v, was) { v } else { w.v }, ..*w });
        }
    }

    // ---- Functions
    fn call(&mut self, s: &mut State, node: N) {
        let is_outside = s.top().is_some_and(|f| f.forms.outside);
        let Some(call) = s.nodes.call(node).cloned() else { return };
        let is_fresh = s.words.text(call.name) == "fresh";
        if is_fresh {
            self.makes_list(s, node, &call);
        }
        if self.is_first && is_outside && !is_fresh {
            self.is_busy(s, s.top().map_or(0, |f| f.code));
        }
        if self.step.is_none() {
            self.was_busy(s);
        }
        self.changed_by(s, node);
        self.copied.call(s, node);
        if self.step.is_none() && crate::repairs::are_on() {
            self.hands_on(s, node, call.callee, is_fresh);
        }
        if self.stretch.is_some() && !is_outside {
            let site = self.site(s);
            self.about.literals.made(s, node, site);
        }
        if self.step.is_none() && is_fresh && self.made_in.len() < MOST_MADE {
            if let (Some(id), Some(frame)) = (s.id_of(s.v(node)), s.top()) {
                self.made_in.insert(id, frame.id);
            }
        }
        if self.step.is_some() && is_fresh && matches!(call.kind, Made::Instance | Made::Function) {
            self.makes_object(s, node, call.kind);
        }
        let is_away = self.is_away(s);
        if is_fresh && call.kind == Made::Array && call.args.is_empty() && !is_away {
            if let (Some(id), Some(stretch)) = (s.id_of(s.v(node)), &mut self.stretch) {
                stretch.ends.made(id, call.length);
            }
        }
        if self.step.is_some() && !is_away {
            self.moves_handlers(s, node);
            self.rewrites_by_call(s, node);
        }
        self.unproven.collects(s, node);
        if self.is_first {
            self.unproven.call(s, node, &entries_of);
            if self.runs.is_empty() {
                let asks = self.program_asked();
                self.about.before.call(s, &mut self.incoming, &|s, v, _| asks.is(s, v), node);
            }
        }
        // A Map of handlers
        let v = s.v(node);
        if s.words.text(call.name) == "get" && call.args.len() == 2 && s.is_code(v) && !s.is_native(v) {
            let [map, key] = [call.args[0], call.args[1]];
            if is_picked(s, key) && self.offer(s, Kind::Table, key) {
                return self.picked(s, node, map);
            }
        }
        if self.stretch.is_none() || is_outside {
            return;
        }
        let has_object = !super::writes::given_to(s, node).is_empty();
        let stretch = self.stretch_mut();
        if !call.is_pure {
            stretch.calls.push(node);
            // `view.setUint16(0, x)` or `random(words)`: whoever gets one view can have written what the others show.
            if has_object && crate::repairs::are_on() {
                self.rewrites_views(s, node, &super::writes::given_to(s, node));
            }
        } else if has_object {
            stretch.looks.push(Look { node, since: stretch.calls.len() });
        }
    }
    fn rewrote(&mut self, s: &mut State, node: N, ids: &[Holder]) {
        if self.stretch.as_ref().is_some_and(|stretch| stretch.calls.contains(&node)) {
            ids.iter().for_each(|id| self.rewrites(s, node, *id));
            if crate::repairs::are_on() {
                self.rewrites_views(s, node, ids);
            }
        }
        if self.step.is_none() && crate::repairs::are_on() {
            self.changes_outside(s, node, ids);
        }
    }
    fn enter(&mut self, s: &mut State) -> Option<u32> {
        let frame = s.frames.pop()?;
        let caller = s.frames.last();
        let (caller_id, is_beside) = (caller.map(|f| f.id), caller.is_some_and(|f| f.forms.outside));
        // Where no loop is around the place that picks a handler, the function that it stands in calls itself. It
        // begins then like a round of a loop: `p = 0` in front of it is what was there, and no number of the first
        // instruction.
        let begins_again = self.step.is_none()
            && self.chosen.heads.is_empty()
            && self.chosen.places.iter().any(|(_, (code, _))| *code == frame.code);
        frame.passed.iter().filter(|n| **n != NONE).for_each(|n| self.passed_on.set(*n, ()));
        if self.is_first {
            let asks = self.program_asked();
            let is_program = |s: &State, v: Val, _: N| asks.is(s, v);
            let is_outside = self.run.is_none();
            self.unproven.enter(s, &is_program, &frame, is_outside);
            self.incoming.enter(s, &is_program, &frame, caller_id, is_outside);
            if self.runs.is_empty() {
                let caller = s.frames.len().checked_sub(1);
                self.about.before.enter(s, &mut self.incoming, &is_program, &frame, caller);
            }
            let function = &s.code.functions[frame.code as usize];
            self.about.ran.insert(function.about.clone());
            if let Some(caller) = s.top().filter(|caller| caller.forms.outside) {
                self.is_busy(s, caller.code);
            }
        }
        let called = s.frames.last().and_then(|f| f.call.clone().map(|call| (f.id, call)));
        if let Some((id, call)) = called.filter(|_| self.stretch.is_some() && !is_beside) {
            let known = self.rounds.get(&id).filter(|(other, _)| Rc::ptr_eq(other, &call));
            let rounds = known.map_or(0, |(_, rounds)| rounds + 1);
            self.rounds.insert(id, (call.clone(), rounds));
            self.sees_entry(s, &call, &frame.given, rounds);
            // `f(...list)`, `f.apply(on, list)` and `Reflect.apply(f, on, list)` hand on all of it, and then f runs.
            let is_on = call.receiver != NONE && s.is_code(s.v(call.receiver));
            let list = match (call.is_spread, s.words.text(call.name)) {
                (true, _) => call.args.last(),
                (false, "apply") => call.args.get(if is_on { 1 } else { 2 }),
                _ => None,
            };
            if let Some(list) = list.filter(|_| rounds == 0) {
                self.hands_over(s, *list);
            }
        }
        if let Some(stretch) = self.stretch.as_ref().filter(|_| frame.forms.outside && !is_beside) {
            self.aside_before.insert(frame.id, stretch.aside.len());
            self.asks_aside = false;
        }
        if frame.forms.outside && !is_beside {
            self.beside.strangers.push(frame.id);
        }
        let (id, code, passed) = (frame.id, frame.code, frame.passed.clone());
        s.frames.push(frame);
        match (self.step.is_some(), self.is_first) {
            (true, true) => {
                let is_interpreter = self.runs_instructions(s, code);
                self.about.functions.enter(s, is_interpreter);
            }
            (true, false) => self.about.functions.marks(s),
            _ => {}
        }
        if begins_again {
            s.cut();
        }
        if self.is_before() {
            self.inputs.enter(s);
            let function = &s.code.functions[code as usize];
            self.outside.enter(id, function.number);
            for (n, node) in passed.iter().enumerate().skip(1).filter(|(_, node)| **node != NONE) {
                let name = ValueName::Register(function.number, function.argument(n - 1));
                self.outside.put(id, function.number, name, *node);
            }
        }
        None
    }
    fn head(&mut self, s: &mut State, offset: u32) {
        let Some((code, is_outside)) = s.top().map(|f| (f.code, f.forms.outside)) else { return };
        if is_outside && self.step.is_some() {
            return;
        }
        let head = (code, offset);
        if let (None, Some(since)) = (&self.step, &mut self.since_end) {
            if !since.heads.contains(&head) {
                since.heads.push(head);
            }
        }
        // The number of the first instruction can have been read before the loop.
        if self.chosen.heads.contains(&head) && (self.step.is_some() || self.chosen.is_kept) {
            return;
        }
        if self.step.is_some() {
            let at: Head = (head, self.called_from(s));
            if self.is_first {
                let spots =
                    self.stretch().writes.iter().filter_map(|(at, _)| spot_of(at).filter(|_| is_register(s, at)));
                let spots: Vec<Spot> = spots.collect();
                self.about.each_step.goes_round(at.clone(), &spots);
            }
            self.close(s, &Ending::Loop(at.clone()));
            let each_step = &self.about.each_step;
            let is_steady = |name: &super::PlaceName| {
                !spot_of(At::Variable(*name)).is_some_and(|spot| each_step.changes_in_loops(spot))
            };
            let same_as =
                self.same_as.iter().filter(|(name, _)| is_steady(name)).map(|(name, n)| (*name, *n)).collect();
            self.stretch = Some(Stretch::new(Some(at), self.counter, same_as));
        }
        let only = self.opcode_node; // Which instruction this is does not change while it runs.
        self.cut(s, Rule::Node(only));
    }
    fn leave(&mut self, s: &mut State, gone: &mut Frame) {
        if self.is_before() {
            self.inputs.leave(s, gone.id, gone.acc);
        }
        // `list.map((v) => v * x)`
        let is_asked = self.step.is_none() && gone.acc != NONE && crate::repairs::are_on();
        if is_asked {
            if let Some(source) = self.given_by(s, gone.acc) {
                let about = s.function(gone).about.clone();
                let known = self.unsaid_functions.get(&about).map_or(source, |known| self.inputs.later(*known, source));
                self.unsaid_functions.insert(about, known);
            }
        }
        let function = s.function(gone).number;
        self.outside.leave(gone.id, function);
        self.lists_of.remove(&gone.id);
        if self.is_first && self.step.is_some() {
            self.about.functions.gave(s, gone);
        }
        let gave = if gone.acc == NONE { Val::Undefined } else { self.value(s, s.v(gone.acc)) };
        if let Some(run) = self.started.remove(&gone.id) {
            self.runs[run].got = gave;
        }
        if s.frames.is_empty() {
            self.ends_with(s, gone.acc, gone.last);
        }
        if self.step.is_none() || self.run.is_none_or(|run| self.runs[run].frame != gone.id) {
            return;
        }
        if let Some(run) = self.run {
            self.runs[run].gave = gave;
        }
        self.finish(s, Ending::Returned(gone.acc));
        if self.waiting.is_empty() {
            return;
        }
        // The handler that started it goes on with what it got.
        let left = self.resume(s);
        s.frames.iter_mut().filter(|f| left.contains(&f.id)).for_each(|f| f.forms.outside = true);
        gone.forms.outside = true;
    }

    // ---- What is still needed
    fn nodes(&mut self) -> Vec<N> {
        let mut all = vec![self.opcode_node, self.written];
        all.extend(self.outside.nodes());
        all.extend(self.same_as.values());
        all.extend(self.keyed.iter().map(|counted| counted.node));
        all.extend(self.step.iter().map(|step| step.read));
        self.stretch.iter().for_each(|stretch| stretch.nodes(&mut all));
        for one in &self.waiting {
            all.extend([one.opcode_node, one.step.read]);
            all.extend(one.keyed.iter().map(|counted| counted.node));
            one.stretch.nodes(&mut all);
        }
        for rule in self.rules.values() {
            match rule {
                Rule::Node(n) => all.push(*n),
                Rule::Instruction(by) => all.extend(by.nodes()),
            }
        }
        all.extend(self.runs.iter().flat_map(|run| run.counters.iter().map(|counted| counted.node)));
        all.extend(self.unproven.nodes());
        all.retain(|n| *n != NONE);
        all
    }
    fn swept(&mut self, s: &mut State) {
        self.unproven.swept(s);
        self.incoming.swept(s);
        self.about.before.swept(s);
        self.inputs.swept(s);
        self.kept.swept(s);
        for rule in self.rules.values_mut() {
            if let Rule::Instruction(by) = rule {
                by.swept(s);
            }
        }
        self.passed_on.swept(&s.nodes);
        self.units.swept(&s.nodes);
        for notes in [&mut self.fixed_lengths, &mut self.unclear, &mut self.taken_away] {
            notes.0.swept(&s.nodes);
        }
        self.walked_in.swept(&s.nodes);
    }
}
fn spot_of(at: At) -> Option<Spot> {
    match at {
        At::Variable(super::PlaceName::Register(function, register)) => Some(Spot::Register(function, register)),
        _ => None,
    }
}
impl Stretch {
    fn nodes(&self, all: &mut Vec<N>) {
        all.extend(self.same_as.values());
        all.extend(self.conditions.iter().map(|asked| asked.node));
        let writes = self.writes.iter().map(|(_, w)| w).chain(self.seen.iter().map(|(_, w)| w));
        all.extend(writes.flat_map(|w| [w.node].into_iter().chain(w.target.into_iter().flatten())));
        all.extend(self.ends.nodes());
        all.extend(self.meetings.iter().flat_map(|meeting| [meeting.read, meeting.written]));
        all.extend(self.calls.iter().chain(&self.makes).chain(&self.as_steps).chain(&self.as_first).chain(&self.moves));
        all.extend(self.looks.iter().map(|look| look.node));
        all.extend(self.shifted.values());
        all.extend(self.late.iter().map(|late| late.node));
        all.push(self.moved);
    }
}
