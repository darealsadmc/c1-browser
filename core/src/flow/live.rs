//! Which places are read before they are written, and what each function reads and writes.

use super::places::Places;
use super::{End, Function, Id, Statement};
use crate::formula::F;
use crate::walk::place::Table;
use std::collections::HashMap;

/// Some of the places of a program, a bit for each
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Set(Vec<u64>);
impl Set {
    fn new(count: usize) -> Self {
        Set(vec![0; count.div_ceil(64)])
    }
    fn add(&mut self, n: u32) {
        self.0[n as usize / 64] |= 1 << (n % 64);
    }
    fn take(&mut self, n: u32) {
        self.0[n as usize / 64] &= !(1 << (n % 64));
    }
    pub fn has(&self, n: u32) -> bool {
        self.0[n as usize / 64] >> (n % 64) & 1 == 1
    }
    /// Whether there were new ones among them
    fn join(&mut self, others: &Set) -> bool {
        let mut is_more = false;
        for (mine, other) in self.0.iter_mut().zip(&others.0) {
            is_more |= *other & !*mine != 0;
            *mine |= *other;
        }
        is_more
    }
    fn keep(&mut self, others: &Set) {
        self.0.iter_mut().zip(&others.0).for_each(|(mine, other)| *mine &= *other);
    }
    fn clear(&mut self) {
        self.0.fill(0);
    }
    fn numbers(&self) -> impl Iterator<Item = u32> + '_ {
        let bits = |word: u64| (0..64).filter(move |n| word >> n & 1 == 1);
        self.0.iter().enumerate().filter(|(_, word)| **word != 0).flat_map(move |(n, word)| {
            bits(*word).map(move |bit| n as u32 * 64 + bit)
        })
    }
}

/// Every place that any statement names, in the order of the program
pub struct Named {
    numbers: Table<F, u32>,
    all: Vec<F>,
}
impl Named {
    fn see(&mut self, places: &mut Places, f: F) {
        for place in places.inputs(f).iter() {
            let next = self.all.len() as u32;
            if *self.numbers.entry(*place).or_insert(next) == next {
                self.all.push(*place);
            }
        }
    }
    pub fn of(places: &mut Places, functions: &[Function]) -> Self {
        let mut named = Named { numbers: Table::default(), all: Vec::new() };
        for b in functions.iter().flat_map(|one| &one.blocks) {
            for s in &b.body {
                named.see(places, s.f);
                named.see(places, s.to);
            }
            b.end.formulas().into_iter().for_each(|f| named.see(places, f));
        }
        named
    }
    fn empty(&self) -> Set {
        Set::new(self.all.len())
    }
    fn whole(&self) -> Set {
        let mut set = self.empty();
        (0..self.all.len() as u32).for_each(|n| set.add(n));
        set
    }
    fn add(&self, places: &mut Places, f: F, to: &mut Set) {
        for place in places.inputs(f).iter() {
            to.add(self.numbers[place]);
        }
    }
    pub fn places<'a>(&'a self, set: &'a Set) -> impl Iterator<Item = F> + 'a {
        set.numbers().map(|n| self.all[n as usize])
    }
}

/// What a function reads and writes, with everything it runs
#[derive(Clone)]
pub struct Summary {
    pub reads: Set,
    pub writes: Set,
}
pub fn summaries(places: &mut Places, functions: &[Function], named: &Named) -> HashMap<Id, Summary> {
    let mut all: HashMap<Id, Summary> = HashMap::new();
    let mut runs: Vec<(Id, Id)> = Vec::new();
    for Function { id, blocks, .. } in functions {
        let mut one = Summary { reads: named.empty(), writes: named.empty() };
        for b in blocks {
            for s in &b.body {
                runs.extend(s.runs.map(|other| (*id, other)));
                if s.is_wild {
                    (one.reads, one.writes) = (named.whole(), named.whole());
                }
                named.add(places, s.f, &mut one.reads);
                if let Some((list, key)) = places.all.cell(s.to) {
                    named.add(places, list, &mut one.reads);
                    named.add(places, key, &mut one.reads);
                }
                if let Some(n) = named.numbers.get(&s.to) {
                    one.writes.add(*n);
                }
            }
            b.end.formulas().into_iter().for_each(|f| named.add(places, f, &mut one.reads));
        }
        all.insert(*id, one);
    }
    let mut is_more = true;
    while is_more {
        is_more = false;
        for (id, other) in &runs {
            if let Some(Summary { reads, writes }) = all.get(other).filter(|_| id != other).cloned() {
                let one = all.get_mut(id).unwrap();
                is_more |= one.reads.join(&reads) | one.writes.join(&writes);
            }
        }
    }
    all
}

