//! Which numbers of an interpreter are proven to be numbers, and not only this time. `k++` makes a number of a text, so
//! for a variable that got an input it is `+k + 1`, and `k + 1` only where nothing else than numbers can get into it.
//!
//! Proven are constants of the code, what a calculation gives, and the numbers of the program, and each place that got
//! one of them. What a function was called with before the VM began is not, and neither is what lies in memory and
//! nobody wrote while it was recorded.
//!
//! An object that a built-in function got is not followed any more, unless this function is known to leave it as it is:
//! it can move the entries of a list, or keep the object and change it later. Nor is one in which V8 found something
//! else than what was written there last. Nothing in such an object is proven from then on, except for the program.

use super::before_run::Spot;
use super::book::Book;
use super::node::{Node, Op, CHAR, N, NONE};
use super::place::{Holder, Key, Place, Set, Table, GLOBAL};
use super::state::{Frame, State};
use super::words::What;
use crate::value::{Sign, Val};
use std::collections::HashMap;

/// Whether the VM reads its program out of this object. The node is the read, or NONE.
pub type IsProgram<'a> = dyn Fn(&State, Val, N) -> bool + 'a;
/// The nodes in a list of arguments
pub type EntriesOf<'a> = dyn Fn(&mut State, N) -> Vec<N> + 'a;

/// They change nothing that they are given and keep nothing of it, except for what they hand to a function of the
/// script.
const LEAVES: &str = " at charAt charCodeAt codePointAt concat endsWith includes indexOf join lastIndexOf localeCompare \
    match padEnd padStart repeat replace replaceAll search slice split startsWith substr substring toLowerCase toString \
    toUpperCase trim valueOf fromCharCode fromCodePoint String Number Boolean BigInt Symbol parseInt parseFloat isNaN \
    isFinite isInteger isSafeInteger abs ceil clz32 cos floor imul log log2 max min pow round sign sin sqrt trunc fround \
    every filter find findIndex findLast findLastIndex flat forEach map reduce reduceRight some entries keys values from \
    of isArray has hasOwn hasOwnProperty get getPrototypeOf getOwnPropertyNames getOwnPropertyDescriptor stringify parse \
    freeze seal preventExtensions isFrozen now random warn error ";
fn leaves(name: &str) -> bool {
    !name.contains(' ') && LEAVES.contains(&format!(" {name} "))
}

