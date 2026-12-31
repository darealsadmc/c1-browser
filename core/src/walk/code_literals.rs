//! Lists and objects that the code of an interpreter spells out, such as `[true, false, null][c[p++]]`:
//! src/code-literals.js. V8 copies one from the constants of the function each time, and a recording does not say what
//! is in it. An entry that was read before anything was put there is a constant all the same: each copy begins the same.

use super::names::Site;
use super::node::{Kind, Op, N, NONE};
use super::place::{Holder, Key};
use super::state::State;
use crate::value::Val;
use std::collections::{HashMap, HashSet};
use std::mem::discriminant;

/// What is known of a literal. Its number, one more than its place in the list, stands in the calls that made a copy.
#[derive(Default)]
struct Table {
    /// Key and value as they were read, or nothing if it got away
    entries: Option<Vec<(Val, Val)>>,
    by_key: HashMap<(std::mem::Discriminant<Val>, Key), usize>,
}
#[derive(Default)]
pub struct CodeLiterals {
    sites: HashMap<Site, u32>,
    tables: Vec<Table>,
    ids: HashMap<Holder, u32>, // Of a copy
    seen: HashSet<N>,          // In this stretch
}
impl CodeLiterals {
    /// A list or object was made by the bytecode `site`.
    pub fn made(&mut self, s: &mut State, n: N, site: Site) {
        let (id, fresh) = (s.id_of(s.v(n)), s.words.of("fresh"));
        let Some(call) = s.nodes.call_mut(n) else { return };
        let (Some(id), true) = (id, call.name == fresh && (call.kind == Kind::Filled || call.length > 0.0)) else {
            return;
        };
        let next = self.tables.len() as u32 + 1;
        let number = *self.sites.entry(site).or_insert(next);
        if number == next {
            self.tables.push(Table { entries: Some(Vec::new()), by_key: HashMap::new() });
        }
        call.site = number;
        self.ids.insert(id, number);
    }
    fn site_of(s: &State, n: N) -> u32 {
        s.nodes.call(n).map_or(0, |call| call.site)
    }
    fn gone(&mut self, site: u32) {
        self.tables[site as usize - 1] = Table::default();
    }
    // What the entry `node` of a literal held. Something that was put there and is no constant itself tells nothing.
    fn read(&mut self, s: &mut State, site: u32, key: N, node: N) {
        let from = s.nodes.get(node).from;
        let is_constant = from == NONE || s.is_const(from);
        let (key, v) = (s.v(key), s.v(node));
        let place = s.key(key);
        let table = &mut self.tables[site as usize - 1];
        let Some(entries) = &mut table.entries else { return };
        let (Some(place), true) = (place, is_constant && v.is_plain() && key.is_plain()) else {
            return self.gone(site);
        };
        match table.by_key.get(&(discriminant(&key), place)) {
            Some(at) => {
                if !s.is_same(entries[*at].1, v) {
                    self.gone(site);
                }
            }
            None => {
                table.by_key.insert((discriminant(&key), place), entries.len());
                entries.push((key, v));
            }
        }
    }
    /// Another stretch is looked through, in the first pass.
    pub fn begin(&mut self) {
        self.seen.clear();
    }
    /// The stretch asks about a node, hands it on or goes on with it.
    pub fn look(&mut self, s: &mut State, root: N) {
        if self.ids.is_empty() {
            return;
        }
        let mut left = vec![root];
        while let Some(n) = left.pop() {
            if n == NONE || !self.seen.insert(n) {
                continue;
            }
            // It is more than read here: kept, compared or handed on. Behind the head of a loop it is only known as
            // what a register holds, and nobody would see that something was put into it before.
            let own = Self::site_of(s, n);
            let site = if own > 0 { Some(own) } else { s.id_of(s.v(n)).and_then(|id| self.ids.get(&id).copied()) };
            if let Some(site) = site {
                self.gone(site);
            }
            let list = if s.nodes.get(n).op == Op::Cell { Self::site_of(s, s.nodes.arg(n, 0)) } else { 0 };
            if list > 0 {
                let key = s.nodes.arg(n, 1);
                self.read(s, list, key, n);
                left.push(key);
                continue;
            }
            left.extend(s.nodes.args(n));
            left.extend(s.nodes.call(n).map(|call| call.callee));
        }
    }
    /// The stretch wrote `node`, into a field of an object or, without `target`, into a variable.
    pub fn written(&mut self, s: &mut State, node: N, target: Option<[N; 2]>, is_register: bool) {
        // A register of the function holds it for a moment. Who reads it there is seen as well.
        if !(is_register && Self::site_of(s, node) > 0) {
            self.look(s, node);
        }
        let Some([object, key]) = target else { return };
        if Self::site_of(s, object) == 0 {
            self.look(s, object);
        }
        self.look(s, key);
    }
    pub fn called(&mut self, s: &mut State, call: N) {
        if Self::site_of(s, call) == 0 {
            self.look(s, call);
        }
    }
    /// A function that is not looked into was given this value.
    pub fn aside(&mut self, s: &State, v: Val) {
        if let Some(site) = s.id_of(v).and_then(|id| self.ids.get(&id).copied()) {
            self.gone(site);
        }
    }
    /// The entries that somebody read, if everything that is ever done with it is to read constants out of it
    pub fn table(&self, s: &State, n: N) -> Option<&[(Val, Val)]> {
        let site = Self::site_of(s, n).checked_sub(1)?;
        self.tables[site as usize].entries.as_deref().filter(|entries| !entries.is_empty())
    }
}
