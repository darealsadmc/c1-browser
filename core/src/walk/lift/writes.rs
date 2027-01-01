//! What an instruction writes, and what its calls see of that.

use super::super::given::{Source, NOBODY};
use super::super::node::{Node, Op, N, NONE};
use super::super::place::{Holder, Place};
use super::super::state::State;
use super::super::values_before::Name as ValueName;
use super::super::words::What;
use super::formulas::{contains, variable_of};
use super::{is_index, Asked, At, Late, Lift, Look, Mark, Meeting, Stretch, Write};
use crate::lifted::{is_it, Origin, Place as Named, Seen};
use crate::value::{Sign, Val};
use std::collections::{HashMap, HashSet};

const MOST_ASKED: usize = 100; // Questions about places that can meet, in one stretch

/// The objects that a call was given. Of `f(...list)` and `[...list]` that is the list.
pub(super) fn given_to(s: &State, n: N) -> Vec<Holder> {
    let of = |a: &N| if s.nodes.get(*a).op == Op::Spread { s.nodes.arg(*a, 0) } else { *a };
    s.nodes.args(n).iter().filter(|a| **a != NONE).filter_map(|a| s.id_of(s.v(of(a)))).collect()
}
/// Whether a call can look into one of these objects: it was given it, or an object that it lies in.
fn can_see(s: &State, n: N, inside: &HashMap<Holder, Vec<Holder>>, is_one: impl Fn(Holder) -> bool) -> bool {
    let (mut left, mut found) = (given_to(s, n), HashSet::new());
    while let Some(id) = left.pop() {
        if is_one(id) {
            return true;
        }
        if found.insert(id) {
            left.extend(inside.get(&id).into_iter().flatten());
        }
    }
    false
}
// Whether two keys name one place of a list. 7 and the text '7' do, and so does NaN, which is not equal to itself.
fn is_same_place(s: &mut State, a: Val, b: Val) -> bool {
    match (a, b) {
        (Val::Number(a), Val::Number(b)) => a == b || a.is_nan() && b.is_nan(),
        (Val::Number(_) | Val::Text(_), Val::Number(_) | Val::Text(_)) => {
            let [a, b] = [a, b].map(|v| s.texts.text_of(v));
            s.texts.is_equal(a, b)
        }
        _ => is_it(a, b),
    }
}
// A getter and a setter are one property with what else has its name.
fn named(s: &mut State, key: N) -> N {
    s.accessor_of(key).unwrap_or(key)
}
fn is_text(v: Val) -> bool {
    matches!(v, Val::Text(_))
}
impl Stretch {
    fn write_into(&mut self, target: [N; 2], node: N, v: Val, since: usize) -> Write {
        self.turns += 1;
        Write { turn: self.turns, ..Write::new(node, Some(target), v, since) }
    }
    /// The objects that it wrote to
    fn written_to(&self, s: &State) -> HashSet<Holder> {
        let targets = self.writes.iter().filter_map(|(_, w)| w.target);
        targets.filter_map(|[object, _]| s.id_of(s.v(object))).collect()
    }
    /// The nth look is a step where it was, if anything needs what it gave.
    fn looks_late(&mut self, s: &mut State, n: usize, is_asked: bool) {
        let Look { node, since } = self.looks[n];
        let written = self.writes.iter().filter(|(_, w)| w.looks <= n).map(|(_, w)| w.turn).collect();
        self.late.push(Late { node, since, at: s.nodes.serial_of(node), written, is_asked });
    }
}

