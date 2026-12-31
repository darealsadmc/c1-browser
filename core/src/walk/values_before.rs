//! What variables hold when a run of an interpreter begins, by the names that the lifted program has for them:
//! src/values-before.js. Two runs can be prepared at the same time: a function that calls itself before its loop has
//! set its own variables by then, and those have the same names as the ones of the call. Each run has to find its own.

use super::node::N;
use super::place::{Key, Place};
use super::words::Word;
use std::collections::HashMap;
use std::hash::Hash;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Name {
    /// A variable of a scope or a field, by the name that the lift gave its object
    Of(Word, Key),
    /// A field of an object that has no name
    Cell(Place),
    /// A register or a parameter of a function
    Register(u32, u32),
}

/// A table that keeps the order in which its keys were put there first, as a Map does
struct Ordered<K> {
    at: HashMap<K, usize>,
    all: Vec<Option<(K, N)>>,
}
impl<K> Default for Ordered<K> {
    fn default() -> Self {
        Ordered { at: HashMap::new(), all: Vec::new() }
    }
}
impl<K: Copy + Eq + Hash> Ordered<K> {
    fn set(&mut self, key: K, node: N) {
        let at = *self.at.entry(key).or_insert(self.all.len());
        if at == self.all.len() {
            self.all.push(None);
        }
        self.all[at] = Some((key, node));
    }
    fn delete(&mut self, key: K) {
        if let Some(at) = self.at.remove(&key) {
            self.all[at] = None;
        }
        // Variables that come and go would fill it with gaps.
        if self.all.len() > 32 && self.at.len() < self.all.len() / 2 {
            self.all.retain(Option::is_some);
            self.at = self.all.iter().flatten().enumerate().map(|(at, (key, _))| (*key, at)).collect();
        }
    }
    fn iter(&self) -> impl Iterator<Item = (K, N)> + '_ {
        self.all.iter().flatten().copied()
    }
}

/// The registers of a function, and the call that holds them now
#[derive(Default)]
struct Held {
    by: Option<u64>,
    values: Ordered<Name>,
}
struct Later {
    cell: Place,
    name: Name,
    node: N,
}
#[derive(Default)]
pub struct ValuesBefore {
    values: Ordered<Name>,
    /// By the number of the function, in the order in which they were called first
    registers: Vec<(u32, Held)>,
    /// By the number of a call: the registers of the one around it, of the same function
    covered: HashMap<u64, Held>,
    /// For objects that only a later run uses
    later: Vec<Later>,
}
impl ValuesBefore {
    fn held(&mut self, function: u32) -> &mut Held {
        let at = self.registers.iter().position(|(other, _)| *other == function).unwrap_or(self.registers.len());
        if at == self.registers.len() {
            self.registers.push((function, Held::default()));
        }
        &mut self.registers[at].1
    }
    /// A function outside of any run is called, and `call` is the number of its frame.
    pub fn enter(&mut self, call: u64, function: u32) {
        let held = self.held(function);
        if held.by.is_some() {
            let around = std::mem::take(held);
            held.by = Some(call);
            self.covered.insert(call, around);
        } else {
            held.by = Some(call);
        }
    }
    pub fn leave(&mut self, call: u64, function: u32) {
        let around = self.covered.remove(&call);
        let Some((_, held)) = self.registers.iter_mut().find(|(other, _)| *other == function) else { return };
        match around {
            Some(around) => *held = around,
            None if held.by == Some(call) => held.by = None,
            None => {}
        }
    }
    pub fn put(&mut self, call: u64, function: u32, name: Name, node: N) {
        let is_new = !self.registers.iter().any(|(other, _)| *other == function);
        let held = self.held(function);
        if is_new {
            held.by = Some(call);
        }
        held.values.set(name, node);
    }
    pub fn set(&mut self, name: Name, node: N) {
        self.values.set(name, node);
    }
    pub fn delete(&mut self, name: Name) {
        self.values.delete(name);
    }
    /// A variable of a scope. `runs`: those that use it, `next`: the next run
    pub fn write(&mut self, cell: Place, name: Name, node: N, runs: &[i64], next: i64) {
        self.later.retain(|one| one.cell != cell);
        if !runs.contains(&next) && runs.iter().any(|run| *run > next) {
            self.later.push(Later { cell, name, node });
        } else {
            self.values.set(name, node);
        }
    }
    /// A run begins, and what was kept for it gets its name. `uses`: whether it uses the object of that cell
    pub fn begin(&mut self, uses: impl Fn(Place) -> bool) {
        for one in self.later.iter().filter(|one| uses(one.cell)) {
            self.values.set(one.name, one.node);
        }
    }
    pub fn iter(&self) -> impl Iterator<Item = (Name, N)> + '_ {
        self.values.iter().chain(self.registers.iter().flat_map(|(_, held)| held.values.iter()))
    }
    /// Every node in here, also those that nobody can ask for at the moment
    pub fn nodes(&self) -> impl Iterator<Item = N> + '_ {
        let covered = self.covered.values().flat_map(|held| held.values.iter());
        self.iter().chain(covered).map(|(_, node)| node).chain(self.later.iter().map(|one| one.node))
    }
}
