//! What lay around a program when it began, also where no instruction read it: `lists`, `variables`, `setUp`, `home` and
//! `addressed` of the runs in src/lift.js. The code of a program says with it what its functions begin with.

use super::super::before_run::Spot;
use super::super::names::PlaceName;
use super::super::node::{Call, Kind, N, NONE};
use super::super::place::{Holder, Place};
use super::super::state::State;
use super::super::values_before::Name as ValueName;
use super::formulas::told_id;
use super::order::InOrder;
use super::{At, Lift, Moving};
use crate::lifted::{self, Entries, Lifted};
use crate::value::Val;
use std::collections::HashSet;

const MOST_LISTS: usize = 100; // Lists of one function that are looked at when a program begins in it
const MOST_HELD: f64 = 1000.0; // Entries of a list that is told as a whole

/// A value, and whether the code of the script says it
#[derive(Clone, Copy)]
struct Held {
    v: Val,
    is_said: bool,
}
struct List {
    v: Val,
    is_passed: bool,
    entries: Vec<Option<Held>>,
}
/// `run`: which of all. `entered`: the call that led out of the VM, if it began inside of another run
pub(super) struct Began {
    pub outer: usize,
    pub entered: Option<u64>,
    pub key: N,
}
#[derive(Default)]
pub(super) struct Around {
    set_up: InOrder<Place, Held>, // What the functions between that call and the interpreter put there before
    lists: Vec<List>,
    variables: Vec<(ValueName, Held)>,
    home: Option<Place>,     // Where the first position lay, if that was in a list
    addressed: HashSet<u32>, // Numbers of which its addresses were made
}

