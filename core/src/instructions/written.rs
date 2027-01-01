//! Operands that the program writes itself while it runs: `C[a] = r[2] + 3`, where C[a] is an operand of the instruction
//! behind it. Such a number is another one in each round, so it is no part of the instruction. It stays what it is in
//! the script, a read of the list. The same as src/written-operands.js.
//!
//! Only where it is used as a value and nothing else. One that picks a register, a way or an address makes another
//! instruction of it, and each of those is a version of its own.

use super::beginning::Here;
use super::Block;
use crate::formula::evaluate::Moment;
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::lifted::{is_it, Id, Key, Lifted, Place};
use crate::loops::{Ends, To, Way};
use crate::value::Val;
use std::collections::{HashMap, HashSet};

#[derive(Default)]
pub struct WrittenOperands {
    /// Addresses that the program writes, and that held several numbers when they were read
    changing: HashSet<u32>,
    /// The formula of the list with the program
    holder: Option<F>,
    /// Kind of an instruction -> the operands that are more than a value there, by their distance
    others: HashMap<Id, HashSet<i64>>,
}
impl WrittenOperands {
    /// `runs`: those that are asked for
    pub fn of(all: &mut Formulas, lifted: &Lifted, runs: &HashSet<usize>) -> Self {
        let (mut written, mut read): (HashSet<u32>, HashMap<u32, Vec<Val>>) = Default::default();
        for step in lifted.steps.iter().filter(|step| runs.contains(&step.run)) {
            let Some(program) = lifted.runs[step.run].program else { continue };
            let address_of = |place: &Place| match place {
                Place::Entry(id, Key::Index(n)) if *id == program => Some(*n),
                _ => None,
            };
            // What an instruction reads where it writes is no operand: `C[i] ^= key` decrypts the program, once.
            let places = step.stretches.iter().flat_map(|s| &s.written);
            let writes: HashSet<u32> = places.filter_map(|(place, _)| address_of(place)).collect();
            written.extend(&writes);
            for (place, v) in step.stretches.iter().flat_map(|s| &s.reads) {
                let Some(address) = address_of(place).filter(|address| !writes.contains(address)) else { continue };
                let (v, values) = (all.settled(*v), read.entry(address).or_default());
                if !values.iter().any(|other| is_it(*other, v)) {
                    values.push(v);
                }
            }
        }
        written.retain(|address| read.get(address).is_some_and(|values| values.len() > 1));
        Self { changing: written, ..Self::default() }
    }
    /// Looks for the list among those that an instruction writes into. `here` is the memory right before it.
    pub fn look(&mut self, all: &mut Formulas, blocks: &[Block], here: &mut Here) {
        if self.changing.is_empty() || self.holder.is_some() {
            return;
        }
        let ways = blocks.iter().flat_map(|block| &block.ways);
        for e in ways.flat_map(|w| &w.way.effects) {
            let To::Entry(object, _) = e.to else { continue };
            let v = all.evaluate(object, here);
            if v.is_some_and(|v| v.is_ref() && is_it(v, here.program())) {
                self.holder = Some(object);
            }
        }
    }
    /// Whether the operand `f` of the instruction at `pc` is one of them
    pub fn has(&mut self, all: &Formulas, blocks: &[Block], f: F, kind: Id, pc: f64) -> bool {
        if self.changing.is_empty() {
            return false;
        }
        let read = operands_in(all, f);
        if !read.iter().any(|n| self.is_changing(pc, *n)) || !is_plain(all, f) {
            return false;
        }
        let others = self.others.entry(kind).or_insert_with(|| others_of(all, blocks));
        !read.iter().any(|n| others.contains(n))
    }
    fn is_changing(&self, pc: f64, n: i64) -> bool {
        u32::try_from(pc as i64 + n).is_ok_and(|address| self.changing.contains(&address))
    }
    /// The operand as a formula that reads the list, or nothing if nobody knows where that is
    pub fn as_read(&self, all: &mut Formulas, f: F, pc: f64, byte: &dyn Fn(f64) -> Option<Val>) -> Option<F> {
        let holder = self.holder?;
        let mut is_known = true;
        let made = all.change(f, |all, g| {
            let Some(n) = offset_of(all, g) else { return g };
            let address = pc + n as f64;
            if self.is_changing(pc, n) {
                let key = all.number(address);
                return all.make_as(Kind::CELL, &[Item::Formula(holder), Item::Formula(key)]);
            }
            let v = byte(address);
            is_known &= v.is_some();
            all.constant(v.unwrap_or(Val::Undefined))
        });
        is_known.then_some(made)
    }
}

/// How far behind the beginning of its instruction an operand lies
fn offset_of(all: &Formulas, f: F) -> Option<i64> {
    match all.item(f, 0) {
        Some(Item::Value(Val::Number(n))) if all.is(f, Kind::OP) => Some(n as i64),
        _ => None,
    }
}
fn is_plain(all: &Formulas, f: F) -> bool {
    let is_place = |kind| matches!(kind, Kind::VAR | Kind::CELL | Kind::AT | Kind::NEXT | Kind::TO | Kind::HERE);
    !all.within(f).into_iter().any(|g| is_place(all.kind(g)))
}
fn operands_in(all: &Formulas, f: F) -> Vec<i64> {
    all.within(f).into_iter().filter_map(|g| offset_of(all, g)).collect()
}
/// The operands of an instruction that choose something: a way, a place or an address
fn others_of(all: &Formulas, blocks: &[Block]) -> HashSet<i64> {
    let mut found = HashSet::new();
    for Way { conditions, effects, calls, next, ends, .. } in blocks.iter().flat_map(|b| &b.ways).map(|w| &w.way) {
        let targets =
            effects.iter().filter_map(|e| if let To::Entry(object, key) = e.to { Some([object, key]) } else { None });
        for f in conditions.iter().map(|asked| asked.f).chain(*next).chain(targets.flatten()) {
            found.extend(operands_in(all, f));
        }
        let returns = if let Ends::Returns(f) = ends { Some(*f) } else { None };
        for f in calls.iter().map(|call| call.f).chain(effects.iter().map(|e| e.f)).chain(returns) {
            for place in all.within(f).into_iter().filter(|g| all.is(*g, Kind::CELL)) {
                found.extend(operands_in(all, place));
            }
        }
    }
    found
}
