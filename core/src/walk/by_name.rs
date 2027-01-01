//! Which variable is meant where V8 looks one up by its name: src/by-name.js, which says why.

use super::node::{N, NONE};
use super::place::{Holder, Key, Set, Table, BEFORE, EVAL};
use crate::value::{CutText, Texts, Val};

const MOST: usize = 100_000; // Writes that wait for a read

#[derive(Clone, Copy, PartialEq)]
pub struct Variable {
    pub context: Holder,
    pub slot: Key, // Or the name of one that has none
}
/// What one walk finds out for the next one
#[derive(Clone, Default)]
pub struct Found {
    pub at: Table<u64, Variable>, // Position of the write in the trace
    pub made: Set<Key>,           // Names of variables that a direct eval made
}
struct Open {
    v: Val,
    node: N,
    writes: Vec<u64>,
}
#[derive(Default)]
pub struct ByName {
    at: Table<Key, Variable>,
    open: Table<Key, Open>,
    slots: Table<Key, Slot>,
}
/// Texts and those that were cut, for whoever compares two values
pub struct Known<'a> {
    pub texts: &'a mut Texts,
    pub cuts: &'a [CutText],
}
impl Known<'_> {
    pub fn is_same(&mut self, mine: Val, v: Val) -> bool {
        self.texts.is_same(mine, v, self.cuts)
    }
}
fn is_unseen(place: &Variable) -> bool {
    (BEFORE..EVAL).contains(&place.context)
}

impl ByName {
    pub fn write(
        &mut self,
        found: &Found,
        name: Key,
        node: N,
        v: Val,
        position: u64,
        texts: &mut Texts,
    ) -> Option<Variable> {
        let known = found.at.get(&position).or_else(|| self.at.get(&name)).copied();
        let place = known.or_else(|| of_eval(found, name));
        let mut writes = self.open.remove(&name).map(|open| open.writes).unwrap_or_default();
        if writes.len() > MOST {
            writes.drain(..writes.len() - MOST);
        }
        writes.push(position);
        self.open.insert(name, Open { v, node, writes });
        match (known, place) {
            (Some(known), _) if !is_unseen(&known) => self.settle(name, known, v, texts),
            (_, Some(place)) => self.keep(place, v, texts),
            _ => {}
        }
        place
    }
    pub fn read(
        &mut self,
        found: &mut Found,
        name: Key,
        slot: Option<Key>,
        v: Val,
        known: &mut Known,
    ) -> Option<Variable> {
        if let Some(place) = self.at.get(&name).copied() {
            let is_there = slot.is_none_or(|slot| slot == place.slot) || is_unseen(&place);
            if is_there && self.holds(place, v, known) {
                return Some(place);
            }
        }
        let Some(slot) = slot else { return self.read_of_eval(found, name, v, known) };
        let all = self.slots.get_mut(&slot)?.all_with(v, known);
        let [context] = all[..] else { return None };
        let place = Variable { context, slot };
        self.at.insert(name, place);
        Some(place)
    }
    pub fn read_unseen(&mut self, name: Key, slot: Key, v: Val, known: &mut Known) -> Option<Variable> {
        if self.slots.get_mut(&slot).is_some_and(|held| !held.all_with(v, known).is_empty()) {
            return None;
        }
        let held = self.slots.entry(name).or_default();
        let those = held.all_with(v, known);
        if those.len() > 1 {
            return None;
        }
        let next = BEFORE + held.held.len() as u32;
        let place = Variable { context: those.first().copied().unwrap_or(next), slot: name };
        self.keep(place, v, known.texts);
        self.at.insert(name, place);
        Some(place)
    }
    pub fn read_in_with(&mut self, name: Key, v: Val, known: &mut Known) -> Option<Variable> {
        if let Some(place) = self.at.get(&name).copied() {
            return self.holds(place, v, known).then_some(place);
        }
        let mut all = Vec::new();
        for (slot, held) in &mut self.slots {
            all.extend(held.all_with(v, known).into_iter().map(|context| Variable { context, slot: *slot }));
        }
        let [only] = all[..] else { return None };
        self.at.insert(name, only);
        Some(only)
    }
    pub fn read_of_eval(&mut self, found: &mut Found, name: Key, v: Val, known: &mut Known) -> Option<Variable> {
        if let Some(place) = of_eval(found, name) {
            return self.holds(place, v, known).then_some(place);
        }
        if self.open.get(&name).is_some_and(|open| known.is_same(open.v, v)) {
            found.made.insert(name);
        }
        None
    }
    pub fn wrote(&mut self, context: Holder, slot: Key, v: Val, texts: &mut Texts) {
        self.keep(Variable { context, slot }, v, texts);
    }
    pub fn look(&mut self, found: &mut Found, context: Holder, slot: Key, v: Val, known: &mut Known) -> Option<N> {
        let place = Variable { context, slot };
        let was_known = self.slots.get(&slot).is_some_and(|held| held.held.contains_key(&context));
        let is_as_before = self.holds(place, v, known);
        self.keep(place, v, known.texts);
        if !was_known || is_as_before {
            return None;
        }
        let mut names = self.open.iter().filter(|(_, open)| known.is_same(open.v, v)).map(|(name, _)| *name);
        let name = names.next()?;
        if names.next().is_some() {
            return None;
        }
        drop(names);
        let Open { node, writes, .. } = self.open.remove(&name)?;
        for position in writes {
            found.at.insert(position, place);
        }
        found.made.remove(&name);
        self.settle(name, place, v, known.texts);
        Some(node)
    }
    fn settle(&mut self, name: Key, place: Variable, v: Val, texts: &mut Texts) {
        self.at.insert(name, place);
        self.open.remove(&name);
        self.keep(place, v, texts);
    }
    fn holds(&self, place: Variable, v: Val, known: &mut Known) -> bool {
        let held = self.slots.get(&place.slot).and_then(|held| held.held.get(&place.context));
        held.is_some_and(|held| known.is_same(*held, v))
    }
    fn keep(&mut self, place: Variable, v: Val, texts: &mut Texts) {
        self.slots.entry(place.slot).or_default().put(place.context, v, texts);
    }
    /// The nodes that it can still give
    pub fn nodes(&self) -> impl Iterator<Item = N> + '_ {
        self.open.values().map(|open| open.node).filter(|n| *n != NONE)
    }
}
fn of_eval(found: &Found, name: Key) -> Option<Variable> {
    found.made.contains(&name).then_some(Variable { context: EVAL, slot: name })
}

