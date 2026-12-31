//! Which lists of the interpreter are used for nothing but their entries

use crate::formula::kind::Kind;
use crate::formula::{Formulas, F};
use crate::instructions::block::{End, Written};
use std::collections::{HashMap, HashSet};

#[derive(Default)]
struct Seen {
    /// A list -> whether each use of it names an entry by its number
    own: HashMap<F, bool>,
    done: HashSet<(F, bool)>,
}
impl Seen {
    /// `as_list`: something in it is meant and not the list itself.
    fn see(&mut self, all: &Formulas, f: F, as_list: bool) {
        let mut left = vec![(f, as_list)];
        while let Some((f, as_list)) = left.pop() {
            if !self.done.insert((f, as_list)) {
                continue;
            }
            let is_root = |f: F| matches!(all.kind(f), Kind::VAR | Kind::OBJECT);
            if is_root(f) && !as_list {
                self.own.insert(f, false); // The list itself goes somewhere
            }
            let cell = all.cell(f);
            if let Some((list, key)) = cell.filter(|(list, _)| is_root(*list)) {
                *self.own.entry(list).or_insert(true) &= all.as_number(key).is_some();
            }
            left.extend(all.parts(f).enumerate().map(|(n, part)| (part, all.is(f, Kind::CELL) && n == 0)));
        }
    }
}

/// The lists that are used only with numbers as keys, and that go nowhere themselves
pub fn own_lists(all: &Formulas, written: &[Written]) -> HashSet<F> {
    let mut seen = Seen::default();
    for w in written.iter().flat_map(|b| &b.ways) {
        let returned = if let End::Returns { f, .. } = w.end { Some(f) } else { None };
        for f in w.conditions.iter().map(|(f, _)| *f).chain(w.calls.iter().copied()).chain(returned) {
            seen.see(all, f, false);
        }
        for e in &w.effects {
            seen.see(all, e.f, false);
            seen.see(all, e.to, all.is(e.to, Kind::VAR));
        }
    }
    seen.own.into_iter().filter(|(_, is_own)| *is_own).map(|(list, _)| list).collect()
}
