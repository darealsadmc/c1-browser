//! What the VM held at every step, written down while it is lifted: `keep`, `changedBy` and `saw` of src/lift.js. The
//! second walk does this, for steps without formulas as well.

use super::super::list_changes::{Known, ListChanges};
use super::super::names::PlaceName;
use super::super::node::N;
use super::super::place::{Holder, Place, Set, GLOBAL};
use super::super::state::State;
use super::super::vm_states::{By, Owner, Recorder, Spot};
use super::order::InOrder;
use super::{At, Lift};
use crate::lifted::{self, Id, StatePlace, VmStates};
use crate::value::Val;
use std::collections::{HashMap, HashSet};

impl From<Spot> for At {
    fn from(Spot { owner, key }: Spot) -> Self {
        let holder = if let Owner::Object(holder) = owner { holder } else { 0 };
        At::Cell(Place::new(holder, key))
    }
}
/// Something that happened to an object which a function of the language changed. It is told when the stretch is over.
#[derive(Clone, Copy)]
pub enum Told {
    Read(Place, Val),
    Write(Place, Val),
    Change(Place, Known, By),
    Lose(Holder, By),
    Shorten(Holder, [f64; 2]),
}
/// Of one stretch: object -> what happened to it, once such a function changed it
pub type Changed = InOrder<Holder, Vec<Told>>;

#[derive(Default)]
pub struct Holding {
    all: Recorder<At>,
    changes: ListChanges,
    texts: HashSet<Id>,          // Opcodes that are texts and no numbers
    unseen: Vec<Told>,           // What was changed while no instruction ran, for the next one
    changed_inside: Set<Holder>, // Objects that such a function changed while an instruction ran
}

fn spot_of(cell: Place) -> Spot {
    Spot { owner: Owner::Object(cell.holder()), key: cell.key() }
}
impl Holding {
    fn tell(&mut self, s: &mut State, run: u32, step: usize, one: Told, length: By) {
        let all = &mut self.all;
        match one {
            Told::Read(cell, v) => all.read(&mut s.texts, spot_of(cell), At::Cell(cell), run, v),
            Told::Write(cell, v) => all.write(spot_of(cell), At::Cell(cell), run, Some(v), step),
            Told::Change(cell, v, by) => all.change(spot_of(cell), v, step, by),
            Told::Lose(id, by) => all.lose(Owner::Object(id), step, by),
            Told::Shorten(id, range) => all.shorten(id, range, run, step, length, |n| s.key(Val::Number(n))),
        }
    }
}

