//! Effects that all happen at once, and blocks that always follow each other, in an order.

use super::places::Places;
use super::{Block, Id};
use crate::formula::{Formulas, Item, F};
use std::collections::{HashMap, HashSet};

/// One of several things that happen at once. `of`: which one of those given it is, if nothing in it was changed
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Effect {
    pub to: F,
    pub f: F,
    pub of: Option<usize>,
}

impl Places<'_> {
    /// What would read a place that was just changed goes through a helper variable. A call that looks into a whole
    /// list does not say how it was then. It stays where the trace has it, before or behind what is written there. So
    /// do two writes that can go to one place.
    pub fn in_order(&mut self, effects: &[(F, F)], helper: &mut dyn FnMut(&mut Formulas) -> F) -> Vec<Effect> {
        let given = effects.iter().enumerate();
        let mut left: Vec<Effect> = given.map(|(n, (to, f))| Effect { to: *to, f: *f, of: Some(n) }).collect();
        let mut out = Vec::new();
        while !left.is_empty() {
            if let Some(at) = (0..left.len()).find(|at| self.is_free(&left, *at)) {
                out.push(left.remove(at));
                continue;
            }
            let first = left[0];
            let saved = helper(self.all);
            let mut swapped = left.clone();
            for o in &mut swapped[1..] {
                let to = self.all.swap(o.to, first.to, saved, true);
                *o = Effect { to, f: self.all.swap(o.f, first.to, saved, false), of: None };
            }
            if !swapped[1..].iter().any(|o| self.reads(o.to, o.f, first.to)) {
                out.push(Effect { to: saved, f: first.to, of: None });
                left = swapped;
                continue;
            }
            for o in &mut left[1..] {
                if !self.reads(o.to, o.f, first.to) {
                    continue;
                }
                if let Some((list, key)) = self.all.cell(o.to) {
                    let inside = [list, key].map(|f| Item::Formula(self.early(f, first.to, helper, &mut out)));
                    o.to = self.all.make_as(self.all.kind(o.to), &inside);
                }
                o.f = self.early(o.f, first.to, helper, &mut out);
                o.of = None;
            }
        }
        out
    }
    fn is_free(&mut self, left: &[Effect], at: usize) -> bool {
        let e = left[at];
        !left.iter().enumerate().any(|(n, o)| n != at && self.reads(o.to, o.f, e.to))
            && !left[..at].iter().any(|o| self.has_call_into(o, e.to) || self.has_call_into(&e, o.to))
            && !(crate::repairs::are_on() && left[..at].iter().any(|o| self.may_be(o.to, e.to)))
    }
    fn has_call_into(&mut self, e: &Effect, to: F) -> bool {
        self.looks_into(e.f, to) || self.looks_into(e.to, to)
    }
    /// One that only may read the place has no part to replace, so what it reads is calculated before. A call in it
    /// that looks into the list as it is behind the write, `[l[0], Math.max(...m)]`, has to wait, and only the entry
    /// does not.
    fn early(&mut self, f: F, to: F, helper: &mut dyn FnMut(&mut Formulas) -> F, out: &mut Vec<Effect>) -> F {
        if !self.mentions(f, to) {
            return f;
        }
        if !self.may_be(f, to) && self.looks_into(f, to) {
            let items = self.all.items(f).to_vec().into_iter().map(|item| match item {
                Item::Formula(part) => Item::Formula(self.early(part, to, helper, out)),
                item => item,
            });
            let items: Vec<Item> = items.collect();
            return self.all.make_as(self.all.kind(f), &items);
        }
        let name = helper(self.all);
        out.push(Effect { to: name, f, of: None });
        name
    }
}

/// How often something goes to each block
pub(super) fn ways_into(blocks: &[Block], entry: Id) -> HashMap<Id, usize> {
    let mut into = HashMap::from([(entry, 1)]);
    for go in blocks.iter().flat_map(|b| b.end.lasts()).filter_map(|last| last.go) {
        *into.entry(go).or_default() += 1;
    }
    into
}
/// Joins blocks that always follow each other.
pub fn join(blocks: Vec<Block>, entry: Id) -> Vec<Block> {
    let into = ways_into(&blocks, entry);
    let order: Vec<Id> = blocks.iter().map(|b| b.id).collect();
    let mut all: HashMap<Id, Block> = blocks.into_iter().map(|b| (b.id, b)).collect();
    let mut seen = HashSet::new();
    for id in &order {
        let Some(mut b) = all.remove(id) else { continue };
        while let Some(next) = b.end.go().filter(|go| *go != b.id && into[go] == 1).and_then(|go| all.remove(&go)) {
            b.body.extend(next.body);
            b.end = next.end;
        }
        all.insert(*id, b);
    }
    order.into_iter().filter(|id| seen.insert(*id)).filter_map(|id| all.remove(&id)).collect()
}
/// The blocks that something leads to, from the first one on
pub fn reachable(blocks: Vec<Block>, from: Id) -> Vec<Block> {
    let mut all: HashMap<Id, Block> = blocks.into_iter().map(|b| (b.id, b)).collect();
    let (mut todo, mut out) = (vec![from], Vec::new());
    while let Some(id) = todo.pop() {
        let Some(b) = all.remove(&id) else { continue };
        todo.extend(b.end.lasts().into_iter().filter_map(|last| last.go));
        out.push(b);
    }
    out
}