impl Lift<'_> {
    /// Whether a read finds what this stretch wrote depends on operands that can differ in another step.
    /// `is_over`: the read found what a write put there, and this is a later write, which would have replaced it.
    /// `is_write`: `key` is written to as well, and of two writes to one place only the later one is an effect.
    pub(super) fn meet(&mut self, s: &mut State, object: N, key: N, is_write: bool) {
        let (list, at) = (s.v(object), s.v(key));
        let stretch = self.stretch.as_mut().expect("asked while an instruction runs");
        // What was written before a call that moved it lies elsewhere by now.
        let shifted = s.id_of(list).and_then(|id| stretch.shifted.get(&id).copied());
        let turn = shifted.and_then(|call| stretch.calls.iter().position(|c| *c == call));
        let is_in =
            |w: &&Write| w.target.is_some_and(|[of, _]| is_it(s.v(of), list)) && turn.is_none_or(|n| w.since > n);
        let within: Vec<N> =
            stretch.writes.iter().map(|(_, w)| w).filter(is_in).filter_map(|w| w.target.map(|to| to[1])).collect();
        let found = within.iter().rposition(|to| is_same_place(s, s.v(*to), at));
        let read = named(s, key);
        for (n, to) in within.into_iter().enumerate() {
            let written = named(s, to);
            let v = s.v(written);
            if !(is_index(v) || is_text(v)) {
                continue;
            }
            // A number is no name otherwise, `length`.
            let is_same_kind = is_text(v) == is_text(s.v(read)) && (is_text(v) || matches!(s.v(read), Val::Number(_)));
            if !is_same_kind && !is_same_place(s, v, s.v(read)) {
                continue;
            }
            // Two names that stand in the code are known.
            if written == read || (s.is_const(read) && s.is_const(written)) || stretch.meetings.len() >= MOST_ASKED {
                continue;
            }
            stretch.meetings.push(Meeting { read, written, is_over: found.is_some_and(|at| n > at), is_write });
        }
    }
    /// The same for `s.pop(); x = s[0]`: if the list had only one entry, there is none now.
    pub(super) fn is_still_there(&mut self, s: &mut State, object: N, key: N) {
        let site = self.site(s);
        let Some(stretch) = &mut self.stretch else { return };
        let Some(id) = s.id_of(s.v(object)) else { return };
        let Some(length) = stretch.ends.cut_to(s, id, key).filter(|_| stretch.conditions.len() < MOST_ASKED) else {
            return;
        };
        let (Val::Number(at), Val::Number(end)) = (s.v(key), s.v(length)) else { return };
        let node = s.add(Node::two(Op::Two(Sign::Less), key, length, Val::Bool(at < end)));
        stretch.conditions.push(Asked { node, outcome: at < end, mark: Mark::IsThere(site) });
    }
    // `a[1] = x; t = a.join(); a[1] = 9; a.push(x)`: the call is written where its result is used, and there the list
    // holds what came later already. So it becomes a step in front of the next write into what it was given. If
    // another call came since, its place is not known.
    // `shown`: what was written into, and the other views of its bytes
    fn looked_at(&mut self, s: &mut State, cell: Place, shown: &[Holder]) {
        let Some(stretch) = &mut self.stretch else { return };
        let at = At::Cell(cell);
        let earlier = stretch.writes.get(at).copied();
        let count = stretch.calls.len();
        let mut those: Vec<usize> = (0..stretch.looks.len())
            .filter(|n| can_see(s, stretch.looks[*n].node, &self.inside, |other| shown.contains(&other)))
            .collect();
        if crate::repairs::are_on() {
            // One from before another call becomes a step in front of that.
            for n in those.iter().copied().filter(|n| stretch.looks[*n].since != count).collect::<Vec<usize>>() {
                stretch.looks_late(s, n, false);
            }
            those.retain(|n| stretch.looks[*n].since == count);
        }
        let gets = |n: N| can_see(s, n, &self.inside, |other| shown.contains(&other));
        if those.is_empty() || those.iter().any(|n| stretch.looks[*n].since != count) {
            // A call that is a step anyway saw what was there before. One that was not given the object can have it
            // from elsewhere, unless only the interpreter has it.
            let Some(earlier) = earlier else { return };
            let between = &stretch.calls[earlier.since.min(count)..];
            let is_seen = if between.iter().any(|call| gets(*call)) {
                Seen::Yes
            } else if !between.iter().all(|call| is_making(s, *call) || has_failed(s, *call)) {
                Seen::Perhaps
            } else {
                return;
            };
            stretch.seen.push((at, Write { is_seen, ..earlier }));
            return;
        }
        if let Some(earlier) = earlier.filter(|w| those.last().is_some_and(|last| *last >= w.looks)) {
            stretch.seen.push((at, Write { is_seen: Seen::Yes, ..earlier }));
        }
        self.make_steps(s, &those);
    }
    // `those`: their places among the calls without effects
    fn make_steps(&mut self, s: &State, those: &[usize]) {
        let Some(stretch) = &mut self.stretch else { return };
        let written = stretch.written_to(s);
        let is_first = stretch.calls.iter().all(|call| stretch.as_first.contains(call));
        for n in those {
            let node = stretch.looks[*n].node;
            stretch.as_steps.insert(node);
            if is_first && !can_see(s, node, &self.inside, |id| written.contains(&id)) {
                stretch.as_first.insert(node);
            }
            stretch.calls.push(node);
            // What holds what it gave follows it: `s = list.join(); list[0] = 1`
            if crate::repairs::are_on() {
                let count = stretch.calls.len();
                let gets = |w: &&mut Write| w.target.is_none() && super::formulas::contains(s, w.node, node);
                stretch.writes.values_mut().filter(gets).for_each(|w| w.since = count);
            }
        }
        // How many calls were there before each write, now that these are gone from the list.
        let is_left = |look: &Look| !stretch.as_steps.contains(&look.node);
        let left: Vec<bool> = stretch.looks.iter().map(is_left).collect();
        let of = |count: usize| left.iter().take(count).filter(|is| **is).count();
        stretch.writes.values_mut().for_each(|w| w.looks = of(w.looks));
        let mut is_left = left.iter();
        stretch.looks.retain(|_| *is_left.next().unwrap_or(&true));
    }
    /// What was read or written through these views is read anew: with one node for both, what is the same by chance
    /// would be one value for every input.
    fn forget_read(&mut self, s: &mut State, views: &[Holder]) {
        let stretch = self.stretch_mut();
        let late = stretch.late.iter().map(|late| s.nodes.get(late.node).cell);
        let known = stretch.reads.iter().map(|(at, _)| at).chain(stretch.writes.iter().map(|(at, _)| at));
        let known = known.filter_map(|at| if let At::Cell(cell) = at { Some(cell) } else { None });
        let cells: Vec<Place> = late.chain(known).filter(|c| c.is_some() && views.contains(&c.holder())).collect();
        cells.iter().for_each(|cell| _ = s.cells.remove(cell));
    }
    /// A call can have written into these objects, and with that into what shows their bytes.
    pub(super) fn rewrites_views(&mut self, s: &mut State, node: N, ids: &[Holder]) {
        let others: Vec<Holder> = ids.iter().flat_map(|id| self.views.beside(*id)).collect();
        if !others.is_empty() {
            self.forget_read(s, &others);
        }
        others.into_iter().for_each(|id| self.rewrites(s, node, id));
    }
    /// A call writes into a list. What looked at it before gave what the list held then.
    pub(super) fn rewrites(&mut self, s: &mut State, node: N, id: Holder) {
        let Some(stretch) = &mut self.stretch else { return };
        for n in 0..stretch.looks.len() {
            let look = stretch.looks[n];
            if !can_see(s, look.node, &self.inside, |other| other == id) {
                continue;
            }
            let is_asked = stretch.shifted.contains_key(&id);
            stretch.looks_late(s, n, is_asked);
        }
        stretch.shifted.insert(id, node);
        if stretch.asked.contains_key(&id) || stretch.written_to(s).contains(&id) {
            stretch.moves.insert(node);
        }
    }
    /// `o.m = x; if (o.hasOwnProperty('m')) …`: conditions are asked at the beginning of an instruction, so a call that
    /// looks at what was written before it has to be a step for that.
    pub(super) fn asked_of_written(&mut self, s: &State, asked: N) {
        let stretch = self.stretch();
        if stretch.looks.is_empty() {
            return;
        }
        let written = stretch.written_to(s);
        let is_one = |look: &Look| {
            can_see(s, look.node, &self.inside, |id| written.contains(&id)) && contains(s, asked, look.node)
        };
        let those: Vec<usize> = (0..stretch.looks.len()).filter(|n| is_one(&stretch.looks[*n])).collect();
        if those.iter().all(|n| stretch.looks[*n].since == stretch.calls.len()) {
            self.make_steps(s, &those);
        }
    }
    // `object[[]] = 0`: the name is what the key gives as a text, and only the browser knows it. A symbol is a name of
    // its own, so everything else in the object stays as it was.
    fn put_unnamed(&mut self, s: &mut State, object: N, key: N, node: N) {
        let (Some(id), at) = (s.id_of(s.v(object)), s.v(key)) else { return };
        let name = match (s.id_of(at), at) {
            (Some(other), _) => format!("[{other}]"),
            _ => Named::by_symbol(at),
        };
        let name = s.words.of(&name);
        let stretch = self.stretch_mut();
        if !matches!(at, Val::Thing(_)) {
            stretch.unnamed.insert(id);
        }
        let write = stretch.write_into([object, key], node, s.v(node), stretch.calls.len());
        stretch.writes.put_last(At::Unnamed(id, name), write);
    }

    // Where the code of the interpreter has a value from, if that is no argument of a function.
    fn origin_of(&self, s: &mut State, n: N) -> Option<Origin> {
        if self.passed_on.get(n).is_some() {
            return None;
        }
        if s.is_fixed(n) {
            return Some(Origin::Own);
        }
        let node = *s.nodes.get(n);
        if node.op == Op::Cell {
            // An entry that a counter names is another one the next time, whatever it holds.
            let [object, key] = node.args;
            let is_it = self.worked_out.contains(&node.cell)
                || (s.what(s.v(object)) != Some(What::Scope) && self.is_worked_out(s, key));
            return is_it.then_some(Origin::WorkedOut);
        }
        let is_it = !s.nodes.args(n).is_empty() && node.op != Op::Call && !self.is_of_argument(s, n);
        is_it.then_some(Origin::WorkedOut)
    }
    fn is_worked_out(&self, s: &mut State, n: N) -> bool {
        self.origin_of(s, n) == Some(Origin::WorkedOut)
    }
    fn is_of_argument(&self, s: &State, n: N) -> bool {
        let (mut left, mut seen) = (vec![n], HashSet::new());
        while let Some(n) = left.pop() {
            if n == NONE {
                continue;
            }
            if self.passed_on.get(n).is_some() {
                return true;
            }
            if s.nodes.get(n).op != Op::Cell && seen.insert(n) {
                left.extend(s.nodes.args(n));
            }
        }
        false
    }

    // Also that it is written at all can hang on an input: `for (let i = 0; i < x; i++) list.push(0)`.
    fn wrote_by(&mut self, s: &mut State, node: N, key: N) -> Option<Source> {
        let sources = [self.unsaid_by(s, node), self.inputs.opened_by(s, key), self.inputs.led_by()];
        sources.into_iter().flatten().reduce(|one, other| self.inputs.later(one, other))
    }
    /// Something is written to a place in memory or to a variable that functions share.
    pub(super) fn wrote(&mut self, s: &mut State, cell: Place, [node, object, key]: [N; 3], was: Option<f64>) {
        let (v, of, at) = (s.v(node), s.v(object), s.v(key));
        let (is_there, holder) = (cell.is_some(), s.id_of(of));
        let is_scope = s.what(of) == Some(What::Scope);
        let is_away = self.is_away(s);
        if self.step.is_none() {
            // What the script puts into a variable before it reads it is not what the VM left there.
            if let Some(ended) = self.ended.filter(|_| is_scope && crate::repairs::are_on()) {
                if let Some(name) = self.name_of_cell(s, object, key) {
                    self.runs[ended].written.remove(&At::Variable(name));
                }
            }
            self.was_busy(s);
            let is_said = |this: &mut Self, s: &mut State| {
                !this.inputs.is_open(s, node) && this.inputs.is_said(s, node) && !this.is_unsaid(s, node)
            };
            if let Some(id) = holder {
                if self.made_in.contains_key(&id) && (!s.is_const(node) || self.inputs.has(s, node)) {
                    self.made_in.remove(&id);
                }
            }
            if let Some(id) = holder.filter(|_| !is_scope) {
                if !crate::repairs::are_on() {
                    if !is_said(self, s) {
                        self.unsaid.insert(id, NOBODY);
                    }
                } else if let Some(source) = self.wrote_by(s, node, key) {
                    let others = self.views.others(s, of);
                    self.is_unsaid_now([id].into_iter().chain(others.into_iter().filter_map(|v| s.id_of(v))), source);
                }
            }
        }
        if is_there {
            self.saw(s, [of, at, v], true);
        }
        self.copied.write(s, [node, object, key]);
        if is_there {
            self.wrote_for_first(s, cell, [node, object, key], is_scope && !is_away);
        }
        s.key(of);
        let is_own = self.step.is_some() && !self.is_note(s, object) && self.is_program_at(s, object, key);
        // A program that writes something of its input into itself is another one for another input.
        if is_own && !is_away {
            self.asks_if_given(s, &[key, node]);
        }
        // The bytes of a program can be written through another view of them. Which of them that are is not worked out.
        if self.step.is_some() && !is_own && !is_away && holder.is_some() {
            if self.views.others(s, of).into_iter().any(|v| self.is_program(s, v)) {
                if self.asks_if_given(s, &[key, node]) && !self.is_first {
                    let what = format!("a write to its {}", s.about(of));
                    self.is_rewritten_by(&what);
                }
            }
        }
        if let (true, true, Some(id), Val::Number(at)) = (self.is_first, is_own, holder, at) {
            self.about.rewritten.put(super::super::names::Program::Object(id), at);
        }
        if is_there && is_scope {
            if self.is_worked_out(s, node) {
                self.worked_out.insert(cell);
            } else {
                self.worked_out.remove(&cell);
            }
        }
        if let (true, false, Some(id), Some(inner)) = (is_there, is_scope || s.is_code(v), holder, s.id_of(v)) {
            let within = self.inside.entry(id).or_default();
            if !within.contains(&inner) {
                within.push(inner);
            }
        }
        if self.about.literals.table(s, object).is_some() {
            return; // What it holds stands in the formula that reads it
        }
        self.moves_in(s, of, at);
        if let Some(id) = s.id_of(v).filter(|id| *id > 0 && !is_scope && is_index(at)) {
            if self.is_listed.insert(id) {
                self.listed.push(id);
            }
        }
        if !self.is_first && is_there && s.is_code(v) {
            self.puts_handler(s, cell, object, at, v);
        }
        if is_there && !is_scope && is_index(at) {
            self.put_elsewhere(node);
        } else if is_there {
            self.puts(super::Spot::Cell(cell), node);
        }
        if !self.about.counters.is_empty() {
            let name = self.name_of_cell(s, object, key);
            self.counted(s, name, node);
        }
        if self.is_before() {
            self.inputs.write(s, node, object);
            let holder = holder.unwrap_or(super::super::place::GLOBAL);
            if is_scope {
                let word = self.about.names.of(s, of);
                let next = self.runs.len() as i64;
                self.outside.write(cell, ValueName::Of(word, cell.key()), node, self.about.names.runs_of(holder), next);
            } else if super::super::from_input::is_standard_object(s, node) {
                self.outside.set(ValueName::Cell(cell), node);
            } else {
                self.outside.delete(ValueName::Cell(cell));
            }
        }
        if let (Some(was), Some(id), Val::Number(now)) = (was, holder, v) {
            self.shortens(s, id, now, was);
        }
        if self.run.is_some() && s.about(of) == "global" {
            s.results.insert(cell);
        }
        if self.stretch.is_none() {
            return;
        }
        if !is_there {
            if !is_away && holder.is_some() {
                self.put_unnamed(s, object, key, node);
            }
            return;
        }
        if is_away {
            let origin = self.origin_of(s, node);
            let is_said = origin == Some(Origin::Own) && !self.asks_aside;
            let stretch = self.stretch_mut();
            if let Some(id) = holder {
                stretch.ends.lose(id);
            }
            stretch.aside.push((cell, v, is_said));
            if !self.began.has(cell) {
                self.began.set(cell, origin);
            }
            return;
        }
        let is_code = s.is_code(v);
        let is_table = of.is_ref() && is_it(of, self.table);
        if let Some(id) = holder.filter(|_| self.is_first) {
            self.about.handlers.wrote(cell, id, is_code);
        }
        if is_table && is_code {
            let from = place_in(s, node);
            self.asks_if_given(s, &[key, from]);
        }
        let is_handler = match (holder, s.id_of(v)) {
            (Some(table), Some(function)) => is_table && is_code && self.about.handlers.has(table, function),
            _ => false,
        };
        let stretch = self.stretch_mut();
        let (at_cell, since) = (At::Cell(cell), stretch.calls.len());
        if is_handler {
            // One that was in the list before only gets another place there. The listing tells that, as any other effect.
            let of_node = s.nodes.get(node);
            let is_moved = of_node.op == Op::Cell && is_it(s.v(of_node.args[0]), of);
            stretch.writes.remove(at_cell);
            if is_moved {
                let write = stretch.write_into([object, key], node, v, since);
                stretch.writes.set(at_cell, Write { is_handler: true, ..write });
            } else {
                stretch.makes.push(node);
            }
            self.makes_handler(s, key, node);
            return;
        }
        if is_scope {
            let Some(name) = self.name_of_cell(s, object, key) else { return };
            if let Some(id) = holder {
                self.run_mut().scopes.set(name, id);
            }
            self.chooses(s, super::Spot::Cell(cell), node);
            // The order says what came before a call that looks into a list.
            self.stretch_mut().writes.put_last(At::Variable(name), Write::new(node, None, v, since));
            return;
        }
        // Two writes can meet in one place in another step, and then the later one has to win.
        if self.has_formulas {
            self.meet(s, object, key, true);
        }
        if let Some(id) = holder.filter(|_| s.what(of) == Some(What::Array)) {
            let length = s.length_of(of);
            let stretch = self.stretch_mut();
            if matches!(at, Val::Number(_)) {
                stretch.ends.put(s, id, cell, key, length);
            } else if s.is_length(at) {
                for gone in stretch.ends.cut(s, id, node, &stretch.calls) {
                    stretch.writes.remove(At::Cell(gone));
                }
            }
        }
        let mut shown: Vec<Holder> = holder.into_iter().collect();
        if crate::repairs::are_on() {
            shown.extend(holder.into_iter().flat_map(|id| self.views.beside(id)));
        }
        if !shown.is_empty() {
            self.looked_at(s, cell, &shown);
            if shown.len() > 1 {
                self.shows_in_views(s, at_cell, &shown[1..], node);
                self.forget_read(s, &shown[1..]);
            }
        }
        let stretch = self.stretch_mut();
        let write = stretch.write_into([object, key], node, v, stretch.calls.len());
        stretch.writes.put_last(at_cell, Write { looks: stretch.looks.len(), ..write });
    }
    // `words[0] = x; y = bytes[1]; words[0] = 1`: a formula of `bytes[1]` would speak of what was there when the
    // instruction began. So what is read through another view from now on is a step in its turn, and what it saw there
    // is written in front of it.
    fn shows_in_views(&mut self, s: &State, at: At, others: &[Holder], node: N) {
        let stretch = self.stretch_mut();
        if let Some(earlier) = stretch.writes.get(at).copied() {
            let holder = |n: N| s.id_of(s.v(s.nodes.get(n).args[0]));
            let saw = |late: &Late| {
                late.written.contains(&earlier.turn) && holder(late.node).is_some_and(|id| others.contains(&id))
            };
            if stretch.late.iter().any(saw) {
                stretch.seen.push((at, Write { is_seen: Seen::Yes, ..earlier }));
            }
        }
        for id in others {
            stretch.shifted.entry(*id).or_insert(node);
        }
    }
    // What only the first walk follows, for the second one
    fn wrote_for_first(&mut self, s: &mut State, cell: Place, [node, object, key]: [N; 3], is_shared: bool) {
        if !self.is_first {
            return;
        }
        let is_outside = self.run.is_none();
        let asks = self.program_asked();
        let is_program = |s: &State, v: Val, _: N| asks.is(s, v);
        self.unproven.write(s, &is_program, cell, [node, object, key], is_outside);
        self.incoming.write(s, &is_program, cell, [node, object], is_outside);
        if is_shared && self.step.is_some() {
            self.about.functions.wrote(s, cell, node);
        }
        if self.runs.is_empty() {
            self.about.before.write(s, &mut self.incoming, &is_program, cell, [node, object, key]);
        }
    }
    /// An instruction puts a function into a variable: what it calls there hangs on the program.
    pub(super) fn chooses(&mut self, s: &mut State, place: super::Spot, node: N) {
        if !self.is_first || !s.is_code(s.v(node)) || s.is_fixed(node) {
            return;
        }
        let from = variable_of(s, node);
        let of = s.nodes.get(node);
        // `Math.abs` and `stack.push` are known by their name, wherever they wait until they are called.
        let is_named = of.op == Op::Cell && s.is_const(of.args[1]) && is_text(s.v(of.args[1]));
        if from.map_or(!is_named, |from| self.about.chosen.contains(&from)) {
            self.about.chosen.insert(place);
        }
    }
    /// Whether the instruction wrote there itself
    pub(super) fn is_written(&self, cell: Place) -> bool {
        let stretch = self.stretch();
        stretch.writes.has(At::Cell(cell)) || stretch.aside.iter().any(|(other, ..)| *other == cell)
    }
}
pub(super) fn place_in(s: &State, node: N) -> N {
    if s.nodes.get(node).op == Op::Cell {
        s.nodes.arg(node, 1)
    } else {
        NONE
    }
}
/// A call that only makes something
fn is_making(s: &State, n: N) -> bool {
    s.nodes.call(n).is_some_and(|call| s.words.text(call.name) == "fresh")
}
/// `null[x]`
fn has_failed(s: &State, n: N) -> bool {
    let Some(call) = s.nodes.call(n).filter(|call| s.words.text(call.name) == "tried") else { return false };
    call.args.first().is_some_and(|read| matches!(s.nodes.get(*read).op, Op::Cell | Op::Global))
}
