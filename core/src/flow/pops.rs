//! Lines that take the end off a list, written with pop() and push(). The same as `refills`, `pops` and `popsOf` in
//! src/decompile.js, where it says why each of them is right.

use super::{made_of, Block, Statement};
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::value::Val;
use std::collections::{HashMap, HashSet};

/// Not all of what these name is worked out.
const LAZY: [Kind; 4] = [Kind::CHOICE, Kind::BOTH, Kind::EITHER, Kind::PICK];
const CALLS: [Kind; 3] = [Kind::CALL, Kind::INVOKE, Kind::NEW];

pub fn word(all: &mut Formulas, text: &str) -> F {
    let text = all.word(text);
    all.constant(Val::Text(text))
}
pub fn length_of(all: &mut Formulas, list: F) -> F {
    let length = word(all, "length");
    all.make_as(Kind::CELL, &[Item::Formula(list), Item::Formula(length)])
}
pub fn cell(all: &mut Formulas, list: F, at: F) -> F {
    all.make_as(Kind::CELL, &[Item::Formula(list), Item::Formula(at)])
}
pub fn plus(all: &mut Formulas, a: F, n: f64) -> F {
    let n = all.number(n);
    all.make_as(Kind::ADD, &[Item::Formula(a), Item::Formula(n)])
}
fn pop_of(all: &mut Formulas, list: F) -> F {
    let pop = all.word("pop");
    all.make_as(Kind::CALL, &[Item::Value(Val::Text(pop)), Item::Formula(list)])
}
/// `n` for `of + n`
fn added(all: &Formulas, f: F, of: F) -> Option<f64> {
    let n = all.part(f, 1).filter(|_| all.is(f, Kind::ADD) && all.part(f, 0) == Some(of))?;
    all.as_number(n)
}

