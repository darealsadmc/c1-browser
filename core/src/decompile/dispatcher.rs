//! Whether a program is an interpreter itself. The same as isDispatcher() in src/decompile.js.

use crate::flow::{Block, End};
use crate::formula::kind::Kind;
use crate::formula::{Formulas, F};
use std::collections::{HashMap, HashSet};

/// Numbers that a place is compared with
const FEW: usize = 4;
/// Ways in which the place of the next value moves on
const WAYS: usize = 3;

fn see(all: &Formulas, end: &End, compared: &mut HashMap<F, HashSet<F>>) {
    for f in end.tests().into_iter().flat_map(|test| all.walk(test)) {
        let is_question = matches!(all.kind(f), Kind::SAME | Kind::NOT_SAME | Kind::EQUAL | Kind::NOT_EQUAL);
        if let (true, Some(a), Some(b)) = (is_question, all.part(f, 0), all.part(f, 1)) {
            if all.is(b, Kind::NUM) {
                compared.entry(a).or_default().insert(b);
            }
        }
    }
}
/// It reads a value from a list at a place, compares it with several numbers, and the place moves on in several ways.
pub fn is_dispatcher<'a>(all: &Formulas, blocks: impl Iterator<Item = &'a Block> + Clone) -> bool {
    let mut compared = HashMap::new();
    blocks.clone().for_each(|b| see(all, &b.end, &mut compared));
    let statements = || blocks.clone().flat_map(|b| &b.body);
    compared.into_iter().filter(|(_, numbers)| numbers.len() >= FEW).any(|(place, _)| {
        let read = statements().filter(|s| s.to == place).map(|s| s.f).chain([place]);
        let entries = read.flat_map(|f| all.walk(f)).filter_map(|g| all.cell(g));
        entries.flat_map(|(_, key)| all.walk(key)).any(|k| {
            matches!(all.kind(k), Kind::VAR | Kind::CELL) && statements().filter(|s| s.to == k).count() >= WAYS
        })
    })
}
