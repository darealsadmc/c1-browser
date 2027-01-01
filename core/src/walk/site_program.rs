//! From a call that looks like the dispatcher of a VM back to the list that its choice was read from.
//!
//! Formulas for a whole trace of millions of steps take minutes, and the search in dispatch.rs forgets them at every
//! loop head, so an opcode that a loop puts together from bits has no origin there. Here only the way to a few of the
//! calls is walked with formulas: steps.rs gives what every place held at the beginning of a stretch, and the walk goes
//! on from there without forgetting anything until the call.
//!
//! Ways that overlap need a walk each.

use super::code::Slot;
use super::dispatch::Trace;
use super::eyes::Eyes;
use super::formula::number;
use super::node::{Op, N, NONE};
use super::state::{Settings, State};
use crate::fault::Fault;
use std::collections::{HashMap, HashSet};

const LONGEST: u64 = 200_000; // Steps that are walked for one call
const MOST_NODES: usize = 50_000;
const UNITS: [f64; 6] = [1.0, 2.0, 4.0, 8.0, 16.0, 32.0]; // Numbers of the position for one entry of the list
const NEAR: f64 = 8.0; // Entries that may lie between the position and what is read, at most
const MOST: f64 = 0.9;
const HALF: f64 = 0.5;

/// Where the way to a call begins, and how many calls of the same place come before it
#[derive(Clone, Copy)]
pub(super) struct Start {
    /// How many steps there were before
    pub step: u64,
    pub passed: u32,
}
/// One of the calls, with the numbers of that moment by the place that holds them
pub(super) struct Sample {
    pub target: u32,
    pub near: Start,
    pub wide: Start,
    pub now: u64,
    pub values: HashMap<u32, f64>,
}
pub struct List {
    pub id: u32,
    pub kind: String,
    pub tried: usize,
    pub calls: usize,
    pub addresses: usize,
    pub first: f64,
    pub last: f64,
    /// How many numbers of the position there are for one entry
    pub unit: f64,
    pub fits: usize,
}
/// The numbers at which a list was read for one value
struct Read {
    list: u32,
    kind: String,
    addresses: Vec<f64>,
}
struct Way {
    sample: usize,
    start: Start,
    now: u64,
    target: u32,
}
/// Follows some ways that do not overlap, in the order in which they come
struct Follows<'w> {
    site: (u32, u32), // The place of the function in `Code`, and the offset
    ways: &'w [Way],
    next: usize,
    left: Option<u32>, // Calls to pass, while a way is followed
    found: Vec<(usize, Vec<Read>)>,
}
impl Follows<'_> {
    fn take(&mut self, s: &mut State, slot: Slot) {
        let Way { sample, target, .. } = self.ways[self.next];
        let Some(register) = s.top().and_then(|f| f.register(slot)).copied() else { return };
        if s.id_of(s.v(register.node)) == Some(target) {
            // What was there before the way began has no origin.
            let node = if s.is_old(register.epoch) { NONE } else { register.node };
            self.found.push((sample, reads_of(s, node)));
        }
    }
}
impl Eyes for Follows<'_> {
    fn at(&mut self, s: &mut State) {
        let Some(Way { start, now, .. }) = self.ways.get(self.next) else { return };
        if self.left.is_none() && s.steps == start.step + 1 {
            s.cut();
            self.left = Some(start.passed);
        }
        let Some(left) = self.left else { return };
        let Some((code, i)) = s.top().and_then(|f| Some((f.code, f.last?))) else { return };
        let is_call = (code, i.offset) == self.site;
        if is_call && left > 0 {
            self.left = Some(left - 1);
        } else if is_call || s.steps > now + 1 {
            if is_call {
                if let Ok(slot) = s.code.functions[code as usize].register(&i, 0) {
                    self.take(s, slot);
                }
            }
            self.left = None;
            self.next += 1;
        }
    }
    fn head(&mut self, s: &mut State, _: u32) {
        if self.left.is_none() {
            s.cut();
        }
    }
}
fn reads_of(s: &State, node: N) -> Vec<Read> {
    let mut out: Vec<Read> = Vec::new();
    let mut done = HashSet::new();
    let mut left = vec![node];
    while let Some(one) = left.pop().filter(|_| done.len() < MOST_NODES) {
        if one == NONE || !done.insert(one) {
            continue;
        }
        let node = s.nodes.get(one);
        left.extend(s.nodes.args(one));
        left.push(node.from);
        left.extend(s.nodes.call(one).map(|call| call.callee));
        if node.op != Op::Cell {
            continue;
        }
        let [list, address] = [s.nodes.arg(one, 0), s.nodes.arg(one, 1)];
        let (Some(id), Some(at)) = (s.id_of(s.v(list)), number(s.v(address))) else { continue };
        if s.nodes.get(address).op == Op::Const {
            continue;
        }
        let known = out.iter().position(|read| read.list == id).unwrap_or_else(|| {
            let kind = s.object(s.v(list)).map_or("text", |o| s.words.text(o.what_word)).to_string();
            out.push(Read { list: id, kind, addresses: Vec::new() });
            out.len() - 1
        });
        if !out[known].addresses.contains(&at) {
            out[known].addresses.push(at);
        }
    }
    out
}

