//! What happens, in the order in which it happens: functions that begin and end, and bytecodes without a formula. The
//! first half of `Taint` in src/taint.js.

use super::at::{interface, units, At, Back, Each, Entry, Opaque, Regex, Running, MOST_PARTS};
use super::names::{gives, Facts, Gives};
use super::origins::Run;
use super::parts::{places_from, places_of, places_of_text, Place, MOST_FOUND};
use super::promises::{intrinsic, Found, With};
use super::sets::Set;
use super::store::{Label, Of, What};
use crate::regexp::RegExp;
use crate::value::Val;
use crate::walk::code::{Operand, Slot};
use crate::walk::eyes::Eyes;
use crate::walk::node::{Op, N, NONE};
use crate::walk::place::{Holder, Key, Place as Cell};
use crate::walk::state::{Frame, State};
use crate::walk::words::What as Class;
use std::rc::Rc;

/// Promises that can be the one that came out
const MOST_CHOICES: usize = 32;

impl Eyes for super::at::Taint {
    fn is_every_read(&self) -> bool {
        true
    }
    fn load(&mut self, s: &mut State, node: N, object: N, key: N) {
        let mut at = self.with(s);
        at.meets(node);
        at.load(node, object, key);
        at.history_load(node, object, key);
    }
    fn write(&mut self, s: &mut State, _: Cell, node: N, object: N, key: N, _: Option<f64>) {
        let mut at = self.with(s);
        at.meets(node);
        at.write(Of::walk(node), Of::walk(object), Of::walk(key));
        at.history_write(node, object, key);
    }
    fn put(&mut self, s: &mut State, register: u32, node: N) {
        let mut at = self.with(s);
        at.meets(node);
        if let Some(of) = at.t.aliased(at.s.nodes.get(node)) {
            at.t.notes.stands_for.set(node, of);
        }
        at.parameter(node, register);
        at.vm_saw(node, false);
        at.history_meets(node);
    }
    fn call(&mut self, s: &mut State, node: N) {
        let mut at = self.with(s);
        at.meets(node);
        at.call(node);
        at.history_call(node);
    }
    fn at(&mut self, s: &mut State) {
        let mut at = self.with(s);
        if let Some(acc) = at.s.top().map(|top| top.acc) {
            at.meets(acc); // Now, because a result that is returned is kept by nobody but the caller
        }
        at.begins();
        at.history_step();
        at.goes_on();
    }
    fn enter(&mut self, s: &mut State) -> Option<u32> {
        let mut at = self.with(s);
        at.history_enter();
        at.vm_enters();
        at.enter();
        None
    }
    fn links_lists(&self) -> bool {
        true
    }
    /// The calculations behind a text go through an iterator by its calls, see `Round` in history.rs.
    fn opens_iterators(&self) -> bool {
        self.history.is_none()
    }
    fn leave(&mut self, s: &mut State, gone: &mut Frame) {
        let mut at = self.with(s);
        at.leave(gone);
        at.history_leave(gone);
        at.vm_leaves(gone.id);
    }
    fn branch(&mut self, s: &mut State, node: N, answer: bool, at: u32) {
        self.with(s).history_branch(node, answer, at);
    }
    fn caught(&mut self, s: &mut State, _: bool, _: N) {
        self.with(s).catch();
    }
    fn runs_with(&mut self, s: &mut State, runs: &[u64], v: Val) -> Vec<u64> {
        let runs: Vec<Holder> = runs.iter().map(|id| *id as Holder).collect();
        let mut at = self.with(s);
        let (promises, mut seen) = at.promises();
        promises.runs_with(&runs, v, &mut seen).into_iter().map(u64::from).collect()
    }
    fn one_of(&mut self, s: &mut State, nodes: &[N]) -> N {
        let mut at = self.with(s);
        let all = at.of_walk(nodes);
        let Some(one) = at.one_of(all) else { return nodes[0] };
        let is_open = at.own(one) == Some(What::Made(Label::Settled)) && at.v(one).is_other();
        at.into_walk(one, is_open)
    }
    fn is_shared(&self, s: &State, v: Val) -> bool {
        super::at::Taint::is_shared(self, s, v)
    }
    fn is_asked(&self, s: &State, v: Val) -> bool {
        super::at::owner(s, v).is_some()
    }
    fn nodes(&mut self) -> Vec<N> {
        self.roots()
    }
    fn hangs_on(&mut self, n: N, left: &mut Vec<N>) {
        super::at::Taint::hangs_on(self, n, left);
    }
    fn swept(&mut self, s: &mut State) {
        super::at::Taint::swept(self, s);
    }
}

