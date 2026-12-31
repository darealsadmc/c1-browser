//! Sets of sources: which places the browser told something, and how that went into a value. Every set is there once and
//! has a number, because most values of a program have the sources of the one before them. `Map`s in src/taint.js.

use std::collections::hash_map::Entry;
use std::collections::HashMap;
use std::hash::{DefaultHasher, Hash, Hasher};

/// The number of the name of a source
pub type Name = u32;
const MOST_NAMES: usize = 1 << 30;

/// How a source went into a value, the weakest first: it chose the value, it may be in it, it is in it.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub enum How {
    Choice = 1,
    Maybe = 2,
    Value = 3,
}
impl How {
    /// Of what picks a value. What may be in that one may have picked it.
    fn as_choice(self) -> How {
        match self {
            How::Maybe => How::Maybe,
            _ => How::Choice,
        }
    }
}
/// How a value went into another
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Input {
    Value,
    Choice,
    /// One of several, and nobody knows which
    Maybe,
    /// Only what chose it: what is in an object is told by its fields
    Way,
}

/// A source with how it went in, in one number that is ordered by the source
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Debug)]
struct Part(u32);
impl Part {
    fn new(name: Name, how: How) -> Self {
        Part(name << 2 | how as u32)
    }
    fn name(self) -> Name {
        self.0 >> 2
    }
    fn how(self) -> How {
        match self.0 & 3 {
            1 => How::Choice,
            2 => How::Maybe,
            _ => How::Value,
        }
    }
}

/// The number of a set. It is given to another set once `Sets::swept` was told that nobody needs this one.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub struct Set(u32);
impl Set {
    pub const EMPTY: Set = Set(0);
}

pub struct Sets {
    names: Vec<Box<[u16]>>,
    by_name: HashMap<Box<[u16]>, Name>,
    /// None: its number is free. The parts are ordered, and no source is there twice.
    all: Vec<Option<Box<[Part]>>>,
    by_hash: HashMap<u64, Vec<Set>>,
    free: Vec<Set>,
    marks: Vec<bool>,
    /// By name, how strong it is in the set that is being joined, or 0
    strongest: Vec<u8>,
    met: Vec<Name>,
}
impl Default for Sets {
    fn default() -> Self {
        Sets {
            names: Vec::new(),
            by_name: HashMap::new(),
            all: vec![Some(Box::default())],
            by_hash: HashMap::new(),
            free: Vec::new(),
            marks: Vec::new(),
            strongest: Vec::new(),
            met: Vec::new(),
        }
    }
}
fn hash_of(parts: &[Part]) -> u64 {
    let mut hasher = DefaultHasher::new();
    parts.hash(&mut hasher);
    hasher.finish()
}
impl Sets {
    pub fn name(&mut self, text: &[u16]) -> Name {
        if let Some(name) = self.by_name.get(text) {
            return *name;
        }
        assert!(self.names.len() < MOST_NAMES, "more sources than any trace has");
        let name = self.names.len() as Name;
        self.names.push(text.into());
        self.by_name.insert(text.into(), name);
        self.strongest.push(0);
        name
    }
    pub fn text(&self, name: Name) -> &[u16] {
        &self.names[name as usize]
    }
    fn parts(&self, set: Set) -> &[Part] {
        self.all[set.0 as usize].as_deref().unwrap_or(&[])
    }
    /// The sources in it, in the order of their numbers
    pub fn of(&self, set: Set) -> impl Iterator<Item = (Name, How)> + '_ {
        self.parts(set).iter().map(|part| (part.name(), part.how()))
    }
    pub fn how(&self, set: Set, name: Name) -> Option<How> {
        let parts = self.parts(set);
        parts.binary_search_by_key(&name, |part| part.name()).ok().map(|at| parts[at].how())
    }
    pub fn one(&mut self, name: Name, how: How) -> Set {
        self.number_of(vec![Part::new(name, how)])
    }
    /// `parts` are ordered.
    fn number_of(&mut self, parts: Vec<Part>) -> Set {
        if parts.is_empty() {
            return Set::EMPTY;
        }
        let same = self.by_hash.entry(hash_of(&parts)).or_default();
        if let Some(set) = same.iter().find(|set| self.all[set.0 as usize].as_deref() == Some(&parts)) {
            return *set;
        }
        let set = self.free.pop().unwrap_or(Set(self.all.len() as u32));
        same.push(set);
        let parts = Some(parts.into_boxed_slice());
        match self.all.get_mut(set.0 as usize) {
            Some(place) => *place = parts,
            None => self.all.push(parts),
        }
        set
    }

    fn add(&mut self, name: Name, how: How) {
        let strongest = &mut self.strongest[name as usize];
        if *strongest == 0 {
            self.met.push(name);
        }
        *strongest = (*strongest).max(how as u8);
    }
    fn added(&mut self) -> Set {
        let mut met = std::mem::take(&mut self.met);
        met.sort_unstable();
        let strongest = &mut self.strongest;
        let parts = met.iter().map(|name| Part(name << 2 | u32::from(std::mem::take(&mut strongest[*name as usize]))));
        let parts = parts.collect();
        met.clear();
        self.met = met;
        self.number_of(parts)
    }
    /// What a value has that is made of others. `own`: the place where the browser told it. `sure`: sources that every
    /// one of several has.
    pub fn joined(&mut self, own: Option<Name>, inputs: &[(Set, Input)], sure: Set) -> Set {
        let is_empty = |(set, how): &(Set, Input)| match how {
            Input::Way => self.of(*set).all(|(_, how)| how == How::Value),
            _ => *set == Set::EMPTY,
        };
        let mut filled = inputs.iter().filter(|input| !is_empty(input));
        if own.is_none() {
            match filled.next() {
                None => return Set::EMPTY,
                Some((set, Input::Value)) if filled.all(|other| *other == (*set, Input::Value)) => return *set,
                _ => {}
            }
        }
        for (at, (set, input)) in inputs.iter().enumerate() {
            if at > 0 && inputs[at - 1] == (*set, *input) {
                continue;
            }
            for k in 0..self.parts(*set).len() {
                let part = self.parts(*set)[k];
                let (name, was) = (part.name(), part.how());
                let how = match input {
                    Input::Way if was == How::Value => continue,
                    Input::Maybe if self.how(sure, name).is_none() => How::Maybe,
                    Input::Choice => was.as_choice(),
                    _ => was,
                };
                self.add(name, how);
            }
        }
        if let Some(own) = own {
            self.add(own, How::Value);
        }
        self.added()
    }

    // ---- What nobody needs any more
    pub fn begin_marks(&mut self) {
        self.marks.clear();
        self.marks.resize(self.all.len(), false);
        self.marks[0] = true;
    }
    pub fn mark(&mut self, set: Set) {
        self.marks[set.0 as usize] = true;
    }
    /// Those that were not marked go.
    pub fn sweep(&mut self) {
        for (n, is_marked) in self.marks.iter().enumerate() {
            let Some(parts) = self.all[n].take_if(|_| !is_marked) else { continue };
            let set = Set(n as u32);
            if let Entry::Occupied(mut same) = self.by_hash.entry(hash_of(&parts)) {
                same.get_mut().retain(|other| *other != set);
                if same.get().is_empty() {
                    same.remove();
                }
            }
            self.free.push(set);
        }
    }
    pub fn count(&self) -> usize {
        self.all.len() - self.free.len()
    }
}