impl Lift<'_> {
    pub(super) fn begins_step(&mut self, pc: f64, kind: u32, run: usize, at: u64) {
        let is_text = matches!(self.step().out.opcode, Val::Text(_));
        if let Some(holding) = &mut self.holding {
            if is_text {
                holding.texts.insert(kind);
            }
            holding.all.begin(pc, kind, run as u32, at as f64);
        }
    }
    fn by_word(&mut self, name: &str, code: Option<u32>) -> By {
        By { name: self.all.word(name), code }
    }
    // A variable that functions share is the same place in every run that uses it.
    fn spot_of_name(&self, name: PlaceName) -> Spot {
        let run = self.run.unwrap_or_default() as u32;
        match (name, self.run().scopes.get(name)) {
            (PlaceName::Register(function, key), _) => Spot { owner: Owner::Registers { run, function }, key },
            (PlaceName::Variable(_, key) | PlaceName::Entry(_, key), Some(scope)) => {
                Spot { owner: Owner::Object(*scope), key }
            }
            (PlaceName::Variable(_, key) | PlaceName::Entry(_, key), None) => {
                Spot { owner: Owner::Named { run, name }, key }
            }
        }
    }
    /// The stretch is over: what it read and wrote, in the order that a view needs.
    pub(super) fn keep_states(&mut self, s: &mut State) {
        let Some(mut holding) = self.holding.take() else { return };
        let (n, run) = (self.step().n, self.run.unwrap_or_default() as u32);
        let length = self.by_word("length", None);
        for one in std::mem::take(&mut holding.unseen) {
            holding.tell(s, run, n.saturating_sub(1), one, length);
        }
        let changed = std::mem::take(&mut self.stretch_mut().changed);
        // What happened to an object that such a function changed is told in its order.
        let is_told = |cell: Place| changed.has(cell.holder());
        for (at, v) in self.stretch().reads.iter() {
            match at {
                At::Cell(cell) if cell.is_some() && !is_told(cell) => {
                    let spot = match s.id_text(cell.holder()) {
                        // A made function read a variable of its handler. It gets a place beside the one that the
                        // handlers use, as in src/lift.js, where only what is compared with it has that (#632).
                        Err(scope) if cell.holder() != GLOBAL && !crate::repairs::are_on() => {
                            let name = PlaceName::Variable(s.words.of(&scope), cell.key());
                            Spot { owner: Owner::Named { run, name }, key: cell.key() }
                        }
                        _ => spot_of(cell),
                    };
                    holding.all.read(&mut s.texts, spot, At::Cell(cell), run, *v);
                }
                At::Variable(name) => {
                    holding.all.read(&mut s.texts, self.spot_of_name(name), at, run, *v);
                }
                _ => {}
            }
        }
        let texts = self.by_word("toString", None);
        for (at, w) in self.stretch().writes.iter() {
            match at {
                At::Unnamed(id, _) => {
                    if !w.target.is_some_and(|[_, key]| matches!(s.v(key), Val::Thing(_))) {
                        holding.all.lose(Owner::Object(id), n, texts);
                    }
                }
                At::Cell(cell) if !is_told(cell) => holding.all.write(spot_of(cell), At::Cell(cell), run, Some(w.v), n),
                At::Cell(_) => {}
                At::Variable(name) => holding.all.write(self.spot_of_name(name), at, run, Some(w.v), n),
                At::With(name) => {
                    let spot = Spot { owner: Owner::With { run, name }, key: 0 };
                    holding.all.write(spot, at, run, Some(w.v), n);
                }
            }
        }
        for (cell, v, _) in self.stretch().aside.iter().filter(|(cell, ..)| !is_told(*cell)) {
            holding.all.write(spot_of(*cell), At::Cell(*cell), run, Some(*v), n);
        }
        for one in changed.iter().flat_map(|(_, all)| all) {
            holding.tell(s, run, n, *one, length);
        }
        for (id, range) in self.stretch().shorter.iter() {
            let now = s.lengths.get(&id).copied().unwrap_or(range[0]);
            // Below the end of now a place is only empty if the instruction did not fill it again.
            holding.all.shorten(id, *range, run, n, length, |at| {
                s.key(Val::Number(at)).filter(|key| at >= now || !self.is_put(Place::new(id, *key)))
            });
        }
        self.holding = Some(holding);
    }
    // Whether the stretch wrote there, or a function that is no part of the VM
    fn is_put(&self, cell: Place) -> bool {
        let stretch = self.stretch();
        stretch.writes.has(At::Cell(cell)) || stretch.aside.iter().any(|(other, ..)| *other == cell)
    }
    /// A function of the language was called: what it did to a list shows in no bytecode.
    pub(super) fn changed_by(&mut self, s: &mut State, node: N) {
        let Some(mut holding) = self.holding.take() else { return };
        let change = holding.changes.of(s, node);
        if let Some(change) = change {
            let code = s.top().map(|f| s.function(f).number);
            let by = self.by_word(&change.name, code);
            let mut cells = |all: &[(Val, Known)]| -> Vec<(Place, Known)> {
                all.iter().filter_map(|(key, v)| Some((Place::new(change.id, s.key(*key)?), *v))).collect()
            };
            let (before, after) = (cells(&change.before), change.after.as_deref().map(cells));
            let id = change.id;
            if self.stretch.is_some() {
                holding.changed_inside.insert(id);
                if self.stretch().changed.get(id).is_none_or(Vec::is_empty) {
                    let first = self.until_now(id, before);
                    self.stretch_mut().changed.set(id, first);
                }
                if let Some(all) = self.stretch_mut().changed.get_mut(id) {
                    match after {
                        Some(after) => all.extend(after.into_iter().map(|(cell, v)| Told::Change(cell, v, by))),
                        None => all.push(Told::Lose(id, by)),
                    }
                }
            } else if !self.runs.is_empty() {
                // What the first instruction finds was there from the beginning.
                let told = |(cell, v): (Place, Known)| v.map_or(Told::Change(cell, None, by), |v| Told::Read(cell, v));
                match after {
                    Some(after) => holding.unseen.extend(after.into_iter().map(told)),
                    None => holding.unseen.push(Told::Lose(id, by)),
                }
            }
        }
        self.holding = Some(holding);
    }
    /// The trace shows that reverse() was called and not what it left in the list. Before an instruction ran that is what
    /// the program began with. `contents`: what is known of `whole` without it
    pub(super) fn adds_changed(&self, s: &mut State, whole: Val, is_flat: bool, contents: &mut Vec<(Place, Val)>) {
        let Some(holding) = self.holding.as_ref().filter(|_| crate::repairs::are_on()) else { return };
        let mut known: Set<Place> = contents.iter().map(|(cell, _)| *cell).collect();
        let (mut left, mut seen) = (vec![whole], Set::default());
        left.extend(contents.iter().map(|(_, v)| *v).filter(|_| !is_flat));
        while let Some(v) = left.pop() {
            let is_new = s.id_of(v).is_some_and(|id| seen.insert(id) && !holding.changed_inside.contains(&id));
            for (cell, v) in if is_new { holding.changes.left_in(s, v) } else { Vec::new() } {
                let inside = if is_flat { Vec::new() } else { s.contents_of(v, false) };
                for (cell, v) in std::iter::once((cell, v)).chain(inside).filter(|(cell, _)| known.insert(*cell)) {
                    contents.push((cell, v));
                    left.extend(Some(v).filter(|_| !is_flat));
                }
            }
        }
    }
    // What the stretch did to an object until such a function changed it for the first time
    fn until_now(&mut self, id: Holder, before: Vec<(Place, Known)>) -> Vec<Told> {
        let shorter = self.stretch_mut().shorter.remove(id).map(|range| Told::Shorten(id, range));
        let found = before.into_iter().filter(|(cell, _)| !self.is_put(*cell));
        let mut all: Vec<Told> = shorter.into_iter().collect();
        all.extend(found.filter_map(|(cell, v)| Some(Told::Read(cell, v?))));
        let stretch = self.stretch();
        let own = stretch.writes.iter().filter_map(|(at, w)| match at {
            At::Cell(cell) if w.target.is_some() => Some((cell, w.v)),
            _ => None,
        });
        let aside = stretch.aside.iter().map(|(cell, v, _)| (*cell, *v));
        all.extend(own.chain(aside).filter(|(cell, _)| cell.holder() == id).map(|(cell, v)| Told::Write(cell, v)));
        all
    }
    /// A read or a write that the trace shows, for the objects that such a function changed
    pub(super) fn saw(&mut self, s: &mut State, [object, key, v]: [Val; 3], is_write: bool) {
        let Some(holding) = &mut self.holding else { return };
        holding.changes.saw(s, object, key, v);
        let Some(all) = s.id_of(object).and_then(|id| self.stretch.as_mut()?.changed.get_mut(id)) else { return };
        let cell = s.id_of(object).and_then(|id| Some(Place::new(id, s.key(key)?)));
        all.extend(cell.map(|cell| if is_write { Told::Write(cell, v) } else { Told::Read(cell, v) }));
    }
    /// A list got shorter: how long it is now, and how long it was.
    pub(super) fn shortens(&mut self, s: &mut State, id: Holder, now: f64, was: f64) {
        if let Some(holding) = &mut self.holding {
            holding.changes.shortened(s, id, now, was);
        }
        let Some(stretch) = &mut self.stretch else { return };
        let shortest = stretch.shortest.entry(id).or_insert(now);
        *shortest = shortest.min(now);
        if let Some(told) = stretch.changed.get_mut(id) {
            return told.push(Told::Shorten(id, [now, was]));
        }
        let [from, to] = stretch.shorter.get(id).copied().unwrap_or([now, was]);
        stretch.shorter.set(id, [from.min(now), to.max(was)]);
    }
    /// All of it, with the values and the names of the lift
    /// `scopes`: how the program calls them
    pub(super) fn held(&mut self, s: &mut State, scopes: &HashMap<Holder, u32>) -> Option<VmStates> {
        let holding = self.holding.take()?;
        let texts = holding.texts;
        let mut states = holding.all.done();
        states.change_values(|v| self.value(s, v));
        let states = states.named(|place| {
            // A made function can have read a variable of the program first, and that says only which scope it is in.
            let name = match place.name {
                At::Cell(cell) => scopes.get(&cell.holder()).map(|scope| PlaceName::Variable(*scope, cell.key())),
                _ => None,
            };
            let name = self.place_of(s, name.map_or(place.name, At::Variable));
            StatePlace { key: self.key_of(s, place.spot, name), name }
        });
        let ids = states.places().iter().enumerate().map(|(id, place)| (place.name.key, id as u32)).collect();
        Some(VmStates { states, ids, with_formulas: self.step_at.clone(), texts, kinds: HashMap::new() })
    }
    // What everybody calls it: `17.3`, `c4.2` or `0:f3.r4`, whatever the program does.
    fn key_of(&mut self, s: &State, spot: Spot, name: lifted::Place) -> Id {
        let (whose, name) = match (spot.owner, name) {
            (Owner::Object(holder), _) => {
                let whose = s.id_text(holder).map_or_else(|name| name, |id| id.to_string());
                (format!("{whose}."), s.keys.text_of(spot.key))
            }
            (
                Owner::Registers { run, .. } | Owner::Named { run, .. } | Owner::With { run, .. },
                lifted::Place::Variable(name)
                | lifted::Place::Named(name)
                | lifted::Place::Entry(_, lifted::Key::Name(name)),
            ) => (format!("{run}:"), self.all.texts.units(name).to_vec()),
            (_, lifted::Place::Entry(_, lifted::Key::Index(n))) => {
                (String::new(), n.to_string().encode_utf16().collect())
            }
        };
        let units: Vec<u16> = whose.encode_utf16().chain(name).collect();
        self.all.text_of(&units)
    }
}
