//! What a function of the language did to a list: src/list-changes.js. The trace shows such a call and not what it
//! wrote. That follows from what was in the list and what the function was given, or nobody knows it until the list is
//! read again.

use super::node::{Call, Op, N, NONE};
use super::place::{Holder, Key, Place, Table, LENGTH};
use super::state::{State, MOST_WHOLE};
use super::words::What;
use crate::value::Val;
use std::collections::HashMap;

/// So many entries are written one by one when a list gets shorter.
pub const MOST_GONE: f64 = 1000.0;
const MOST: f64 = 2_000_000.0; // Entries that are worked out for one VM. A program can take each number with shift()

/// What a place holds, or nothing if that is not known until it is read again
pub type Known = Option<Val>;
type Entries = Vec<(Val, Known)>;

pub struct Change {
    pub id: Holder,
    pub name: String,
    pub before: Entries,
    /// Without it nothing is known of the whole object any more.
    pub after: Option<Entries>,
}
#[derive(Default)]
struct Now {
    cells: HashMap<Key, Known>,
    /// Whether nothing else is known
    is_lost: bool,
}
pub struct ListChanges {
    now: Table<Holder, Now>, // Objects that were changed so
    // Typed array -> how long it was made, with 0 in every place. Not if others can write to its memory.
    sizes: Table<Holder, f64>,
    left: f64,
}
impl Default for ListChanges {
    fn default() -> Self {
        ListChanges { now: Table::default(), sizes: Table::default(), left: MOST }
    }
}
struct Called {
    method: String,
    list: Val,
    /// Nothing if it is not known
    given: Option<Vec<Known>>,
}

fn is_method(name: &str) -> bool {
    matches!(name, "copyWithin" | "fill" | "reverse" | "set" | "shift" | "sort" | "splice" | "unshift")
}
fn v_of(s: &State, n: N) -> Val {
    if n == NONE {
        Val::Undefined
    } else {
        s.v(n)
    }
}
fn is_known(v: Known) -> bool {
    v.is_some_and(|v| !v.is_other())
}
fn plain(v: Known) -> Option<Val> {
    v.filter(|v| v.is_plain() && !matches!(v, Val::Thing(_)))
}
fn whole(v: Known) -> Option<f64> {
    match v {
        Some(Val::Number(x)) if x.is_finite() && x.fract() == 0.0 => Some(x),
        _ => None,
    }
}
fn at_number(entries: impl IntoIterator<Item = (f64, Known)>) -> Entries {
    entries.into_iter().map(|(n, v)| (Val::Number(n), v)).collect()
}
// As a function of the language reads an index: from the end if it is below 0.
fn index_of(s: &mut State, v: Known, length: f64, otherwise: f64) -> f64 {
    let Some(v) = v.filter(|v| !matches!(v, Val::Undefined)) else { return otherwise };
    let n = s.texts.number_of(v).trunc();
    let n = if n.is_nan() { 0.0 } else { n };
    if n < 0.0 {
        (length + n).max(0.0)
    } else {
        n.min(length)
    }
}

impl ListChanges {
    /// A read or a write that the trace shows
    pub fn saw(&mut self, s: &mut State, object: Val, key: Val, v: Val) {
        let Some(id) = s.id_of(object) else { return };
        let Some(key) = s.key(key) else { return };
        if self.sizes.contains_key(&id) && s.keys.text_of(key) == "buffer".encode_utf16().collect::<Vec<_>>() {
            self.sizes.remove(&id);
        }
        if let Some(now) = self.now.get_mut(&id) {
            now.cells.insert(key, Some(v));
        }
    }
    /// A list that got shorter, seen in the trace: what lay between the two lengths is gone.
    pub fn shortened(&mut self, s: &mut State, id: Holder, now: f64, was: f64) {
        let Some(known) = self.now.get_mut(&id) else { return };
        if was - now > MOST_GONE {
            *known = Now { is_lost: true, ..Now::default() };
            return;
        }
        let mut n = now;
        while n < was {
            if let Some(key) = s.key(Val::Number(n)) {
                known.cells.insert(key, Some(Val::Undefined));
            }
            n += 1.0;
        }
    }
    fn at(&self, s: &mut State, id: Holder, key: Val) -> Known {
        let name = s.key(key)?;
        let now = self.now.get(&id);
        if let Some(v) = now.and_then(|now| now.cells.get(&name)) {
            return *v;
        }
        if now.is_some_and(|now| now.is_lost) {
            return None;
        }
        if let Some(held) = s.held_now(Place::new(id, name)) {
            return Some(held.v);
        }
        let size = self.sizes.get(&id)?;
        (s.texts.number_of(key) < *size).then_some(Val::Number(0.0))
    }
    fn entry(&self, s: &mut State, list: Val, n: f64) -> Known {
        let id = s.id_of(list)?;
        self.at(s, id, Val::Number(n))
    }
    fn length_of(&self, s: &mut State, list: Val) -> Option<f64> {
        let id = s.id_of(list)?;
        let known = s.length_of(list).or_else(|| self.sizes.get(&id).copied());
        whole(match known {
            Some(length) => Some(Val::Number(length)),
            None => {
                let length = s.slot(LENGTH);
                self.at(s, id, length)
            }
        })
    }