/// How far from the end of the list each entry lies that a formula reads, in the order in which it reads them. Nothing
/// if it does something else with the list, or does not read an entry each time.
pub fn taken_from(all: &Formulas, f: F, list: F, length: F) -> Option<Vec<f64>> {
    if f == list {
        return None;
    }
    if let Some((_, at)) = all.cell(f).filter(|(of, _)| *of == list) {
        return Some(vec![-added(all, at, length)?]);
    }
    if !all.walk(f).contains(&list) {
        return Some(Vec::new());
    }
    if LAZY.contains(&all.kind(f)) {
        return None;
    }
    let mut taken = Vec::new();
    for part in all.parts(f) {
        taken.extend(taken_from(all, part, list, length)?);
    }
    Some(taken)
}
/// Whether a call could run before an entry is read, unless the entry is what it gets
fn is_behind_call(all: &Formulas, f: F, list: F) -> bool {
    let is_entry = |g: F| all.cell(g).is_some_and(|(of, _)| of == list);
    let is_call = |g: F| CALLS.contains(&all.kind(g));
    let most = usize::from(is_call(f) && all.parts(f).any(is_entry));
    // What stands there twice is made twice.
    let has_call: HashSet<F> = all.within(f).into_iter().fold(HashSet::new(), |mut found, g| {
        if is_call(g) || all.parts(g).any(|part| found.contains(&part)) {
            found.insert(g);
        }
        found
    });
    let (mut open, mut calls) = (vec![f], 0);
    while let Some(g) = open.pop().filter(|_| calls <= most) {
        if has_call.contains(&g) {
            calls += usize::from(is_call(g));
            open.extend(all.parts(g));
        }
    }
    calls > most
}
/// `a.length -= 2` throws for a list with one entry. Each pop() for itself leaves an empty one as it is.
fn shorter(all: &mut Formulas, s: &Statement, list: F, length: F, next_id: &mut dyn FnMut() -> u32) -> Vec<Statement> {
    let less = all.part(s.f, 1).filter(|_| all.part(s.f, 0) == Some(length)).and_then(|n| all.as_number(n));
    let less = less.map_or(0.0, |n| -n);
    if less <= 0.0 || less.is_nan() {
        return vec![s.clone()];
    }
    let (to, f) = (all.make_as(Kind::UNUSED, &[]), pop_of(all, list));
    (0..less as usize).map(|_| Statement { id: next_id(), to, f, is_popped: false, ..s.clone() }).collect()
}
/// `a[a.length - 1] = x` that came from a pop() is a.pop() and a.push(x). The same for more of them,
/// `const b = a.pop(); a.push(a.pop() - b)`. `keeps` is called for a list that has other lines between by now: what
/// stands there is right only if it has as many entries as it had in the recording.
pub fn refills(
    all: &mut Formulas,
    body: &[Statement],
    helper: &mut dyn FnMut(&mut Formulas) -> F,
    next_id: &mut dyn FnMut() -> u32,
    keeps: &mut dyn FnMut(F),
) -> Vec<Statement> {
    let mut out = Vec::with_capacity(body.len());
    let mut n = 0;
    while n < body.len() {
        let s = &body[n];
        let cut = body.get(n + 1);
        n += 1;
        let Some((list, at)) = all.cell(s.to).filter(|_| s.is_popped && s.flag.is_none()) else {
            out.push(s.clone());
            continue;
        };
        let length = length_of(all, list);
        if at == word(all, "length") {
            out.extend(shorter(all, s, list, length, next_id));
            continue;
        }
        let from_end = added(all, at, length);
        let is_from_end = at == length || (all.is(at, Kind::ADD) && all.part(at, 0) == Some(length));
        let count = from_end.map_or(0.0, |n| -n);
        let rest = plus(all, length, 1.0 - count);
        let is_cut = count == 1.0 || cut.is_some_and(|cut| cut.flag.is_none() && cut.to == length && cut.f == rest);
        let taken = if count > 0.0 && is_cut { taken_from(all, s.f, list, length) } else { None };
        let Some(taken) = taken.filter(|taken| taken.iter().all(|k| *k <= count)) else {
            // #516: also one whose length was read before
            if is_from_end && count != 0.0
                || from_end.is_none() && all.as_number(at).is_none() && crate::repairs::are_on()
            {
                keeps(list);
            }
            out.push(s.clone());
            continue;
        };
        let mut addresses = vec![s.made_of.as_slice()];
        if count > 1.0 {
            n += 1;
            addresses.extend(cut.map(|cut| cut.made_of.as_slice()));
        }
        let from = made_of(&addresses);
        let mut put = |to: F, f: F| {
            out.push(Statement { id: next_id(), to, f, is_popped: false, made_of: from.clone(), ..s.clone() })
        };
        let pop = pop_of(all, list);
        let is_behind = is_behind_call(all, s.f, list);
        let last = count as usize;
        let is_in_turn =
            taken.len() == last && taken.iter().enumerate().all(|(m, k)| *k == (m + 1) as f64) && !is_behind;
        let mut values: HashMap<usize, F> = HashMap::new(); // How far from the end -> what stands for that entry
        for k in 1..=last {
            let times = taken.iter().filter(|m| **m == k as f64).count();
            if is_in_turn || (k == last && times == 1 && !is_behind) {
                values.insert(k, pop);
            } else {
                let to = if times > 0 { helper(all) } else { all.make_as(Kind::UNUSED, &[]) };
                values.insert(k, to);
                put(to, pop);
            }
        }
        let f = all.change(s.f, |all, g| {
            let from = all.cell(g).filter(|(of, _)| *of == list).and_then(|(_, at)| added(all, at, length));
            from.and_then(|n| values.get(&(-n as usize))).copied().unwrap_or(g)
        });
        put(cell(all, list, length), f);
        let more = plus(all, length, 1.0);
        put(length, more);
    }
    out
}

