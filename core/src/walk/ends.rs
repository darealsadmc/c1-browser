//! Entries that an instruction puts at the end of a list and takes away again, as with `s.push(a, b); s.pop()`. The
//! shorter length takes them away without naming them, so nobody may write them down as something it does.
//!
//! Everything is counted from the length that the list had when the instruction began. Two reads of the length can give
//! another number each, so a number that was read is only used if every change until then was counted as well. What
//! cannot be counted ends it for that list, because with another input it could be another entry. So does a call that
//! got the list: it can have changed it.

use super::node::{Op, N, NONE};
use super::place::{Holder, Place, Table};
use super::state::State;
use crate::value::{Sign, Val};

#[derive(Default, Clone)]
struct About {
    start: Option<f64>,
    lengths: Vec<f64>,
    /// Each place, and how far behind the first length it is, in the order in which they were written first
    entries: Vec<(Place, f64)>,
    is_lost: bool,
    /// The length it had in the code, if the instruction made it
    made: Option<f64>,
    /// How long that one is for any input, if this is known
    now: Option<f64>,
    /// Its length, if that is shorter than it was at the beginning
    cut_to: Option<N>,
}
impl About {
    fn was_long(&mut self, length: f64) {
        if !self.lengths.contains(&length) {
            self.lengths.push(length);
        }
    }
}
#[derive(Default)]
pub struct ListEnds {
    lists: Table<Holder, About>,
}
fn number(v: Val) -> Option<f64> {
    match v {
        Val::Number(x) => Some(x),
        _ => None,
    }
}
impl ListEnds {
    // How far behind the first length a place or a new length is
    fn counted(&mut self, s: &mut State, id: Holder, n: N) -> Option<f64> {
        let is_made = self.lists.get(&id).is_some_and(|about| about.made.is_some());
        if is_made && s.is_const(n) {
            return number(s.v(n));
        }
        let (from, more) = parted(s, n);
        if is_made && s.is_const(from) {
            return Some(number(s.v(from))? + more);
        }
        if length_read(s, from) != Some(id) {
            return None;
        }
        let v = number(s.v(from))?;
        let about = self.lists.entry(id).or_default();
        if about.start.is_none() {
            about.start = Some(v);
            about.was_long(v);
        }
        let start = about.start?;
        about.lengths.contains(&v).then_some(v - start + more)
    }
    /// The instruction made this list. Its length stands in the code, so it is the same for every input.
    pub fn made(&mut self, id: Holder, length: f64) {
        let (start, made, now) = (Some(0.0), Some(length), Some(length));
        self.lists.insert(id, About { start, lengths: vec![length], made, now, ..About::default() });
    }
    /// Whether the length `v` that was read, after these calls, is the same for every input: the instruction made the
    /// list, and it is known what it did with it since.
    pub fn is_fixed(&self, s: &State, id: Holder, v: Val, calls: &[N]) -> bool {
        let now = self.lists.get(&id).and_then(|about| about.now);
        now.is_some() && now == number(v) && !calls.iter().any(|call| gets(s, *call, id))
    }
    /// The length that the list was cut to, if an entry with this key can lie behind it for another input
    pub fn cut_to(&self, s: &mut State, id: Holder, key: N) -> Option<N> {
        let about = self.lists.get(&id)?;
        about.cut_to.filter(|_| about.now.is_none() && !is_from_end(s, id, key))
    }
    /// The number of a list that the instruction made shows only now.
    pub fn numbered(&mut self, was: Holder, id: Holder) {
        let Some(mut about) = self.lists.get(&was).cloned() else { return };
        for (place, _) in &mut about.entries {
            *place = Place::new(id, place.key());
        }
        self.lists.insert(id, about);
    }
    /// Something else changed the list.
    pub fn lose(&mut self, id: Holder) {
        if let Some(about) = self.lists.get_mut(&id) {
            (about.is_lost, about.now) = (true, None);
        }
    }
    /// An entry was written to `place`, after which the list has `length` entries.
    pub fn put(&mut self, s: &mut State, id: Holder, place: Place, key: N, length: Option<f64>) {
        self.lists.entry(id).or_default();
        let at = self.counted(s, id, key);
        let Some(about) = self.lists.get_mut(&id) else { return };
        let can_be_longer = length.is_none() || number(s.v(key)).map(|n| n + 1.0) == length;
        about.now = about.now.and_then(|now| at.map(|at| now.max(at + 1.0)));
        let (Some(at), Some(length)) = (at, length) else {
            about.entries.retain(|(other, _)| *other != place);
            about.is_lost |= can_be_longer;
            return;
        };
        match about.entries.iter_mut().find(|(other, _)| *other == place) {
            Some(entry) => entry.1 = at,
            None => about.entries.push((place, at)),
        }
        if can_be_longer {
            about.was_long(length);
        }
    }
    /// The length was written, after these calls. Gives the places of the entries that were written before and are gone
    /// with it.
    pub fn cut(&mut self, s: &mut State, id: Holder, n: N, calls: &[N]) -> Vec<Place> {
        self.lists.entry(id).or_default();
        let at = self.counted(s, id, n);
        let is_given = calls.iter().any(|call| gets(s, *call, id));
        let Some(about) = self.lists.get_mut(&id) else { return Vec::new() };
        about.cut_to = Some(n).filter(|_| at.is_none_or(|at| at < 0.0));
        about.now = about.now.and(at);
        // What stands in the literal itself is told as written, and the shorter length behind it.
        let is_in_literal = at.zip(about.made).is_some_and(|(at, made)| at < made);
        about.is_lost |= is_in_literal || is_given;
        let Some(at) = at else {
            about.is_lost = true;
            return Vec::new();
        };
        if about.is_lost {
            return Vec::new();
        }
        if let Some(length) = number(s.v(n)) {
            about.was_long(length);
        }
        let gone = about.entries.iter().filter(|(_, n)| *n >= at).map(|(place, _)| *place).collect();
        about.entries.retain(|(_, n)| *n < at);
        gone
    }
    /// The nodes that it still asks about
    pub fn nodes(&self) -> impl Iterator<Item = N> + '_ {
        self.lists.values().filter_map(|about| about.cut_to)
    }
}
// The list whose length this node read
fn length_read(s: &mut State, n: N) -> Option<Holder> {
    let node = *s.nodes.get(n);
    if node.op != Op::Cell || !s.is_length(s.v(node.args[1])) {
        return None;
    }
    s.id_of(s.v(node.args[0]))
}
/// Whether a place in a list is found with its length, as in `s[s.length - 1]`
pub fn is_from_end(s: &mut State, id: Holder, n: N) -> bool {
    let mut at = n;
    loop {
        let node = *s.nodes.get(at);
        if !matches!(node.op, Op::Two(Sign::Add | Sign::Subtract)) || !s.is_const(node.args[1]) {
            return false;
        }
        at = node.args[0];
        if length_read(s, at) == Some(id) {
            return true;
        }
    }
}
// Whether a call was given the list, or is a method of it
fn gets(s: &State, call: N, id: Holder) -> bool {
    let callee = s.nodes.call(call).map_or(NONE, |call| call.callee);
    let of = if callee == NONE { &[] } else { s.nodes.args(callee) };
    s.nodes.args(call).iter().chain(of).any(|n| *n != NONE && s.id_of(s.v(*n)) == Some(id))
}
// `t + 2` as (t, 2)
fn parted(s: &State, n: N) -> (N, f64) {
    let node = s.nodes.get(n);
    if node.op == Op::Two(Sign::Add) && s.is_const(node.args[1]) {
        if let Some(more) = number(s.v(node.args[1])) {
            return (node.args[0], more);
        }
    }
    (n, 0.0)
}