impl At<'_, '_, '_> {
    fn meets(&mut self, n: N) {
        if n != NONE && self.t.wanted.keeps() && self.t.notes.step.get(n).is_none() {
            self.t.notes.step.set(n, self.s.steps);
        }
    }
    /// Notes who does what comes now. What the bytecode before it handed out was done by the one before.
    fn goes_on(&mut self) {
        if self.t.wanted.keeps() {
            let run = self.t.running.last().and_then(|one| one.run);
            self.t.runs.goes_on(run, self.s.steps);
        }
        let acc = self.frame().map_or(NONE, |frame| frame.acc);
        self.vm_goes_on(acc);
    }
    /// The function that runs, and the one that called it
    fn frame(&self) -> Option<&Frame> {
        self.s.frames.last()
    }
    fn above(&self) -> Option<&Frame> {
        self.s.frames.len().checked_sub(2).map(|n| &self.s.frames[n])
    }
    pub fn held(&self, slot: Slot) -> Option<Of> {
        self.frame()?.register(slot).and_then(|register| Self::some(register.node))
    }
    pub fn acc(&self) -> Of {
        Of::walk(self.frame().map_or(0, |frame| frame.acc))
    }

    // ---- Functions begin and end
    fn enter(&mut self) {
        let Some(frame) = self.frame() else { return };
        let (code, own) = (frame.code, frame.spread.map(|(list, _)| Of::walk(list)));
        let call = self.above().and_then(|caller| caller.call.clone());
        // What it was given with `...`, if its caller did that. A getter runs without a call.
        let by_call = call.filter(|call| call.is_spread).filter(|call| {
            self.s.words.text(call.name) == "call" || call.callee == NONE || !self.is_native(self.s.v(call.callee))
        });
        let spread = own.or_else(|| by_call.and_then(|call| call.args.last().copied()).and_then(Self::some));
        let each = match self.above() {
            Some(_) => self.each(code),
            None => self.t.promises.has_reactions(code).then_some(Each::Reacts),
        };
        let caller = self.t.running.last().and_then(|one| one.run);
        let run = Run { code, caller, at: self.s.steps };
        let run = if self.t.wanted.keeps() { Some(self.t.runs.begin(run)) } else { None };
        self.t.running.push(Running { spread, each, run, ..Running::default() });
    }
    /// A function gave something to a built-in or to a bytecode that ran it, such as a callback, a getter or
    /// toString().
    fn leave(&mut self, gone: &mut Frame) {
        let own = self.t.running.pop().unwrap_or_default();
        let last = gone.last.map_or("", |i| self.s.code.names[i.name as usize].text.as_str());
        let acc = Of::walk(gone.acc);
        if let Some(reaction) = own.reaction.filter(|_| last == "Return") {
            self.t.promises.gives(&reaction, acc);
        }
        if self.s.frames.is_empty() || !matches!(last, "Return" | "SuspendGenerator") {
            return;
        }
        self.running().ran = true;
        let call = self.frame().and_then(|caller| caller.call.clone());
        let about = self.t.codes[gone.code as usize];
        let mut acc = acc;
        let mut callee = Val::Undefined;
        let mut receiver = Val::Undefined;
        if let Some(call) = &call {
            let passes = matches!(self.s.words.text(call.name), "call" | "apply");
            let more = [Some(call.receiver), call.args.first().copied()].map(|n| n.filter(|_| passes));
            let all = [Some(call.callee)].into_iter().chain(more).flatten().filter(|n| *n != NONE);
            let called = all.into_iter().find(|n| self.is_code_of(self.s.v(*n), about));
            if let Some(called) = called {
                acc = self.picked_in(acc, Of::walk(called)); // Another function would have given something else
                gone.acc = self.into_walk(acc, false);
                if self.s.v(called).is_ref() && called == call.callee {
                    return;
                }
            }
            callee = Self::some(call.callee).map_or(Val::Undefined, |of| self.v(of));
            receiver = Self::some(call.receiver).map_or(Val::Undefined, |of| self.v(of));
        }
        let from = self.sources(acc);
        let certain = self.certain(from);
        let back = self.running().back.take();
        let mut back = back.unwrap_or(Back {
            from: Set::EMPTY,
            refs: Vec::new(),
            sure: None,
            all: Vec::new(),
            count: 0,
            latest: acc,
        });
        back.count += 1;
        back.latest = acc;
        if back.all.len() <= MOST_PARTS {
            back.all.push(acc);
        }
        if self.v(acc).is_ref() {
            back.refs.push(acc);
        }
        back.from = self.union(back.from, from);
        back.sure = Some(self.both(back.sure, certain));
        let all = back.from;
        self.running().back = Some(back);
        if !self.is_native(callee) {
            return;
        }
        // What reduce(), every() and the like give is what the last run gave, and a longer list has another last one.
        let count = self.count_of(receiver).filter(|_| !matches!(self.v(acc), Val::Undefined));
        if let Some(count) = count {
            acc = self.picked(acc, count);
        }
        // That there was a last run at all is what the ones before it decided.
        if self.facts(callee).has(Facts::ASKS) && all != Set::EMPTY {
            let all = self.as_choice(all);
            let by = self.fixed(all);
            acc = self.picked(acc, by);
        }
        gone.acc = self.into_walk(acc, false);
    }
    /// Whether this is the function of the script with that name
    fn is_code_of(&self, v: Val, about: u32) -> bool {
        self.s.object(v).is_some_and(|object| object.what == Class::Function && object.about == about)
    }
    fn catch(&mut self) {
        let acc = self.acc();
        let thrown = self.t.thrown.take();
        self.running().opaque = None;
        // After an `await` that failed, it is the same node: nothing is made of itself.
        if let Some(thrown) = thrown.filter(|thrown| *thrown != acc) {
            if self.is_same(self.v(thrown), self.v(acc)) {
                self.set_by(acc, thrown);
            }
        }
    }

    // ---- What a built-in runs a function with
    /// Who runs this function, if a built-in does it for the entries of a list, Map or Set, or for the letters of a text
    fn each(&mut self, code: u32) -> Option<Each> {
        let about = self.t.codes[code as usize];
        let call = self.above()?.call.clone()?;
        let callee = Self::some(call.callee).map(|of| self.v(of)).filter(|v| self.is_native(*v))?;
        let name = self.s.about(callee).to_string();
        if self.s.words.text(call.name) == "new" && name == "Promise" {
            return Some(Each::Settles);
        }
        let receiver = Self::some(call.receiver);
        let args = self.of_walk(&call.args);
        if matches!(name.as_str(), "replace" | "replaceAll") {
            return self.each_place(receiver?, &args, &name, about);
        }
        // Array.from(list, f) and the like, or list.map(f)
        let is_from = matches!(name.as_str(), "from" | "groupBy") && self.is_native(self.v_of(receiver));
        let (of, by) = if is_from { (args.first().copied(), args.get(1)) } else { (receiver, args.first()) };
        let of = of?;
        let v = self.v(of);
        let is_iterated = is_from && (matches!(v, Val::Text(_)) || self.is_list(v));
        if (!is_from && gives(&name).is_none()) || !(is_iterated || self.is_plain(v)) {
            return None;
        }
        if !self.is_code_of(self.v_of(by.copied()), about) {
            return None;
        }
        let above = self.t.running.len().checked_sub(1).and_then(|n| self.t.running[n].back.as_ref());
        let (count, from) = above.map_or((0, Set::EMPTY), |back| (back.count, back.from));
        let latest = above.map(|back| back.latest);
        let refs = above.map_or(Vec::new(), |back| back.refs.clone());
        let in_order = is_from || Facts::of(&name).has(Facts::EACH);
        let given: &[Gives] = if !self.is_list(v) && !is_from && self.is_plain(v) {
            &[Gives::Entry, Gives::Entry]
        } else {
            gives(&name).unwrap_or(&[Gives::Entry, Gives::At])
        };
        let from = self.fixed(from);
        let all = [of].into_iter().chain(args.get(1).copied()).chain([from]).chain(refs).collect();
        let all = self.made(all);
        let some = self.maybe(all);
        let (mut before, mut at) = (None, None);
        if name == "reduce" {
            before = if count > 0 { latest } else { args.get(1).copied() };
            at = Some(count + u64::from(args.len() <= 1));
        } else if in_order {
            at = Some(count);
        }
        Some(Each::Entry(Rc::new(Entry { of, gives: given, some, before, at })))
    }
    /// The same for text.replace(what, f)
    fn each_place(&mut self, receiver: Of, args: &[Of], name: &str, about: u32) -> Option<Each> {
        let v = self.v(receiver);
        if !matches!(v, Val::Text(_)) || !self.is_code_of(self.v_of(args.get(1).copied()), about) {
            return None;
        }
        let places = match self.t.running.last().and_then(|above| above.places.clone()) {
            Some(places) => places,
            None => {
                let text = self.units_of(v);
                let places: Rc<[Place]> = self.places_in(&text, args.first().copied(), name)?.into();
                self.running().places = Some(places.clone());
                places
            }
        };
        let count = self.t.running.last().and_then(|above| above.back.as_ref()).map_or(0, |back| back.count);
        let place = places.get(count as usize)?.clone();
        // A text is looked for as a whole. What a pattern takes after its first letter is often of any length.
        let is_text = matches!(self.v_of(args.first().copied()), Val::Text(_));
        let until = if is_text { place.end } else { place.end.min(place.start + 1) };
        Some(Each::Place { of: receiver, place, until })
    }
    /// Where replace() finds something. What it looks for picks the places, so it must not be made of a reading.
    pub fn places_in(&mut self, text: &[u16], what: Option<Of>, name: &str) -> Option<Vec<Place>> {
        let v = self.v_of(what);
        let is_all = name == "replaceAll";
        let pattern = if let Val::Text(_) = v { None } else { Some(self.pattern_of(v)?) };
        let all = self.made(what.into_iter().collect());
        if self.sources(all) != Set::EMPTY {
            return None;
        }
        let Some(pattern) = pattern else {
            let what = self.units_of(v);
            return places_of_text(text, &what, is_all);
        };
        self.places(text, &pattern, false, pattern.flags.contains('g'))
    }
    pub fn pattern_of(&self, v: Val) -> Option<Rc<Regex>> {
        self.t.patterns.get(&self.id(v)?).cloned()
    }
    /// Where a pattern finds something, `all_of_it` with the flag g. JavaScript itself says it for one that the core
    /// does not know. Without anybody who does, that is counted.
    pub fn places(&mut self, text: &[u16], what: &Regex, all_of_it: bool, is_all: bool) -> Option<Vec<Place>> {
        if let Some(of) = if all_of_it { &what.of_all } else { &what.of } {
            return places_of(text, of, is_all);
        }
        if what.flags.contains('y') {
            return None;
        }
        let most = if is_all { MOST_FOUND + 1 } else { 1 };
        let Some(found) = (self.t.finds)(&what.source, &what.flags, text, most) else {
            self.t.refused += 1;
            return None;
        };
        places_from(&found, text.len()).filter(|all| all.len() <= MOST_FOUND)
    }
    fn learn(&mut self, id: Holder, source: Val, flags: Option<String>) {
        self.t.patterns.remove(&id);
        let (Val::Text(_), Some(flags)) = (source, flags) else { return };
        let source = self.units_of(source);
        let of = RegExp::new(&source, &flags).ok().map(Rc::new);
        let of_all = if flags.contains('g') { of.clone() } else { None };
        let of_all = of_all.or_else(|| RegExp::new(&source, &format!("{flags}g")).ok().map(Rc::new));
        self.t.patterns.insert(id, Rc::new(Regex { source, flags, of, of_all }));
    }
    /// What the function is given that a built-in runs for the entries of something
    fn entry_given(&mut self, node: N, what: Gives, each: &Entry) {
        let (own, v) = (Of::walk(node), self.s.v(node));
        let Entry { of, some, before, at, .. } = *each;
        let list = self.v(of);
        match (what, before, at) {
            // Which place is the last one hangs on how many there are.
            (Gives::At, ..) => {
                let count = if let Val::Text(_) = list { Some(of) } else { self.count_of(list) };
                let by = self.choice(&[count]).map(|by| self.maybe(by));
                return self.set_by(own, by.unwrap_or(self.t.constant));
            }
            (Gives::Before, Some(before), _) if self.is_same(self.v(before), v) => self.set_by(own, before),
            (Gives::Before, None, Some(1)) if self.is_at(list, 0, v) => {
                self.took_from(own, of, 0);
            }
            (Gives::Entry, _, Some(at)) if self.is_list(list) && self.is_at(list, at, v) => {
                self.took_from(own, of, at);
            }
            (Gives::Entry, _, Some(at)) if matches!(list, Val::Text(_)) => self.letter_given(own, of, at),
            _ => {}
        }
        if matches!(v, Val::Undefined) || self.by(own).is_some() {
            return;
        }
        self.set_by(own, some);
        self.sources(some); // Now: it can hold something else later
        self.adopt(v, Some(some));
    }
    /// Whether this entry of a list can be the one with this value. The functions that run a callback leave holes out,
    /// and the trace does not tell where a list has some: then the callback is given a later one.
    fn is_at(&mut self, list: Val, at: u64, v: Val) -> bool {
        let Some(id) = self.id(list) else { return false };
        if self.view(list).is_some() {
            return true;
        }
        let key = self.s.keys.of_entry(at);
        let (lists, mut known) = self.known();
        if let Some(field) = lists.at(id, key, &mut known) {
            return matches!(self.own(field), Some(What::Next(_)))
                || self.is_unseen(field)
                || self.is_same(self.v(field), v);
        }
        let Some(fields) = self.t.lists.fields.get(&id) else { return true };
        if fields.len() > MOST_PARTS {
            return false; // Too many to look through each time: it is one of them
        }
        let later: Vec<Of> = fields
            .iter()
            .filter(|(key, _)| self.s.keys.entry_of(*key).is_some_and(|n| n > at))
            .map(|(_, of)| *of)
            .collect();
        !later.into_iter().any(|one| self.is_same(self.v(one), v) && self.sources(one) != Set::EMPTY)
    }
    /// An object that nobody has seen before, such as the pair that a Map gives, holds what is in the Map.
    fn object_given(&mut self, v: Val, n: usize, each: &Entry) {
        let Entry { of, gives, some, at, .. } = *each;
        if gives.get(n) != Some(&Gives::Entry) || !self.is_plain(v) || self.is_known(v) {
            return;
        }
        let list = self.v(of);
        let at = at.filter(|_| self.is_list(list)).filter(|at| self.is_at(list, *at, v));
        self.sources(some);
        let from = match at {
            Some(at) => self.held_there(None, v, list, Val::Number(at as f64), None),
            None => Some(some),
        };
        self.adopt(v, from);
    }
    fn letter_given(&mut self, node: Of, of: Of, count: u64) {
        let text = self.units_of(self.v(of));
        let starts = self.t.notes.starts.entry(of).or_insert_with(|| {
            let mut at = 0;
            let letters = char::decode_utf16(text.iter().copied());
            letters
                .map(|letter| {
                    let start = at;
                    at += letter.map_or(1, char::len_utf16) as u32;
                    start
                })
                .collect()
        });
        let Some(at) = starts.get(count as usize).map(|at| *at as usize) else { return };
        let v = self.v(node);
        let own = self.units_of(v);
        if matches!(v, Val::Text(_)) && text[at..].starts_with(&own) {
            let part = self.part_of(of, at, v);
            self.set_by(node, part);
        }
    }
    /// It gets what was found, the groups, where that is, and the whole text.
    fn place_given(&mut self, node: Of, number: usize, of: Of, place: &Place, until: usize) {
        let v = self.v(node);
        let found = match number {
            0 => None,
            1 => Some((place.start, place.end)),
            _ => place.groups.get(number - 2).copied().flatten(),
        };
        let count = place.groups.len();
        if let (Some((start, end)), Val::Text(_)) = (found, v) {
            if self.units_of(self.v(of))[start..end] == self.units_of(v) {
                let part = self.part_of(of, start, v);
                self.set_by(node, part);
                return;
            }
        }
        if number == count + 2 && matches!(v, Val::Number(n) if n == place.start as f64) {
            self.place_told(node, of, until);
        } else if number == count + 3 && matches!(v, Val::Text(_)) && self.units_of(v) == self.units_of(self.v(of)) {
            self.set_by(node, of);
        }
    }
    /// Where something was found hangs on the letters before it and on its own. Each place goes on from the last one.
    fn place_told(&mut self, node: Of, of: Of, until: usize) {
        let Some(above) = self.t.running.len().checked_sub(2) else { return };
        let (from, last) = self.t.running[above].place.filter(|(from, _)| *from <= until).unzip();
        let from = from.unwrap_or(0);
        let between = self.units_of(self.v(of))[from..until].to_vec();
        let between = self.text(between);
        let between = self.part_of(of, from, between);
        let at = self.made(last.into_iter().chain([between]).collect());
        self.sources(at); // Now: a chain of many is long
        self.t.running[above].place = Some((until, at));
        self.set_by(node, at);
    }
    /// A parameter that no traced code gave directly can still be an entry of a list that is known.
    fn parameter(&mut self, node: N, slot: Slot) {
        let Some(frame) = self.frame() else { return };
        let (code, passed) = (frame.code, frame.spread);
        let argument = match self.s.code.functions[code as usize].register_name(slot) {
            (1, n) => Some(n as usize),
            _ => None,
        };
        let own = Of::walk(node);
        match self.t.running.last().and_then(|one| one.each.as_ref()) {
            Some(Each::Settles) => {
                if matches!(argument, Some(0 | 1)) {
                    let v = self.s.v(node);
                    let Some(above) = self.t.running.len().checked_sub(2) else { return };
                    let mut state = self.t.running[above].promise;
                    let (promises, seen) = self.promises();
                    promises.resolver(&mut state, v, &seen);
                    self.t.running[above].promise = state;
                }
                return;
            }
            Some(Each::Reacts) => {
                if argument == Some(0) && self.running().reaction.is_none() {
                    let v = self.s.v(node);
                    let (promises, mut seen) = self.promises();
                    let reaction = promises.reaction(code, v, &mut seen);
                    let from = reaction.as_ref().map_or(Vec::new(), |reaction| reaction.nodes.to_vec());
                    self.running().reaction = reaction;
                    self.comes_out(own, &from);
                }
                return;
            }
            _ => {}
        }
        let about = self.s.nodes.get(node);
        let number = match (about.op, argument) {
            (Op::Const, Some(n)) if self.is_given(own) => Some(n + 1),
            (Op::Given, _) if about.p != NONE => {
                self.s.words.text(about.p).strip_prefix("parameter ").and_then(|n| n.parse::<usize>().ok())
            }
            _ => None,
        };
        let is_const = about.op == Op::Const;
        let each = match self.t.running.last().and_then(|one| one.each.as_ref()) {
            Some(Each::Place { of, place, until }) => {
                let (of, place, until) = (*of, place.clone(), *until);
                if let Some(number) = number {
                    self.place_given(own, number, of, &place, until);
                }
                return;
            }
            Some(Each::Entry(entry)) => Some(entry.clone()),
            _ => None,
        };
        let Some(number) = number else {
            if let (Some(each), Some(n @ 0..10), true) = (each, argument, is_const) {
                self.object_given(self.s.v(node), n, &each);
            }
            return;
        };
        if let Some(each) = each {
            if let Some(what) = number.checked_sub(1).and_then(|n| each.gives.get(n)) {
                self.entry_given(node, *what, &each);
            }
        }
        if let Some((list, at)) = passed.filter(|(_, at)| number >= *at) {
            self.took(Some(own), self.s.v(node), self.s.v(list), (number - at) as u64);
        }
    }

    // ---- Bytecodes without a formula
    pub fn take_back(&mut self) -> Vec<Of> {
        let Some(back) = self.running().back.take() else { return Vec::new() };
        let from = self.fixed(back.from);
        [from].into_iter().chain(back.refs).collect()
    }
    /// Takes what a bytecode without a formula is given, and what it gave when the function goes on.
    fn begins(&mut self) {
        let Some(frame) = self.frame() else { return };
        let (code, last, acc) = (frame.code, frame.last, Of::walk(frame.acc));
        if let Some(opaque) = self.running().opaque.take() {
            self.finish(&opaque);
        } else if self.running().back.is_some() {
            let back = self.take_back(); // `'' + object` runs its toString()
            if let Some(n) = acc.in_walk() {
                self.t.notes.back.insert(n, back.into());
            }
        }
        let running = self.running();
        (running.back, running.ran, running.promise, running.places) = (None, false, None, None);
        running.place = None;
        let Some(i) = last else { return };
        let bytecode = &self.t.bytecodes[i.name as usize];
        if bytecode.is_throw {
            self.t.thrown = Some(acc);
        }
        if !bytecode.is_followed {
            return;
        }
        let (row, reads, mut constructs) = (bytecode.row, bytecode.reads_accumulator, bytecode.constructs);
        let of = &self.s.code.functions[code as usize];
        let about = &self.s.code.names[i.name as usize];
        let name = about.text.as_str();
        let operands = of.operands(&i);
        let mut first = match operands.first() {
            Some(Operand::Register(slot)) => self.held(*slot),
            _ => None,
        };
        if name == "CreateCatchContext" {
            if let Some(first) = first {
                let key = self.map_key(self.v(first));
                self.t.caught.insert(key, first);
            }
        }
        let outputs = of.outputs(&i, about).unwrap_or(0..0);
        let listed = row.and_then(|at| of.row(&i, at, at + 1).ok()).unwrap_or(0..0);
        let mut listed: Vec<Option<Of>> = listed.map(|slot| self.held(slot)).collect();
        let mut called = None;
        // `f(...a, b)` is a call like any other, and `new F(...a, b)` is told as `new F(...list)` is.
        if name == "CallJSRuntime" {
            let given = |at: usize| listed.get(at).map_or(Val::Undefined, |of| self.v_of(*of));
            if listed.len() == 3 && self.what(given(2)) == Some(Class::Array) {
                return;
            }
            if !self.is_native(given(0)) {
                constructs = true;
                called = listed.first().copied().flatten();
                first = called;
                listed = listed.get(1..2).unwrap_or(&[]).to_vec();
            }
        }
        let single = operands.iter().enumerate().filter_map(|(n, operand)| match operand {
            Operand::Register(slot) if row != Some(n as u32) && !outputs.contains(slot) => Some(self.held(*slot)),
            _ => None,
        });
        let mut args: Vec<Option<Of>> = listed.iter().copied().chain(single).chain([called]).collect();
        // The function and its `this`, for the object of a generator
        let is_other = |of: &Option<Of>| of.is_some_and(|of| self.is_const(of) && self.v(of).is_other());
        if name == "InvokeIntrinsic" && args.first().is_some_and(is_other) {
            args.clear();
        }
        if reads {
            args.push(Some(acc));
        }
        let last = args.last().copied().flatten();
        let args = if matches!(name, "ForInNext" | "ForInEnumerate") {
            self.names_of(first).into_iter().collect()
        } else {
            args.into_iter().flatten().collect()
        };
        let label = if name == "ToString" { Label::Text } else { Label::Plain };
        let node = self.add(What::Made(label), args);
        self.sources(node); // Now, as with a call: the objects can hold something else later
        let v = self.v_of(first);
        let is_outside = constructs && self.is_native(v) && !self.facts(v).has(Facts::PLAIN);
        let handed = if is_outside { listed.clone() } else { Vec::new() };
        self.running().opaque = Some(Opaque { instruction: i, constructs, node, outputs, first, listed, last });
        let to = units(&format!("new {}", self.s.about(v)));
        for (n, of) in handed.into_iter().enumerate() {
            if let Some(of) = of {
                self.hand(&to, of, n);
            }
        }
    }
    fn finish(&mut self, opaque: &Opaque) {
        let i = opaque.instruction;
        let name = self.s.code.names[i.name as usize].text.as_str();
        if self.running().back.is_none() && (self.finish_entry(name, opaque) || self.finish_async(name, opaque)) {
            return;
        }
        let Opaque { constructs, node, outputs, first, listed, last, .. } = opaque;
        let acc = self.acc();
        let v = self.v(acc);
        let back = self.take_back();
        let all = self.made([*node].into_iter().chain(back).collect());
        for slot in outputs.clone().filter(|_| name != "ResumeGenerator") {
            if let Some(out) = self.held(slot).filter(|out| self.is_given(*out)) {
                self.set_by(out, all);
            }
        }
        if self.is_given(acc) && self.s.object(v).is_none() {
            // Kept with the name of its bytecode: a template asks for the text of a value.
            let own = if name == "ToString" { self.relabeled(all, Label::Text) } else { all };
            self.set_by(acc, own);
        }
        let objects: Vec<Of> = self.args(*node).into_iter().filter(|of| self.v(*of).is_ref()).collect();
        // These can define getters or copy fields into an object they are given.
        let is_runtime = ["CallRuntime", "CallJSRuntime", "InvokeIntrinsic"].iter().any(|one| name.starts_with(one));
        if is_runtime && !constructs {
            for of in &objects {
                let own = self.v(*of);
                if self.is_plain(own) {
                    let entry = self.maybe(all);
                    self.touch(own, all, entry, &objects, false);
                }
            }
        }
        let Some(id) = self.id(v).filter(|_| !self.s.is_code(v)) else { return };
        if name == "CreateRegExpLiteral" {
            let code = &self.s.code.functions[self.frame().map_or(0, |frame| frame.code) as usize];
            let bits = code.number(&i, 2);
            let flags = "gimyusldv".chars().enumerate().filter(|(n, _)| bits >> n & 1 == 1).map(|(_, flag)| flag);
            self.learn(id, code.constant(&i, 0), Some(flags.collect()));
        }
        if matches!(name, "CreateUnmappedArguments" | "CreateMappedArguments" | "CreateRestParameter") {
            return self.arguments(v, name == "CreateRestParameter");
        }
        if *constructs {
            return self.constructed(acc, all, first.map_or(Val::Undefined, |of| self.v(of)), listed, &objects);
        }
        self.t.born.insert(id);
        if name == "CloneObject" && first.is_some_and(|first| self.copy_fields(v, &[first])) {
            return;
        }
        let sure = if name == "CreateArrayFromIterable" { self.in_each(*last) } else { Set::EMPTY };
        let entry = self.maybe_with(all, sure);
        self.touch(v, all, entry, &objects, false);
    }
    fn relabeled(&mut self, of: Of, label: Label) -> Of {
        let args = self.args(of);
        self.add(What::Made(label), args)
    }
    fn constructed(&mut self, acc: Of, all: Of, maker: Val, listed: &[Option<Of>], objects: &[Of]) {
        let v = self.v(acc);
        let Some(id) = self.id(v) else { return };
        let is_native = self.is_native(maker);
        let about = if is_native { self.s.about(maker).to_string() } else { String::new() };
        let facts = if is_native { self.facts(maker) } else { Facts::default() };
        let ran = self.running().ran;
        match about.as_str() {
            "Date" => {
                self.t.dates.insert(id);
            }
            "Promise" => {
                let state = self.running().promise;
                let (promises, seen) = self.promises();
                promises.made(state, v, &seen);
            }
            "RegExp" => {
                let of = |at: usize| listed.get(at).copied().flatten();
                let source = self.v_of(of(0));
                if let Val::Text(_) = source {
                    let flags = match self.v_of(of(1)) {
                        Val::Undefined => Some(String::new()),
                        flags => self.as_text(flags).and_then(|flags| String::from_utf16(&flags).ok()),
                    };
                    self.learn(id, source, flags.filter(|flags| is_flags(flags)));
                }
            }
            _ => {}
        }
        if self.op(acc) == Some(Op::Given) {
            self.set_by(acc, all);
        }
        // A class that was not watched put into it what nobody saw.
        if about.is_empty() && !ran {
            let some = self.t.some_function;
            let whole = self.made(vec![all, some]);
            let entry = self.maybe(all);
            let entry = self.together(vec![entry, some]);
            return self.touch(v, whole, entry, objects, false);
        }
        self.t.born.insert(id);
        if !ran && self.new_bytes(v, &about, listed) {
            return;
        }
        let is_view = facts.has(Facts::SHARES);
        if is_view {
            let buffer = objects.iter().map(|of| self.v(*of)).find(|v| self.is_buffer(*v));
            self.share(v, buffer);
        }
        if about.is_empty() {
            return; // Its fields were seen being written.
        }
        if facts.has(Facts::MAPS) {
            self.t.lists.add_map(id);
        }
        let copied = listed.first().copied().flatten().filter(|_| is_view);
        let sure = if copied.is_some() { self.in_each(copied) } else { Set::EMPTY };
        let entry = self.maybe_with(all, sure);
        self.touch(v, all, entry, objects, false);
    }
    /// Bytecodes that give single entries of an object. True when it is known which, and nothing else has to be done.
    fn finish_entry(&mut self, name: &str, opaque: &Opaque) -> bool {
        let Opaque { outputs, first, last, .. } = opaque;
        let acc = self.acc();
        let v = self.v(acc);
        let is_object = v.is_ref();
        let of = self.v_of(*first);
        match name {
            "ForInNext" => {
                let Some(id) = self.id(of) else { return false };
                if !matches!(v, Val::Text(_)) || interface(self.s, of).is_some() {
                    return false;
                }
                let rest = self.rest(of, true);
                let key = self.name_of_key(v);
                let own = self.t.names.get(&id).and_then(|names| names.get(key)).copied();
                let by = own.unwrap_or_else(|| rest.map_or(self.t.constant, |rest| self.maybe(rest)));
                self.set_by(acc, by);
                true
            }
            "GetIterator" => {
                let is_iterated = matches!(of, Val::Text(_)) || self.is_list(of);
                if let (Some(id), Some(first), false) = (self.id(v), first, self.running().ran) {
                    if is_iterated {
                        self.t.lists.iterate(id, *first);
                    }
                }
                false
            }
            "ForOfNext" => {
                let next = self.id(of).and_then(|id| self.next_of(id));
                if let Some((of, at)) = next {
                    self.entry(Some(acc), v, of, at);
                }
                next.is_some() || (is_object && self.is_known(v))
            }
            "ArrayDestructure" => {
                let Some(last) = last.filter(|last| self.is_list(self.v(*last))) else { return false };
                for (at, slot) in outputs.clone().enumerate() {
                    if let Some(node) = self.held(slot) {
                        self.entry(Some(node), self.v(node), last, at as u64);
                    }
                }
                true
            }
            "CreateArrayFromIterable" => is_object && !self.running().ran && self.copy_list(v, *last, &[]),
            _ => false,
        }
    }
    /// The next entry of an iterator, which counts as taken
    pub fn next_of(&mut self, id: Holder) -> Option<(Of, u64)> {
        let store = &self.t.store;
        let s = &mut *self.s;
        self.t.lists.next(id, |of, at| {
            let v = of.in_walk().map_or_else(|| store.get(of).map_or(Val::Other, |own| own.v), |n| s.v(n));
            let Val::Text(n) = v else { return false };
            let letters = s.texts.units(n);
            let unit = |at: u64| letters.get(at as usize).copied().unwrap_or(0);
            (0xD800..0xDC00).contains(&unit(at)) && (0xDC00..0xE000).contains(&unit(at + 1))
        })
    }

    // ---- Promises
    /// An async function waits, goes on or ends. True when nothing else has to be done.
    fn finish_async(&mut self, name: &str, opaque: &Opaque) -> bool {
        let Some(code) = self.frame().map(|frame| frame.code) else { return false };
        let acc = self.acc();
        let v = self.v(acc);
        let of = &self.s.code.functions[code as usize];
        if name == "ResumeGenerator" {
            let generator = of.register(&opaque.instruction, 0).ok().and_then(|slot| self.held(slot));
            let generator = generator.map(|generator| self.v(generator));
            let (promises, mut seen) = self.promises();
            let from = promises.goes_on(generator, code, v, &mut seen);
            self.comes_out(acc, &from);
            // An object that next() was given goes on being the one that a reading chose.
            let call = self.above().and_then(|caller| caller.call.clone());
            let sent = call.filter(|call| self.s.words.text(call.name) == "next").and_then(|call| {
                let of = call.args.first().copied().and_then(Self::some)?;
                (v.is_ref() && self.id(self.v(of)) == self.id(v)).then_some(of)
            });
            if sent.is_some() && self.chosen_by(sent) != Set::EMPTY {
                self.set_by(acc, sent.unwrap_or(acc));
            }
            return true; // Without an answer it stays unknown.
        }
        if name != "InvokeIntrinsic" {
            return false;
        }
        let at = |n: usize| opaque.listed.get(n).copied().flatten();
        let (generator, node) = (self.v_of(at(0)), at(1));
        match of.number(&opaque.instruction, 0) {
            intrinsic::AWAIT => {
                if let Some(node) = node {
                    let (promises, seen) = self.promises();
                    promises.waits(generator, node, code, &seen);
                }
            }
            intrinsic::RESOLVE | intrinsic::REJECT => {
                let (promises, seen) = self.promises();
                promises.ends(v, node, &seen);
            }
            other => return other == intrinsic::ENTER,
        }
        if let Some(id) = self.id(v) {
            self.t.born.insert(id);
        }
        true
    }
    /// What is one of these, and nothing tells which. When all of them have the same sources, those are sure.
    pub fn one_of(&mut self, given: Vec<Of>) -> Option<Of> {
        let mut nodes: Vec<Of> = Vec::new();
        for of in given {
            if !nodes.contains(&of) {
                nodes.push(of);
            }
        }
        let first = *nodes.first()?;
        if nodes.len() < 2 {
            return Some(first);
        }
        if nodes.len() > MOST_CHOICES {
            return Some(self.unknown("one of many that wait"));
        }
        let sources: Vec<Set> = nodes.iter().map(|of| self.sources(*of)).collect();
        let is_sure = sources.iter().all(|one| self.t.store.sets.is_same(*one, sources[0]));
        let v = self.v(first);
        let is_one = nodes.iter().all(|of| !self.v(*of).is_other() && self.is_same(self.v(*of), v));
        if is_one && v.is_ref() {
            return Some(first); // One object, whoever has it
        }
        if !is_sure {
            nodes = nodes.into_iter().map(|of| self.maybe(of)).collect();
        }
        let v = if is_one { v } else { Val::Other };
        Some(self.t.store.add(What::Made(Label::Settled), nodes, v))
    }
    /// `node` is what came out of one of the promises `from`.
    fn comes_out(&mut self, node: Of, from: &[Of]) {
        let v = self.v(node);
        let mut all = Vec::new();
        for one in from {
            if let Some(one) = self.settled_with(*one, 0) {
                all.extend(self.failed_with(one, v));
            }
        }
        let Some(found) = self.one_settled(all) else { return };
        let own = self.v(found.of);
        let object = self.s.object(v).map(|object| object.id);
        if object.is_some() && object == self.id(own) {
            if self.chosen_by(Some(found.of)) != Set::EMPTY {
                self.set_by(node, found.of);
            }
            return;
        }
        if matches!((v, own), (Val::Undefined, Val::Undefined)) {
            return;
        }
        let is_it = matches!(self.own(found.of), Some(What::Made(_))) || self.is_same(own, v);
        let by = if is_it { found.of } else { self.unknown("what a promise gave") };
        let Some(id) = object else { return self.set_by(node, by) };
        match found.entries {
            Some(entries) if self.what(v) == Some(Class::Array) => {
                for (key, of) in entries {
                    self.put_field(id, key, of);
                }
                self.t.born.insert(id);
            }
            _ => self.adopt(v, Some(by)),
        }
    }
    fn one_settled(&mut self, all: Vec<Settled>) -> Option<Settled> {
        let of = self.one_of(all.iter().map(|one| one.of).collect())?;
        Some(all.into_iter().find(|one| one.of == of).unwrap_or(Settled { of, entries: None }))
    }
    /// all() gives a list. Anything else is what one of its promises failed with.
    fn failed_with(&mut self, found: Settled, v: Val) -> Option<Settled> {
        let Some(entries) = found.entries.as_ref().filter(|_| self.what(v) != Some(Class::Array)) else {
            return Some(found);
        };
        let all: Vec<Of> = entries.iter().map(|(_, of)| *of).collect();
        let own = all.iter().copied().find(|of| self.is_same(self.v(*of), v)).or_else(|| self.one_of(all));
        own.map(|of| Settled { of, entries: None })
    }
    /// The node of what is in a promise, or one made of all that can be in it
    fn settled_with(&mut self, from: Of, depth: usize) -> Option<Settled> {
        let one = |of| Some(Settled { of, entries: None });
        if depth > MOST_CHOICES {
            return one(self.unknown("what a promise gave"));
        }
        let (promises, seen) = self.promises();
        let with = match promises.settled(from, &seen) {
            Found::Node(of) => return one(of),
            Found::Nothing => return None,
            Found::With(with) => with.clone(),
        };
        let inside = |at: &mut Self, of: Of| {
            at.settled_with(of, depth + 1).unwrap_or(Settled { of: at.t.constant, entries: None })
        };
        match with {
            With::Unknown => one(self.unknown("what a promise gave")),
            With::Maker(maker) => one(self.add(What::Made(Label::Settled), vec![maker])),
            With::Parts(parts) => {
                let parts = parts.into_iter().map(|of| inside(self, of).of).collect();
                let parts = self.made(parts);
                let parts = self.maybe(parts);
                one(self.add(What::Made(Label::Settled), vec![parts]))
            }
            With::Some(some) => {
                let all = some.into_iter().map(|of| inside(self, of)).collect();
                self.one_settled(all)
            }
            With::Entries(entries) => {
                let entries: Vec<_> = entries.into_iter().map(|(key, of)| (key, inside(self, of).of)).collect();
                let all = entries.iter().map(|(_, of)| *of).collect();
                let of = self.add(What::Made(Label::Settled), all);
                Some(Settled { of, entries: Some(entries) })
            }
        }
    }
    /// then(), catch() and the functions of Promise. True for one of these
    pub fn promise_called(&mut self, name: &str, receiver: Option<Of>, given: &[Of], out: Val) -> bool {
        let is_class = receiver.map(|of| self.v(of)).is_some_and(|v| self.is_native(v) && self.s.about(v) == "Promise");
        let list = given.first().map(|of| self.v(*of)).filter(|v| is_class && v.is_ref());
        let fields = list.map_or(Vec::new(), |v| self.fields_of(v));
        let call = super::promises::Call { name, receiver, given };
        let (promises, seen) = self.promises();
        promises.called(&call, out, &seen, |_| fields)
    }
}
/// What came out of a promise, and for all() the entries of the list
struct Settled {
    of: Of,
    entries: Option<Vec<(Key, Of)>>,
}
fn is_flags(flags: &str) -> bool {
    let is_once = |flag: char| flags.matches(flag).count() == 1;
    flags.chars().all(|flag| "gimyusdv".contains(flag) && is_once(flag))
        && !(flags.contains('u') && flags.contains('v'))
}
