//! The end of a stretch: which conditions, effects and calls it had, as formulas.

use super::super::counted::counted_from;
use super::super::names::{place_name, PlaceName};
use super::super::node::{Op, N, NONE};
use super::super::place::LAST_INDEX;
use super::super::state::State;
use super::formulas::contains;
use super::{Asked, At, Head, Late, Lift, Mark, Meeting, Moving, Stretch, Write};
use crate::formula::always::{are_same, is_one_place};
use crate::formula::kind::Kind;
use crate::formula::{Item, F};
use crate::lifted::{self, Alias, Called, Ends, Gave, Id, Marks, Seen, Sorted};
use crate::value::Val;
use std::collections::HashSet;

/// How a stretch ends
#[derive(Clone)]
pub(super) enum Ending {
    /// The next instruction begins with this read.
    Next(N),
    Loop(Head),
    Returned(N),
    Open,
}
/// What tells that a question is about the step at all
const ATOMS: [Kind; 11] = [
    Kind::THREW,
    Kind::TO,
    Kind::VAR,
    Kind::CELL,
    Kind::CHAR,
    Kind::CALL,
    Kind::RESULT,
    Kind::GIVEN,
    Kind::OBJECT,
    Kind::OP,
    Kind::AT,
];

impl Lift<'_> {
    pub(super) fn close(&mut self, s: &mut State, ending: &Ending) {
        self.sizes.begin();
        let next = if let Ending::Next(next) = ending { *next } else { NONE };
        let returned = if let Ending::Returned(n) = ending { *n } else { NONE };
        if self.has_formulas && returned != NONE {
            self.asked_of_written(s, returned); // What it gives is worked out first as well
        }
        if !self.stretch().makes.is_empty() {
            self.without_making(s);
        }
        if !self.stretch().as_first.is_empty() {
            self.without_asked(s, [next, returned]);
        }
        if !self.stretch().late.is_empty() {
            self.with_late_reads(s, [next, returned]);
        }
        if self.is_first {
            self.look_at_literals(s, next, returned);
        } else {
            self.without_tables(s);
        }
        let moved = if self.about.moving != Moving::No && next != NONE {
            let address = self.unit_at(s, next).address;
            let position = self.position_of(s, address, self.about.moving);
            self.move_to(s, position)
        } else {
            None
        };
        if self.is_first || self.step().n >= self.most_formulas {
            self.keep_states(s);
            return;
        }
        let pc = self.run().kept.pc;
        let is_position = |name: At| {
            let At::Variable(name) = name else { return false };
            Some(name) == pc || moved.is_some_and(|(moved, _)| moved == name)
        };
        let (conditions, path, of_address) = self.conditions(s, next);
        let mut effects = Vec::new();
        let stretch = self.stretch();
        let mut writes: Vec<(At, Write)> = stretch.writes.iter().map(|(at, w)| (at, *w)).collect();
        for (n, (at, seen)) in stretch.seen.iter().enumerate() {
            // Each where it was written: another name can have been used for the same place since.
            let is_later = |w: &Write| w.since > seen.since || (w.since == seen.since && w.turn > seen.turn);
            let place = writes.iter().position(|(_, w)| is_later(w)).filter(|_| crate::repairs::are_on());
            writes.insert(place.unwrap_or(n), (*at, *seen));
        }
        for (at, write) in writes {
            let Write { node, target, v, since, is_handler, is_seen, .. } = write;
            if target.is_some() || self.is_of_page(at) || (self.is_variable(at) && !is_position(at)) {
                self.run_mut().written.insert(at);
            }
            let is_number = matches!(v, Val::Number(_));
            if is_position(at) && is_number {
                continue; // A frame that is over can be emptied
            }
            if let Some([object, key]) = target {
                let names = is_number && {
                    let name = self.name_of_cell(s, object, key);
                    name.is_some_and(|name| is_position(At::Variable(name)))
                };
                let is_of_finder = is_number
                    && s.key(s.v(key)) == Some(LAST_INDEX)
                    && s.id_of(s.v(object)).is_some_and(|id| self.finders.contains(&id));
                if names || is_of_finder || self.is_note(s, object) {
                    continue;
                }
            }
            let f = self.formula(s, node, next, 0);
            let to = target.map(|[object, key]| (self.formula(s, object, next, 0), self.formula(s, key, next, 0)));
            let low = target.and_then(|[_, key]| {
                let low = s.nodes.size(key).low;
                let is_length = s.is_length(s.v(key));
                Some(if low != 0.0 || !is_length { low } else { s.nodes.size(node).low }).filter(|low| *low != 0.0)
            });
            let (place, v) = (self.place_of(s, at), self.value(s, v));
            let is_unnamed = matches!(at, At::Unnamed(..));
            effects.push(lifted::Write { place, target: to, f, v, low, since, is_handler, is_unnamed, is_seen });
        }
        if let (Some((_, Some((at, target)))), Some(counter)) = (moved, self.counter) {
            let v = counter / self.by();
            let f = self.position(v);
            let (place, v, since) = (self.place_of(s, at), Val::Number(v), self.stretch().calls.len());
            let target = Some((target[0], target[1]));
            let (low, is_handler, is_unnamed, is_seen) = (None, false, false, Seen::No);
            effects.insert(0, lifted::Write { place, target, f, v, low, since, is_handler, is_unnamed, is_seen });
        }
        let mut aliases = self.aliases(s, next);
        aliases.extend(of_address);
        let calls = self.calls(s, next);
        let to = (next != NONE).then(|| {
            let goal = self.goal_of(s, next);
            self.formula(s, goal, NONE, 0)
        });
        let ends = match ending {
            Ending::Loop(head) => Ends::Loop(self.name_of_loop(s, head)),
            Ending::Returned(n) => Ends::Returns(self.formula(s, *n, NONE, 0)),
            Ending::Next(_) | Ending::Open => Ends::Open,
        };
        let here = match ends {
            Ends::Loop(_) if self.counter.is_some() => Some(self.stands_at(s)),
            _ => None,
        };
        let at = match self.stretch().at.clone() {
            Some(head) => self.name_of_loop(s, &head),
            None => self.all.word("start"),
        };
        self.keep_states(s);
        let Stretch { reads, began, aside, known, here: from, .. } = self.stretch.take().unwrap_or_default();
        let (effects, written): (Vec<_>, Vec<_>) = effects.into_iter().map(lifted::Write::apart).unzip();
        let (calls, gave): (Vec<_>, Vec<_>) = calls.into_iter().unzip();
        let form = lifted::Form { at, path, conditions, effects, calls, next: to, ends, here, aliases };
        let mut told = |at: At, v: Val| (self.place_of(s, at), self.value(s, v));
        let reads = reads.iter().filter(|(at, _)| is_place(*at)).map(|(at, v)| told(at, *v));
        let reads = lifted::each_once(reads);
        let began = began.iter().flat_map(|began| began.iter()).map(|(at, v)| told(at, *v)).collect();
        let aside = aside.into_iter().map(|(cell, v, _)| told(At::Cell(cell), v)).collect();
        let out = lifted::Stretch {
            form: self.forms.share(form),
            written: written.into(),
            gave: gave.into(),
            reads,
            began: Sorted::new(began),
            aside,
            known: Sorted::new(known.into_iter().collect()),
            from,
            to: self.counter,
        };
        if let Some(step) = &mut self.step {
            step.stretches.push(out);
        }
        if let Some((name, _)) = moved {
            let by = self.by();
            self.run_mut().kept.pc = Some(name);
            self.counter = self.held.get(&name).map(|v| v * by);
        }
    }
    // What was asked, the name of the way that the answers make, and what was asked about the address alone. That has one
    // answer at each address, so it makes no way of its own, unless the formulas are others for another answer:
    // `p < 20 ? C[p] ^ 77 : C[p]`.
    fn conditions(&mut self, s: &mut State, next: N) -> (Vec<(F, bool)>, Id, Vec<Alias>) {
        let mut taken: Vec<(F, bool)> = Vec::new();
        let mut of_address: Vec<Alias> = Vec::new();
        let mut path = String::new();
        let asked = self.stretch().conditions.clone();
        for Asked { node, outcome, mark } in asked {
            if (next != NONE && contains(s, node, next)) || self.asks_notes(s, node) {
                continue;
            }
            let f = self.formula(s, node, next, 0);
            let kinds: Vec<Kind> = self.all.walk(f).into_iter().map(|part| self.all.kind(part)).collect();
            if !kinds.iter().any(|kind| ATOMS.contains(kind)) {
                let is_new = !of_address.iter().any(|one| one.f == f);
                if is_new && kinds.contains(&Kind::PC) && !kinds.contains(&Kind::HERE) {
                    of_address.push(Alias { f, answer: outcome, is_over: false, is_read: false, is_of_address: true });
                }
                continue;
            }
            if !taken.is_empty() {
                path.push(' ');
            }
            path.push_str(&self.text_of_mark(s, mark));
            path.push_str(if outcome { "true" } else { "false" });
            taken.push((f, outcome));
        }
        (taken, self.all.word(&path), of_address)
    }
    fn text_of_mark(&mut self, s: &mut State, mark: Mark) -> String {
        let place = |(code, offset): (u32, u32)| format!("{}:{offset}", s.code.functions[code as usize].number);
        let of = match mark {
            Mark::Branch(site) => return place(site),
            Mark::Threw(site) => return format!("{}!", place(site)),
            Mark::IsThere(site) => return format!("{}<length ", place(site)),
            Mark::Empty => return "empty".into(),
            Mark::Case(site, v) => (format!("{}=", place(site)), v),
            Mark::Is(site, v) => (format!("{}#", place(site)), v),
        };
        let text = s.texts.text_of(of.1);
        format!("{}{} ", of.0, String::from_utf16_lossy(s.texts.units(text)))
    }
    pub(super) fn name_of_loop(&mut self, s: &State, (head, calls): &Head) -> Id {
        let place = |(code, offset): &(u32, u32)| format!("{}:{offset}", s.code.functions[*code as usize].number);
        let calls: Vec<String> = calls.iter().map(|call| format!("<{}", place(call))).collect();
        self.all.word(&format!("{}{}", place(head), calls.concat()))
    }
    fn aliases(&mut self, s: &mut State, next: N) -> Vec<Alias> {
        let mut all: Vec<(F, Alias)> = Vec::new();
        let meetings = self.stretch().meetings.clone();
        for Meeting { read, written, is_over, is_write } in meetings {
            let keys = [self.formula(s, read, next, 0), self.formula(s, written, next, 0)];
            let hangs_on_next = || next != NONE && (contains(s, read, next) || contains(s, written, next));
            if are_same(&mut self.all, keys[0], keys[1]).is_some() || hangs_on_next() {
                continue;
            }
            let f = self.all.make_as(Kind::SAME, &keys.map(Item::Formula));
            let [a, b] = [read, written].map(|n| self.value(s, s.v(n)));
            let answer = is_one_place(&mut self.all, a, b);
            let (is_over, is_read) = (is_over && !is_write, !is_write);
            match all.iter_mut().find(|(other, _)| *other == f) {
                Some((_, known)) => {
                    let (was_over, was_read) = (known.is_over, known.is_read);
                    *known = Alias {
                        f,
                        answer,
                        is_over: is_over || was_over,
                        is_read: is_read || was_read,
                        is_of_address: false,
                    };
                }
                None => all.push((f, Alias { f, answer, is_over, is_read, is_of_address: false })),
            }
        }
        all.into_iter().map(|(_, alias)| alias).collect()
    }
    fn calls(&mut self, s: &mut State, next: N) -> Vec<(Called, Gave)> {
        let mut out = Vec::new();
        for n in self.stretch().calls.clone() {
            let node = *s.nodes.get(n);
            let is_cell = node.op == Op::Cell;
            let moves = is_cell || self.stretch().moves.contains(&n);
            let (f, key, is_tried) = match s.nodes.call(n).cloned() {
                Some(call) if !is_cell => {
                    let is_tried = s.words.text(call.name) == "tried";
                    (self.called(s, n, &call, (next, 0), false), None, is_tried)
                }
                _ => {
                    let parts = node.args.map(|a| Item::Formula(self.formula(s, a, next, 0)));
                    let key = self.value(s, s.v(node.args[1]));
                    (self.all.make_as(Kind::CELL, &parts), Some(key), false)
                }
            };
            let v = self.value(s, node.v);
            let callee = s.nodes.call(n).filter(|call| !is_cell && call.callee != NONE).map(|call| s.v(call.callee));
            let callee = callee.filter(|callee| !matches!(callee, Val::Undefined)).map(|callee| self.value(s, callee));
            let given = s.nodes.args(n).to_vec().into_iter().filter(|arg| *arg != NONE);
            let given = given.filter_map(|arg| match self.value(s, s.v(arg)) {
                Val::Object(id) => Some(u64::from(id)),
                Val::Cut(id) => Some(u64::from(id)),
                _ => None,
            });
            let given = given.collect();
            out.push((Called { f, marks: Marks { moves, is_tried } }, Gave { v, callee, given, key }));
        }
        out
    }

    // ---- Places
    /// The place as the lift gives it
    pub(super) fn place_of(&mut self, s: &mut State, at: At) -> lifted::Place {
        let (holder, key) = match at {
            At::Variable(name) => return lifted::Place::Variable(self.id_of_name(s, name)),
            At::With(name) => {
                let name = format!("with {}", s.words.text(name));
                return lifted::Place::Variable(self.all.word(&name));
            }
            At::Unnamed(holder, name) => {
                let name = self.id_of_word(s, name);
                return lifted::Place::Entry(holder, lifted::Key::Name(name));
            }
            At::Cell(cell) => (cell.holder(), cell.key()),
        };
        let units = s.keys.text_of(key);
        match s.id_text(holder) {
            Ok(id) => {
                let key = self.all.text_of(&units);
                lifted::Place::Entry(id, lifted::Key::named(&mut self.all, key))
            }
            Err(holder) => {
                let mut whole: Vec<u16> = format!("{holder}.").encode_utf16().collect();
                whole.extend(units);
                let name = self.all.text_of(&whole);
                lifted::Place::named(&holder, name)
            }
        }
    }
    fn is_of_page(&self, at: At) -> bool {
        let At::Variable(name) = at else { return false };
        self.run().scopes.get(name) == Some(&super::super::place::GLOBAL)
    }
    /// Whether several functions of the script can use it
    fn is_variable(&self, at: At) -> bool {
        matches!(at, At::Variable(name) if self.run().scopes.has(name)) && crate::repairs::are_on()
    }
    /// What `list[4]` and `object.name` are called as a place of the interpreter
    pub(super) fn name_of_cell(&mut self, s: &mut State, object: N, key: N) -> Option<PlaceName> {
        super::super::names::name_of_entry(s, &self.about.names, s.v(object), s.v(key))
    }

    // ---- What a stretch does without
    // The registers of functions that are over by now, and nobody reads those.
    fn is_over(&self, s: &State, at: At) -> bool {
        let At::Variable(PlaceName::Register(function, _)) = at else { return false };
        let frame = self.run().frame;
        let inner = s.frames.iter().skip_while(|f| f.id != frame); // A handler that runs a loop is not over in there
        !inner.into_iter().any(|f| s.function(f).number == function)
    }
    // The call that made a handler goes with it, unless something else uses the function too.
    fn without_making(&mut self, s: &State) {
        let makes = self.stretch().makes.clone();
        let is_made = |w: &Write| makes.iter().any(|made| contains(s, w.node, *made));
        let stretch = self.stretch();
        let gone: Vec<At> =
            stretch.writes.iter().filter(|(at, w)| self.is_over(s, *at) && is_made(w)).map(|(at, _)| at).collect();
        let stretch = self.stretch_mut();
        for at in gone {
            stretch.writes.remove(at);
        }
        let is_used = |made: &N| stretch.writes.iter().any(|(_, w)| contains(s, w.node, *made));
        let gone: HashSet<N> = makes.iter().filter(|made| !is_used(made)).copied().collect();
        self.without_calls(|call| gone.contains(&call));
    }
    // `if (Object.hasOwn(o, 'm')) o.m = x`: conditions are asked at the beginning, where such a call sees what it saw.
    // If nothing else needs what it gave, it is no step.
    fn without_asked(&mut self, s: &State, goals: [N; 2]) {
        let mut roots = self.written_nodes(s);
        let Stretch { as_first, calls, .. } = self.stretch();
        roots.extend(goals);
        roots.extend(calls.iter().filter(|call| !as_first.contains(call)));
        let needed = needed_by(s, roots);
        let gone: HashSet<N> = as_first.iter().filter(|call| !needed.contains(call)).copied().collect();
        self.stretch_mut().as_steps.retain(|call| !gone.contains(call));
        self.without_calls(|call| gone.contains(&call));
    }
    // What is written, but not to registers of functions that are over.
    fn written_nodes(&self, s: &State) -> Vec<N> {
        let Stretch { seen, writes, .. } = self.stretch();
        let all = seen.iter().map(|(at, w)| (*at, w)).chain(writes.iter());
        let left = all.filter(|(at, _)| !self.is_over(s, *at));
        left.flat_map(|(_, w)| [w.node].into_iter().chain(w.target.into_iter().flatten())).collect()
    }
    // A formula speaks of what was there when the stretch began, and a question stands in front of all calls. What was
    // read behind a call that wrote into the list is a step at its place among the calls, if anything needs it.
    fn with_late_reads(&mut self, s: &mut State, goals: [N; 2]) {
        let mut late = std::mem::take(&mut self.stretch_mut().late);
        let mut roots = self.written_nodes(s);
        roots.extend(goals);
        let stretch = self.stretch();
        roots.extend(&stretch.calls);
        // Whether two places are one is asked as well.
        let mut asked: Vec<N> = stretch.conditions.iter().map(|asked| asked.node).collect();
        asked.extend(stretch.meetings.iter().flat_map(|meeting| [meeting.read, meeting.written]));
        // push() and pop() count on from a copy of the length that they read, which has its number.
        let mut numbers_in =
            |roots: Vec<N>| -> HashSet<u32> { needed_by(s, roots).into_iter().map(|n| s.nodes.serial_of(n)).collect() };
        let (asked, used) = (numbers_in(asked), numbers_in(roots));
        late.sort_by_key(|one| std::cmp::Reverse((one.since, one.at)));
        for Late { node, since, written, is_asked, .. } in late {
            let serial = s.nodes.serial_of(node);
            let is_needed = (is_asked && asked.contains(&serial)) || used.contains(&serial);
            let stretch = self.stretch_mut();
            if !is_needed || stretch.calls.contains(&node) {
                continue;
            }
            if s.nodes.get(node).op != Op::Cell {
                stretch.as_steps.insert(node);
            }
            let is_later =
                |w: &Write| w.since > since || (w.since == since && (w.target.is_none() || !written.contains(&w.turn)));
            for w in stretch.writes.values_mut().chain(stretch.seen.iter_mut().map(|(_, w)| w)) {
                w.since += usize::from(is_later(w));
            }
            stretch.calls.insert(since, node);
            for parent in stretch.parents.clone() {
                if let Some(parent) = self.runs[parent].parent.as_mut().filter(|parent| parent.call >= since) {
                    parent.call += 1;
                }
            }
        }
    }
    // What says which entries of the program were decoded already, see remembered.rs, and is asked for nothing
    // else.
    pub(super) fn is_note(&self, s: &State, n: N) -> bool {
        let notes = self.chosen.memories.as_ref().map(|memories| &memories.notes);
        n != NONE && notes.is_some_and(|notes| s.id_of(s.v(n)).is_some_and(|id| notes.all.contains(&id)))
    }
    fn asks_notes(&self, s: &mut State, n: N) -> bool {
        if self.chosen.memories.is_none() {
            return false;
        }
        let (mut left, mut is_it, mut seen) = (vec![n], false, HashSet::new());
        while let Some(n) = left.pop() {
            let node = *s.nodes.get(n);
            let is_asked = match node.op {
                Op::Cell => self.is_note(s, node.args[0]),
                Op::In => self.is_note(s, node.args[1]),
                _ => false,
            };
            is_it |= is_asked;
            // A program that is decoded where it lies is in the same list as the notes: `(C[i] ^ 77) === 99` asks for the
            // number, and not whether it was decoded. So does `C[i] === 99` where an entry needs no decoding.
            if is_asked && (s.is_decoded(node.cell, seen.iter().copied()) || s.is_in_the_clear(&node)) {
                return false;
            }
            if is_asked || node.op == Op::Const || !seen.insert(n) {
                continue;
            }
            let args = s.nodes.args(n);
            if node.op == Op::Cell || args.is_empty() {
                return false;
            }
            left.extend(args);
        }
        is_it
    }
    // A list of the code that is only read has no place in the program: its entries are constants.
    fn without_tables(&mut self, s: &State) {
        let literals = &self.about.literals;
        let is_table = |n: N| literals.table(s, n).is_some();
        let Some(stretch) = &mut self.stretch else { return };
        let tables: HashSet<N> = stretch.calls.iter().copied().filter(|call| is_table(*call)).collect();
        if tables.is_empty() {
            return;
        }
        let is_gone = |w: &Write| is_table(w.node) || w.target.is_some_and(|[object, _]| is_table(object));
        for at in stretch.writes.iter().filter(|(_, w)| is_gone(w)).map(|(at, _)| at).collect::<Vec<At>>() {
            stretch.writes.remove(at);
        }
        self.without_calls(|call| tables.contains(&call));
    }
    fn without_calls(&mut self, is_gone: impl Fn(N) -> bool) {
        let stretch = self.stretch_mut();
        let mut left = vec![0]; // Of the first n calls
        for call in &stretch.calls {
            left.push(left[left.len() - 1] + usize::from(!is_gone(*call)));
        }
        let of = |count: usize| left[count.min(left.len() - 1)];
        let writes = stretch.writes.values_mut().chain(stretch.seen.iter_mut().map(|(_, w)| w));
        writes.for_each(|w| w.since = of(w.since));
        stretch.late.iter_mut().for_each(|late| late.since = of(late.since));
        stretch.calls.retain(|call| !is_gone(*call));
    }
    fn look_at_literals(&mut self, s: &mut State, next: N, returned: N) {
        let goal = if next == NONE { NONE } else { self.goal_of(s, next) };
        let Some(stretch) = &self.stretch else { return };
        let literals = &mut self.about.literals;
        literals.begin();
        for (at, w) in stretch.writes.iter() {
            literals.written(s, w.node, w.target, is_register(s, at));
        }
        for asked in &stretch.conditions {
            literals.look(s, asked.node);
        }
        for call in &stretch.calls {
            literals.called(s, *call);
        }
        for (_, v, _) in &stretch.aside {
            literals.aside(s, *v);
        }
        for n in [goal, returned].into_iter().filter(|n| *n != NONE) {
            literals.look(s, n);
        }
    }

    // ---- Where the position lies
    /// The place in a list that an address was read from, if where it lies there was calculated: an interpreter that
    /// has its calls in one list of its own keeps a position for each of them, such as `memory[frame + 4]`.
    pub(super) fn position_of(&self, s: &State, address: N, moving: Moving) -> Option<N> {
        let n = counted_from(&s.nodes, address, true).node;
        let node = s.nodes.get(n);
        if node.op != Op::Cell || !super::is_kept(s, s.v(node.args[0]), s.v(node.args[1])) {
            return None;
        }
        let is_entry = super::is_index(s.v(node.args[1])) && !s.is_const(node.args[1]);
        (moving == Moving::Fresh || is_entry).then_some(n)
    }
    // The position moves to another place in the list: this instruction called a function of the program, or left one.
    // A call leaves the address behind it in the place of the caller.
    #[allow(clippy::type_complexity)]
    fn move_to(&mut self, s: &mut State, position: Option<N>) -> Option<(PlaceName, Option<(At, [F; 2])>)> {
        let name = place_name(s, &self.about.names, position?)?;
        let run = self.run_mut();
        let pc = run.kept.pc.filter(|pc| *pc != name)?;
        if let Some(back) = run.calls.iter().position(|call| *call == name) {
            run.calls.truncate(back);
            return Some((name, None));
        }
        let at = run.position;
        run.calls.push(pc);
        Some((name, at))
    }
    pub(super) fn stand(&mut self, s: &mut State, position: Option<N>) {
        let Some(position) = position else { return };
        self.sizes.is_as_read = true;
        let node = *s.nodes.get(position);
        let target = node.args.map(|a| self.formula(s, a, NONE, 0));
        self.run_mut().position = Some((At::Cell(node.cell), target));
        self.sizes.is_as_read = false;
    }
}
fn is_place(at: At) -> bool {
    !matches!(at, At::Cell(cell) if !cell.is_some())
}
/// `f4.r2` and `f4.a0`, but not `f4.<this>`
pub(super) fn is_register(s: &State, at: At) -> bool {
    let At::Variable(PlaceName::Register(function, register)) = at else { return false };
    let of = s.code.numbered.get(&function).map(|n| s.code.functions[*n as usize].register_name(register));
    of.is_some_and(|(kind, _)| kind != 2)
}
fn needed_by(s: &State, roots: Vec<N>) -> HashSet<N> {
    let (mut needed, mut left) = (HashSet::new(), roots);
    while let Some(n) = left.pop() {
        if n != NONE && needed.insert(n) {
            left.extend(s.nodes.args(n));
            left.push(s.nodes.get(n).from); // What was written to the place that a read found
        }
    }
    needed
}
