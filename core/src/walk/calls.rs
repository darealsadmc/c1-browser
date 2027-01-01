//! Calls of functions: `#call`, `#construct` and what built-in functions do to texts and lists in src/shadow.js.

use super::eyes::Eyes;
use super::formula::{is_whole, number};
use super::node::{Call, Kind, Node, Op, CHAR, N, NONE};
use super::place::{Place, LAST_INDEX};
use super::state::{Bound, Called, Match, Pattern, Pending, Source, State, CALL};
use super::words::{What, Word};
use super::Walk;
use crate::fault::Fault;
use crate::regexp::RegExp;
use crate::value::{number_of_text, Sign, Val};
use std::ops::Range;
use std::rc::Rc;

const FINDS_ALL: u16 = 1; // g and y
const IS_STICKY: u16 = 8;
const MOST_BOUND: usize = 1 << 16;
const MOST_LETTERS: usize = 16; // Of a piece that is read letter by letter
const MOST_MOVED: f64 = 16.0; // Entries that one call moves
type Read = Result<Option<N>, Fault>;

// How a DataView reads: how many bytes, and what makes the number out of them.
fn bytes_of(name: &str) -> Option<(u32, Option<Op>)> {
    Some(match name {
        "getUint8" => (1, None),
        "getInt8" => (1, Some(Op::I8)),
        "getUint16" => (2, None),
        "getInt16" => (2, Some(Op::I16)),
        "getInt32" => (4, None),
        "getUint32" => (4, Some(Op::U32)),
        _ => return None,
    })
}
fn is_place(v: Val) -> bool {
    is_whole(v) && number(v).is_some_and(|x| x >= 0.0)
}
fn holds_position(v: Val) -> bool {
    matches!(v, Val::Number(x) if x == 0.0)
}

/// What a function was given by its caller: the receiver first, NONE for what is not known
#[derive(Default)]
pub(super) struct Passed {
    pub nodes: Vec<N>,
    /// The list whose entries were passed one by one, and which of `nodes` is the first of them
    pub spread: Option<(N, usize)>,
    /// How many arguments there were, without the receiver. None if the call does not show it
    pub count: Option<usize>,
}
impl From<Vec<N>> for Passed {
    fn from(nodes: Vec<N>) -> Self {
        Passed { nodes, spread: None, count: None }
    }
}
impl Passed {
    /// `nodes`: the receiver and every argument
    pub fn whole(nodes: Vec<N>) -> Self {
        let count = Some(nodes.len().saturating_sub(1));
        Passed { nodes, spread: None, count }
    }
}