/// A list, and for each call that hangs on it at which addresses, and the position then
struct Pairs {
    list: u32,
    kind: String,
    all: Vec<(Vec<f64>, Option<f64>)>,
}
impl Pairs {
    fn first(&self) -> f64 {
        self.all.iter().flat_map(|(addresses, _)| addresses).copied().fold(f64::INFINITY, f64::min)
    }
    fn last(&self) -> f64 {
        self.all.iter().flat_map(|(addresses, _)| addresses).copied().fold(f64::NEG_INFINITY, f64::max)
    }
    // How a position tells the address, `address = position / unit`, and in how many calls. Both have to move, and by
    // more than a program could reach from one place.
    fn relation(&self) -> Option<(f64, usize)> {
        if self.last() - self.first() <= NEAR {
            return None;
        }
        let least = self.all.len() as f64 * MOST;
        let known = || self.all.iter().filter_map(|(addresses, position)| Some((addresses, (*position)?)));
        if (known().count() as f64) < least {
            return None;
        }
        let mut best = (UNITS[0], 0);
        for unit in UNITS {
            let is_near = |(all, position): &(&Vec<f64>, f64)| {
                all.iter().any(|address| (address - (position / unit).floor()).abs() <= NEAR)
            };
            let count = known().filter(is_near).count();
            if count > best.1 {
                best = (unit, count);
            }
        }
        (best.1 as f64 >= least).then_some(best)
    }
}

/// The list that most of these calls of `site` depend on, or nothing. `place` holds the position.
pub(super) fn list_behind(
    trace: &mut Trace,
    site: (u32, u32),
    samples: &[Sample],
    place: u32,
) -> Result<Option<List>, Fault> {
    let Some(code) = trace.code.by_number.get(&site.0).copied() else { return Ok(None) };
    // Most loops read the opcode in the same round as they call its handler, and some in the one before.
    for start in [|sample: &Sample| sample.near, |sample: &Sample| sample.wide] {
        let found = follow(trace, (code, site.1), samples, start)?;
        let mut lists: Vec<Pairs> = Vec::new();
        for (sample, reads) in found {
            for Read { list, kind, addresses } in reads {
                let known = lists.iter().position(|pairs| pairs.list == list).unwrap_or_else(|| {
                    lists.push(Pairs { list, kind, all: Vec::new() });
                    lists.len() - 1
                });
                lists[known].all.push((addresses, samples[sample].values.get(&place).copied()));
            }
        }
        let usual = lists.iter().filter(|pairs| pairs.all.len() as f64 >= samples.len() as f64 * HALF);
        let Some((pairs, (unit, fits))) = usual.filter_map(|pairs| Some((pairs, pairs.relation()?))).next() else {
            continue;
        };
        let addresses: HashSet<u64> = pairs.all.iter().flat_map(|(all, _)| all).map(|x| (x + 0.0).to_bits()).collect();
        return Ok(Some(List {
            id: pairs.list,
            kind: pairs.kind.clone(),
            tried: samples.len(),
            calls: pairs.all.len(),
            addresses: addresses.len(),
            first: pairs.first(),
            last: pairs.last(),
            unit,
            fits,
        }));
    }
    Ok(None)
}
// What each of these calls read, in their order
fn follow(
    trace: &mut Trace,
    site: (u32, u32),
    samples: &[Sample],
    start: fn(&Sample) -> Start,
) -> Result<Vec<(usize, Vec<Read>)>, Fault> {
    let ways = samples.iter().enumerate().map(|(n, one)| Way {
        sample: n,
        start: start(one),
        now: one.now,
        target: one.target,
    });
    let mut left: Vec<Way> = ways.filter(|way| way.now - way.start.step <= LONGEST).collect();
    left.sort_by_key(|way| way.start.step);
    let mut found = Vec::new();
    while !left.is_empty() {
        let mut end = 0;
        let is_apart = |way: &mut Way| {
            let is_behind = way.start.step >= end;
            if is_behind {
                end = way.now + 1;
            }
            is_behind
        };
        let ways: Vec<Way> = left.extract_if(.., is_apart).collect();
        let eyes = Follows { site, ways: &ways, next: 0, left: None, found: Vec::new() };
        let more =
            trace.walk(&Settings::default(), eyes, end + 1, |_| {}, |eyes, _, _| std::mem::take(&mut eyes.found))?;
        found.extend(more);
    }
    found.sort_by_key(|(sample, _)| *sample);
    Ok(found)
}
