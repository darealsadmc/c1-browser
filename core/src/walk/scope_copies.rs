//! Scopes that one function of the script made more than once, such as those of registers that are closures: `function
//! reg(v) { return { get: () => v, set: (w) => (v = w) }; }`. Which of them a call uses is decided by the function that
//! is called, and that one the program picks: `R[C[p]].get()`. So such a scope is an object in memory like any other.
//! The same as `ScopeCopies` in src/scope-copies.js, where it is said which scopes keep their names; `nameScopes` is in
//! core/src/instructions/scopes.rs.

use super::code::Function;
use super::node::{Op, N, NONE};
use super::place::Holder;
use super::state::State;
use crate::value::Val;
use std::collections::{HashMap, HashSet};

/// The place of a bytecode: its function, and where it is in there
type Site = (u32, u32);

#[derive(Default)]
pub struct ScopeCopies {
    seen: HashMap<(usize, u32, i64), HashSet<Holder>>, // Run, function and level -> the scopes that were found there
    own: HashMap<(usize, Option<i64>), HashSet<Holder>>, // Run and level -> those that the function with the loop used
    places: HashMap<u32, String>,                      // Number of a function -> the place of its code
    several: HashSet<(u32, i64)>,                      // Function and level
    copied: HashSet<String>,
    scopes: HashSet<Holder>,                      // Those that are objects
    sites: HashMap<Site, HashSet<u32>>,           // Where functions were called that a lookup gave -> their numbers
    busy: HashSet<u32>,                           // Numbers of those that did more than read and write
    guests: HashSet<String>,                      // Places of functions of the program: they run the interpreter again
    made: HashMap<String, HashMap<usize, usize>>, // Place of a function -> run -> how many of it were made there
    accessors: HashSet<u32>,
    /// Whether the program picked one of several, and it was that of the loop, which has a name of its own
    pub is_own_picked: bool,
}
impl ScopeCopies {
    /// The function `of`, which the node `callee` gave, found this scope so many levels outside of its own code.
    pub fn found(&mut self, s: &State, run: usize, of: &Function, callee: N, level: i64, scope: Holder) {
        self.places.insert(of.number, of.about.clone());
        if callee != NONE && s.nodes.get(callee).op == Op::Cell && s.v(callee).is_ref() {
            self.seen.entry((run, of.number, level)).or_default().insert(scope);
        }
    }
    /// The function with the loop of the interpreter uses it.
    pub fn is_of_loop(&mut self, run: usize, level: Option<i64>, scope: Holder) {
        self.own.entry((run, level)).or_default().insert(scope);
    }
    pub fn is_any(&self) -> bool {
        !self.several.is_empty()
    }
    /// Whether a function was found with several scopes at this level, so that which one it is has to be said
    pub fn is_several(&self, function: u32, level: i64) -> bool {
        self.several.contains(&(function, level))
    }
    /// A function that was looked up under a calculated name runs. `site`: where the interpreter calls it
    pub fn called_from(&mut self, site: Site, function: u32) {
        self.sites.entry(site).or_default().insert(function);
    }
    /// It does more than to use its variables.
    pub fn is_busy(&mut self, function: u32) {
        self.busy.insert(function);
    }
    /// It runs the interpreter again. What it is made with says which one it is, see instructions/guests.rs.
    pub fn is_guest(&mut self, of: &Function) {
        self.guests.insert(of.about.clone());
    }
    pub fn makes(&mut self, s: &State, run: usize, v: Val) {
        *self.made.entry(s.about(v).to_owned()).or_default().entry(run).or_default() += 1;
    }
    /// Whether a run made several functions of the program with this code: their name does not say which is which.
    pub fn is_one_of_many(&self, s: &State, v: Val) -> bool {
        let about = s.about(v);
        self.guests.contains(about) && self.made.get(about).is_some_and(|runs| runs.values().any(|count| *count > 1))
    }
    /// Whether a function is one of those that there are copies of. `about`: the place of its code
    pub fn is_copied(&self, about: &str) -> bool {
        self.copied.contains(about)
    }
    pub fn settle(&mut self) {
        let is_guest = |function: &u32| self.places.get(function).is_some_and(|place| self.guests.contains(place));
        let mut copied = HashSet::new();
        for ((_, function, level), scopes) in &self.seen {
            if scopes.len() > 1 && !is_guest(function) {
                self.several.insert((*function, *level));
                self.scopes.extend(scopes);
                copied.insert(*function);
            }
        }
        for scopes in self.own.values().filter(|scopes| scopes.len() == 1) {
            self.scopes.retain(|scope| !scopes.contains(scope));
        }
        self.copied = copied.iter().filter_map(|function| self.places.get(function).cloned()).collect();
        // Where other functions are called too, what one of them does is no formula for the instruction: they are the
        // program's, such as those of `F[c[p++]](x)`.
        let mixed: HashSet<&u32> = self.sites.values().filter(|all| all.len() > 1).flatten().collect();
        self.accessors = copied.into_iter().filter(|n| !mixed.contains(n) && !self.busy.contains(n)).collect();
    }
    /// Whether a function only gives and takes what lies in such a scope: it belongs to the interpreter
    pub fn is_accessor(&self, function: u32) -> bool {
        self.accessors.contains(&function)
    }
    /// Whether this scope is an object
    pub fn has(&self, scope: Holder) -> bool {
        self.scopes.contains(&scope)
    }
}