/// What a slot held last in each context. Each call of a function can make one, so a slot has as many as the trace is
/// long, and which of them holds a value is asked at every read by name.
#[derive(Default)]
struct Slot {
    held: Table<Holder, Val>,
    /// Mark of a value -> the contexts that hold one with it. Only for slots that are asked for
    with: Option<Table<u64, Set<Holder>>>,
}
impl Slot {
    fn put(&mut self, context: Holder, v: Val, texts: &mut Texts) {
        let before = self.held.insert(context, v);
        let Some(with) = &mut self.with else { return };
        if let Some(before) = before {
            let mark = mark_of(before, texts);
            if let Some(those) = with.get_mut(&mark) {
                those.remove(&context);
                if those.is_empty() {
                    with.remove(&mark);
                }
            }
        }
        with.entry(mark_of(v, texts)).or_default().insert(context);
    }
    fn all_with(&mut self, v: Val, known: &mut Known) -> Vec<Holder> {
        // A long text is cut in the trace, so another value can be the same one.
        if matches!(v, Val::Cut(_)) {
            let mut is_same = |held: &Val| known.is_same(*held, v);
            return self.held.iter().filter(|(_, held)| is_same(held)).map(|(context, _)| *context).collect();
        }
        let with = self.with.get_or_insert_with(|| {
            let mut with: Table<u64, Set<Holder>> = Table::default();
            for (context, held) in &self.held {
                with.entry(mark_of(*held, known.texts)).or_default().insert(*context);
            }
            with
        });
        let those = with.get(&mark_of(v, known.texts));
        let all = those.into_iter().flatten().copied();
        all.filter(|context| self.held.get(context).is_some_and(|held| known.is_same(*held, v))).collect()
    }
}
// Two values that are the same have the same one.
fn mark_of(v: Val, texts: &mut Texts) -> u64 {
    match v {
        Val::Number(x) if x.is_nan() => 1,
        Val::Number(x) => x.to_bits() ^ 1 << 62,
        Val::Text(n) => texts.units(n).iter().fold(7, |mark, u| (mark ^ *u as u64).wrapping_mul(0x100_0000_01B3)),
        Val::Object(n) => 1 << 40 | n as u64,
        Val::Cut(n) => 2 << 40 | n as u64,
        Val::Thing(n) => 3 << 40 | n as u64,
        Val::BigInt(n) => 4 << 40 | n as u64,
        Val::Bool(b) => 2 + b as u64,
        Val::Undefined => 4,
        Val::Null => 5,
        Val::Other => 6,
    }
}
