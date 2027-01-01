//! What a node was made of, for the search of sources.rs, and what the browser told itself. The part of `Taint` in
//! src/taint.js that begins with `#join`.

use super::at::{interface, owner, units, At, Inputs, Together, UNDER_OTHER};
use super::names::Facts;
use super::sets::{Input, Name, Set};
use super::sources::Graph;
use super::store::{Of, Store, What};
use crate::value::{Sign, Val};
use crate::walk::node::{Op, N, NONE};
use crate::walk::place::{Holder, Set as Those};
use crate::walk::words::What as Class;

impl Graph for At<'_, '_, '_> {
    fn store(&mut self) -> &mut Store {
        &mut self.t.store
    }
    fn letter(&mut self, of: Of) -> Option<Set> {
        self.letter_at(of)
    }
    fn inputs(&mut self, of: Of) -> Inputs {
        if self.is_vm(of) {
            return Vec::new();
        }
        let real = self.real(of);
        if real != of {
            return vec![(real, Input::Value)];
        }
        match self.own(of) {
            Some(what) => self.inputs_of_own(of, what),
            None => of.in_walk().map_or(Vec::new(), |n| self.inputs_of_walk(n)),
        }
    }
    fn told(&mut self, of: Of) -> Option<Name> {
        let name = self.name_told(of)?;
        let step = match of.in_walk() {
            Some(n) => self.t.notes.when.get(n),
            None => self.t.notes.told.get(&of).copied(),
        };
        self.note_read(name, step);
        Some(name)
    }
    fn most(&self) -> usize {
        self.t.most
    }
    fn stopped(&mut self) -> Name {
        self.t.stopped = true;
        self.t.stopped_name()
    }
}

fn values(all: impl IntoIterator<Item = Of>) -> Inputs {
    all.into_iter().map(|of| (of, Input::Value)).collect()
}