/// `Math.max(a.length - 1, 0)`: how long a list is behind a pop()
fn is_length_behind(all: &mut Formulas, f: F) -> bool {
    if !all.is(f, Kind::CALL) || all.items(f).len() != 4 || all.name(f, 0).as_deref() != Some("max") {
        return false;
    }
    let (length, nothing) = (word(all, "length"), all.number(0.0));
    let [.., Item::Formula(less), Item::Formula(least)] = *all.items(f) else { return false };
    let of = all.part(less, 0).filter(|_| all.is(less, Kind::ADD));
    let is_moved = all.part(less, 1).is_some_and(|n| all.as_number(n).is_some());
    least == nothing && is_moved && of.and_then(|of| all.cell(of)).is_some_and(|(_, key)| key == length)
}
/// Which lists pop() may be written for
pub struct Pops {
    tests: Vec<F>,
    /// Lists that get an entry further in than their end
    inside: HashSet<F>,
    statements: Vec<(F, F)>,
    known: HashMap<F, bool>,
}
impl Pops {
    pub fn of<'a>(all: &Formulas, blocks: impl Iterator<Item = &'a Block> + Clone) -> Self {
        let tests = blocks.clone().flat_map(|b| b.end.tests()).collect();
        let statements: Vec<(F, F)> = blocks.flat_map(|b| &b.body).map(|s| (s.to, s.f)).collect();
        let inside = statements.iter().filter_map(|(to, _)| {
            let (list, at) = all.cell(*to)?;
            let n = all.part(at, 1).filter(|_| all.is(at, Kind::ADD))?;
            all.as_number(n).filter(|n| *n < 0.0).map(|_| list)
        });
        Self { tests, inside: inside.collect(), statements, known: HashMap::new() }
    }
    pub fn is_safe(&mut self, all: &mut Formulas, list: F) -> bool {
        if let Some(known) = self.known.get(&list) {
            return *known;
        }
        let length = length_of(all, list);
        let is_asked = self.tests.iter().any(|f| asks(all, *f, length));
        let is_safe = is_asked || !(self.inside.contains(&list) || self.is_used(all, list, length));
        self.known.insert(list, is_safe);
        is_safe
    }
    fn is_used(&self, all: &mut Formulas, list: F, length: F) -> bool {
        let parts = self.statements.iter().filter(|(to, _)| *to != length).flat_map(|(to, f)| [*to, *f]);
        let mut seen = HashSet::new();
        parts.into_iter().any(|f| calculates(all, f, list, length, &mut seen))
    }
}
/// An entry that is found with the length, `a[a.length - 1]`, does not ask for it.
fn asks(all: &Formulas, f: F, length: F) -> bool {
    let (mut open, mut seen) = (vec![f], HashSet::new());
    while let Some(g) = open.pop() {
        if g == length {
            return true;
        }
        if seen.insert(g) && !all.is(g, Kind::CELL) {
            open.extend(all.parts(g));
        }
    }
    false
}
/// Also not as an entry: behind both ends of a list is nothing.
fn calculates(all: &mut Formulas, f: F, list: F, length: F, seen: &mut HashSet<F>) -> bool {
    let mut open = vec![f];
    while let Some(g) = open.pop() {
        if !seen.insert(g) || is_length_behind(all, g) {
            continue;
        }
        if added(all, g, length).is_some_and(|n| n < 0.0) {
            return true;
        }
        let is_entry = all.cell(g).is_some_and(|(of, _)| of == list);
        open.extend(all.parts(g).enumerate().filter(|(n, _)| !(is_entry && *n == 1)).map(|(_, part)| part));
    }
    false
}

/// `list.length = list.length - 1`, and the list
fn is_shorter(all: &mut Formulas, s: &Statement) -> Option<F> {
    let (list, at) = all.cell(s.to).filter(|_| s.push.is_none() && s.flag.is_none())?;
    let is_less = at == word(all, "length") && added(all, s.f, s.to) == Some(-1.0);
    Some(list).filter(|_| is_less)
}
/// `x = a[a.length - 1]; a.length = a.length - 1` is x = a.pop().
pub fn pops(all: &mut Formulas, body: Vec<Statement>, is_safe: &mut Pops) -> Vec<Statement> {
    let mut out: Vec<Statement> = Vec::with_capacity(body.len());
    for s in body {
        let Some(list) = is_shorter(all, &s).filter(|list| is_safe.is_safe(all, *list)) else {
            out.push(s);
            continue;
        };
        let (entry, f) = (cell(all, list, s.f), pop_of(all, list));
        let is_last = |last: &&mut Statement| {
            last.push.is_none() && last.flag.is_none() && last.f == entry && !all.walk(last.to).contains(&list)
        };
        if let Some(last) = out.last_mut().filter(is_last) {
            last.f = f;
            last.made_of = made_of(&[&last.made_of, &s.made_of]);
        } else {
            out.push(Statement { to: all.make_as(Kind::UNUSED, &[]), f, ..s });
        }
    }
    out
}
