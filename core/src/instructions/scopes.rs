//! Scopes that one function of the script made more than once, such as those of registers that are closures. Those that
//! always lie at the same place get a name of their own: the way there, `R[3].get.<scope 0>`, is no code. The same as
//! `nameScopes` in src/scope-copies.js.

use super::block::{End, Written};
use super::fixed::{id_of, Fixed};
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::lifted::{Id, Key, Lifted, Place};
use crate::value::Val;
use std::collections::{HashMap, HashSet};

/// The name under which a function holds the scope it was made in is `<scope 0>`, and `<scope 1>` is the one around.
fn level_in(all: &mut Formulas, f: F) -> Option<u32> {
    let key = all.part(f, 1).filter(|key| all.is(f, Kind::CELL) && all.is(*key, Kind::NUM))?;
    if let Some(Item::Value(Val::Text(name))) = all.item(key, 0) {
        level_of(all, name)
    } else {
        None
    }
}
pub(crate) fn level_of(all: &mut Formulas, name: Id) -> Option<u32> {
    let level = all.written(name).strip_prefix("<scope ")?.strip_suffix('>')?.to_owned();
    if level.is_empty() || !level.bytes().all(|c| c.is_ascii_digit()) {
        return None;
    }
    level.parse().ok()
}
/// The first place in a formula that has a whole number: 3 for `R[3].get.<scope 0>`
fn number_in(all: &Formulas, f: F) -> Option<f64> {
    let number = |g: F| {
        let key = all.part(g, 1).filter(|_| all.is(g, Kind::CELL))?;
        if let Some(Item::Value(Val::Number(n))) = all.item(key, 0) {
            Some(n).filter(|n| n.is_finite() && n.fract() == 0.0)
        } else {
            None
        }
    };
    all.walk(f).into_iter().find_map(number)
}
fn held_in(place: Place) -> Option<u32> {
    if let Place::Entry(id, _) = place {
        Some(id)
    } else {
        None
    }
}

/// The objects in each object when a run began, and where
type Holds = HashMap<u32, Vec<(Key, u32)>>;

/// What a formula can stand for during the run. What is chosen out of a list by a number can be each of its entries, and
/// `list[n].get` the function in each of them: that `n` was 2 when the run began says nothing about later.
fn objects(all: &mut Formulas, fixed: &Fixed, holds: &Holds, f: F) -> HashSet<u32> {
    // From the formula to its first holder
    let mut way = vec![f];
    while let Some(holder) = way.last().filter(|f| all.is(**f, Kind::CELL)).and_then(|f| all.part(*f, 0)) {
        way.push(holder);
    }
    let mut objects = HashSet::new();
    while let Some(f) = way.pop() {
        let mut now: HashSet<u32> = fixed.values(all, f).into_iter().flatten().filter_map(id_of).collect();
        if let Some(key) = all.part(f, 1).filter(|_| all.is(f, Kind::CELL)) {
            let known = all.item(key, 0).filter(|_| all.is(key, Kind::NUM));
            // Only the key counts here, whatever object it is asked of
            let name = known.map(|item| {
                let Item::Value(v) = item else { return None };
                let Some(Place::Entry(_, key)) = Place::of(all, Val::Object(0), v) else { return None };
                Some(key)
            });
            let inside = objects.iter().filter_map(|id| holds.get(id)).flatten();
            now.extend(inside.filter(|(key, _)| name.is_none_or(|name| name == Some(*key))).map(|(_, id)| *id));
        }
        objects = now;
    }
    objects
}

/// What reaches the scopes that have a name now
pub struct Reached {
    /// Objects that a value of the program can be, or that are in one
    out: HashSet<u32>,
    /// Those that a function outside of the VM wrote to
    changed: HashSet<u32>,
    holds: Holds,
}
impl Reached {
    /// Whether something else than these instructions can reach the scope that a formula stands for: a function that is
    /// handed on takes its scope with it.
    pub fn is_out(&self, all: &mut Formulas, fixed: &Fixed, f: F) -> bool {
        let ids = objects(all, fixed, &self.holds, f);
        let mut scopes = ids.iter().filter(|id| fixed.lifted.copied.contains(id));
        scopes.any(|id| self.out.contains(id) || self.changed.contains(id))
    }
    /// Whether nothing at all is handed on
    pub fn is_sure(&self) -> bool {
        self.out.is_empty()
    }
}

