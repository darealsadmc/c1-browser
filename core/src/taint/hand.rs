//! What the script hands to the outside, with the sources of each piece, and the steps that lie between.

use super::at::At;
use super::origins::Fields;
use super::sets::{Name, Set};
use super::sources::Graph;
use super::store::Of;
use crate::value::Val;
use crate::walk::host::Asker;
use crate::walk::place::{Holder, Set as Those, Table};
use std::collections::BTreeSet;
use std::rc::Rc;

/// Steps of V8, each once, in the order in which they were met
#[derive(Default)]
pub struct Steps {
    pub all: Vec<u64>,
    known: Those<u64>,
}
impl Steps {
    pub fn add(&mut self, step: u64) {
        if self.known.insert(step) {
            self.all.push(step);
        }
    }
}
pub struct Piece {
    pub text: Vec<u16>,
    pub from: Set,
    pub steps: Option<Rc<[u64]>>,
}
/// One value that was given to a function which nobody here knows
pub struct Handed {
    pub step: u64,
    pub to: Vec<u16>,
    pub argument: usize,
    /// Where it lies in what was given
    pub path: Rc<[Vec<u16>]>,
    pub pieces: Vec<Piece>,
    /// Bytes that are no text, with a letter for each
    pub is_bytes: bool,
    /// A function of the VM handed it out.
    pub in_vm: bool,
}
/// Who chooses the values whose steps and origins are asked for
#[derive(Clone, Copy, Default)]
pub struct Wanted(pub Option<Asker>);
impl Wanted {
    /// Whether that has to be noted, which takes memory
    pub fn keeps(&self) -> bool {
        self.0.is_some()
    }
}
/// One that was chosen, by its place in `handed`. One without any reading is only here.
pub struct Found {
    pub handed: Result<usize, Handed>,
    /// Which of the lists of origins is that of its fields
    pub origins: usize,
}

