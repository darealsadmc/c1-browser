//! The nodes that src/taint.js makes beside those of the walk, and what is known of both. A number is used again once
//! nobody can reach its node any more, so nothing here may name one that is gone: whoever keeps nodes marks them, and
//! what is noted about a node goes with it.

use super::sets::{Set, Sets};
use crate::value::Val;
use crate::walk::book::Book;
use crate::walk::node::{Nodes, N};

/// A node of the walk or of this store
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
pub struct Of(u32);
const OWN: u32 = 1 << 31;
impl Of {
    pub fn walk(n: N) -> Self {
        assert!(n < OWN, "more nodes than any memory has");
        Of(n)
    }
    fn own(n: u32) -> Self {
        assert!(n < OWN, "more nodes than any memory has");
        Of(n | OWN)
    }
    /// As a number that a node of the walk can keep
    pub fn number(self) -> u32 {
        self.0
    }
    pub fn numbered(n: u32) -> Self {
        Of(n)
    }
    pub fn is_own(self) -> bool {
        self.0 & OWN != 0
    }
    /// The number that the walk knows
    pub fn in_walk(self) -> Option<N> {
        (!self.is_own()).then_some(self.0)
    }
    fn at(self) -> usize {
        (self.0 & !OWN) as usize
    }
}

/// What such a node stands for beside its parts
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Label {
    Plain,
    /// A number that was read from bytes
    Bytes,
    /// What came out of promises
    Settled,
    /// A bytecode that asked for the text of a value
    Text,
}
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum What {
    /// All of its parts are in it.
    Made(Label),
    /// What next() of an iterator gave, its first part: the entry with this number of the second one
    Next(u64),
    /// Several reasons for one object: not once more what the object itself holds
    Together,
    /// One of what its part has. The set: the sources that every one of them has
    Maybe(Set),
    /// The piece of a text that begins there
    Part(u32),
    /// A place where the browser told something
    Source(u32),
    /// Its sources are known.
    Fixed(Set),
    /// The same value, and beside it what chose it
    Picked,
}
pub struct Own {
    pub what: What,
    pub args: Vec<Of>,
    pub v: Val,
}

#[derive(Default)]
pub struct Store {
    pub sets: Sets,
    own: Vec<Option<Own>>,
    free: Vec<u32>,
    marks: Vec<bool>,
    of_walk: Book<Set>,
    of_own: Vec<Option<Set>>,
    /// Of a mark that is going on
    left: Vec<Of>,
}
impl Store {
    pub fn add(&mut self, what: What, args: Vec<Of>, v: Val) -> Of {
        let own = Some(Own { what, args, v });
        if let Some(n) = self.free.pop() {
            self.own[n as usize] = own;
            return Of::own(n);
        }
        self.own.push(own);
        self.of_own.push(None);
        Of::own(self.own.len() as u32 - 1)
    }
    /// None for a node of the walk
    pub fn get(&self, of: Of) -> Option<&Own> {
        if of.is_own() {
            self.own[of.at()].as_ref()
        } else {
            None
        }
    }
    /// Objects hold what was made of them, so a node can get a part that is newer than itself.
    pub fn get_mut(&mut self, of: Of) -> Option<&mut Own> {
        if of.is_own() {
            self.own[of.at()].as_mut()
        } else {
            None
        }
    }
    /// Its sources, if somebody asked for them before
    pub fn known(&self, of: Of) -> Option<Set> {
        if of.is_own() {
            self.of_own[of.at()]
        } else {
            self.of_walk.get(of.0)
        }
    }
    pub fn know(&mut self, of: Of, sources: Set) {
        if of.is_own() {
            self.of_own[of.at()] = Some(sources);
        } else {
            self.of_walk.set(of.0, sources);
        }
    }

    // ---- What nobody can reach any more
    pub fn begin_marks(&mut self) {
        self.marks.clear();
        self.marks.resize(self.own.len(), false);
    }
    /// It stays, with all that it was made of. The nodes of the walk among that come into `walk`, for its own marks.
    pub fn mark(&mut self, of: Of, walk: &mut Vec<N>) {
        self.left.push(of);
        while let Some(of) = self.left.pop() {
            match of.in_walk() {
                Some(n) => walk.push(n),
                None if std::mem::replace(&mut self.marks[of.at()], true) => {}
                None => self.left.extend(self.own[of.at()].iter().flat_map(|own| &own.args)),
            }
        }
    }
    /// Whether one of this store was marked
    pub fn is_marked(&self, of: Of) -> bool {
        of.is_own() && self.marks.get(of.at()).is_some_and(|is_marked| *is_marked)
    }
    /// The walk has given up its nodes, and those of this store that were not marked go now. `sets`: which ones somebody
    /// else keeps.
    pub fn swept(&mut self, nodes: &Nodes, sets: impl IntoIterator<Item = Set>) {
        self.of_walk.swept(nodes);
        self.sets.begin_marks();
        for (n, is_marked) in self.marks.iter().enumerate() {
            if !is_marked {
                self.of_own[n] = None;
                if self.own[n].take().is_some() {
                    self.free.push(n as u32);
                }
                continue;
            }
            if let Some(Own { what: What::Maybe(set) | What::Fixed(set), .. }) = &self.own[n] {
                self.sets.mark(*set);
            }
        }
        for set in self.of_own.iter().flatten().copied().chain(self.of_walk.notes()).chain(sets) {
            self.sets.mark(set);
        }
        self.sets.sweep();
    }
    pub fn count(&self) -> usize {
        self.own.len() - self.free.len()
    }
}