    /// What lies in a list that such a function changed, as far as it is known
    pub fn left_in(&self, s: &mut State, list: Val) -> Vec<(Place, Val)> {
        let Some(id) = s.id_of(list).filter(|id| self.now.contains_key(id)) else { return Vec::new() };
        let length = self.length_of(s, list).map_or(0, |length| length as usize).min(MOST_WHOLE);
        let entry = |n| Some((Place::new(id, s.key(Val::Number(n as f64))?), self.entry(s, list, n as f64)?));
        (0..length).filter_map(entry).collect()
    }
    /// What a call changed, or nothing if it is not one of these functions
    pub fn of(&mut self, s: &mut State, n: N) -> Option<Change> {
        let call = s.nodes.call(n)?.clone();
        let name = s.words.text(call.name).to_string();
        let v = s.v(n);
        let first = v_of(s, call.args.first().copied().unwrap_or(NONE));
        if name == "subarray" {
            if let Some(id) = s.id_of(first) {
                self.sizes.remove(&id);
            }
        }
        if name == "new" && s.what(v) == Some(What::Typed) && !s.about(v).starts_with("big") {
            if let (Some(size), Some(id)) = (whole(Some(first)), s.id_of(v)) {
                self.sizes.insert(id, size);
            }
        }
        if name == "delete []" {
            let id = s.id_of(first)?;
            let key = v_of(s, call.args.get(1).copied().unwrap_or(NONE));
            return Some(self.changed(s, id, "delete".into(), vec![(key, Some(Val::Undefined))]));
        }
        let Called { method, list, given } = self.called_by(s, &name, &call)?;
        // One without a value threw an error.
        let given = given.filter(|_| !v.is_other());
        let after = given.and_then(|given| self.after(s, &method, list, &given, v));
        let id = s.id_of(list)?;
        Some(match after {
            Some(after) => self.changed(s, id, method, after),
            None => self.lost(s, list, id, method),
        })
    }
    // Which method changes which object, also through call() and apply()
    fn called_by(&mut self, s: &mut State, name: &str, call: &Call) -> Option<Called> {
        if !s.is_native(v_of(s, call.callee)) {
            return None;
        }
        let values: Vec<Val> = call.args.iter().map(|n| v_of(s, *n)).collect();
        let method_of = |s: &State, v: Option<&Val>| {
            v.filter(|v| s.is_native(**v) && is_method(s.about(**v))).map(|v| s.about(*v).to_string())
        };
        let known = |all: &[Val]| all.iter().map(|v| Some(*v)).collect::<Vec<_>>();
        let list = values.first().copied().unwrap_or(Val::Undefined);
        let given = values.get(1..).unwrap_or(&[]);
        if is_method(name) {
            // Nobody knows how many arguments a list at the end is.
            let is_spread = call.args.last().is_some_and(|n| *n != NONE && s.nodes.get(*n).op == Op::Spread);
            return borrowed(s, name.into(), list, Some(known(given)).filter(|_| !is_spread));
        }
        if name == "call" {
            if let Some(method) = method_of(s, values.first()) {
                let on = values.get(1).copied().unwrap_or(Val::Undefined);
                return borrowed(s, method, on, Some(known(values.get(2..).unwrap_or(&[]))));
            }
        }
        if name == "apply" {
            // Reflect.apply() gets the function as well.
            let all = if method_of(s, Some(&list)).is_some() { &values[..] } else { given };
            let method = method_of(s, all.first())?;
            let on = all.get(1).copied().unwrap_or(Val::Undefined);
            let passed = match all.get(2).copied().unwrap_or(Val::Undefined) {
                Val::Undefined => Some(Vec::new()),
                passed => self.entries_of(s, passed),
            };
            return borrowed(s, method, on, passed);
        }
        let target = given.first().copied().filter(|v| v.is_ref())?;
        let given = match name {
            "assign" | "defineProperties" | "getRandomValues" => None,
            "defineProperty" => Some(vec![Some(given.get(1).copied().unwrap_or(Val::Undefined)), None]),
            _ => return None,
        };
        Some(Called { method: name.into(), list: target, given })
    }
    // All values of a list, or nothing if one is not known
    fn entries_of(&mut self, s: &mut State, list: Val) -> Option<Vec<Known>> {
        let length = if is_list(s, list) { self.length_of(s, list)? } else { return None };
        self.takes(length)?;
        let all: Vec<Known> = (0..length as u64).map(|n| self.entry(s, list, n as f64)).collect();
        all.iter().all(|v| is_known(*v)).then_some(all)
    }
    fn takes(&mut self, count: f64) -> Option<()> {
        self.left -= count;
        (self.left >= 0.0).then_some(())
    }

