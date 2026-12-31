//! Several statements that say one thing: a choice between two values, and a list that is only filled for a call.

use super::order::{join, reachable, ways_into};
use super::places::Places;
use super::{made_of, Block, End, Function, Id, Statement};
use crate::formula::kind::Kind;
use crate::formula::{Item, F};
use crate::value::Val;
use std::collections::HashMap;

/// Parts of both sides of a choice that becomes one statement
const LARGE: u64 = 40;
/// Entries of a list that become arguments
const MOST_ARGUMENTS: usize = 64;

/// How often a place is named in all blocks
#[derive(Clone, Copy, Default)]
struct InAll {
    in_bodies: u64,
    in_ends: u64,
}
impl Places<'_> {
    /// Everything that makes blocks shorter, until nothing changes any more. Gives what has to be right at the
    /// beginning.
    pub fn shortest(
        &mut self,
        functions: &mut [Function],
        main: Id,
        takes: &HashMap<Id, Vec<F>>,
        next_id: &mut dyn FnMut() -> u32,
    ) -> Vec<F> {
        loop {
            let live = self.shorten(functions, main, takes);
            let mut is_changed = false;
            for one in functions.iter_mut() {
                is_changed |= self.gather_arguments(&mut one.blocks);
                is_changed |= self.call_directly(&mut one.blocks);
            }
            for one in functions.iter_mut() {
                if self.gather_choices(&mut one.blocks, one.entry, next_id) {
                    one.blocks = join(reachable(std::mem::take(&mut one.blocks), one.entry), one.entry);
                    is_changed = true;
                }
            }
            if !is_changed {
                return live;
            }
        }
    }
    /// `if (a) x = b; else x = c;` is one statement, whatever instructions it was made of. Gives whether it found any.
    /// `next_id`: of a statement
    pub fn gather_choices(&mut self, blocks: &mut [Block], entry: Id, next_id: &mut dyn FnMut() -> u32) -> bool {
        let into = ways_into(blocks, entry);
        let numbers: HashMap<Id, usize> = blocks.iter().enumerate().map(|(n, b)| (b.id, n)).collect();
        let mut is_changed = false;
        for n in 0..blocks.len() {
            let End::Choice { test, yes, no, made_of: from } = &blocks[n].end else { continue };
            // What a side does besides going on: one value for one place
            let side = |end: &End| -> Option<(Statement, Id)> {
                let go = end.go().filter(|go| into[go] == 1 && *go != entry)?;
                let b = &blocks[*numbers.get(&go)?];
                let [s] = &b.body[..] else { return None };
                let goes = b.end.go().filter(|goes| *goes != b.id)?;
                (s.is_plain() && self.all.is_fixed_place(s.to)).then(|| (s.clone(), goes))
            };
            if yes.go().is_none() || yes.go() == no.go() {
                continue;
            }
            let (Some((a, goes)), Some((c, other))) = (side(yes), side(no)) else { continue };
            if goes != other || a.to != c.to || self.all.size(a.f).saturating_add(self.all.size(c.f)) > LARGE {
                continue;
            }
            let (kind, parts) = match *test {
                test if test == c.f => (Kind::BOTH, vec![test, a.f]),
                test if test == a.f => (Kind::EITHER, vec![test, c.f]),
                test => (Kind::CHOICE, vec![test, a.f, c.f]),
            };
            let f = self.all.make_as(kind, &parts.into_iter().map(Item::Formula).collect::<Vec<_>>());
            let from = made_of(&[from, &a.made_of, &c.made_of]);
            blocks[n].body.push(Statement { id: next_id(), f, made_of: from, ..a });
            blocks[n].end = End::to(goes);
            is_changed = true;
        }
        is_changed
    }

    /// Arguments that are put into a new array for apply(), or for `f(...list)`, become the arguments of a call. Gives
    /// whether it changed anything; the entries of such an array are then like variables.
    pub fn gather_arguments(&mut self, blocks: &mut [Block]) -> bool {
        let mut is_changed = false;
        let mut uses = self.uses_of_helpers(blocks);
        for n in 0..blocks.len() {
            for id in blocks[n].body.iter().map(|s| s.id).collect::<Vec<_>>() {
                let Some(at) = blocks[n].body.iter().position(|s| s.id == id) else { continue };
                let list = blocks[n].body[at].to;
                let Some((user, passed)) = self.passed(blocks, n, at, uses.get(&list).copied()) else { continue };
                match user {
                    Some(user) => blocks[n].body[user].f = passed,
                    None => {
                        if let End::Last(last) = &mut blocks[n].end {
                            last.returns = Some(passed);
                        }
                    }
                }
                blocks[n].body.remove(at);
                self.own.insert(list);
                is_changed = true;
                uses = self.uses_of_helpers(blocks);
            }
        }
        is_changed
    }
    /// How often each variable that the decompiler made itself is used
    fn uses_of_helpers(&mut self, blocks: &[Block]) -> HashMap<F, InAll> {
        let mut all: HashMap<F, InAll> = HashMap::new();
        let mut see = |places: &mut Self, f: F, is_end: bool| {
            for place in places.inputs(f).iter().filter(|place| places.all.is(**place, Kind::VAR)) {
                let times = places.all.count(f, *place);
                let one = all.entry(*place).or_default();
                let sum = if is_end { &mut one.in_ends } else { &mut one.in_bodies };
                *sum = sum.saturating_add(times);
            }
        };
        for b in blocks {
            for s in &b.body {
                see(self, s.f, false);
                see(self, s.to, false);
            }
            b.end.formulas().into_iter().for_each(|f| see(self, f, true));
        }
        all
    }
    /// Which statement passes the list on that is made at `at`, or none if the end of the block does, and how it reads
    /// with arguments
    fn passed(&mut self, blocks: &[Block], n: usize, at: usize, uses: Option<InAll>) -> Option<(Option<usize>, F)> {
        let b = &blocks[n];
        let Statement { to: list, f: made, .. } = b.body[at];
        let is_list = self.all.is(made, Kind::FRESH) || self.is_call_of(made, "Array");
        if !is_list || !self.is_helper(list) {
            return None;
        }
        let user = (at + 1..b.body.len()).find(|k| self.count(b.body[*k].f, list) > 0);
        let returns = if let End::Last(last) = &b.end { last.returns } else { None };
        let whole = user.map_or(returns, |user| Some(b.body[user].f))?;
        let mut entries: Vec<(F, F)> = Vec::new(); // The place and its key
        for (k, o) in b.body.iter().enumerate().skip(at + 1) {
            let Some((_, key)) = self.all.cell(o.to).filter(|(of, _)| *of == list) else { continue };
            if self.all.as_number(key).is_none() || self.count(o.f, list) > 0 {
                continue;
            }
            if user.is_some_and(|user| k >= user) {
                return None;
            }
            entries.push((o.to, key));
        }
        let length = self.length_of_new(made, &entries)?;
        if !self.all.within(whole).into_iter().any(|g| self.passes(g, list)) {
            return None;
        }
        // Where it is made, filled and passed on, and nowhere else
        let InAll { in_bodies, in_ends } = uses?;
        if in_bodies.saturating_add(in_ends) != entries.len() as u64 + 2 || in_ends != u64::from(user.is_none()) {
            return None;
        }
        let args: Vec<Item> = (0..length)
            .map(|n| {
                let key = self.all.number(n as f64);
                let entry = self.all.make_as(Kind::CELL, &[Item::Formula(list), Item::Formula(key)]);
                let is_filled = entries.iter().any(|(place, _)| *place == entry);
                Item::Formula(if is_filled { entry } else { self.all.constant(Val::Undefined) })
            })
            .collect();
        let users: Vec<F> = self.all.within(whole).into_iter().filter(|g| self.passes(*g, list)).collect();
        let passed = self.all.change(whole, |all, g| {
            if !users.contains(&g) {
                return g;
            }
            let items = all.items(g).to_vec();
            if all.part(g, items.len() - 1) == Some(list) {
                return all.make_as(Kind::INVOKE, &[&items[1..3], &args].concat()); // apply()
            }
            all.make_as(all.kind(g), &[&items[..items.len() - 1], &args].concat())
        });
        Some((user, passed))
    }
    fn is_call_of(&self, f: F, name: &str) -> bool {
        self.all.is(f, Kind::CALL) && self.all.own_name(f).is_some_and(|word| self.all.is_word(word, name))
    }
    /// `f.apply(this, list)` or `f(...list)`
    fn passes(&self, g: F, list: F) -> bool {
        let Some(last) = self.all.items(g).len().checked_sub(1).and_then(|n| self.all.part(g, n)) else { return false };
        if last == list {
            return self.is_call_of(g, "apply") && self.all.items(g).len() == 4;
        }
        let is_spread = self.all.is(last, Kind::SPREAD) && self.all.part(last, 0) == Some(list);
        is_spread && (self.all.is(g, Kind::INVOKE) || self.is_call_of(g, "call"))
    }
    /// How long a new list is that is only filled and then passed on: `new Array(3)`, or `[]` with an entry at each
    /// place
    fn length_of_new(&self, f: F, entries: &[(F, F)]) -> Option<usize> {
        if self.all.is(f, Kind::CALL) {
            let length = self.all.part(f, 2).filter(|_| self.all.items(f).len() == 3)?;
            let length = self.all.as_number(length)?;
            let is_length = length >= 0.0 && length.fract() == 0.0 && length <= MOST_ARGUMENTS as f64;
            return is_length.then_some(length as usize);
        }
        let is_array = self.all.own_name(f).is_some_and(|word| self.all.is_word(word, "array"));
        if !is_array || self.all.items(f).len() > 1 || entries.len() > MOST_ARGUMENTS {
            return None;
        }
        let mut keys: Vec<f64> = entries.iter().filter_map(|(_, key)| self.all.as_number(*key)).collect();
        keys.sort_by(f64::total_cmp);
        keys.dedup();
        keys.iter().enumerate().all(|(n, key)| *key == n as f64).then_some(keys.len())
    }
}
