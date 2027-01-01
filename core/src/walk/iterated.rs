//! What an iterator of the language gives of a list: `const [op, n] = code[p++]`, `for (const one of code)`. V8 asks
//! the iterator for it, and next() gives a new object with an entry in it. That entry lies in the list, at the number
//! the iterator is at. So the iterator is an object here that holds the list and that number, and next() reads the
//! list. A number that comes out of one is known to be an entry of a program this way.
//!
//! An iterator that the script made itself is not meant: its functions are followed like any others. Nor is one that the
//! program goes on with in several instructions, such as `it.next()` for its input: that one has no such properties in
//! the page, so the code of the program calls it like the script does.

use super::eyes::Eyes;
use super::node::{Kind, Node, Op, N, NONE};
use super::place::Holder;
use super::words::What;
use super::Walk;
use crate::value::{Sign, Val};
use std::collections::HashMap;

// The names under which an iterator holds them. It has no properties of its own, so these are free.
const LIST: &str = "list";
const AT: &str = "at";
const MOST_HOLDERS: usize = 8;

#[derive(Default)]
pub(super) struct Iterated {
    /// Each with the objects that its list was found in
    iterators: HashMap<Holder, Vec<Val>>,
    /// What next() gave last
    gave: Option<Holder>,
    /// The list and the number of an entry that nobody has seen so far: what it is shows when the script reads it. It is
    /// no more known which one that is as soon as something is written or called.
    unseen: Option<(N, N)>,
    is_changed: bool,
}
impl Iterated {
    pub fn is_given(&self, id: Option<Holder>) -> bool {
        id.is_some() && self.gave == id
    }
    pub fn is_iterator(&self, id: Holder) -> bool {
        self.iterators.contains_key(&id)
    }
    pub fn changes(&mut self) {
        self.is_changed = true;
    }
    pub fn nodes(&self) -> impl Iterator<Item = N> + '_ {
        self.unseen.iter().flat_map(|(list, at)| [*list, *at])
    }
}

