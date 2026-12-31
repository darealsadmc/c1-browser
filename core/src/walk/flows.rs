//! What could have got where in a VM of which only some instructions were read: src/possible-flows.js, where the rules
//! are explained. Each write counts for all times, all objects are one place, and so is the same slot of all scopes.

use super::node::{Op, CHAR, N, NONE};
use super::place::{Key, Set};
use super::state::{Frame, State};
use super::unproven::IsProgram;
use super::words::What;
use crate::value::{Sign, Val};
use std::collections::{HashMap, HashSet};
use std::hash::Hash;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
enum At {
    Outside,
    Objects,
    Slot(Key),
    /// A function by its place in `Code`, and the register
    Register(u32, u32),
}
/// Whether a place was read before anybody wrote it
pub type IsUnwritten<'a> = dyn Fn(&State, Val, Val) -> bool + 'a;

pub struct PossibleFlows<Site> {
    into: HashMap<At, HashSet<At>>, // Place -> the places from which something was put into it
    asked: Vec<(Site, HashSet<At>)>, // Place in the code -> the places that it depends on
    numbers: HashMap<Site, usize>,  // Where each of them stands there
    is_count: bool,                 // Only numbers are followed.
}
impl<Site: Copy + Eq + Hash> PossibleFlows<Site> {
    pub fn new(is_count: bool) -> Self {
        PossibleFlows { into: HashMap::new(), asked: Vec::new(), numbers: HashMap::new(), is_count }
    }
    // The places that a value was made of
    fn sources(&self, s: &mut State, asks: (&IsProgram, &IsUnwritten), n: N) -> HashSet<At> {
        let (is_program, is_unwritten) = asks;
        let (mut all, mut seen, mut left) = (HashSet::new(), Set::<N>::default(), vec![n]);
        while let Some(n) = left.pop() {
            if n == NONE || !seen.insert(n) {
                continue;
            }
            let node = *s.nodes.get(n);
            match node.op {
                Op::Const => continue,
                Op::Reg => {
                    all.insert(At::Register(node.p, node.q));
                    continue;
                }
                Op::Cell => {
                    let [holder, key] = node.args;
                    let (object, name) = (s.v(holder), s.v(key));
                    if is_program(s, object, n) {
                        if !self.is_count {
                            left.push(key);
                        }
                        continue;
                    }
                    if self.is_count && node.is(CHAR) {
                        continue;
                    }
                    all.insert(place_of(s, object, name));
                    if is_unwritten(s, object, name) {
                        all.insert(At::Outside);
                    }
                    if !self.is_count {
                        left.extend([holder, key]);
                    }
                    continue;
                }
                _ => {}
            }
            let is_sum = node.op == Op::Two(Sign::Add);
            if self.is_count && !is_sum && s.is_numeric(n) {
                continue;
            }
            if matches!(node.op, Op::Given | Op::Call) || (self.is_count && !is_sum) {
                all.insert(At::Outside);
            }
            left.extend(s.nodes.args(n));
        }
        all
    }
    fn flows(&mut self, s: &mut State, asks: (&IsProgram, &IsUnwritten), to: At, n: N) {
        if !self.is_count || matches!(s.v(n), Val::Number(_)) {
            let from = self.sources(s, asks, n);
            self.into.entry(to).or_default().extend(from);
        }
    }
    /// `code`: the function by its place in `Code`
    pub fn put(&mut self, s: &mut State, asks: (&IsProgram, &IsUnwritten), code: u32, register: u32, n: N) {
        self.flows(s, asks, At::Register(code, register), n);
    }
    pub fn write(&mut self, s: &mut State, asks: (&IsProgram, &IsUnwritten), [n, object, key]: [N; 3]) {
        let to = place_of(s, s.v(object), s.v(key));
        self.flows(s, asks, to, n);
    }
    /// A function begins. `is_outside`: the VM did not run yet, so what it gets came in.
    pub fn enter(&mut self, s: &mut State, asks: (&IsProgram, &IsUnwritten), frame: &Frame, is_outside: bool) {
        for (n, node) in frame.passed.iter().enumerate().skip(1).filter(|(_, node)| **node != NONE) {
            let register = s.function(frame).argument(n - 1);
            self.put(s, asks, frame.code, register, *node);
            if is_outside {
                self.into.insert(At::Register(frame.code, register), HashSet::from([At::Outside]));
            }
        }
    }
    /// What a place in the code does depends on these values.
    pub fn asks(&mut self, s: &mut State, asks: (&IsProgram, &IsUnwritten), site: Site, nodes: &[N]) {
        let at = *self.numbers.entry(site).or_insert_with(|| {
            self.asked.push((site, HashSet::new()));
            self.asked.len() - 1
        });
        for n in nodes {
            let from = self.sources(s, asks, *n);
            self.asked[at].1.extend(from);
        }
    }
    /// The places in the code that something from outside could reach. A place that nobody was seen writing counts.
    pub fn reached(&self) -> Vec<Site> {
        let all = self.into.values().chain(self.asked.iter().map(|(_, from)| from)).flatten();
        let mut open: HashSet<At> = all.filter(|from| !self.into.contains_key(from)).copied().collect();
        open.insert(At::Outside);
        loop {
            let is_new = |(to, from): &(&At, &HashSet<At>)| !open.contains(to) && !from.is_disjoint(&open);
            let more: Vec<At> = self.into.iter().filter(is_new).map(|(to, _)| *to).collect();
            if more.is_empty() {
                break;
            }
            open.extend(more);
        }
        self.asked.iter().filter(|(_, from)| !from.is_disjoint(&open)).map(|(site, _)| *site).collect()
    }
}
fn place_of(s: &mut State, object: Val, key: Val) -> At {
    if s.what(object) == Some(What::Scope) {
        At::Slot(s.key(key).unwrap_or(Key::MAX))
    } else {
        At::Objects
    }
}