impl<E: Eyes> Walk<'_, E> {
    pub(super) fn get_all(&mut self, slots: impl Iterator<Item = u32>) -> Vec<N> {
        slots.map(|slot| self.get(slot)).collect()
    }
    /// `is_spread`: the last argument is a list, and its entries are what is passed.
    pub(super) fn call(&mut self, callee: N, receiver: N, args: Vec<N>, is_spread: bool) -> Result<(), Fault> {
        let is_for_code = self.eyes.is_for_code();
        let is_one = is_spread && is_for_code;
        let (callee, args) = if is_for_code { self.all_late(callee, args)? } else { (callee, args) };
        let (callee, receiver, args) = if is_one {
            (callee, receiver, args)
        } else {
            let (callee, receiver, args) = self.without_bind(callee, receiver, args);
            self.without_call(callee, receiver, args)
        };
        let s = &mut self.state;
        let about = s.object(s.v(callee)).filter(|o| o.what == What::Native).map(|o| o.about);
        let is_native = about.is_some();
        let name = about.unwrap_or(0);
        let (args, boxed) = if is_for_code { self.in_boxes(name, args)? } else { (args, None) };
        let s = &mut self.state;
        let parents = Rc::from([]);
        let call = Rc::new(Called { callee, receiver, args, name, is_spread, newest: s.newest, parents, boxed });
        let f = s.frame()?;
        f.call = Some(call.clone());
        f.entry = -1;
        if is_native {
            self.calls_maker(&call);
        }
        let f = self.state.frame()?;
        f.failed = Some(call.clone());
        f.pending = Some(Pending::Call(call));
        Ok(())
    }
    // A built-in function that was bound: `see()` is `a.join('-')` after `see = a.join.bind(a, '-')`. An object stays the
    // same until the call. What another instruction calculated and bound is not known here, nor what an input decided.
    fn without_bind(&mut self, mut callee: N, mut on: N, mut args: Vec<N>) -> (N, N, Vec<N>) {
        let is_bindable = |s: &State, n: N| n != NONE && matches!(s.what(s.v(n)), Some(What::Native | What::Bound));
        loop {
            let s = &self.state;
            let of = s.v(callee);
            let made = s.id_of(of).filter(|_| s.what(of) == Some(What::Bound)).and_then(|id| s.bound.get(&id)).cloned();
            let Some(made) = made.filter(|made| is_bindable(s, made.target) && !self.is_looked_up(callee)) else {
                return (callee, on, args);
            };
            let is_now = made.epoch == s.epoch;
            if !is_now && !made.is_fixed {
                return (callee, on, args);
            }
            let s = &mut self.state;
            let mut own: Vec<N> = made.args;
            if !is_now {
                own = own.into_iter().map(|n| s.constant(s.v(n))).collect();
            }
            let given = if own.is_empty() { NONE } else { own.remove(0) };
            // `fromCharCode.bind(null)` needs none.
            let is_none = given == NONE || matches!(s.v(given), Val::Null);
            let given = if is_none { s.constant(Val::Undefined) } else { given };
            // `f = call.bind(join)` is join with the first argument for `this`.
            let mut target = s.v(made.target);
            on = given;
            if s.about(target) == "call" && is_bindable(s, given) {
                target = s.v(given);
                let all = if own.is_empty() { &mut args } else { &mut own };
                on = if all.is_empty() { s.constant(Val::Undefined) } else { all.remove(0) };
            }
            callee = s.constant(target);
            own.append(&mut args);
            args = own;
        }
    }
    // `apply.call(f, self, list)` is `f.apply(self, list)`, wherever the script keeps `apply`.
    fn without_call(&mut self, mut callee: N, mut receiver: N, mut args: Vec<N>) -> (N, N, Vec<N>) {
        let is_native =
            |s: &State, n: N, names: &[&str]| n != NONE && s.is_native(s.v(n)) && names.contains(&s.about(s.v(n)));
        while !args.is_empty()
            && is_native(&self.state, callee, &["call"])
            && is_native(&self.state, receiver, &["apply", "call"])
            && !self.is_looked_up(callee)
            && !self.is_looked_up(receiver)
        {
            callee = self.state.constant(self.state.v(receiver));
            receiver = args.remove(0);
        }
        (callee, receiver, args)
    }
    // A call of eval or of the constructor of functions, also through apply(), call() or Reflect.
    fn calls_maker(&mut self, call: &Called) {
        let Called { callee, receiver, args, .. } = call;
        let arg = |n: usize| args.get(n).copied().unwrap_or(NONE);
        let s = &self.state;
        let makes = |n: N| n != NONE && s.makes_code(s.v(n));
        let about = s.about(s.v(*callee));
        let nodes = if makes(*callee) {
            args.clone()
        } else if makes(*receiver) && about == "call" {
            args.get(1..).unwrap_or(&[]).to_vec()
        } else if makes(*receiver) && about == "apply" {
            self.peek_all(arg(1))
        } else if makes(arg(0)) {
            let list = if about == "construct" { arg(1) } else { arg(2) };
            self.peek_all(list)
        } else {
            return;
        };
        self.eyes.makes_code(&mut self.state, &nodes);
    }
    fn peek_all(&mut self, list: N) -> Vec<N> {
        if list == NONE {
            return Vec::new();
        }
        let v = self.state.v(list);
        // Only what is known counts, and a list can say that it has 4 billion entries.
        let length = self.state.length_of(v).unwrap_or(0.0).min(self.state.cells.len() as f64) as usize;
        (0..length).map(|n| self.peek(v, n as f64)).filter(|n| *n != NONE).collect()
    }
    // A function that was looked up by a name from somewhere is not known by what it was this time.
    fn is_looked_up(&self, n: N) -> bool {
        let node = self.state.nodes.get(n);
        node.op == Op::Cell && !self.state.is_const(node.args[1]) || self.eyes.is_chosen(&self.state, n)
    }
    // What such an object holds is no constant, although the script never wrote it. Of an object that it was made of
    // only the number is known here, and not whether another one can be there the next time.
    pub(super) fn worked_out(&mut self, v: Val, from: &[N], newest: u32) {
        let s = &mut self.state;
        if let Some(id) = s.id_of(v).filter(|id| *id > newest) {
            if !from.iter().all(|n| s.is_firm(*n)) {
                s.worked.insert(id);
            }
        }
    }

    /// What the function gave, when nothing more is known of it. Also for one that threw, then with nothing.
    /// `has_entered`: whether a function of the trace ran for this call.
    pub(super) fn node_of(&mut self, call: &Called, v: Val, has_entered: bool) -> Result<N, Fault> {
        let Called { callee, receiver, name, newest, .. } = *call;
        let args = &call.args;
        let is_native = self.state.is_native(self.state.v(callee));
        let is_looked_up = self.is_looked_up(callee);
        let is_spread = call.is_spread && self.eyes.is_for_code();
        let mut all = vec![receiver];
        all.extend(args);
        if is_native {
            self.worked_out(v, &all, newest);
        }
        let s = &mut self.state;
        let about = s.words.about(name);
        let text = s.words.text(name).to_string();
        let passes = text == "apply" || text == "call"; // It is as pure as the function it runs
        let of = s.v(receiver);
        if !has_entered {
            s.ran_unseen(if is_native && passes { of } else { s.v(callee) });
        }
        // log() of the console, or round() of a Temporal.PlainTime. Every function of Math gives a number.
        let is_namesake = is_native && about.is_math && number(v).is_none() && !v.is_other();
        let is_pure_one = || {
            let own = s.object(of).filter(|o| o.what == What::Native).map(|o| o.about);
            let is_pure =
                own.is_some_and(|own| s.words.about(own).is_pure && !["apply", "call"].contains(&s.words.text(own)));
            s.is_const(receiver) && is_pure
        };
        let is_pure = is_native && !is_looked_up && !is_namesake && about.is_pure && (!passes || is_pure_one());
        let own = name;
        let name = if name == 0 { s.words.of("a function") } else { name };
        let given = if is_spread { s.spread_last(all.clone()) } else { all.clone() };
        let is_list = call.is_spread && !is_spread;
        let node = s.add_call(name, callee, given, v, Call { is_pure, is_namesake, is_spread: is_list, ..CALL });
        let was = s.length_of(of);
        // Functions that change an object and leave each name in it that was there
        let takes_nothing = ["push", "set", "add", "assign", "fill"].contains(&text.as_str());
        if is_native && (is_looked_up || !(is_pure || takes_nothing)) {
            self.deletes();
        }
        if is_native && text != "push" && text != "pop" {
            self.eyes.takes(&mut self.state, &all);
        }
        if is_native {
            let given: Vec<Val> = args.iter().map(|n| self.value_or_none(*n)).collect();
            let count = if call.is_spread { None } else { Some(args.len()) };
            self.resized(&text, of, &given, v, count);
        }
        // What it holds now depends on how much was in the list, also if the script made it out of constants.
        if let (true, Some(id)) = (is_spread && is_native && !is_pure, self.state.id_of(of)) {
            self.state.worked.insert(id);
        }
        if is_native && !is_spread && self.eyes.is_for_code() {
            let list = match (text.as_str(), &args[..]) {
                ("slice", [] | [_]) => receiver,
                ("from", [list]) => *list,
                ("call", [list] | [list, _]) if self.state.about(of) == "slice" => *list,
                _ => NONE,
            };
            self.state.copies_brought(list, v);
        }
        if is_native && !v.is_other() && self.eyes.is_for_code() {
            self.defines_accessor(&text, receiver, args);
        }
        let s = &mut self.state;
        if is_native && text == "bind" {
            if let Some(id) = s.id_of(v) {
                let mut is_known =
                    |s: &mut State, n: N| (s.is_const(n) || s.v(n).is_ref()) && !self.eyes.is_given(s, n);
                let is_fixed = [receiver].iter().chain(args).all(|n| *n != NONE && is_known(s, *n));
                s.bound.insert(id, Bound { target: receiver, args: args.clone(), epoch: s.epoch, is_fixed });
            }
        }
        self.eyes.call(&mut self.state, node);
        let is_cut = is_native && !is_looked_up && !is_spread && text == "splice" && self.cut_off(receiver, args, was);
        if is_native && !is_cut {
            self.writes(node, own, receiver, args);
        }
        if let Some(boxed) = &call.boxed {
            self.out_of_box(boxed)?;
        }
        Ok(node)
    }
    // The objects that a function of the language can write into. The trace does not show what it wrote, and the same
    // value from another source looks as if nothing had happened.
    fn writes(&mut self, node: N, name: Word, receiver: N, args: &[N]) {
        let s = &mut self.state;
        let first = args.first().copied().unwrap_or(NONE);
        let (about, name) = (s.words.about(name), s.words.text(name));
        // push() and pop() are followed entry by entry only where they are called on the list itself.
        let is_writer = |n: N| {
            let own = if n == NONE { None } else { s.object(s.v(n)).filter(|o| o.what == What::Native) };
            own.is_some_and(|o| s.words.about(o.about).writes || ["push", "pop"].contains(&s.words.text(o.about)))
        };
        let mut own = Vec::new();
        if about.writes {
            own.push(receiver);
        }
        if about.writes_first || (["call", "apply"].contains(&name) && is_writer(receiver)) {
            own.push(first);
        }
        if name == "apply" && is_writer(first) {
            own.push(args.get(1).copied().unwrap_or(NONE)); // Reflect.apply()
        }
        let ids: Vec<_> = own.into_iter().filter(|n| *n != NONE).filter_map(|n| s.id_of(s.v(n))).collect();
        for id in &ids {
            s.rewritten.insert(*id, s.steps);
        }
        if !ids.is_empty() {
            self.eyes.rewrote(&mut self.state, node, &ids);
        }
    }
    fn value_or_none(&self, n: N) -> Val {
        if n == NONE {
            Val::Undefined
        } else {
            self.state.v(n)
        }
    }
    // How long lists are after a function of the language. `on` is its `this`, `count` how many arguments it got if
    // anybody knows. push() and pop() on a list that is known are followed entry by entry.
    fn resized(&mut self, name: &str, on: Val, given: &[Val], v: Val, count: Option<usize>) {
        if matches!(name, "apply" | "call") {
            return self.resized_for(name == "call", on, given, v);
        }
        let s = &mut self.state;
        let known = s.id_of(on).and_then(|id| Some((id, *s.lengths.get(&id)?)));
        if let Some((id, before)) = known.filter(|_| matches!(name, "pop" | "push" | "shift" | "splice" | "unshift")) {
            let now = match name {
                "push" | "unshift" => number(v),
                "pop" | "shift" => Some((before - 1.0).max(0.0)),
                _ => count.filter(|_| v.is_ref()).map(|count| {
                    let taken = crate::value::number_of_text(s.about(v));
                    before - taken + (count as f64 - 2.0).max(0.0)
                }),
            };
            match now {
                Some(now) => s.lengths.insert(id, now),
                None => s.lengths.remove(&id),
            };
        }
        if let Some(id) = given.first().and_then(|first| s.id_of(*first)) {
            let length = s.lengths.get(&id).copied().unwrap_or(f64::NAN);
            let is_inside = given.get(1).and_then(|key| number(*key)).is_some_and(|key| key >= 0.0 && key < length);
            let is_put = name == "defineProperty" || (name == "set" && given.len() > 2); // Reflect.set()
            if matches!(name, "assign" | "defineProperties") || (is_put && !is_inside) {
                s.lengths.remove(&id);
            }
        }
        // `[1].forEach([].push, list)`: a function that no trace shows is called with what is given here.
        if given.iter().any(|v| self.is_unseen_code(*v)) {
            given.iter().for_each(|v| self.loses_length(*v));
        }
    }
    // f.call(on, …), f.apply(on, all) and Reflect.apply(f, on, all). What a function of the script does is seen.
    fn resized_for(&mut self, is_call: bool, own: Val, given: &[Val], v: Val) {
        let all: Vec<Val> = Some(own).filter(|own| self.state.is_code(*own)).iter().chain(given).copied().collect();
        let Some(f) = all.first().copied().filter(|f| self.is_unseen_code(*f)) else { return };
        if self.state.what(f) == Some(What::Bound) {
            return all.into_iter().for_each(|v| self.loses_length(v));
        }
        let on = all.get(1).copied().unwrap_or(Val::Undefined);
        let name = self.state.about(f).to_string();
        if is_call {
            let rest = all.get(2..).unwrap_or(&[]);
            return self.resized(&name, on, rest, v, Some(rest.len()));
        }
        match all.get(2).copied().filter(|all| !all.is_nothing()) {
            None => self.resized(&name, on, &[], v, Some(0)),
            Some(passed) => {
                let s = &mut self.state;
                let id = s.id_of(passed);
                let entry = |n| id.and_then(|id| s.held_entry(id, n)).map_or(Val::Undefined, |held| held.v);
                let values = [0.0, 1.0, 2.0].map(entry);
                let count = self.state.length_of(passed).map(|length| length as usize);
                self.resized(&name, on, &values, v, count);
            }
        }
    }
    fn is_unseen_code(&self, v: Val) -> bool {
        matches!(self.state.what(v), Some(What::Native | What::Bound))
    }
    // Nobody knows how long a list is now, or one that was bound to a function.
    fn loses_length(&mut self, v: Val) {
        let s = &mut self.state;
        let Some(id) = s.id_of(v) else { return };
        s.lengths.remove(&id);
        let bound = s.bound.get(&id).map_or(Vec::new(), |made| made.args.clone());
        for id in bound.into_iter().filter(|n| *n != NONE).filter_map(|n| s.id_of(s.v(n))).collect::<Vec<_>>() {
            s.lengths.remove(&id);
        }
    }

    /// V8 gave `v` for this call.
    pub(super) fn called(&mut self, call: &Called, v: Val) -> Result<N, Fault> {
        let f = self.state.frame()?;
        let returned = f.returned;
        let s = &mut self.state;
        if returned != NONE && s.is_same(s.v(returned), v) {
            return Ok(returned);
        }
        let Called { callee, receiver, name, .. } = *call;
        if !s.is_native(s.v(callee)) {
            return self.node_of(call, v, self.has_entered());
        }
        let args = &call.args;
        if call.is_spread && self.eyes.is_for_code() {
            // How many arguments these are is another number the next time, so that none is followed by itself.
            if !self.state.patterns.is_empty() {
                let entries = self.entries_in(args.last().copied().unwrap_or(NONE));
                self.lose_index(args.iter().chain([&receiver]).chain(&entries));
            }
            return self.node_of(call, v, self.has_entered());
        }
        if call.is_spread && self.eyes.links_lists() {
            return self.node_of(call, v, self.has_entered()); // What it got are the entries, and not that list.
        }
        let is_looked_up = self.is_looked_up(callee);
        let s = &mut self.state;
        let name = s.words.text(name).to_string();
        let through = match name.as_str() {
            "next" if args.is_empty() => self.next_of(receiver, v),
            "values" if receiver != NONE => self.iterates(v, receiver),
            _ => None,
        };
        if let Some(node) = through {
            return Ok(node);
        }
        let s = &mut self.state;
        s.iterated.changes();
        let of = s.v(receiver);
        let id = s.id_of(of).filter(|_| !is_looked_up);
        let first = args.first().copied().unwrap_or(NONE);
        if id.is_some_and(|id| s.maps.contains(&id)) {
            if let Some(node) = self.of_map(&name, receiver, args, v) {
                return Ok(node);
            }
        }
        let s = &mut self.state;
        if let Some(length) = id.and_then(|id| s.lengths.get(&id)).copied() {
            match name.as_str() {
                "push" => return Ok(self.push(receiver, args, v)),
                "pop" => return Ok(self.pop(receiver, length, v)),
                "splice" => {
                    if let Some(taken) = self.splice(receiver, args, v).or_else(|| self.moves(&name, receiver, args, v))
                    {
                        return Ok(taken);
                    }
                }
                "fill" | "reverse" | "shift" | "unshift" => {
                    if let Some(gave) = self.moves(&name, receiver, args, v) {
                        return Ok(gave);
                    }
                }
                "at" if first != NONE && is_whole(s.v(first)) => {
                    if let Some(at) = self.from_end(receiver, first, length) {
                        return Ok(self.load(receiver, at, v));
                    }
                }
                _ => {}
            }
        }
        if let (true, true, false) = (name == "subarray", v.is_ref(), receiver == NONE) {
            let start = if first == NONE { Val::Undefined } else { self.state.v(first) };
            self.eyes.part(&mut self.state, of, start, v);
        }
        if !is_looked_up && name == "imul" {
            return Ok(match args[..] {
                [a] => self.state.add(Node::one(Op::Imul, a, v)),
                [a, b] => self.state.add(Node::two(Op::Imul, a, b, v)),
                _ => self.state.nodes.add_call(Op::Imul, Call { args: args.clone(), ..CALL }, v),
            });
        }
        if let Some((size, kind)) = bytes_of(&name).filter(|_| !is_looked_up) {
            if let Some(read) = self.of_bytes(size, kind, receiver, args, v) {
                return Ok(read);
            }
        }
        if !is_looked_up && (name == "exec" || name == "match") {
            let (expression, text) = if name == "exec" { (receiver, first) } else { (first, receiver) };
            if let Some(found) = self.found(&name, expression, text, v)? {
                return Ok(found);
            }
        }
        // Any other search moves its lastIndex as well, and nobody says where to.
        self.lose_index(args.iter().chain([&receiver]));
        // A program can be kept in a text. `charCodeAt.call(text, n)` reads it as well.
        let is_borrowed =
            name == "call" && self.state.is_native(of) && !self.is_looked_up(receiver) && !args.is_empty();
        let (method, text, given) = if is_borrowed {
            (self.state.about(of).to_string(), first, &args[1..])
        } else {
            (name, receiver, &args[..])
        };
        if !is_looked_up && self.state.is_text(self.state.v(text)) {
            if let Some(read) = self.of_text(&method, text, given, v)? {
                return Ok(read);
            }
        }
        self.node_of(call, v, self.has_entered())
    }

    // ---- Maps, bytes and searches
    fn lose_index<'n>(&mut self, nodes: impl Iterator<Item = &'n N>) {
        let s = &mut self.state;
        if s.patterns.is_empty() {
            return;
        }
        for n in nodes.filter(|n| **n != NONE) {
            let id = s.id_of(s.v(*n));
            if let Some(pattern) = id.and_then(|id| s.patterns.get_mut(&id)) {
                pattern.is_lost = true;
            }
        }
    }
    // A Map with numbers as its keys that remembers what was decoded from the program, see remembered.rs: the same as a
    // list.
    fn of_map(&mut self, name: &str, map: N, args: &[N], v: Val) -> Option<N> {
        let key = *args.first()?;
        let s = &self.state;
        if !is_place(s.v(key)) || !self.eyes.is_memory(s.id_of(s.v(map))?) {
            return None;
        }
        match name {
            "get" => Some(self.load(map, key, v)),
            "has" => Some(self.state.add(Node::two(Op::In, key, map, v))),
            "set" => {
                self.store(map, key, *args.get(1)?);
                Some(map)
            }
            _ => None,
        }
    }
    // A number that a DataView reads out of a buffer, put together from its bytes. Only for a program: what the VM
    // works on can be written in ways that nobody sees here, so there it stays a call.
    fn of_bytes(&mut self, size: u32, kind: Option<Op>, view: N, args: &[N], v: Val) -> Option<N> {
        let s = &mut self.state;
        let at = *args.first()?;
        let whole = number(v)?;
        let place = s.v(at);
        let is_place = E::IS_PROGRAM && place.is_plain() && s.texts.number_of(place) >= 0.0;
        if !is_place || !self.eyes.is_program(s, s.v(view)) {
            return None;
        }
        let is_little = match args.get(1) {
            Some(little) if !s.v(*little).is_plain() => return None,
            Some(little) => s.texts.truth(s.v(*little)),
            None => false,
        };
        let mut sum = NONE;
        for n in 0..size {
            let shift = 8 * if is_little { n } else { size - 1 - n };
            let byte = (crate::value::int32(whole) as u32 >> shift) & 255;
            let place = self.state.plus(at, n as f64);
            let mut byte = self.load(view, place, Val::Number(byte as f64));
            if shift > 0 {
                let by = self.state.constant(Val::Number(shift as f64));
                byte = self.two(Sign::Left, byte, by);
            }
            sum = if sum == NONE { byte } else { self.two(Sign::Or, sum, byte) };
        }
        Some(kind.map_or(sum, |kind| self.state.add(Node::one(kind, sum, v))))
    }
    /// A regular expression that begins where it ended the last time, as its flags say. Nobody knows `l` here.
    pub(super) fn learn(&mut self, expression: Val, of: Source) {
        let has = |flag: u16| of.1 & flag != 0;
        if let Some(id) = self.state.id_of(expression).filter(|_| (has(FINDS_ALL) || has(IS_STICKY)) && !has(1 << 6)) {
            self.state.patterns.insert(id, Pattern { is_lost: false, of });
        }
    }
    // What a regular expression finds in a program, from its `lastIndex` on: each piece letter by letter. None if
    // nobody knows where it began or if something else came out than in V8.
    fn found(&mut self, name: &str, expression: N, text: N, v: Val) -> Result<Option<N>, Fault> {
        let s = &mut self.state;
        if !E::IS_PROGRAM || expression == NONE || text == NONE {
            return Ok(None);
        }
        let (own, Val::Text(whole)) = (s.v(expression), s.v(text)) else { return Ok(None) };
        let Some(id) = s.id_of(own) else { return Ok(None) };
        // match() with the flag g finds all of them.
        let is_followed = |p: &&Pattern| !p.is_lost && !(name == "match" && p.of.1 & FINDS_ALL != 0);
        let Some(Pattern { of, .. }) = s.patterns.get(&id).filter(is_followed).copied() else { return Ok(None) };
        if !self.eyes.is_program(s, s.v(text)) {
            return Ok(None);
        }
        let regexp = match s.regexps.get(&of) {
            Some(regexp) => regexp.clone(),
            None => {
                let flags = "gimyusldv".chars().enumerate().filter(|(n, _)| of.1 & 1 << n != 0).map(|(_, c)| c);
                let made = RegExp::new(s.texts.units(of.0), &flags.collect::<String>()).map_err(Fault::Refused)?;
                let made = Rc::new(made);
                s.regexps.insert(of, made.clone());
                made
            }
        };
        let held = s.cells.get(&Place::new(id, LAST_INDEX)).map_or(NONE, |held| held.node);
        let from = if held == NONE { s.constant(Val::Number(0.0)) } else { held };
        let Some(begin) = number(s.v(from)).filter(|x| *x >= 0.0 && x.fract() == 0.0) else {
            return Err(Fault::Refused("a search that begins at no number"));
        };
        let Some(found) = regexp.exec(s.texts.units(whole), begin as usize).map_err(Fault::Refused)? else {
            return Ok(None);
        };
        if !v.is_ref() || number_of_text(s.about(v)) != found.len() as f64 {
            return Ok(None);
        }
        self.eyes.finds(&mut self.state, id, Val::Text(whole));
        let mut named = Vec::new();
        for (name, number) in &regexp.names {
            let piece = self.piece(text, from, begin, whole, &found[*number]);
            let name = Val::Text(self.state.texts.add(name.clone()));
            named.extend(piece.map(|node| (name, node)));
        }
        let mut pieces = Vec::new();
        for (n, range) in found.iter().enumerate() {
            let piece = self.piece(text, from, begin, whole, range);
            pieces.extend(piece.map(|node| (Val::Number(n as f64), node)));
        }
        let holder = self.state.id_of(v).ok_or(Fault::Wrong("a list without a number"))?;
        let epoch = self.state.epoch;
        self.state.matches.insert(holder, Match { pieces, named, epoch });
        let end = found[0].as_ref().map_or(begin, |whole| whole.end as f64);
        let s = &mut self.state;
        let object = s.constant(own);
        let key = Val::Text(s.texts.add_str("lastIndex"));
        let key = s.constant(key);
        let last = s.plus(from, end - begin);
        self.store(object, key, last);
        // Not told as a call: to read the program is nothing that the program does.
        let s = &mut self.state;
        let name = s.words.of("fresh");
        Ok(Some(s.add_call(name, NONE, Vec::new(), v, Call { kind: Kind::Array, ..CALL })))
    }
    fn piece(&mut self, text: N, from: N, begin: f64, whole: u32, range: &Option<Range<usize>>) -> Option<N> {
        let range = range.clone().filter(|range| !range.is_empty())?;
        let at = self.state.plus(from, range.start as f64 - begin);
        let letters = self.state.texts.units(whole)[range].to_vec();
        let piece = self.state.texts.add(letters);
        self.letters(text, at, piece)
    }

    // ---- Texts
    // The number of a letter of a text. V8 says what it is, also where only the beginning of the text is known.
    fn char(&mut self, text: N, at: N, v: Val) -> N {
        let s = &mut self.state;
        let (whole, place) = (s.v(text), s.v(at));
        if let Val::Text(n) = whole {
            if !matches!(v, Val::Number(x) if x.is_nan()) {
                let place = if place.is_plain() { s.texts.number_of(place) } else { 0.0 };
                let place = if place.is_nan() { 0.0 } else { place.trunc() };
                let unit = if place >= 0.0 { s.texts.units(n).get(place as usize).copied() } else { None };
                if !matches!((unit, v), (Some(unit), Val::Number(x)) if unit as f64 == x) {
                    s.long.refute(n, s.shared, &mut s.texts);
                }
            }
        }
        let cell = s.place(text, at);
        let node = s.add(Node { flags: CHAR, cell, ..Node::two(Op::Cell, text, at, v) });
        self.eyes.load(&mut self.state, node, text, at);
        node
    }
    // What a function gives that takes letters out of a text. When it is precise all of them are one and the same: the
    // numbers of the letters, put together again.
    fn of_text(&mut self, name: &str, text: N, args: &[N], v: Val) -> Read {
        let is_precise = self.state.settings.is_precise;
        let first = args.first().copied().unwrap_or(NONE);
        let start = if first == NONE { None } else { number(self.state.v(first)) };
        let is_start = first != NONE && is_whole(self.state.v(first));
        let mut place = None;
        if is_precise
            && is_start
            && (name == "at" || (["slice", "substr"].contains(&name) && start.is_some_and(|x| x < 0.0)))
        {
            let length = self.state.text_length(self.state.v(text)).unwrap_or(0.0);
            place = self.from_end(text, first, length);
        }
        if name == "at" && place.is_none() {
            return Ok(None);
        }
        let at = match place {
            Some(at) => at,
            None if first != NONE => first,
            None => self.state.constant(Val::Number(0.0)),
        };
        let s = &mut self.state;
        let from = s.v(at);
        if from.is_other() {
            return Ok(None);
        }
        if name == "charCodeAt" {
            let is_letter = is_precise && holds_position(from) && !matches!(v, Val::Number(x) if x.is_nan());
            let made = if is_letter { s.number_of_letter(text) } else { None };
            return Ok(Some(made.unwrap_or_else(|| self.char(text, at, v))));
        }
        if !is_precise || !is_place(from) {
            return Ok(None);
        }
        if name == "codePointAt" {
            let is_one = number(v).is_some_and(|x| x < 55296.0 || (x > 57343.0 && x < 65536.0));
            if !is_one {
                return Ok(None);
            }
            let made = if holds_position(from) { s.number_of_letter(text) } else { None };
            return Ok(Some(made.unwrap_or_else(|| self.char(text, at, v))));
        }
        let is_letter = name == "charAt" || name == "at";
        let is_piece = is_letter || ["slice", "substring", "substr"].contains(&name);
        let Val::Text(piece) = v else { return Ok(None) };
        if !is_piece {
            return Ok(None);
        }
        // Where a piece ends has to follow from where it begins: a fixed number of letters behind it.
        if let (Some(end), false) = (args.get(1), is_letter) {
            let is_far = if name == "substr" {
                !s.is_const(*end)
            } else {
                s.gap(first, *end) != Some(s.texts.length(piece) as f64)
            };
            if is_far {
                return Ok(None);
            }
        }
        if args.len() < 2 && !is_letter {
            return Ok(None);
        }
        // Behind the last letter `at` gives no text at all.
        if name == "at" && start.is_some_and(|x| x >= 0.0) {
            let length = self.state.text_length(self.state.v(text)).unwrap_or(0.0);
            let length = self.length_node(text, length);
            self.asks(Sign::Less, at, length);
        }
        Ok(self.letters(text, at, piece))
    }
    // `at(-1)` and `slice(-2, …)` count from the end. None if nobody knows where that is, or if there is none.
    fn from_end(&mut self, holder: N, at: N, length: f64) -> Option<N> {
        let from = number(self.state.v(at))?;
        if from < 0.0 && length + from < 0.0 {
            return None;
        }
        // The call is right for every input, but only what was seen of a list can be given by it.
        if !self.state.is_const(at) && self.eyes.is_input(&mut self.state, at, holder) {
            let of = self.state.v(holder);
            if self.state.is_text(of) || (0..length as usize).all(|n| self.peek(of, n as f64) != NONE) {
                return None;
            }
        }
        // Of 1.5 and of undefined it takes the whole part.
        let zero = self.state.constant(Val::Number(0.0));
        let whole = self.two(Sign::Or, at, zero);
        self.asks(Sign::Same, at, whole);
        let zero = self.state.constant(Val::Number(0.0));
        self.asks(Sign::Less, at, zero);
        if from >= 0.0 {
            return Some(at);
        }
        let length = self.length_node(holder, length);
        let place = self.two(Sign::Add, length, at);
        let zero = self.state.constant(Val::Number(0.0));
        self.asks(Sign::Less, place, zero);
        Some(place)
    }
    // What V8 does here hangs on this comparison, as if the script had a branch for it.
    fn asks(&mut self, sign: Sign, a: N, b: N) {
        let s = &mut self.state;
        if s.is_const(a) {
            return;
        }
        let v = s.calculated(sign, s.v(a), s.v(b));
        let is = s.add(Node::two(Op::Two(sign), a, b, v));
        let not = !s.texts.truth(v);
        let asked = s.add(Node::one(Op::Not, is, Val::Bool(not)));
        let at = self.state.top().and_then(|f| f.last).map_or(0, |i| i.offset);
        self.eyes.branch(&mut self.state, asked, not, at);
    }
    pub(super) fn letters(&mut self, text: N, at: N, piece: u32) -> Option<N> {
        let s = &mut self.state;
        let length = s.texts.length(piece);
        if length == 0 || length > MOST_LETTERS {
            return None;
        }
        if holds_position(s.v(at)) && length == 1 && s.number_of_letter(text).is_some() {
            return Some(text);
        }
        let units = s.texts.units(piece).to_vec();
        let mut all = Vec::new();
        for (n, unit) in units.into_iter().enumerate() {
            let place = self.state.plus(at, n as f64);
            let char = self.char(text, place, Val::Number(unit as f64));
            all.push(self.state.letter(char, unit));
        }
        let mut sum = all[0];
        for letter in &all[1..] {
            let s = &mut self.state;
            let v = s.calculated(Sign::Add, s.v(sum), s.v(*letter));
            sum = s.add(Node::two(Op::Two(Sign::Add), sum, *letter, v));
        }
        Some(sum)
    }

    // ---- Lists
    // `list.splice(list.length - 3, 1, x)`: how many entries lie behind the place is a number of the code, so each one
    // is followed to where it goes, as push() and pop() are. None for any other form, and if an entry was never seen.
    // What only takes the end off is followed by cut_off().
    fn splice(&mut self, list: N, args: &[N], v: Val) -> Option<N> {
        let s = &mut self.state;
        let of = s.v(list);
        let (id, was) = (s.id_of(of)?, s.length_of(of)?);
        let [start, count, put @ ..] = args else { return None };
        let end = s.from_end_of(*start, of, was)?;
        let taken = number(s.v(*count)).filter(|x| x.fract() == 0.0 && *x >= 0.0 && *x <= end)?;
        if !(end > 0.0) || end > was.min(MOST_MOVED) || end.fract() != 0.0 {
            return None;
        }
        if s.is_const(*count) && put.is_empty() && taken == end || !v.is_ref() {
            return None;
        }
        let (end, taken) = (end as usize, taken as usize);
        let mut held = Vec::new();
        for n in 0..end {
            // What a function of the language wrote there is not known.
            held.push(s.held_entry(id, was - end as f64 + n as f64).filter(|one| !one.is_over)?.v);
        }
        self.eyes.only_for(&mut self.state, *count);
        let before = self.length_node(list, was);
        let mut all = Vec::new();
        for (n, v) in held.into_iter().enumerate() {
            let at = self.state.plus(before, n as f64 - end as f64);
            all.push(self.load(list, at, v));
        }
        let now: Vec<N> = put.iter().chain(&all[taken..]).copied().collect();
        for (n, node) in now.into_iter().enumerate() {
            if all.get(n) != Some(&node) {
                let at = self.state.plus(before, n as f64 - end as f64);
                self.store(list, at, node);
            }
        }
        if put.len() != taken {
            let now = self.state.plus(before, put.len() as f64 - taken as f64);
            self.store(list, self.state.length, now);
        }
        Some(self.new_list(v, &all[..taken]))
    }
    // A list that the instruction made itself is as long for every input, so what these do to it is done to what is
    // known of its entries. None if one of them, or a place that is given, is not known.
    fn moves(&mut self, name: &str, list: N, args: &[N], v: Val) -> Option<N> {
        let s = &mut self.state;
        let of = s.v(list);
        if !self.eyes.is_own_list(s, of) {
            return None;
        }
        let (id, length) = (s.id_of(of)?, s.length_of(of)?);
        if length > MOST_MOVED {
            return None;
        }
        let mut held = Vec::new();
        for n in 0..length as usize {
            held.push(s.held_entry(id, n as f64).filter(|one| !one.is_over)?.v);
        }
        let places = match name {
            "splice" if args.len() < 2 || !v.is_ref() => return None,
            "splice" => &args[..2],
            "fill" => args.get(1..).unwrap_or(&[]),
            _ => &[],
        };
        let mut at = Vec::new();
        for place in places {
            at.push(number(s.v(*place)).filter(|_| s.is_const(*place) && is_whole(s.v(*place)))?);
        }
        let from_start = |x: f64| if x < 0.0 { (length + x).max(0.0) } else { x.min(length) } as usize;
        let mut all = Vec::new();
        for (n, v) in held.into_iter().enumerate() {
            let at = self.state.constant(Val::Number(n as f64));
            all.push(self.load(list, at, v));
        }
        let mut now = all.clone();
        let mut gave = Vec::new();
        match name {
            "splice" => {
                let from = from_start(at[0]);
                let count = at[1].max(0.0).min((now.len() - from) as f64) as usize;
                gave = now.splice(from..from + count, args[2..].iter().copied()).collect();
            }
            "fill" => {
                let value = args.first().copied().unwrap_or_else(|| self.state.constant(Val::Undefined));
                let from = at.first().map_or(0, |x| from_start(*x));
                let end = at.get(1).map_or(now.len(), |x| from_start(*x));
                now.iter_mut().take(end).skip(from).for_each(|node| *node = value);
            }
            "reverse" => now.reverse(),
            "shift" if !now.is_empty() => gave.push(now.remove(0)),
            "unshift" => now = args.iter().chain(&all).copied().collect(),
            _ => {}
        }
        for (n, node) in now.iter().enumerate().filter(|(n, node)| all.get(*n) != Some(*node)) {
            let at = self.state.constant(Val::Number(n as f64));
            self.store(list, at, *node);
        }
        if now.len() != all.len() {
            let length = self.state.constant(Val::Number(now.len() as f64));
            self.store(list, self.state.length, length);
        }
        Some(match name {
            "splice" => self.new_list(v, &gave),
            "shift" => gave.first().copied().unwrap_or_else(|| self.state.constant(Val::Undefined)),
            "unshift" => self.state.constant(Val::Number(now.len() as f64)),
            _ => list,
        })
    }
    // A list that such a function gave. Nobody else has it yet, so what this stretch reads from it is what was taken.
    fn new_list(&mut self, v: Val, entries: &[N]) -> N {
        let kind = if entries.is_empty() { Kind::Array } else { Kind::List };
        let node = self.made(kind, false, entries.to_vec(), v);
        self.hold(v, entries);
        node
    }
    // `list.splice(list.length - n, n)` takes the end off a list, as n times pop() does. How long it is then is made of
    // how long it was. True if it is one.
    fn cut_off(&mut self, list: N, args: &[N], was: Option<f64>) -> bool {
        let s = &mut self.state;
        let of = s.v(list);
        let (Some(id), Some(was)) = (s.id_of(of), was) else { return false };
        let Some(count) = s.count_of_end(args, of, was) else { return false };
        let Some(n) = number(s.v(count)).filter(|n| *n >= 0.0 && *n <= was) else { return false };
        if s.length_of(of) != Some(was - n) {
            return false;
        }
        let before = self.length_node(list, was);
        let s = &mut self.state;
        s.lengths.insert(id, was);
        let now = s.add(Node::two(Op::Two(Sign::Subtract), before, count, Val::Number(was - n)));
        self.store(list, self.state.length, now);
        true
    }
    pub(super) fn push(&mut self, list: N, args: &[N], v: Val) -> N {
        let of = self.state.v(list);
        let known = self.state.length_of(of).unwrap_or(0.0);
        let length = number(v).map_or(known, |v| v - args.len() as f64);
        let before = self.length_before(list, length);
        for (n, node) in args.iter().enumerate() {
            let at = self.behind(before, n);
            self.store(list, at, *node);
        }
        let after = self.behind(before, args.len());
        let s = &mut self.state;
        if let (Some(id), Some(now)) = (s.id_of(of), number(s.v(after))) {
            s.lengths.insert(id, now);
        }
        self.store(list, self.state.length, after);
        after
    }
    fn behind(&mut self, before: N, n: usize) -> N {
        let low = self.state.nodes.size(before).low;
        let at = self.state.plus(before, n as f64);
        if low != 0.0 && n > 0 {
            self.state.with_low(at, low)
        } else {
            at
        }
    }
    // The length that push() and pop() begin with, as it is kept
    fn length_before(&mut self, list: N, length: f64) -> N {
        let node = self.length_node(list, length);
        let nodes = &self.state.nodes;
        let from = nodes.get(node).from;
        if !self.eyes.is_for_code() || from == NONE {
            return node;
        }
        match nodes.size(from).of {
            NONE if nodes.get(from).op == Op::Two(Sign::Add) => from,
            NONE => node,
            of => of,
        }
    }
    fn pop(&mut self, list: N, length: f64, v: Val) -> N {
        let before = self.length_before(list, length);
        if !self.state.texts.truth(self.state.v(before)) {
            self.eyes.empty(&mut self.state, before);
            return self.state.constant(Val::Undefined);
        }
        let s = &mut self.state;
        let mut last = s.plus(before, -1.0);
        let Node { op, args, .. } = *s.nodes.get(last);
        let is_sum = op == Op::Two(Sign::Add) && !matches!(s.v(args[0]), Val::Undefined);
        let more = if is_sum { number(s.v(args[1])).unwrap_or(0.0) } else { 0.0 };
        let low = s.nodes.size(before).low.max(-more);
        let is_stack = s.id_of(s.v(list)).is_some_and(|id| s.stacks.contains(&id));
        if self.eyes.is_for_code() && op != Op::Const && low != 0.0 && !is_stack {
            last = s.with_low(last, low);
        }
        let node = self.load(list, last, v);
        self.store(list, self.state.length, last);
        node
    }

    // ---- New objects
    // Like a call, it stays where it is: made twice, it is two objects.
    pub(super) fn made(&mut self, kind: Kind, is_literal: bool, args: Vec<N>, v: Val) -> N {
        self.made_as(Call { kind, is_literal, ..CALL }, args, v)
    }
    pub(super) fn made_as(&mut self, about: Call, args: Vec<N>, v: Val) -> N {
        let s = &mut self.state;
        let length = if about.kind == Kind::Array { s.length_of(v).unwrap_or(0.0) } else { 0.0 };
        let name = s.words.of("fresh");
        let node = s.add_call(name, NONE, args, v, Call { length, ..about });
        self.eyes.call(&mut self.state, node);
        node
    }
    pub(super) fn construct(&mut self, called: N, args: Vec<N>, is_spread: bool) -> Result<(), Fault> {
        let parents = self.parents_of(called);
        let s = &mut self.state;
        // Above all that a script wrote there can be one of the language, which then is the one that makes the object.
        let callee = parents.last().copied().filter(|n| s.is_native(s.v(*n))).unwrap_or(called);
        let name = s.words.of("new");
        let call =
            Rc::new(Called { callee, receiver: NONE, args, name, is_spread, newest: s.newest, parents, boxed: None });
        let f = s.frame()?;
        f.forms.built = NONE;
        f.call = Some(call.clone());
        f.entry = -1;
        if self.state.makes_code(self.state.v(callee)) {
            self.eyes.makes_code(&mut self.state, &call.args);
        }
        self.state.frame()?.pending = Some(Pending::New(call));
        Ok(())
    }
    pub(super) fn has_entered(&self) -> bool {
        self.state.top().is_some_and(|f| f.entered)
    }
    pub(super) fn constructed(&mut self, call: &Called, v: Val) -> N {
        let has_entered = self.has_entered();
        let (built, returned) = self.state.top().map_or((NONE, NONE), |f| (f.forms.built, f.returned));
        let of = self.state.v(call.callee);
        let is_native = self.state.is_native(of);
        if built != NONE && self.state.is_same(self.state.v(built), v) {
            return built;
        }
        if self.eyes.is_for_code() && !is_native {
            self.is_seen(returned, v);
            // From the constructor of a class above
            if returned != NONE && self.state.is_same(self.state.v(returned), v) {
                return returned;
            }
        }
        let s = &mut self.state;
        if !has_entered {
            s.ran_unseen(of);
        }
        let about = s.about(of).to_string();
        if !is_native || (call.is_spread && !self.eyes.is_for_code()) {
            let what = s.words.of(&format!("new {about}"));
            return self.made_of(v, what);
        }
        if about == "Map" && call.args.is_empty() {
            if let Some(id) = s.id_of(v) {
                s.maps.insert(id);
            }
        }
        let given = call.args.first().map(|n| s.v(*n)).filter(|v| v.is_ref());
        if let Some(buffer) = given.filter(|_| !call.is_spread) {
            let [start, count] = [1, 2].map(|at| call.args.get(at).map_or(Val::Undefined, |n| s.v(*n)));
            let about = s.words.of(&about);
            self.eyes.view(s, v, buffer, [start, count], about);
        }
        if let Some(size) = super::views::new_bytes(&self.state, v, &about, &call.args).filter(|_| !call.is_spread) {
            self.eyes.new_bytes(&mut self.state, v, size);
        }
        if about == "RegExp" && !call.is_spread {
            if let Some(source) = self.source_of(&call.args) {
                self.learn(v, source);
            }
        }
        self.worked_out(v, &call.args, call.newest);
        let s = &mut self.state;
        let args = if call.is_spread { s.spread_last(call.args.clone()) } else { call.args.clone() };
        let node = s.add_call(call.name, call.callee, args.clone(), v, CALL);
        self.eyes.takes(&mut self.state, &args);
        self.eyes.call(&mut self.state, node);
        node
    }
    /// The source and the flags of a regular expression in the code, if this is one
    pub(super) fn pattern(&mut self, of: Source) -> Option<Vec<N>> {
        let s = &mut self.state;
        let flags: String =
            "gimyusldv".chars().enumerate().filter(|(n, _)| of.1 & 1 << n != 0).map(|(_, c)| c).collect();
        // Nobody knows `l` here, and what a script holds became one in V8.
        if flags.contains('l') {
            return None;
        }
        let flags = Val::Text(s.texts.add_str(&flags));
        Some(vec![s.constant(Val::Text(of.0)), s.constant(flags)])
    }
    // `patternOf(source, flags)` of src/patterns.js for `new RegExp()`. A source that is no regular expression made
    // `new` throw, so it does not come here.
    fn source_of(&mut self, args: &[N]) -> Option<Source> {
        let s = &mut self.state;
        let Some(Val::Text(source)) = args.first().map(|n| s.v(*n)) else { return None };
        let flags = match args.get(1).map(|n| s.v(*n)) {
            Some(Val::Text(n)) => s.texts.units(n).to_vec(),
            Some(Val::Undefined) | None => Vec::new(),
            _ => return None,
        };
        let bit = |c: &u16| "gimyusldv".bytes().position(|own| own as u16 == *c);
        Some((source, flags.iter().filter_map(bit).fold(0, |all, n| all | 1 << n)))
    }

    // ---- What the caller gave
    pub(super) fn is_function(&self, n: N, code: u32) -> bool {
        if n == NONE {
            return false;
        }
        let s = &self.state;
        let v = s.nodes.itself(n).unwrap_or_else(|| s.v(n));
        s.object(v).is_some_and(|o| o.what == What::Function && o.about == s.codes[code as usize])
    }
    /// What the caller gave, when the caller is known.
    pub(super) fn passed(&mut self, code: u32, values: &[Val]) -> Passed {
        let Some(call) = self.state.top().and_then(|f| f.call.clone()) else { return Passed::default() };
        let Called { callee, receiver, is_spread, name, .. } = *call;
        let args = &call.args;
        let arg = |n: usize| args.get(n).copied().unwrap_or(NONE);
        let is_it = self.is_function(callee, code);
        if is_it && !is_spread {
            let mut all = vec![receiver];
            all.extend(args);
            return Passed::whole(all);
        }
        let of = self.state.v(callee);
        if self.state.what(of) == Some(What::Bound) {
            let about = self.state.about(of);
            let (target, count) = about.split_once('+').unwrap_or((about, "0"));
            let is_target = target == self.state.words.text(self.state.codes[code as usize]);
            // `this` and what was bound. None of it when the number is damaged, as in JavaScript.
            let count = 1.0 + number_of_text(count.split('+').next().unwrap_or(""));
            let count = if count > 0.0 { count as usize } else { 0 };
            if is_target && count <= MOST_BOUND {
                // What was bound, `this` first, is known if the same instruction did it.
                let made = self.state.id_of(of).and_then(|id| self.state.bound.get(&id));
                let own = made.filter(|made| made.epoch == self.state.epoch).map_or(&[][..], |made| &made.args);
                let before = (0..count).map(|n| own.get(n).copied().unwrap_or(NONE)).collect();
                return self.in_turn(before, args, is_spread, values);
            }
        }
        // Through a built-in that passes a list or its own arguments on.
        if is_it {
            return self.in_turn(vec![receiver], args, is_spread, values);
        }
        let goes_over = self.state.is_native(of) && self.state.words.about(name).goes_over;
        let name = &*self.state.words.text(name).to_owned();
        let (is_apply, is_call) = (name == "apply", name == "call");
        if is_apply && self.is_function(receiver, code) {
            if args.len() < 2 && !is_spread {
                return Passed::whole(vec![arg(0)]); // `f.apply(on)`
            }
            return self.listed(arg(1), vec![arg(0)], values);
        }
        if is_apply && self.is_function(arg(0), code) {
            return self.listed(arg(2), vec![arg(1)], values);
        }
        if is_call && self.is_function(receiver, code) {
            return self.in_turn(Vec::new(), args, is_spread, values);
        }
        if goes_over && self.is_function(arg(0), code) {
            let (nodes, count) = (self.entry_for(receiver, arg(1), values), self.brought_by(receiver, name));
            return Passed { nodes, spread: None, count };
        }
        let is_own = self.state.is_native(of) && self.is_function(arg(0), code);
        Passed { count: if is_own { self.brought_by(receiver, name) } else { None }, ..Passed::default() }
    }
    /// How many arguments a method of a list gives to the function that it calls
    fn brought_by(&self, list: N, name: &str) -> Option<usize> {
        let s = &self.state;
        if list == NONE || !matches!(s.what(s.v(list)), Some(What::Array | What::Typed)) {
            return None;
        }
        match name {
            "sort" | "toSorted" => Some(2),
            "reduce" | "reduceRight" => Some(4),
            "every" | "filter" | "find" | "findIndex" | "findLast" | "findLastIndex" | "flatMap" | "forEach"
            | "map" | "some" => Some(3),
            _ => None,
        }
    }
    // The last of several arguments can be a list of all others.
    fn in_turn(&mut self, mut before: Vec<N>, args: &[N], is_spread: bool, values: &[Val]) -> Passed {
        if !is_spread {
            before.extend(args);
            return Passed::whole(before);
        }
        let Some((last, others)) = args.split_last() else { return before.into() };
        before.extend(others);
        self.listed(*last, before, values)
    }
    fn listed(&mut self, list: N, before: Vec<N>, values: &[Val]) -> Passed {
        let of = if list == NONE { Val::Undefined } else { self.state.v(list) };
        let Some(id) = self.state.id_of(of) else {
            return if list == NONE { before.into() } else { Passed::whole(before) };
        };
        let first = before.len();
        let of_arguments = self.state.forms.counts.get(&id).copied();
        let length = if self.state.is_array(of) { self.state.length_of(of).map(|n| n as usize) } else { of_arguments };
        let count = length.map(|length| (first + length).saturating_sub(1));
        let mut passed = before;
        passed.extend(self.entries_in(list));
        // What nobody wrote into a list that came from outside shows in what the function got of it.
        let end = if self.state.is_array(of) { self.state.length_of(of).unwrap_or(f64::INFINITY) } else { 0.0 };
        for (n, v) in values.iter().enumerate().skip(first) {
            if (n - first) as f64 >= end {
                break;
            }
            if passed.len() <= n {
                passed.resize(n + 1, NONE);
            }
            if passed[n] == NONE {
                let key = self.state.constant(Val::Number((n - first) as f64));
                passed[n] = self.load(list, key, *v);
            }
        }
        Passed { nodes: passed, spread: Some((list, first)), count }
    }
    // `list.map(f)` calls f with each entry, its number and the list. Which entry it is shows in what f got.
    fn entry_for(&mut self, list: N, receiver: N, values: &[Val]) -> Vec<N> {
        // Only before the program: what an instruction hands to such a function stays in one piece.
        if self.eyes.is_in_step(&self.state) {
            return Vec::new();
        }
        let s = &mut self.state;
        let Some(f) = s.frames.last_mut() else { return Vec::new() };
        f.entry += 1;
        let n = f.entry as f64;
        let of = if list == NONE { Val::Undefined } else { s.v(list) };
        let id = if s.is_array(of) { s.id_of(of) } else { None };
        let held = id.and_then(|id| s.held_entry(id, n)).filter(|held| !held.is_over);
        let (Some(held), Some(v)) = (held, values.get(1).copied()) else { return Vec::new() };
        if !s.is_same(held.v, v) {
            return Vec::new();
        }
        let receiver = if receiver == NONE { s.constant(Val::Undefined) } else { receiver };
        let key = s.constant(Val::Number(n));
        let entry = self.load(list, key, v);
        let key = self.state.constant(Val::Number(n));
        vec![receiver, entry, key, list]
    }
    /// What `object.key` and `object.key = value` give to an accessor of the script, or None if this is none. A trap of a
    /// Proxy or a key that is made to a text has another `this`.
    pub(super) fn to_accessor(&mut self, values: &[Val]) -> Option<Vec<N>> {
        let f = self.state.top()?;
        let set = f.set.filter(|set| f.last.is_some_and(|last| last.offset == set.by))?;
        let mut all = vec![set.object];
        all.extend(Some(set.node).filter(|n| *n != NONE));
        if values.len() > all.len() || (values.len() < 2 && !self.eyes.is_for_code()) {
            return None;
        }
        let of = self.state.v(set.object);
        (of.is_ref() && self.state.is_same(of, *values.first()?)).then_some(all)
    }
    /// The function itself, which its own code reads when it calls itself by its name. Undefined if nobody saw it.
    pub(super) fn itself(&self, callee: N) -> Val {
        if callee == NONE {
            return Val::Undefined;
        }
        self.state.nodes.itself(callee).unwrap_or_else(|| self.state.v(callee))
    }
    /// The same as the caller found it
    pub(super) fn callee_of(&self, code: u32) -> N {
        let Some(call) = self.state.top().and_then(|f| f.call.as_ref()) else { return NONE };
        let name = self.state.words.text(call.name);
        let first = call.args.first().copied().unwrap_or(NONE);
        let passes = name == "call" || name == "apply";
        let all = if passes { vec![call.callee, call.receiver, first] } else { vec![call.callee] };
        all.into_iter().find(|n| self.is_function(*n, code)).unwrap_or(NONE)
    }
}