impl<E: Eyes> Walk<'_, E> {
    fn key_named(&mut self, name: &str) -> N {
        let s = &mut self.state;
        let key = Val::Text(s.texts.add_str(name));
        s.constant(key)
    }
    /// The iterator `v` that V8 made for a list goes through its entries one by one. Nothing if it is for anything else
    pub(super) fn iterates(&mut self, v: Val, list: N) -> Option<N> {
        let s = &self.state;
        let of = s.v(list);
        let id = s.id_of(v).filter(|_| crate::repairs::are_on() && s.is_array(of) && s.length_of(of).is_some())?;
        if self.eyes.is_iterating(id) || !self.eyes.opens_iterators() {
            return None;
        }
        let holders = self.holders_of(list);
        let iterator = self.made(Kind::Iterator, false, vec![list], v);
        self.state.iterated.iterators.insert(id, holders);
        let [to_list, to_at] = [LIST, AT].map(|name| self.key_named(name));
        let begin = self.state.constant(Val::Number(0.0));
        self.store(iterator, to_list, list);
        self.store(iterator, to_at, begin);
        Some(iterator)
    }
    /// next() of such an iterator gave `v`. Nothing if it is none, or if it is not known where it is.
    pub(super) fn next_of(&mut self, iterator: N, v: Val) -> Option<N> {
        let s = &mut self.state;
        let (id, gave) = (s.id_of(s.v(iterator))?, s.id_of(v)?);
        let holders = s.iterated.iterators.get(&id)?.clone();
        let [to_list, to_at] = [LIST, AT].map(|name| self.key_named(name));
        let (list, at) = (self.lies_in(iterator, to_list)?, self.lies_in(iterator, to_at)?);
        let is_old = self.is_from_before(iterator, to_list);
        if is_old && self.eyes.is_for_code() {
            let s = &mut self.state;
            if ![list].iter().chain(&holders).any(|of| self.eyes.is_program(s, *of)) {
                self.eyes.iterates_itself(id);
                self.state.iterated.iterators.remove(&id);
                return None;
            }
        }
        let (Val::Number(n), Some(length)) = (at, self.state.length_of(list)) else { return None };
        let (list, at) = (self.list_of_iterator(iterator, to_list, list), self.put_there(iterator, to_at, at));
        let is_in = n < length;
        let value = match self.lies_in(list, at) {
            _ if !is_in => Some(self.state.constant(Val::Undefined)),
            entry => entry.map(|entry| self.load(list, at, entry)),
        };
        let length = self.length_node(list, length);
        if is_in {
            // An entry with a fixed number belongs to the instruction that was taken apart, as `code[p].a` does.
            let s = &mut self.state;
            let next = if s.is_const(at) { s.constant(Val::Number(n + 1.0)) } else { s.plus(at, 1.0) };
            self.store(iterator, to_at, next);
        }
        let s = &mut self.state;
        let asked = s.add(Node::two(Op::Two(Sign::Less), at, length, Val::Bool(is_in)));
        let done = s.add(Node::one(Op::Not, asked, Val::Bool(!is_in)));
        s.iterated.gave = Some(gave);
        let node = self.made(Kind::Object, false, Vec::new(), v);
        let [to_value, to_done] = ["value", "done"].map(|name| self.key_named(name));
        self.store(node, to_done, done);
        match value {
            Some(value) => self.store(node, to_value, value),
            None => {
                self.state.iterated.unseen = Some((list, at));
                self.state.iterated.is_changed = false;
                return Some(node);
            }
        }
        self.state.iterated.unseen = None;
        Some(node)
    }
    /// The objects on the way to a list, such as `code` of `code[p][1]`
    fn holders_of(&self, list: N) -> Vec<Val> {
        let s = &self.state;
        let (mut node, mut all) = (list, Vec::new());
        while node != NONE && s.nodes.get(node).op == Op::Cell && all.len() < MOST_HOLDERS {
            let object = s.nodes.arg(node, 0);
            all.push(s.v(object));
            let is_variable = s.what(s.v(object)) == Some(What::Scope);
            node = if is_variable { s.nodes.get(node).from } else { object };
        }
        all
    }
    /// Whether something was put there before this stretch began
    fn is_from_before(&mut self, object: N, key: N) -> bool {
        let s = &mut self.state;
        let cell = s.place(object, key);
        s.held_now(cell).is_none_or(|held| held.node == NONE || s.is_old(held.epoch))
    }
    /// The list of an iterator. Of a loop over the program itself, `for (const one of code)`, it is that, and not
    /// something that was found in the iterator.
    fn list_of_iterator(&mut self, iterator: N, key: N, v: Val) -> N {
        if self.is_from_before(iterator, key) && self.eyes.is_for_code() && self.eyes.is_program(&mut self.state, v) {
            return self.state.constant(v);
        }
        self.put_there(iterator, key, v)
    }
    /// Nothing for what lay there before a function of the language, such as reverse(), wrote into it.
    fn lies_in(&mut self, object: N, key: N) -> Option<Val> {
        let s = &mut self.state;
        let cell = s.place(object, key);
        let put = s.cells.get(&cell)?.at;
        let is_over = s.rewritten.get(&cell.holder()).is_some_and(|step| put < *step);
        s.held_now(cell).filter(|_| !is_over).map(|held| held.v)
    }
    /// The same as a formula. What was put there in this stretch is that itself, and no read of an object that the script
    /// never sees.
    fn put_there(&mut self, object: N, key: N, v: Val) -> N {
        let s = &mut self.state;
        let cell = s.place(object, key);
        let put = s.held_now(cell).filter(|held| held.node != NONE && !s.is_old(held.epoch));
        put.map_or_else(|| self.load(object, key, v), |held| held.node)
    }
    /// What the script finds in the object that next() gave, where that is not known already, and what V8 finds
    /// in the iterator itself: where it does not go on to the end it asks for return(), and that of a list has none.
    pub(super) fn of_iterator(&mut self, object: N, key: N, v: Val) -> Option<N> {
        let s = &mut self.state;
        let id = s.id_of(s.v(object))?;
        if s.iterated.iterators.contains_key(&id) {
            let is_none = matches!(v, Val::Undefined) && s.key(s.v(key)) == Some(s.keys.named("return"));
            return is_none.then(|| s.constant(v));
        }
        if !s.iterated.is_given(Some(id)) {
            return None;
        }
        let name = s.key(s.v(key))?;
        if ![s.keys.named("value"), s.keys.named("done")].contains(&name) {
            return None;
        }
        let what = s.words.of("next");
        let node = match (self.lies_in(object, key), self.state.iterated.unseen) {
            // The script gave the list an iterator of V8's that does something else, such as the one of its keys.
            (Some(held), _) if self.state.is_same(held, v) => return Some(self.put_there(object, key, v)),
            (None, Some((list, at))) if !self.state.iterated.is_changed => self.load(list, at, v),
            _ => self.state.given(v, what),
        };
        self.state.iterated.unseen = None;
        self.store(object, key, node);
        Some(node)
    }
}