/// What is handed on by the formulas of the program
struct Looks<'a> {
    fixed: &'a Fixed<'a>,
    holds: Holds,
    out: HashSet<u32>,
    seen: HashSet<(F, bool)>,
}
impl Looks<'_> {
    /// What is only looked into goes nowhere, and neither does the list in `list[n]`.
    fn see(&mut self, all: &mut Formulas, f: F, is_value: bool) {
        let mut left = vec![(f, is_value)];
        while let Some((f, is_value)) = left.pop() {
            if !self.seen.insert((f, is_value)) {
                continue;
            }
            let is_cell = all.is(f, Kind::CELL);
            left.extend(all.parts(f).enumerate().map(|(n, part)| (part, !is_cell || n > 0)));
            if !is_value || !(is_cell || all.is(f, Kind::VAR) || all.is(f, Kind::OBJECT)) {
                continue;
            }
            self.out.extend(objects(all, self.fixed, &self.holds, f));
        }
    }
    fn end(&mut self, all: &mut Formulas, w: &End) {
        if let End::Returns { f, .. } = w {
            self.see(all, *f, true);
        }
    }
}

fn changed_aside(lifted: &Lifted) -> HashSet<u32> {
    let aside = lifted.steps.iter().flat_map(|step| &step.stretches).flat_map(|s| &s.aside);
    aside.filter_map(|(place, _)| held_in(*place)).collect()
}

/// Gives such scopes their names in the blocks of a program. Nothing if there are none.
pub fn name_scopes(all: &mut Formulas, blocks: &mut [Written], fixed: &mut Fixed) -> Option<Reached> {
    let mut is_any = false;
    let mut named = |all: &mut Formulas, f: &mut F| {
        *f = all.change(*f, |all, g| {
            let Some(level) = level_in(all, g) else { return g };
            is_any = true;
            fixed.scope(all, g, level).unwrap_or(g)
        });
    };
    for w in blocks.iter_mut().flat_map(|b| &mut b.ways) {
        w.conditions.iter_mut().for_each(|(f, _)| named(all, f));
        w.calls.iter_mut().for_each(|f| named(all, f));
        for e in &mut w.effects {
            named(all, &mut e.f);
            named(all, &mut e.to);
        }
        if let End::Returns { f, .. } = &mut w.end {
            named(all, f);
        }
    }
    if !is_any {
        return None;
    }
    let mut holds = Holds::new();
    for (place, v) in fixed.starts.iter().flat_map(|start| &start.initial.places) {
        if let (Place::Entry(holder, key), Some(id)) = (*place, id_of(*v)) {
            holds.entry(holder).or_default().push((key, id));
        }
    }
    let changed = changed_aside(fixed.lifted);
    let mut looks = Looks { fixed, holds, out: HashSet::new(), seen: HashSet::new() };
    for w in blocks.iter().flat_map(|b| &b.ways) {
        w.conditions.iter().for_each(|(f, _)| looks.see(all, *f, false));
        for f in &w.calls {
            let parts: Vec<F> = all.parts(*f).collect();
            parts.into_iter().for_each(|part| looks.see(all, part, true));
        }
        for e in &w.effects {
            looks.see(all, e.f, true);
            looks.see(all, e.to, false);
        }
        looks.end(all, &w.end);
    }
    let Looks { holds, mut out, .. } = looks;
    let mut left: Vec<u32> = out.iter().copied().collect();
    while let Some(id) = left.pop() {
        left.extend(holds.get(&id).into_iter().flatten().map(|(_, id)| *id).filter(|id| out.insert(*id)));
    }
    Some(Reached { out, changed, holds })
}

impl Fixed<'_> {
    /// The name of a scope that a formula always stands for
    fn scope(&mut self, all: &mut Formulas, f: F, level: u32) -> Option<F> {
        if !self.is_set(all, f) {
            return None;
        }
        let values = self.values(all, f);
        let ids: Vec<u32> = values.iter().map(|v| v.and_then(id_of)).collect::<Option<_>>()?;
        let name = self.name_of(all, ids[0]);
        // One name is one scope in each run, however it was found.
        let is_other = |(start, id): (&super::beginning::Beginning, &u32)| {
            start.things.get(name).and_then(id_of).is_some_and(|known| known != *id)
        };
        if self.starts.iter().zip(&ids).any(is_other) {
            return None;
        }
        let number = number_in(all, f);
        self.registers.entry(name).or_insert((number, level));
        Some(self.call_it(all, name, &values))
    }
    /// Name of a scope -> the register it belongs to, and which of the scopes there it is: where it was found first
    pub fn registers(&self) -> &HashMap<Id, (Option<f64>, u32)> {
        &self.registers
    }
}
