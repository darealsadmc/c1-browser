//! What the lift remembers from one step of a VM to the next, and which of the functions that run is the interpreter:
//! `Handlers`, `EachStep`, `interpreterAmong` and `withLoopAround` of src/lift.js.

use super::before_run::Spot;
use super::code::{Code, Does};
use super::place::{Holder, Place};
use std::collections::{HashMap, HashSet};
use std::hash::Hash;

/// A bytecode: the place of its function in `Code`, and its offset
pub type Site = (u32, u32);

const ALWAYS: f64 = 0.95; // Of all steps

/// Which functions carry out the instructions
#[derive(Default)]
pub struct Handlers {
    all: HashSet<Holder>,
    picked: HashSet<Holder>, // Those of them that a selection took
    written: HashSet<Place>, // Instructions wrote to them
    mixed: HashSet<Holder>,  // Lists that got anything else
}
impl Handlers {
    pub fn add(&mut self, function: Holder) {
        self.all.insert(function);
        self.picked.insert(function);
    }
    /// An instruction can hand its work to the handler of another one, `handlers[104](memory)`.
    pub fn was_picked(&self, function: Holder) -> bool {
        self.picked.contains(&function)
    }
    /// A function of the script was read out of an object. What was written there in this stretch is no read of a place,
    /// but the calculation that was written there.
    pub fn found(&mut self, function: Holder, cell: Place) {
        if !self.written.contains(&cell) {
            self.all.insert(function);
        }
    }
    pub fn wrote(&mut self, cell: Place, object: Holder, is_code: bool) {
        self.written.insert(cell);
        if !is_code {
            self.mixed.insert(object);
        }
    }
    /// `function` has code, and lies in `table`.
    pub fn has(&self, table: Holder, function: Holder) -> bool {
        self.all.contains(&function) || !self.mixed.contains(&table)
    }
}

/// The places that get something new with every instruction: they belong to how the interpreter reads its program. A
/// register, a stack or an accumulator does not.
pub struct EachStep<Head> {
    counts: HashMap<Spot, (u64, Option<u64>)>, // In how many steps it was written, and the last one
    most: u64,
    in_loops: HashSet<Spot>, // A loop inside of an instruction writes them from one round to the next: `s = s.up`
    rounds: HashMap<Head, HashSet<Spot>>, // Head of a loop -> what was written since it was there last
}
impl<Head> Default for EachStep<Head> {
    fn default() -> Self {
        EachStep { counts: HashMap::new(), most: 1, in_loops: HashSet::new(), rounds: HashMap::new() }
    }
}
impl<Head: Eq + Hash> EachStep<Head> {
    pub fn wrote(&mut self, spot: Spot, step: u64) {
        self.most = self.most.max(step);
        let known = self.counts.entry(spot).or_default();
        if known.1 != Some(step) {
            *known = (known.0 + 1, Some(step));
        }
    }
    /// An instruction begins.
    pub fn begins(&mut self) {
        self.rounds.clear();
    }
    /// Another round of the loop at `head`, or its first one. `written`: places since the last time that a loop was cut.
    pub fn goes_round(&mut self, head: Head, written: &[Spot]) {
        self.rounds.values_mut().for_each(|since| since.extend(written));
        self.in_loops.extend(self.rounds.insert(head, HashSet::new()).into_iter().flatten());
    }
    pub fn changes_in_loops(&self, spot: Spot) -> bool {
        self.in_loops.contains(&spot)
    }
    pub fn was_written(&self, spot: Spot) -> bool {
        self.counts.contains_key(&spot)
    }
    pub fn has(&self, spot: Spot) -> bool {
        // The last one can end before it.
        self.counts.get(&spot).is_some_and(|(n, _)| *n as f64 >= self.most as f64 * ALWAYS - 1.0)
    }
}

