//! What a VM did over all its steps, for pictures: where its program stood, when each value was written, and which
//! address followed which. What src/vm-desk.js worked out of the states itself.

use super::held::{View, LONG, UNSEEN};
use super::out::{Out, Record};
use crate::formula::Formulas;
use std::collections::{BTreeSet, HashMap, HashSet};

const CELLS: usize = 5000; // Rows of one answer
/// The slot for the values of all roles that were ever written
const EVERY: &str = "*";

/// The steps from one to before another, in so many columns
pub struct Columns {
    pub wide: usize,
    pub from: usize,
    pub to: usize,
}
/// For every step the place of its address among all addresses in their order, and how many there are
pub(super) type Ranks = (Vec<u32>, usize);

impl View {
    /// The run whose code the code of this one belongs to: the one that no other one started
    fn top_of(&self, mut run: usize) -> usize {
        while let Some(caller) = &self.moments.lifted.runs[run].caller {
            run = caller.run;
        }
        run
    }
    fn ranks(&mut self) -> &Ranks {
        let states = &self.moments.held().states;
        self.ranks.get_or_insert_with(|| {
            let addresses: Vec<f64> = (0..states.len()).map(|n| states.address(n) + 0.0).collect();
            let mut all = addresses.clone();
            all.sort_unstable_by(f64::total_cmp);
            all.dedup();
            let place = |pc: &f64| all.partition_point(|other| other.total_cmp(pc).is_lt()) as u32;
            (addresses.iter().map(place).collect(), all.len())
        })
    }
    /// The lowest and the highest address of each column, as places among all that ran
    pub fn course(&mut self, of: &Columns) -> Out {
        let (ranks, size) = self.ranks();
        let to = of.to.min(ranks.len());
        let from = of.from.min(to);
        let columns = of.wide.min(to - from);
        let (mut low, mut high) = (vec![*size; columns], vec![0; columns]);
        for n in from..to {
            let (x, at) = ((n - from) * columns / (to - from), ranks[n] as usize);
            (low[x], high[x]) = (low[x].min(at), high[x].max(at));
        }
        let all = Record::default().with("from", from).with("to", to).with("size", *size);
        all.with("low", Out::list(low)).with("high", Out::list(high)).into()
    }
    /// When the values of a role were written: a row for each cell with its last value, and in which of the columns
    /// that was. `run`: the one whose list it is, from 0
    pub fn cells(&self, all: &mut Formulas, slot: &str, run: usize, of: &Columns) -> Out {
        let states = &self.moments.held().states;
        let first = (0..states.len()).find(|n| states.run(*n) as usize == run).unwrap_or(0);
        let mut ids = Vec::new();
        if slot == EVERY {
            let mut once = HashSet::new(); // Two roles can be the same list.
            for role in &self.roles {
                let own = self.places_of(all, &role.slot, first);
                ids.extend(own.into_iter().filter(|id| states.times_written(*id) > 0 && once.insert(*id)));
            }
        } else {
            ids = self.places_of(all, slot, first);
        }
        ids.retain(|id| !all.written(states.places()[*id as usize].name.key).ends_with(".length"));
        let (count, mut rows) = (ids.len(), Vec::new());
        for id in ids.into_iter().take(CELLS) {
            let (mut parts, mut begin, mut end) = (BTreeSet::new(), None, None);
            for write in states.history(id) {
                if (of.from..of.to).contains(&write.step) {
                    parts.insert((write.step - of.from) * of.wide / (of.to - of.from));
                }
                begin = begin.or(Some(write.step));
                end = Some(write.step);
            }
            let value = match states.end(id) {
                Some(v) => self.show(all, v, LONG),
                None => UNSEEN.encode_utf16().collect(),
            };
            let row = self.describe(all, id).with("writes", states.times_written(id)).with("begin", begin);
            rows.push(row.with("end", end).with("value", value).with("parts", Out::list(parts)));
        }
        let out = Record::default().with("slot", slot).with("wide", of.wide).with("from", of.from).with("to", of.to);
        out.with("rows", Out::list(rows)).with("all", count).into()
    }
    /// The next step at an address after this one, from the beginning again when there is none
    pub fn next_at(&self, address: f64, n: usize) -> usize {
        let states = &self.moments.held().states;
        let mut others = (1..=states.len()).map(|k| (n + k) % states.len());
        others.find(|at| states.address(*at) == address).unwrap_or(n)
    }
    /// The steps before and after this one at the same address, the address that it went to, and the run on top
    pub fn around(&self, n: usize) -> Option<Out> {
        let states = &self.moments.held().states;
        if n >= states.len() {
            return None;
        }
        let here = states.address(n);
        let later = std::iter::successors(states.next(n), |at| states.next(*at));
        let after = later.into_iter().find(|at| states.address(*at) == here);
        let out = Record::default().with("top", self.top_of(states.run(n) as usize) + 1);
        let out = out.with("before", states.last_here(n)).with("after", after);
        Some(out.with("to", states.next(n).map(|next| states.address(next))).into())
    }
    /// How often a step at one address was followed by one at another, in this run and all that it started: the first
    /// address, and `[from, to, times]`
    pub fn followed(&self, run: usize) -> Out {
        let states = &self.moments.held().states;
        let (mut ways, mut place) = (Vec::<(f64, f64, usize)>::new(), HashMap::new());
        let (mut entry, mut tops) = (None, HashMap::new());
        let top = self.top_of(run);
        for n in 0..states.len() {
            let run = states.run(n) as usize;
            if *tops.entry(run).or_insert_with(|| self.top_of(run)) != top {
                continue;
            }
            let from = states.address(n);
            entry = entry.or(Some(from));
            let Some(to) = states.next(n).map(|next| states.address(next)) else { continue };
            let at = *place.entry((from.to_bits(), to.to_bits())).or_insert_with(|| {
                ways.push((from, to, 0));
                ways.len() - 1
            });
            ways[at].2 += 1;
        }
        let way = |(from, to, n): (f64, f64, usize)| Record::default().with("from", from).with("to", to).with("n", n);
        let out = Record::default().with("run", top + 1).with("entry", entry);
        out.with("followed", Out::list(ways.into_iter().map(way))).into()
    }
}