impl Lift<'_> {
    /// The lists that a function made, for the program that begins in it
    pub(super) fn makes_list(&mut self, s: &State, node: N, call: &Call) {
        let v = s.v(node);
        if self.is_first || !matches!(call.kind, Kind::Array | Kind::List) || !v.is_ref() {
            return;
        }
        let Some(frame) = s.top() else { return };
        let all = self.made_in.entry(frame.id).or_default();
        if all.len() < MOST_LISTS {
            all.push((v, call.is_passed));
        }
    }
    // What the interpreter was called with is another thing the next time, also where the script says it: `vm(6)`.
    fn held(&mut self, s: &mut State, v: Val, node: N) -> Held {
        Held { v, is_said: node != NONE && !self.inputs.is_open(s, node) && self.inputs.is_said(s, node) }
    }
    /// `is_inside`: another run made the call that led to it.
    pub(super) fn around(&mut self, s: &mut State, all: &[(ValueName, N)], began: &Began) -> Around {
        let mut around = Around::default();
        if self.is_first {
            return around;
        }
        around.home = self.position_of(s, began.key, Moving::Fresh).map(|n| s.nodes.get(n).cell);
        if let (Some(id), Some(waiting)) = (began.entered, self.waiting.last()) {
            let from = self.aside_before.get(&id).copied().unwrap_or(0);
            for (cell, v, is_said) in waiting.stretch.aside.iter().skip(from) {
                around.set_up.set(*cell, Held { v: *v, is_said: *is_said });
            }
        }
        for (name, node) in all {
            let is_of_function = match name {
                ValueName::Register(..) => true,
                ValueName::Of(word, _) => s.words.text(*word).starts_with('f'),
                ValueName::Cell(_) => false,
            };
            if is_of_function {
                around.variables.push((*name, self.held(s, s.v(*node), *node)));
            }
        }
        for n in began.outer..s.frames.len() {
            for (v, is_passed) in self.made_in.get(&s.frames[n].id).cloned().unwrap_or_default() {
                let Some(length) = s.length_of(v).filter(|length| *length <= MOST_HELD) else { continue };
                let Some(id) = s.id_of(v) else { continue };
                let mut entries = Vec::new();
                for k in 0..length as usize {
                    let now = s.held_entry(id, k as f64);
                    entries.push(now.map(|now| {
                        let held = self.held(s, now.v, now.node);
                        Held { is_said: held.is_said && !is_passed, ..held }
                    }));
                }
                around.lists.push(List { v, is_passed, entries });
            }
        }
        around
    }
    /// The numbers of which the address of an instruction was made. What an earlier one was made of is there already.
    pub(super) fn adds_address(&mut self, s: &State, read: N, run: usize) {
        let mut open = vec![read];
        while let Some(node) = open.pop() {
            if node == NONE || self.walked_in.get(node) == Some(run) {
                continue;
            }
            self.walked_in.set(node, run);
            if let Val::Number(v) = s.v(node) {
                if v.is_finite() && v.fract() == 0.0 {
                    // As 32 bits without a sign
                    self.runs[run].around.addressed.insert(v.rem_euclid(4_294_967_296.0) as u32);
                }
            }
            open.extend(s.nodes.args(node));
        }
    }
    /// Puts it into what the lift gives.
    pub(super) fn tells_around(&mut self, s: &mut State, around: Around, out: &mut lifted::Run) {
        let told = |this: &mut Self, s: &mut State, held: Held| lifted::Held {
            v: this.value(s, held.v),
            is_said: held.is_said,
        };
        for (cell, held) in around.set_up.iter().filter(|(cell, _)| cell.is_some()) {
            let place = self.place_of(s, At::Cell(cell));
            out.set_up.push((place, told(self, s, *held)));
        }
        for (name, held) in around.variables {
            let name = self.id_of_value(s, name);
            out.variables.insert(name, told(self, s, held));
        }
        for List { v, is_passed, entries } in around.lists {
            let Val::Object(id) = self.value(s, v) else { continue };
            let entries = entries.into_iter().map(|one| one.map(|held| told(self, s, held))).collect();
            out.lists.insert(id, Entries { entries, is_passed });
        }
        out.home = around.home.filter(|cell| cell.is_some()).map(|cell| self.place_of(s, At::Cell(cell)));
        out.addressed = around.addressed;
    }
    /// What was set up before the first instruction, of the places that an instruction read and of the variables in
    /// scopes, and of the objects that the lift speaks of
    pub(super) fn tells_before(&mut self, s: &mut State, lifted: &mut Lifted) {
        let mut wanted: HashSet<lifted::Place> = HashSet::new();
        let stretches = lifted.steps.iter().flat_map(|step| &step.stretches);
        wanted.extend(stretches.flat_map(|stretch| stretch.reads.keys()));
        let mut objects: HashSet<u32> = lifted.kinds.keys().copied().collect();
        objects.extend(wanted.iter().filter_map(|place| match place {
            lifted::Place::Entry(id, _) => Some(*id),
            _ => None,
        }));
        let scopes: Vec<_> = lifted.runs.iter().flat_map(|run| run.scopes.iter().copied()).collect();
        wanted.extend(scopes.into_iter().map(|(name, scope)| lifted::Place::in_scope(&mut self.all, scope, name)));
        for spot in self.about.before.spots() {
            let at = match spot {
                Spot::Cell(cell) => At::Cell(cell),
                Spot::Register(function, register) => At::Variable(PlaceName::Register(function, register)),
            };
            let place = self.place_of(s, at);
            if wanted.contains(&place) {
                lifted.before.places.insert(place, self.about.before.put_of(spot));
            }
        }
        let picked: HashSet<Holder> = self.inputs.chosen.iter().copied().collect();
        let reached = self.about.before.reached(s);
        for n in 0..s.objects.len() {
            let v = Val::Object(n as u32);
            let (Some(id), Some(holder)) = (told_id(s, v), s.id_of(v)) else { continue };
            if objects.contains(&id) {
                lifted.before.objects.insert(id, self.about.before.object_of(holder, &picked, reached.as_ref()));
            }
        }
        lifted.before.is_decided = self.about.before.is_decided();
        lifted.before.is_chosen = self.about.before.is_way_chosen();
    }
}