    // ---- What each function does: the entries that it wrote, or nothing if that is not known
    fn after(&mut self, s: &mut State, method: &str, list: Val, given: &[Known], v: Val) -> Option<Entries> {
        // An argument that was not given is undefined.
        let arg = |n: usize| given.get(n).copied().unwrap_or(Some(Val::Undefined));
        if method == "defineProperty" {
            return plain(arg(0)).map(|key| vec![(key, arg(1))]);
        }
        let now = self.length_of(s, list);
        match method {
            "fill" => return self.fill(s, list, given, now),
            "copyWithin" => return self.copy_within(s, list, given, now),
            "set" => {
                let all = self.entries_of(s, arg(0)?)?;
                let offset = match arg(1) {
                    Some(Val::Undefined) => 0.0,
                    offset => whole(offset)?,
                };
                let all = all.into_iter().enumerate();
                return Some(at_number(all.map(|(n, v)| (n as f64 + offset, fitting(s, list, v)))));
            }
            _ => {}
        }
        // `now` is how long it is after the call.
        let now = now?;
        let count = given.len() as f64;
        match method {
            "reverse" => {
                let all = self.many(0.0, now, |my, n| my.entry(s, list, now - 1.0 - n))?;
                Some(at_number(all.into_iter().filter(|(n, _)| *n != now - 1.0 - n)))
            }
            "sort" if matches!(arg(0), Some(Val::Undefined)) => self.sorted(s, list, now),
            "sort" => None,
            "shift" => {
                let mut all = self.many(0.0, now, |my, n| my.entry(s, list, n + 1.0))?;
                all.push((now, Some(Val::Undefined)));
                Some(at_number(all))
            }
            "unshift" => {
                let put = |my: &mut Self, n: f64| match n < count {
                    true => given[n as usize],
                    false => my.entry(s, list, n - count),
                };
                self.many(0.0, now, put).map(at_number)
            }
            _ => self.splice(s, list, given, now, v),
        }
    }
    fn splice(&mut self, s: &mut State, list: Val, given: &[Known], now: f64, v: Val) -> Option<Entries> {
        let taken = s.length_of(v)?;
        if !given.is_empty() {
            plain(given[0])?;
        }
        let put = given.get(2..).unwrap_or(&[]);
        let more = taken - put.len() as f64;
        let from = if given.is_empty() { now } else { index_of(s, given[0], now + more, 0.0) };
        if more == 0.0 {
            return Some(at_number(put.iter().enumerate().map(|(n, v)| (from + n as f64, *v))));
        }
        let mut all = self.many(from, now, |my, n| match put.get((n - from) as usize) {
            Some(v) => *v,
            None => my.entry(s, list, n + more),
        })?;
        all.extend(self.many(now, now + more, |_, _| Some(Val::Undefined)).unwrap_or_default());
        Some(at_number(all))
    }
    fn many(
        &mut self,
        from: f64,
        to: f64,
        mut value: impl FnMut(&mut Self, f64) -> Known,
    ) -> Option<Vec<(f64, Known)>> {
        let count = (to - from).max(0.0);
        self.takes(count)?;
        Some((0..count as u64).map(|n| (from + n as f64, value(self, from + n as f64))).collect())
    }
    // How long a typed array is can be unknown. It is no matter if the last entry that this touches was seen.
    fn reach(&self, s: &mut State, list: Val, range: &[Known], known: Option<f64>) -> Option<f64> {
        range.iter().all(|v| plain(*v).is_some()).then_some(())?;
        known.or_else(|| {
            let all: Option<Vec<f64>> = range.iter().map(|v| whole(*v).filter(|n| *n >= 0.0)).collect();
            let last = all.filter(|all| all.len() > 1)?.into_iter().fold(0.0, f64::max);
            self.entry(s, list, last - 1.0).map(|_| f64::INFINITY)
        })
    }
    fn fill(&mut self, s: &mut State, list: Val, given: &[Known], known: Option<f64>) -> Option<Entries> {
        let range = given.get(1..).unwrap_or(&[]);
        let length = self.reach(s, list, range, known)?;
        let v = fitting(s, list, given.first().copied().unwrap_or(Some(Val::Undefined)));
        let from = index_of(s, range.first().copied().flatten(), length, 0.0);
        let to = index_of(s, range.get(1).copied().flatten(), length, length);
        self.many(from, to, |_, _| v).map(at_number)
    }
    fn copy_within(&mut self, s: &mut State, list: Val, range: &[Known], known: Option<f64>) -> Option<Entries> {
        let length = self.reach(s, list, range, known)?;
        let mut index = |n: usize, otherwise| index_of(s, range.get(n).copied().flatten(), length, otherwise);
        let (to, from, end) = (index(0, 0.0), index(1, 0.0), index(2, length));
        let count = (end - from).min(length - to);
        if known.is_none() && (range.len() < 3 || self.entry(s, list, to + count - 1.0).is_none()) {
            return None;
        }
        self.many(to, to + count, |my, n| my.entry(s, list, n - to + from)).map(at_number)
    }
    fn sorted(&mut self, s: &mut State, list: Val, length: f64) -> Option<Entries> {
        let all = self.many(0.0, length, |my, n| my.entry(s, list, n))?;
        let mut all: Vec<Val> = all.into_iter().map(|(_, v)| plain(v)).collect::<Option<_>>()?;
        if s.what(list) == Some(What::Typed) {
            let numbers = all.iter().map(|v| if let Val::Number(x) = v { Some(*x) } else { None });
            let mut numbers = numbers.collect::<Option<Vec<f64>>>()?;
            numbers.sort_by(|a, b| a.is_nan().cmp(&b.is_nan()).then(a.total_cmp(b)));
            all = numbers.into_iter().map(Val::Number).collect();
        } else {
            // As texts, and what is undefined behind all of them
            all.sort_by_cached_key(|v| {
                let is_nothing = matches!(v, Val::Undefined);
                let text = s.texts.text_of(*v);
                (is_nothing, s.texts.units(text).to_vec())
            });
        }
        Some(at_number(all.into_iter().enumerate().map(|(n, v)| (n as f64, Some(v)))))
    }