/// The loops of functions: the first bytecode of each, and the last one that goes back there
#[derive(Default)]
pub struct Loops(HashMap<u32, Vec<(u32, u32)>>);
impl Loops {
    pub fn of(&mut self, code: &Code, function: u32) -> &[(u32, u32)] {
        self.0.entry(function).or_insert_with(|| {
            let function = &code.functions[function as usize];
            let ends = function.all.iter().filter(|i| i.does == Does::JumpLoop);
            ends_of(ends.map(|i| (function.goal(i) as u32, i.offset)))
        })
    }
}
/// Several bytecodes can go back to the same one. The last of them is the end of the loop.
pub fn ends_of(jumps: impl Iterator<Item = (u32, u32)>) -> Vec<(u32, u32)> {
    let mut all: Vec<(u32, u32)> = Vec::new();
    for (head, end) in jumps {
        match all.iter_mut().find(|(other, _)| *other == head) {
            Some(known) => known.1 = end,
            None => all.push((head, end)),
        }
    }
    all
}
/// Which of the functions that run is the interpreter: the outermost one that stands in one of the loops `heads`.
/// Before its loop and behind it, a function can call the same interpreter once more, and that one is no part of it.
/// The first instruction can be read before any loop, then it is the innermost one that has a loop.
/// `frames`: each function, and the bytecode where it is. Without one the trace begins in the middle of it.
pub fn interpreter_among<L: AsRef<[(u32, u32)]>>(
    frames: &[(u32, Option<u32>)],
    heads: &[Site],
    is_inner: bool,
    mut loops: impl FnMut(u32) -> L,
) -> Option<usize> {
    let has = |function: u32| heads.iter().any(|(other, _)| *other == function);
    let mut is_in_loop = |(function, last): &(u32, Option<u32>)| {
        let Some(last) = *last else { return has(*function) };
        let is_around = |(head, end): &(u32, u32)| *head <= last && last <= *end && heads.contains(&(*function, *head));
        has(*function) && loops(*function).as_ref().iter().any(is_around)
    };
    let at = if is_inner { frames.iter().rposition(&mut is_in_loop) } else { frames.iter().position(is_in_loop) };
    at.or_else(|| frames.iter().rposition(|(function, _)| has(*function)))
}

/// What a run of an interpreter is to the one before it
pub struct Began {
    /// The call of the function around it
    pub caller: Option<u64>,
    /// It goes on where that one stopped, and nothing was done in between but to call the interpreter again: the loops
    /// around it that were passed on the way.
    pub goes_on: Option<Vec<Site>>,
}
fn both(a: &[Site], b: &[Site]) -> Vec<Site> {
    a.iter().filter(|site| b.contains(site)).copied().collect()
}
/// An interpreter whose loop runs a few instructions for each call: the loop around it belongs to it as well. Gives the
/// loops of the dispatcher with those added, or nothing if it is no such interpreter.
/// `passed`: the sets of loops that were passed between two instructions.
pub fn with_loop_around(heads: &[Site], passed: &[Vec<Site>], runs: &[Began]) -> Option<Vec<Site>> {
    let mut around: Vec<Site> = Vec::new();
    let mut done: Vec<u64> = Vec::new();
    for caller in runs.iter().filter_map(|run| run.caller) {
        if done.contains(&caller) {
            continue;
        }
        done.push(caller);
        let mut later = runs.iter().filter(|run| run.caller == Some(caller)).skip(1).map(|run| run.goes_on.as_deref());
        let Some(first) = later.next() else { continue };
        let shared = later.try_fold(first?.to_vec(), |all, one| Some(both(&all, one?)))?;
        shared.into_iter().for_each(|head| add(&mut around, head));
    }
    if around.is_empty() {
        return None;
    }
    // Where the inner loop is left before it begins again, only one of the two is passed between two instructions.
    let inside = passed.iter().filter(|heads| both(heads, &around).is_empty());
    let inner = inside.map(|heads| heads.to_vec()).reduce(|all, one| both(&all, &one)).unwrap_or_default();
    let mut all = heads.to_vec();
    inner.into_iter().chain(around).for_each(|head| add(&mut all, head));
    Some(all)
}
fn add(all: &mut Vec<Site>, head: Site) {
    if !all.contains(&head) {
        all.push(head);
    }
}