/// What is read before it is written, from the beginning of each block on
type Live = HashMap<Id, Set>;
/// What every function finds that has to be right, and what is read after it ended
pub struct Needs {
    pub live: HashMap<Id, Live>,
    pub needs: HashMap<Id, Set>,
    pub leaves: HashMap<Id, Set>,
}
/// What is read behind the end of a block. `at_end`: what is read after its function ended
pub fn after(places: &mut Places, named: &Named, end: &End, live: &Live, at_end: &Set) -> Set {
    match end {
        End::Choice { test, yes, no, .. } => {
            let mut out = after(places, named, yes, live, at_end);
            out.join(&after(places, named, no, live, at_end));
            named.add(places, *test, &mut out);
            out
        }
        End::Last(last) if last.is_back => at_end.clone(),
        End::Last(last) => {
            let mut out = last.go.and_then(|go| live.get(&go)).cloned().unwrap_or_else(|| named.empty());
            if let Some(f) = last.returns {
                named.add(places, f, &mut out);
            }
            out
        }
    }
}
fn over(places: &mut Places, named: &Named, s: &Statement, out: &mut Set, all: &mut Needs, tells: bool) {
    if let Some(run) = s.runs {
        if let Some(leaves) = all.leaves.get_mut(&run).filter(|_| tells) {
            leaves.join(out);
        }
        out.clear();
        if let Some(needs) = all.needs.get(&run) {
            out.join(needs);
        }
        return;
    }
    if places.all.is_fixed_place(s.to) {
        out.take(named.numbers[&s.to]);
    }
    if let Some(n) = s.flag.and_then(|flag| named.numbers.get(&flag)) {
        out.take(*n);
    }
    if s.is_wild {
        *out = named.whole();
    }
    named.add(places, s.f, out);
    if let Some((list, key)) = places.all.cell(s.to) {
        named.add(places, list, out);
        named.add(places, key, out);
    }
}
fn live_in(places: &mut Places, named: &Named, one: &Function, all: &mut Needs, at_end: &Set, tells: bool) -> Live {
    let mut live: Live = one.blocks.iter().map(|b| (b.id, named.empty())).collect();
    let mut is_more = true;
    while is_more {
        is_more = false;
        for b in one.blocks.iter().rev() {
            let mut out = after(places, named, &b.end, &live, at_end);
            for s in b.body.iter().rev() {
                over(places, named, s, &mut out, all, tells);
            }
            is_more |= live.get_mut(&b.id).unwrap().join(&out);
        }
    }
    live
}
/// A function of the VM needs what it reads itself and what is read after any of its calls.
pub fn liveness(places: &mut Places, functions: &[Function], named: &Named) -> Needs {
    let nothing = || functions.iter().map(|one| (one.id, named.empty())).collect();
    let mut all = Needs { live: HashMap::new(), needs: nothing(), leaves: nothing() };
    loop {
        let before = (all.needs.clone(), all.leaves.clone());
        for one in functions {
            let at_end = all.leaves[&one.id].clone();
            let live = live_in(places, named, one, &mut all, &at_end, true);
            if let Some(at_entry) = live.get(&one.entry) {
                all.needs.get_mut(&one.id).unwrap().join(at_entry);
            }
            all.live.insert(one.id, live);
        }
        if before == (all.needs.clone(), all.leaves.clone()) {
            return all;
        }
    }
}

/// What a function of the VM finds in registers and memory, and what it leaves there that is read afterwards. It shares
/// both with whoever calls it, so these are its parameters and results.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Interface {
    pub id: Id,
    pub takes: Vec<F>,
    pub gives: Vec<F>,
}
/// Of all but the first one, which nothing calls. The places are in the order of the program.
pub fn interfaces(places: &mut Places, functions: &[Function], main: Id) -> Vec<Interface> {
    let named = Named::of(places, functions);
    let mut all = liveness(places, functions, &named);
    let about = summaries(places, functions, &named);
    let mut out = Vec::new();
    for one in functions.iter().filter(|one| one.id != main) {
        let live = live_in(places, &named, one, &mut all, &named.empty(), false);
        let mut gives = all.leaves[&one.id].clone();
        gives.keep(&about[&one.id].writes);
        // What only has to survive the call is no parameter.
        let mut takes = live.get(&one.entry).cloned().unwrap_or_else(|| named.empty());
        takes.keep(&about[&one.id].reads);
        let [takes, gives] = [takes, gives].map(|set| named.places(&set).collect());
        out.push(Interface { id: one.id, takes, gives });
    }
    out
}
impl Needs {
    /// Leaves of what a function reads only that which its caller has to have right.
    pub fn trim(&self, about: &mut HashMap<Id, Summary>) {
        for (id, one) in about {
            one.reads.keep(&self.needs[id]);
        }
    }
}