    // ---- What is known from now on
    fn changed(&mut self, s: &mut State, id: Holder, name: String, after: Entries) -> Change {
        let before = after.iter().map(|(key, _)| (*key, self.at(s, id, *key))).collect();
        let cells = &mut self.now.entry(id).or_default().cells;
        for (key, v) in &after {
            if let Some(key) = s.key(*key) {
                cells.insert(key, *v);
            }
        }
        Change { id, name, before, after: Some(after) }
    }
    fn lost(&mut self, s: &mut State, list: Val, id: Holder, name: String) -> Change {
        let length = self.length_of(s, list).unwrap_or(0.0);
        let before = self.many(0.0, length, |my, n| my.entry(s, list, n)).map(at_number).unwrap_or_default();
        self.now.insert(id, Now { is_lost: true, ..Now::default() });
        Change { id, name, before, after: None }
    }
}
fn is_list(s: &State, v: Val) -> bool {
    matches!(s.what(v), Some(What::Array | What::Typed))
}
fn borrowed(s: &State, method: String, list: Val, given: Option<Vec<Known>>) -> Option<Called> {
    let is_for = is_list(s, list) && (method != "set" || s.what(list) == Some(What::Typed));
    is_for.then_some(Called { method, list, given })
}
// A typed array makes another number of what it is given.
fn fitting(s: &mut State, list: Val, v: Known) -> Known {
    if s.what(list) != Some(What::Typed) {
        return v;
    }
    let v = plain(v)?;
    s.entries_of(list).map(|kind| s.worked(kind, v))
}
