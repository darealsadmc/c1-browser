//! Under which other names the lists of a program can be reached. The same as placesIn(), namesAtStart() and othersOf()
//! in src/decompile.js.

use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::instructions::block::Written;
use crate::instructions::fixed::{id_of, Fixed};
use crate::instructions::scopes::level_of;
use crate::lifted::Key;
use crate::value::Val;
use std::collections::{HashMap, HashSet};

/// All variables, objects and places that the formulas of a program name, each one once
pub fn places_in(all: &Formulas, written: &[Written]) -> Vec<F> {
    let (mut seen, mut places) = (HashSet::new(), Vec::new());
    for w in written.iter().flat_map(|b| &b.ways) {
        let asked = w.conditions.iter().map(|(f, _)| *f).chain(w.calls.iter().copied());
        for f in asked.chain(w.effects.iter().flat_map(|e| [e.f, e.to])) {
            let within = all.walk(f).into_iter().filter(|g| all.is_place(*g));
            places.extend(within.filter(|g| seen.insert(*g)));
        }
    }
    places
}
/// Number of an object -> the formulas that stood for it when a run began, such as `K` and `box.k`. `R[x]` is no name:
/// which one that is can be another each time.
pub fn names_at_start(all: &mut Formulas, places: &[F], fixed: &Fixed) -> HashMap<u32, Vec<F>> {
    let mut names: HashMap<u32, Vec<F>> = HashMap::new();
    for f in places {
        if !all.is(*f, Kind::VAR) && !fixed.is_set(all, *f) {
            continue;
        }
        for id in fixed.values(all, *f).into_iter().flatten().filter_map(id_of) {
            let known = names.entry(id).or_default();
            if !known.contains(f) {
                known.push(*f);
            }
        }
    }
    names
}

/// Whether a list can only be reached by its own name. `current = lists[x]` may find each list that was once put into
/// another one, so writing to `current` can change it, and `current.k` each one that was seen under that name.
pub struct Others<'a> {
    names: &'a HashMap<u32, Vec<F>>,
    is_open: bool,
    /// Names of entries of lists of which nobody knows which ones they are
    open: HashSet<Key>,
}
impl<'a> Others<'a> {
    pub fn of(all: &mut Formulas, places: &[F], fixed: &Fixed, names: &'a HashMap<u32, Vec<F>>) -> Self {
        let (mut is_open, mut open) = (false, HashSet::new());
        for f in places {
            let Some((holder, key)) = all.cell(*f) else { continue };
            is_open |= !fixed.is_set(all, holder);
            // Also the name of a variable that says which entry it is
            let Some(Item::Value(name @ Val::Text(id))) = all.item(key, 0) else { continue };
            if level_of(all, id).is_none() && !fixed.is_set(all, *f) {
                if let Val::Text(name) = all.settled(name) {
                    open.insert(Key::named(all, name));
                }
            }
        }
        Self { names, is_open, open }
    }
    pub fn has_one_name(&self, all: &mut Formulas, fixed: &mut Fixed, list: F) -> bool {
        let several = |v: Option<Val>| {
            let names = v.and_then(id_of).and_then(|id| self.names.get(&id));
            names.is_some_and(|names| names.len() > 1)
        };
        fixed.is_set(all, list)
            && !fixed.values(all, list).into_iter().any(several)
            && !(self.is_open && fixed.was_listed(all, list))
            && !fixed.was_named(all, list, &self.open)
    }
}