impl At<'_, '_, '_> {
    pub fn hand(&mut self, to: &[u16], of: Of, argument: usize) {
        self.visit(to, argument, &[], of, &mut Those::default());
    }
    fn put(&mut self, to: &[u16], argument: usize, path: &[Vec<u16>], of: Of, is_bytes: bool) {
        let mut pieces = self.pieces(of);
        let is_constant = pieces.iter().all(|piece| piece.from == Set::EMPTY);
        self.history_hand(to, of, is_constant);
        let mut found = None;
        if let Wanted(Some(asks)) = self.t.wanted {
            let text: Vec<u16> = pieces.iter().flat_map(|piece| piece.text.iter().copied()).collect();
            if let Some(fields) = asks(to, &text, is_bytes, is_constant) {
                if !is_constant {
                    self.add_steps(of, &mut pieces);
                }
                found = Some(self.origins_once(of, text, &fields));
            }
        }
        if is_constant && found.is_none() {
            return;
        }
        let in_vm = self.t.vm.as_ref().is_some_and(|vm| vm.is_inside);
        let step = self.s.steps;
        let one = Handed { step, to: to.to_vec(), argument, path: path.into(), pieces, is_bytes, in_vm };
        let place = self.t.handed.len();
        let handed = if is_constant { Err(one) } else { Ok(one) };
        let handed = handed.map(|one| {
            self.t.handed.push(one);
            place
        });
        if let Some(origins) = found {
            self.t.found.push(Found { handed, origins });
        }
    }
    /// The same text is only looked through once, also when it goes through several functions of the browser.
    fn origins_once(&mut self, of: Of, text: Vec<u16>, fields: &Fields) -> usize {
        if let Some((_, known)) = self.t.asked.get(&of).filter(|(own, _)| *own == text) {
            return *known;
        }
        let origins = self.origins(of, &text, fields);
        self.t.origins.push(origins);
        let place = self.t.origins.len() - 1;
        self.t.asked.insert(of, (text, place));
        place
    }
    fn visit(&mut self, to: &[u16], argument: usize, path: &[Vec<u16>], of: Of, seen: &mut Those<Holder>) {
        let v = self.v(of);
        let Some(id) = self.s.object(v).map(|object| object.id) else {
            return self.put(to, argument, path, of, false);
        };
        if self.s.is_code(v) || !seen.insert(id) {
            return;
        }
        let inside = |name: Vec<u16>| -> Vec<Vec<u16>> { path.iter().cloned().chain([name]).collect() };
        if let Some(count) = self.chosen_count(v) {
            let length = self.length_of(v).map_or(Val::Undefined, |length| Val::Number(length as f64));
            let count = self.t.store.add(super::store::What::Picked, vec![count, count], length);
            self.put(to, argument, &inside(super::at::units("length")), count, false);
        }
        if self.view(v).is_some() {
            if let Some(told) = self.text_of(v) {
                let history = self.t.history.take(); // It knows the buffer already
                self.put(to, argument, path, told.of, told.is_bytes);
                self.t.history = history;
                return;
            }
            let mut all: Vec<Of> = self.fields_of(v).into_iter().map(|(_, of)| of).collect();
            all.extend(self.rest(v, false));
            let all = self.made(all);
            return self.put(to, argument, path, all, false);
        }
        if !self.is_plain(v) {
            return self.put(to, argument, path, of, false);
        }
        let any = inside(super::at::units("*"));
        let fields: Vec<_> =
            self.t.lists.fields.get(&id).map_or(Vec::new(), |own| own.iter().map(|(key, of)| (key, *of)).collect());
        for (key, field) in fields {
            let name = self.s.keys.text_of(key).to_vec();
            self.visit(to, argument, &inside(name), field, seen);
        }
        let entries: Vec<Of> =
            self.t.lists.map_of(id).map_or(Vec::new(), |map| map.iter().map(|(_, of)| *of).collect());
        for field in entries {
            self.visit(to, argument, &any, field, seen);
        }
        let way = self.chosen_by(Some(of));
        let mut rest: Vec<Of> = self.rest(v, false).into_iter().collect();
        rest.extend(self.names_in(id));
        rest.extend(self.names_over(id));
        rest.extend(self.t.symbols.get(&id));
        if way != Set::EMPTY {
            rest.push(self.fixed(way));
        }
        if !rest.is_empty() {
            let rest = self.made(rest);
            self.put(to, argument, path, rest, false);
        }
        let held: Vec<Of> = self.t.holds.get(&id).map_or(Vec::new(), |all| all.iter().map(|(_, of)| *of).collect());
        for of in held {
            self.visit(to, argument, &any, of, seen);
        }
    }

    // ---- The steps between a reading and what was handed out
    fn add_steps(&mut self, of: Of, pieces: &mut [Piece]) {
        let mut done: Table<Vec<Name>, Rc<[u64]>> = Table::default(); // Pieces of the same sources have the same steps.
        for piece in pieces.iter_mut().filter(|piece| piece.from != Set::EMPTY) {
            let names: Vec<Name> = self.t.store.sets.of(piece.from).map(|(name, _)| name).collect();
            let steps = match done.get(&names) {
                Some(steps) => steps.clone(),
                None => {
                    let steps = self.steps_of(of, &names);
                    done.insert(names, steps.clone());
                    steps
                }
            };
            piece.steps = Some(steps);
        }
    }
    fn steps_of(&mut self, of: Of, names: &[Name]) -> Rc<[u64]> {
        let mut steps = BTreeSet::new();
        let mut seen: Those<Of> = [of].into_iter().collect();
        let mut stack = vec![of];
        while let Some(top) = stack.pop() {
            let from = self.sources(top);
            let sources: Vec<Name> = self.t.store.sets.of(from).map(|(name, _)| name).collect();
            if !sources.iter().any(|name| names.contains(name)) {
                continue;
            }
            let step = top.in_walk().and_then(|n| self.t.notes.step.get(n));
            if let Some(step) = step.filter(|_| sources.iter().all(|name| names.contains(name))) {
                steps.insert(step);
            }
            for (input, _) in self.inputs(top) {
                if seen.insert(input) {
                    stack.push(input);
                }
            }
        }
        steps.into_iter().collect()
    }
}