#[derive(Clone, Copy, PartialEq)]
enum Held {
    Proven,
    Open,
    /// In an object that came in, and not changed since
    Passed,
}
#[derive(Default)]
pub struct UnprovenNumbers {
    registers: HashMap<(u64, u32), bool>,
    cells: Table<Place, Held>,
    within: Table<Holder, Table<Place, Val>>, // What was put into an object before the VM ran
    spoiled: Set<Holder>,                     // Something changed them, or can change them, that is not followed
    globals: Set<Key>,                        // Names of variables of the page
    collections: HashMap<Holder, &'static str>, // Maps and sets that the script made, with the name of their kind
    /// Place in the code that counts up something unproven -> variable -> a node of it
    pub sites: HashMap<(u32, u32), HashMap<Option<Spot>, N>>,
    known: Book<bool>, // Of a sum whether it is proven, and false of values from outside
}
impl UnprovenNumbers {
    /// Whether it is a number whatever is given to the script
    pub fn has(&mut self, s: &mut State, is_program: &IsProgram, node: N) -> bool {
        // A sum can be the last one of a very long row, so what was found out about a part of it is kept.
        let mut sums: Vec<(N, usize)> = Vec::new();
        let mut at = node;
        loop {
            let Some(mut answer) = self.known_of(s, is_program, at) else {
                sums.push((at, 0));
                at = s.nodes.arg(at, 0);
                continue;
            };
            loop {
                let Some((sum, n)) = sums.last_mut() else { return answer };
                if answer && *n + 1 < s.nodes.args(*sum).len() {
                    *n += 1;
                    at = s.nodes.arg(*sum, *n);
                    break;
                }
                let (sum, _) = (*sum, sums.pop());
                self.known.set(sum, answer);
                answer = self.known.get(sum) == Some(true);
            }
        }
    }
    // Nothing for a sum that nobody asked for yet
    fn known_of(&self, s: &mut State, is_program: &IsProgram, n: N) -> Option<bool> {
        let node: Node = *s.nodes.get(n);
        if !matches!(node.v, Val::Number(_)) {
            return Some(false);
        }
        if let Some(noted) = self.known.get(n) {
            return Some(noted);
        }
        if node.op == Op::Two(Sign::Add) {
            return None;
        }
        if s.is_numeric(n) {
            return Some(true);
        }
        if node.op == Op::Reg {
            return Some(self.registers.get(&(node.frame(), node.q)).copied().unwrap_or(false));
        }
        if node.op != Op::Cell {
            return Some(false);
        }
        let object = s.v(node.args[0]);
        if s.what(object) == Some(What::Typed) {
            return Some(true); // Or undefined behind its end, which makes the same of the sum
        }
        let is_spoiled = s.id_of(object).is_some_and(|id| self.spoiled.contains(&id));
        match self.cells.get(&node.cell).filter(|_| !is_spoiled) {
            Some(Held::Proven) => Some(true),
            Some(Held::Open) => Some(false),
            _ => Some(node.is(CHAR) || is_program(s, object, n)),
        }
    }
    /// What was read from an entry. The entry can hold something else when this value is used: two that change places.
    /// Only what is not proven is kept, so a value that gets proven later counts as unproven, and never the other way
    /// round.
    pub fn read(&mut self, s: &mut State, is_program: &IsProgram, n: N) {
        let node = s.nodes.get(n);
        if node.op == Op::Cell && matches!(node.v, Val::Number(_)) && !self.has(s, is_program, n) {
            self.known.set(n, false);
        }
    }
    pub fn put(&mut self, s: &mut State, is_program: &IsProgram, frame: u64, register: u32, n: N) {
        let is_proven = self.has(s, is_program, n);
        self.registers.insert((frame, register), is_proven);
    }
    /// The same for an entry of an object. `is_outside`: the VM did not run yet.
    pub fn write(
        &mut self,
        s: &mut State,
        is_program: &IsProgram,
        cell: Place,
        [n, object, key]: [N; 3],
        is_outside: bool,
    ) {
        let is_proven = self.has(s, is_program, n);
        self.cells.insert(cell, if is_proven { Held::Proven } else { Held::Open });
        let (object, key) = (s.v(object), s.v(key));
        let id = s.id_of(object);
        if let Some(name) = s.key(key).filter(|_| matches!(key, Val::Text(_))) {
            // It can be the object that has the variables of the page as its fields: `window.count = x`.
            if id == Some(GLOBAL) {
                self.globals.insert(name);
            } else if self.globals.contains(&name) {
                self.cells.insert(Place::new(GLOBAL, name), Held::Open);
            }
        }
        if let Some(id) = id.filter(|_| is_outside && object.is_ref() && s.what(object) != Some(What::Scope)) {
            self.within.entry(id).or_default().insert(cell, s.v(n));
        }
    }
    // What is in it came in too, and what is in that.
    fn pass(&mut self, s: &State, object: Val) {
        let (mut seen, mut left) = (Set::<Holder>::default(), vec![object]);
        while let Some(v) = left.pop() {
            let Some(id) = s.id_of(v).filter(|id| seen.insert(*id)) else { continue };
            for (place, v) in self.within.get(&id).into_iter().flatten() {
                self.cells.insert(*place, Held::Passed);
                left.push(*v);
            }
        }
    }
    /// A function of the script begins with what it was passed, the receiver first.
    pub fn enter(&mut self, s: &mut State, is_program: &IsProgram, frame: &Frame, is_outside: bool) {
        for (n, node) in frame.passed.iter().enumerate().skip(1).filter(|(_, node)| **node != NONE) {
            if is_outside {
                self.known.set(*node, false);
                self.pass(s, s.v(*node));
            }
            let register = s.function(frame).argument(n - 1);
            self.put(s, is_program, frame.id, register, *node);
        }
    }
    /// Something changed this object that is not followed, or can do so from now on. `key`: the place that shows it.
    pub fn spoil(&mut self, s: &mut State, object: Val, key: Val) {
        match s.id_of(object) {
            Some(GLOBAL) => {
                if let Some(key) = s.key(key) {
                    self.cells.insert(Place::new(GLOBAL, key), Held::Open);
                }
            }
            Some(id) => {
                self.spoiled.insert(id);
            }
            None => {}
        }
    }
    /// Something was written into one of the places, and nobody knows into which one.
    pub fn forget(&mut self) {
        self.cells.clear();
    }
    pub fn collection(&self, id: Holder) -> Option<&'static str> {
        self.collections.get(&id).copied()
    }
    /// Whether a call made one is asked in both walks.
    pub fn collects(&mut self, s: &State, n: N) {
        let Some(call) = s.nodes.call(n).filter(|call| call.callee != NONE) else { return };
        let about = s.about(s.v(call.callee));
        let kind = ["Map", "WeakMap", "Set", "WeakSet"].into_iter().find(|kind| *kind == about);
        if let (Some(kind), "new", Some(id)) = (kind, s.words.text(call.name), s.id_of(s.v(n))) {
            self.collections.insert(id, kind);
        }
    }
    /// After a call
    pub fn call(&mut self, s: &mut State, n: N, entries_of: &EntriesOf) {
        let Some(call) = s.nodes.call(n).filter(|call| call.callee != NONE) else { return };
        let is_new = s.words.text(call.name) == "new";
        let (mut does, mut given) = (s.v(call.callee), call.args.clone());
        if let Some((receiver, others)) = given.split_first().filter(|_| !is_new) {
            let others = others.iter().filter(|a| *a != receiver);
            given = std::iter::once(receiver).chain(others).copied().collect();
        }
        let v_of = |s: &State, n: Option<&N>| n.filter(|n| **n != NONE).map_or(Val::Undefined, |n| s.v(*n));
        for _ in 0..3 {
            // `f.call(self, ...)`, `f.apply(self, list)`, `Reflect.apply(f, self, list)`
            if !s.is_native(does) || !matches!(s.about(does), "apply" | "call" | "construct") {
                break;
            }
            let first = v_of(s, given.first());
            let mut left = given.into_iter().skip((!s.is_native(first) && !is_function(s, first)) as usize);
            let is_list = s.about(does) != "call";
            does = v_of(s, left.next().as_ref());
            given = left.collect();
            if let Some(list) = given.last().copied().filter(|_| is_list) {
                given.extend(entries_of(s, list));
            }
        }
        if is_function(s, does) {
            return; // What a function of the script does is seen
        }
        let first = v_of(s, given.first());
        let calls_native = given.iter().skip(1).any(|n| s.is_native(v_of(s, Some(n)))); // `[1].forEach([].reverse, list)`
        if !is_new && s.is_native(does) && !calls_native {
            let name = s.about(does);
            if leaves(name) || (name == "bind" && is_function(s, first)) {
                return;
            }
            if matches!(name, "set" | "add") && s.id_of(first).is_some_and(|id| self.collections.contains_key(&id)) {
                return;
            }
        }
        if calls_native {
            let more: Vec<N> = given.iter().flat_map(|n| entries_of(s, *n)).collect();
            given.extend(more);
        }
        for n in given {
            self.spoil(s, v_of(s, Some(&n)), Val::Undefined);
        }
    }
    /// `++` counts this up at `site`.
    pub fn counts(&mut self, s: &mut State, is_program: &IsProgram, n: N, site: (u32, u32), variable: Option<Spot>) {
        if !self.has(s, is_program, n) {
            self.sites.entry(site).or_default().insert(variable, n);
        }
    }
    pub fn nodes(&self) -> impl Iterator<Item = N> + '_ {
        self.sites.values().flat_map(|nodes| nodes.values().copied())
    }
    pub fn swept(&mut self, s: &State) {
        self.known.swept(&s.nodes);
    }
}
/// One of the script, also with its first arguments bound: `script:start` says where it stands.
fn is_function(s: &State, v: Val) -> bool {
    match s.what(v) {
        Some(What::Function) => true,
        Some(What::Bound) => s.about(v).contains(':'),
        _ => false,
    }
}