impl At<'_, '_, '_> {
    /// Variables of the page that are constants of the language, as long as they hold what they should
    fn is_same_everywhere(&mut self, name: Val, v: Val) -> bool {
        let (Some(name), Val::Number(n)) = (self.as_text(name), v) else { return false };
        (name == units("NaN") && n.is_nan()) || (name == units("Infinity") && n == f64::INFINITY)
    }
    /// The name of what the browser told here, if this is such a place
    pub fn name_told(&mut self, of: Of) -> Option<Name> {
        if self.is_vm(of) {
            return self.t.vm.as_ref().map(|vm| vm.name);
        }
        if let Some(What::Source(name)) = self.own(of) {
            return (self.real(of) == of).then_some(name);
        }
        let n = self.in_walk(of)?;
        let node = *self.s.nodes.get(n);
        let name = match node.op {
            Op::Cell => {
                if node.from != NONE || node.is(crate::walk::node::CHAR) || self.flags(n) & UNDER_OTHER != 0 {
                    return None;
                }
                let [object, key] = node.args;
                if matches!(node.v, Val::Undefined | Val::Object(_)) {
                    return None;
                }
                let owner = owner(self.s, self.s.v(object))?.to_string();
                if self.is_same_everywhere(self.s.v(key), node.v) {
                    return None;
                }
                self.place_named(&owner, self.s.v(key))
            }
            // Better a source without a proper name than one that nobody hears of.
            Op::Given | Op::Const if self.is_given(of) && self.by(of).is_none() => {
                let what =
                    if node.op == Op::Given && node.p != NONE { self.s.words.text(node.p) } else { "a long text" };
                if matches!(node.v, Val::Undefined) || what == "LdaConstant" {
                    return None;
                }
                units(&format!("unknown: {what}"))
            }
            Op::Call => {
                let callee = self.s.nodes.call(n).map_or(NONE, |call| call.callee);
                match self.call_name(of) {
                    "fresh" => return None,
                    "new" => {
                        let v = Self::some(callee).map_or(Val::Undefined, |of| self.v(of));
                        let facts = self.facts(v);
                        let is_clock = self.s.about(v) == "Date" && self.s.nodes.args(n).is_empty();
                        if !is_clock && (facts.has(Facts::PLAIN) || facts.has(Facts::HOLDS)) {
                            return None;
                        }
                        units(&format!("new {}", self.s.about(v)))
                    }
                    _ => {
                        let target = self.target(n);
                        if self.passes(&target) {
                            return None;
                        }
                        self.title(&target)
                    }
                }
            }
            _ => return None,
        };
        Some(self.t.store.sets.name(&name))
    }

    // ---- The place of a value
    /// What a value is made of that was read from a place. A place that was read before in another way has the node of
    /// that first read. What chose it there says nothing about this read.
    pub fn held_by(&mut self, of: Of) -> Option<Of> {
        let Some(node) = self.node(of).copied().filter(|node| node.from != NONE) else { return self.by(of) };
        let is_same = |node: &crate::walk::node::Node, cell| node.op == Op::Cell && node.cell == cell;
        let cell = node.cell;
        let mut first = node.from;
        if !cell.is_some() {
            return Some(Of::walk(first));
        }
        loop {
            let before = self.s.nodes.get(first);
            if !is_same(before, cell) {
                return Some(Of::walk(first));
            }
            if before.from == NONE {
                return Some(Of::walk(self.without_way(first)));
            }
            first = before.from;
        }
    }
    /// What chose this place or its object, where a reading did
    pub fn way(&mut self, object: Of, key: Of) -> Set {
        let way = self.chosen_by(Some(object));
        if self.is_const(key) {
            return way;
        }
        let key = self.sources(key);
        let key = self.as_choice(key);
        self.union(key, way)
    }
    /// What chose this object among others. What is in it is told by its fields.
    pub fn chosen_by(&mut self, of: Option<Of>) -> Set {
        let Some(of) = of.filter(|of| self.is_object(self.v(*of))) else { return Set::EMPTY };
        let from = self.sources(of);
        self.t.store.sets.only(from, |_, how| how != super::sets::How::Value)
    }
    fn is_object(&self, v: Val) -> bool {
        self.what(v).is_some_and(|what| what != Class::Scope)
    }
    /// The same value, which was found in an object that was chosen
    pub fn picked_in(&mut self, of: Of, object: Of) -> Of {
        let way = self.chosen_by(Some(object));
        if way == Set::EMPTY {
            return of;
        }
        let by = self.fixed(way);
        self.picked(of, by)
    }

    // ---- What it is made of
    fn inputs_of_own(&mut self, of: Of, what: What) -> Inputs {
        let args = self.args(of);
        match what {
            What::Together | What::Picked => values(args),
            What::Maybe(_) => args.first().map(|of| (*of, Input::Maybe)).into_iter().collect(),
            What::Source(_) | What::Fixed(_) => Vec::new(),
            What::Made(_) | What::Next(_) | What::Part(_) => {
                let more = self.inside(&args, false);
                values(args.into_iter().chain(more))
            }
        }
    }
    fn way_of(&self, object: Option<Of>) -> Option<(Of, Input)> {
        object.filter(|of| self.is_object(self.v(*of))).map(|of| (of, Input::Way))
    }
    fn inputs_of_walk(&mut self, n: N) -> Inputs {
        let (of, node) = (Of::walk(n), *self.s.nodes.get(n));
        if node.op == Op::Cell {
            let [object, key] = node.args.map(Of::walk);
            if node.is(crate::walk::node::CHAR) {
                return vec![(object, Input::Value), (key, Input::Choice)];
            }
            let whole = Some(object).filter(|of| matches!(self.v(*of), Val::Text(_)));
            let held = self.held_by(of);
            let mut all = values(held.into_iter().chain(whole));
            all.push((key, Input::Choice));
            all.extend(self.way_of(Some(object)));
            return all;
        }
        if node.op == Op::Const || self.is_given(of) {
            return values(self.by(of));
        }
        let args = self.args(of);
        let callee = self.s.nodes.call(n).map_or(NONE, |call| call.callee);
        let is_call = node.op == Op::Call && callee != NONE;
        let target = is_call.then(|| self.target(n));
        if let Some(target) = target.as_ref().filter(|target| self.gives_names(target)) {
            let names = self.names_of(target.given.first().copied());
            return values(names);
        }
        if let Some(got) = self.t.notes.got.get(&n).copied() {
            let mut all = values([got.from]);
            all.extend(got.key.map(|key| (key, Input::Choice)));
            all.extend(self.way_of(got.of));
            return all;
        }
        let back = self.t.notes.back.get(&n).cloned();
        let back = back.iter().flat_map(|back| back.iter().copied());
        let Some(target) = target else {
            let args: Vec<Of> = args.into_iter().chain(back).collect();
            return values(self.of_parts(n, args, false));
        };
        let passes = self.passes(&target);
        let target = Some(target).filter(|_| !self.is_new(of));
        let (mut is_taken, mut is_idle, mut is_about) = (false, false, false);
        if let Some(target) = &target {
            let receiver = self.v_of(target.receiver);
            is_taken = target.facts.has(Facts::TAKES) && receiver.is_ref() && passes;
            is_idle = is_taken || self.is_cipher(target) || (self.is_native(target.code) && self.is_language(receiver));
            let second = self.v_of(target.given.get(1).copied());
            is_about = target.facts.has(Facts::ABOUT) && !second.is_ref() && passes;
        }
        let receiver = target.and_then(|target| target.receiver);
        let kept = args.into_iter().filter(|of| !is_idle || Some(*of) != receiver);
        let args: Vec<Of> = kept.chain(back).collect();
        if is_about {
            return values(args);
        }
        if is_taken {
            let inside = self.inside(&args, false);
            let own = self.inside(&receiver.into_iter().collect::<Vec<_>>(), false);
            let mut all = values(args.into_iter().chain(inside));
            all.extend(own.into_iter().map(|of| (of, Input::Maybe)));
            return all;
        }
        let mut all: Inputs = self.way_of(Self::some(callee)).into_iter().collect();
        all.extend(values(self.of_parts(n, args, !passes)));
        all
    }
    /// What a call or a calculation is made of, with all that is in the objects among it. `is_closed`: a function of
    /// the browser that is given a <div> does not tell what is in it.
    fn of_parts(&mut self, n: N, args: Vec<Of>, is_closed: bool) -> Vec<Of> {
        // A calculation with an object asks it for a value. A typeof or a comparison of two objects does not.
        let is_about = matches!(
            self.s.nodes.get(n).op,
            Op::TypeOf | Op::IsObject | Op::InstanceOf | Op::Two(Sign::Same) | Op::Not | Op::Bool
        );
        if is_about {
            return args;
        }
        let more = self.inside(&args, is_closed);
        args.into_iter().chain(more).collect()
    }
    /// Everything the script put into objects, also into those inside them. For an object of the browser it is all
    /// that can be read there.
    fn inside(&mut self, nodes: &[Of], is_closed: bool) -> Vec<Of> {
        let mut out = Vec::new();
        let mut open: Vec<Val> = nodes.iter().map(|of| self.v(*of)).filter(|v| self.is_object(*v)).collect();
        let mut seen: Those<Holder> = Those::default();
        while let Some(v) = open.pop() {
            let Some(id) = self.id(v).filter(|_| self.is_object(v)) else { continue };
            if !seen.insert(id) {
                continue;
            }
            if !self.s.is_code(v) {
                let about = interface(self.s, v).map(str::to_string);
                if let Some(about) = about.filter(|_| !self.is_plain(v)) {
                    if !is_closed {
                        out.push(self.source(&units(&format!("{about}.*"))));
                    }
                    continue;
                }
                out.extend(self.rest(v, false));
                out.extend(self.names_in(id));
                out.extend(self.t.symbols.get(&id));
                out.extend(self.names_over(id));
                out.extend(self.t.counts.get(&id));
            }
            let entries = self.t.lists.map_of(id).map_or(Vec::new(), |map| map.iter().map(|(_, of)| *of).collect());
            for of in self.fields_of(v).into_iter().map(|(_, of)| of).chain(entries) {
                out.push(of);
                open.push(self.v(of));
            }
            if let Some(held) = self.t.holds.get(&id) {
                open.extend(held.iter().map(|(_, of)| self.v(*of)));
            }
        }
        out
    }
    pub fn names_in(&self, id: Holder) -> Vec<Of> {
        self.t.names.get(&id).map_or(Vec::new(), |names| names.iter().map(|(_, of)| *of).collect())
    }
    /// What else an object can hold, besides the fields the script was seen writing. Nothing: only constants.
    /// `is_entry`: what one entry can be made of, and not all of them together
    pub fn rest(&mut self, v: Val, is_entry: bool) -> Option<Of> {
        let id = self.id(v)?;
        let touched = self.touched(id);
        let together = self.t.in_together.get(&id).copied();
        let bytes = together.and_then(|n| {
            let Together { node, sure, entry } = self.t.together[n];
            let node = node?;
            if !is_entry {
                return Some(node);
            }
            if let Some((entry, _)) = entry.filter(|(_, of)| *of == node) {
                return Some(entry);
            }
            let entry = self.maybe_with(node, sure.unwrap_or(Set::EMPTY));
            self.t.together[n].entry = Some((entry, node));
            Some(entry)
        });
        let touched = touched.map(|touched| if is_entry { touched.entry } else { touched.whole });
        let unknown = (!self.t.born.contains(&id)).then_some(self.t.some_object);
        let some: Vec<Of> = [touched, bytes, unknown].into_iter().flatten().collect();
        match some[..] {
            [] => None,
            [one] => Some(one),
            _ => Some(self.together(some)),
        }
    }
    /// The names of the fields of an object
    pub fn names_of(&mut self, of: Option<Of>) -> Option<Of> {
        let v = self.v_of(of);
        let Some(id) = self.id(v) else { return of };
        if let Some(about) = interface(self.s, v).map(str::to_string) {
            return Some(self.source(&units(&format!("{about}.*"))));
        }
        let way = self.chosen_by(of);
        let mut all = self.names_in(id);
        all.extend(self.rest(v, false));
        if way != Set::EMPTY {
            all.push(self.fixed(way));
        }
        Some(self.made(all))
    }
}
