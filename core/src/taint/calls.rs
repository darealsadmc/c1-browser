//! Calls: which function really ran, whether it asks somebody outside, which entry it gave, and what it did to the
//! objects that it was given. The part of `Taint` in src/taint.js between the bytes and what is handed out.

use super::at::{interface, units, whole, At, Got, Target, MOST_PARTS};
use super::buffers::places_in;
use super::lists::{cut_place, place_in, Moved, Part};
use super::names::Facts;
use super::parts::Place;
use super::sets::Set;
use super::store::{Label, Of, What};
use crate::value::Val;
use crate::walk::node::{Kind, Op, N, NONE};
use crate::walk::place::{Holder, Key, Place as Cell};
use crate::walk::words::What as Class;
use std::rc::Rc;

/// These change how many entries a list has.
fn is_resizing(name: &str) -> bool {
    matches!(name, "push" | "pop" | "shift" | "unshift" | "splice")
}
/// `set` with a number behind it, as of a DataView or an array of numbers
fn is_setter(name: &str) -> bool {
    let rest = name.strip_prefix("set").and_then(|rest| rest.strip_suffix(|c: char| c.is_ascii_digit()));
    rest.is_some_and(|rest| !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'))
}

impl At<'_, '_, '_> {
    /// The function that really runs, also behind call(), apply() and Reflect.apply()
    pub fn target(&mut self, node: N) -> Rc<Target> {
        if let Some(target) = self.t.notes.targets.get(&node) {
            return target.clone();
        }
        let call = self.s.nodes.call(node);
        let callee = call.and_then(|call| Self::some(call.callee)).map_or(Val::Undefined, |of| self.v(of));
        // An argument that nobody saw keeps its place.
        let args = self.s.nodes.args(node);
        let mut all: Vec<Of> = self.of_walk(args);
        let mut list = None; // Whose entries are what is given last
        let mut whole = None; // The same for one that holds also the function or its `this`
        if call.is_some_and(|call| call.is_spread) && self.is_native(callee) && all.len() > 1 {
            list = all.pop();
        }
        let mut code = if callee.is_ref() { callee } else { Val::Undefined };
        let mut receiver = all.first().copied();
        let mut given: Vec<Of> = all.get(1..).unwrap_or(&[]).to_vec();
        let word = self.call_name(Of::walk(node)).to_string();
        let as_given: Option<Vec<Of>> = list.map(|list| given.iter().copied().chain([list]).collect());
        if self.is_native(code) && matches!(word.as_str(), "call" | "apply") {
            let of_list = list.map_or(Some(Vec::new()), |list| self.listed(list));
            let Some(of_list) = of_list else { return self.nowhere(node, as_given) };
            all.extend(of_list);
            given = all.get(1..).unwrap_or(&[]).to_vec();
            whole = list.take();
            let is_direct = self.s.is_code(self.v_of(receiver));
            let all = if is_direct { &all[..] } else { &given[..] }; // The other way is Reflect.apply().
            let (first, on) = (self.v_of(all.first().copied()), all.get(1).copied());
            let more: Vec<Of> = all.get(2..).unwrap_or(&[]).to_vec();
            if self.s.is_code(first) {
                code = first;
                receiver = on;
                list = more.first().copied().filter(|of| word == "apply" && self.v(*of).is_ref());
                given = if word == "call" { more } else { Vec::new() };
            }
        }
        let name: Rc<str> = if self.is_native(code) { self.s.about(code).into() } else { "".into() };
        let facts = Facts::of(&name);
        let mut all = list.map_or(Some(Vec::new()), |list| self.listed(list));
        // These only put what they get somewhere, and need no values. What changes a list hangs on how many they are.
        let is_exact = matches!(&*name, "push" | "unshift" | "of");
        let hangs = facts.has(Facts::CHANGES) && self.count_of(self.v_of(list.or(whole))).is_some();
        // Behind the last entry that is known, one hides nothing but how many constants there are.
        let is_exact = is_exact
            || (&*name == "concat"
                && given.iter().chain(all.iter().flatten()).is_sorted_by_key(|of| self.is_hole(*of)));
        all = all.filter(|all| !hangs && (is_exact || !given.iter().chain(all).any(|of| self.is_hole(*of))));
        let is_spread = all.is_none();
        match (all, whole) {
            (Some(all), _) => given.extend(all),
            (None, Some(whole)) => given = vec![whole],
            (None, None) => given.extend(list),
        }
        let as_given = match word.as_str() {
            "call" | "apply" => given.iter().any(|of| self.is_hole(*of)).then(|| list.or(whole).into_iter().collect()),
            _ => as_given,
        };
        self.aims(node, Target { code, facts, name, receiver, given, is_spread, as_given })
    }
    /// A function that call() or apply() got out of a list that is not known
    fn nowhere(&mut self, node: N, given: Option<Vec<Of>>) -> Rc<Target> {
        let (name, given) = ("".into(), given.unwrap_or_default());
        let code = Val::Undefined;
        let facts = Facts::default();
        self.aims(node, Target { code, facts, name, receiver: None, given, is_spread: true, as_given: None })
    }
    fn aims(&mut self, node: N, target: Target) -> Rc<Target> {
        let target = Rc::new(target);
        self.t.notes.targets.insert(node, target.clone());
        target
    }
    /// The entries of a list, if it is known how many there are and nothing else wrote into it. One that no node tells
    /// of is a constant.
    fn listed(&mut self, list: Of) -> Option<Vec<Of>> {
        let v = self.v(list);
        let fields = self.fields_of(v);
        let most = MOST_PARTS.max(fields.len()) as u64;
        let count = self.length_of(v).filter(|count| *count <= most)?;
        if self.rest(v, false).is_some() {
            return None;
        }
        let mut all = vec![None; count as usize];
        for (key, of) in fields {
            if let Some(place) = self.s.keys.entry_of(key).and_then(|n| all.get_mut(n as usize)) {
                *place = Some(of);
            }
        }
        let id = self.id(v)?;
        let constant = |at: &mut Self, n: usize| {
            let key = at.s.keys.of_entry(n as u64);
            at.literal(id, key).unwrap_or_else(|| at.add(What::Made(Label::Settled), Vec::new()))
        };
        Some((0..).zip(all).map(|(n, of)| of.unwrap_or_else(|| constant(self, n))).collect())
    }
    /// A constant that stands in the code of a literal, which no bytecode writes
    fn literal(&self, id: Holder, key: Key) -> Option<Of> {
        let held = self.s.held_now(Cell::new(id, key))?;
        let is_known = held.node != NONE && self.s.nodes.get(held.node).op == Op::Const && !held.v.is_other();
        is_known.then(|| Of::walk(held.node))
    }
    /// An entry that is a constant of which not even the value is known
    fn is_hole(&self, of: Of) -> bool {
        self.own(of) == Some(What::Made(Label::Settled)) && self.args(of).is_empty() && self.v(of).is_other()
    }
    /// Functions a built-in was given to run. What those of the script gave was collected when they returned.
    fn callbacks(&mut self, target: &Target) -> Vec<Of> {
        let list = self.list_of(self.v_of(target.receiver));
        let is_empty = list.is_some_and(|list| self.t.lists.length_of(list) == Some(0));
        if !target.facts.has(Facts::CALLS) || is_empty {
            return Vec::new();
        }
        let mut all = Vec::new();
        for v in target.given.iter().map(|of| self.v(*of)).collect::<Vec<_>>() {
            match self.what(v) {
                Some(Class::Native) if !self.facts(v).has(Facts::PASSES) => {
                    let name = self.title_of(v, Val::Undefined);
                    all.push(self.source(&name));
                }
                Some(Class::Function) if !self.is_watched(v) => all.push(self.t.some_function),
                Some(Class::Bound) => all.push(self.t.some_function),
                _ => {}
            }
        }
        all
    }
    /// Whether its code is in the recording
    fn is_watched(&self, v: Val) -> bool {
        self.s.object(v).is_some_and(|object| self.t.by_name.contains_key(&object.about))
    }
    pub fn is_cipher(&self, target: &Target) -> bool {
        target.facts.has(Facts::CIPHERS) && interface(self.s, self.v_of(target.receiver)) == Some("SubtleCrypto")
    }
    /// The names of the fields say nothing about what is in them.
    pub fn gives_names(&self, target: &Target) -> bool {
        matches!(&*target.name, "keys" | "getOwnPropertyNames" | "ownKeys")
            && self.v_of(target.given.first().copied()).is_ref()
    }
    /// Whether it asks nobody: what it gives is made of what it was given.
    pub fn passes(&mut self, target: &Target) -> bool {
        if self.is_cipher(target) {
            return true;
        }
        if !self.is_native(target.code) {
            return false;
        }
        let v = self.v_of(target.receiver);
        if self.is_native(v) && self.s.about(v) == "Promise" && target.facts.has(Facts::PROMISES) {
            return true;
        }
        if self.is_about_object(target) {
            return true;
        }
        let facts = target.facts;
        let is_own = facts.has(Facts::PASSES) || facts.has(Facts::CHANGES) || facts.has(Facts::VIEW);
        let is_date = self.id(v).is_some_and(|id| self.t.dates.contains(&id)); // That shows the time zone.
        is_own
            && (interface(self.s, v).is_none() || self.facts(v).has(Facts::HOLDS))
            && !(&*target.name == "toString" && is_date)
    }
    /// A function of Object, Reflect or Object.prototype that is given an object of the script. Of anything else it
    /// tells what the browser or its version has.
    fn is_about_object(&mut self, target: &Target) -> bool {
        let receiver = self.v_of(target.receiver);
        let is_namespace = self.is_language(receiver);
        let v = if is_namespace { self.v_of(target.given.first().copied()) } else { receiver };
        if &*target.name == "construct" && is_namespace {
            return match self.what(v) {
                Some(Class::Function) => self.is_watched(v),
                Some(Class::Native) => self.facts(v).has(Facts::BUILDS),
                _ => false,
            };
        }
        target.facts.has(Facts::OBJECTS)
            && (!v.is_ref() || self.is_function(v) || (self.is_plain(v) && !self.is_language(v)))
    }
    /// Math, Date and the like: what one of their functions gave is in none of the others.
    pub fn is_language(&self, v: Val) -> bool {
        self.is_native(v) || self.id(v).is_some_and(|id| self.t.language.contains(&id))
    }
    pub fn title(&self, target: &Target) -> Vec<u16> {
        self.title_of(target.code, self.v_of(target.receiver))
    }
    fn title_of(&self, code: Val, receiver: Val) -> Vec<u16> {
        if !self.is_native(code) {
            let is_bound = self.what(code) == Some(Class::Bound);
            return units(if is_bound { "unknown: a bound function" } else { "unknown: a function" });
        }
        let name = self.s.about(code);
        let owner = match self.id(receiver) {
            Some(id) if self.t.dates.contains(&id) => "Date",
            _ if self.is_native(receiver) => self.s.about(receiver),
            _ => interface(self.s, receiver).unwrap_or(""),
        };
        match name {
            "" => units("unknown: a built-in function"),
            _ if !owner.is_empty() => units(&format!("{owner}.{name}")),
            "random" => units("Math.random"),
            _ => units(name),
        }
    }

    pub fn call(&mut self, n: N) {
        self.t.notes.when.set(n, self.s.steps);
        let (node, out) = (Of::walk(n), self.s.v(n));
        // A new object holds nothing yet. What a constructor was given is seen at its bytecode, see begins().
        if self.is_new(node) {
            if let Some(id) = self.id(out).filter(|_| self.call_name(node) == "fresh") {
                self.t.born.insert(id);
            }
            if let Some(id) = self.id(out).filter(|_| self.t.wanted.keeps()) {
                self.t.written.insert((id, None), self.s.steps);
            }
            return;
        }
        let target = self.target(n);
        let (name, given) = (&*target.name, &target.given);
        let code = self.id(target.code);
        if code.is_some_and(|code| self.t.promises.resolves(code, given.first().copied())) {
            return;
        }
        let (sure, all) = match &mut self.running().back {
            Some(back) => (back.sure, std::mem::take(&mut back.all)),
            None => (None, Vec::new()),
        };
        let mut back = self.take_back();
        back.extend(self.callbacks(&target));
        let has_back = !back.is_empty();
        let receiver = self.v_of(target.receiver);
        // A function that is called for each entry is called more often for a longer list.
        let count = self.count_of(receiver).filter(|_| receiver.is_ref() && !self.is_list(out));
        let count = count.filter(|_| given.iter().any(|of| self.s.is_code(self.v(*of))));
        if has_back || count.is_some() {
            let all: Vec<Of> = back.iter().copied().chain(count).collect();
            self.t.notes.back.insert(n, all.into());
        }
        if !all.is_empty() {
            self.t.notes.answers.insert(n, all.clone().into());
        }
        if self.promise_called(name, target.receiver, given, out) {
            if let Some(id) = self.id(out) {
                self.t.born.insert(id);
            }
            return;
        }
        let (promises, seen) = self.promises();
        promises.gave(out, node, &seen);
        let passes = self.passes(&target);
        let is_cipher = self.is_cipher(&target);
        // crypto.subtle does the work and is no part of what comes out.
        let objects: Vec<Of> = if self.gives_names(&target) {
            Vec::new()
        } else {
            let args = self.args(node);
            args.into_iter().filter(|of| self.v(*of).is_ref() && !(is_cipher && Some(*of) == target.receiver)).collect()
        };
        if passes && !has_back && !target.is_spread {
            self.take(n, &target);
        }
        if passes && target.facts.has(Facts::VIEW) {
            self.take_bytes(n, &target);
        }
        if passes && name == "find" {
            self.found(n, &target, all.len());
        }
        // Now, because an object that was given can hold something else later.
        if !objects.is_empty() {
            self.sources(node);
            if let Val::Text(_) = out {
                self.letters(node);
            }
        }
        // What is encrypted is worth seeing, although it comes back.
        if self.is_native(target.code) && (!passes || is_cipher) {
            self.t.calls += 1;
            let to = self.title(&target);
            for (n, of) in given.iter().enumerate() {
                self.hand(&to, *of, n);
            }
        }
        if name == "create" {
            if let Some(id) = self.id(self.v_of(given.first().copied())) {
                self.t.parents.set(id, ());
            }
        }
        if passes && self.is_list(out) && !matches!(name, "slice" | "subarray" | "splice") {
            let from = [receiver, self.v_of(given.first().copied())];
            let from: Vec<Val> = from.into_iter().filter(|v| self.is_list(*v)).collect();
            self.counted(out, &from, None);
        }
        // A copy of an object that was chosen is made of it as a whole.
        let is_copy = self.s.object(out).is_some()
            && !self.is_known(out)
            && objects.iter().any(|one| self.chosen_by(Some(*one)) != Set::EMPTY);
        let is_defining = target.facts.has(Facts::DEFINES) && self.is_language(receiver);
        let changed = if is_defining { given.first().copied() } else { target.receiver };
        let is_change = target.facts.has(Facts::CHANGES) || is_setter(name) || changed != target.receiver;
        // What it changes is in a list that is not known.
        let hidden = target.is_spread && (is_defining || target.receiver.is_none());
        let hidden = given.last().copied().filter(|_| hidden).map_or(Vec::new(), |list| self.fields_of(self.v(list)));
        let hidden: Vec<Of> = hidden.into_iter().map(|(_, of)| of).filter(|of| self.v(*of).is_ref()).collect();
        let is_followed = passes
            && !is_copy
            && !target.is_spread
            && if has_back { self.collects(n, &target, &all) } else { self.follows(n, &target) };
        if let Some(changed) = changed.filter(|_| passes && is_change) {
            self.wrote_in_one_of(changed, None);
        }
        if is_followed {
            return;
        }
        if let Some(id) = self.id(out).filter(|_| !self.s.is_code(out)) {
            let is_new = !self.is_known(out);
            let sure = if is_new { self.sure(n, &target, passes, sure) } else { Set::EMPTY };
            let entry = self.maybe_with(node, sure);
            let is_given = objects.iter().any(|of| self.id(self.v(*of)) == Some(id)); // Then it is looked at below.
            if is_new || (!passes && !is_given) {
                self.touch(out, node, entry, &objects, is_new);
            }
            self.t.born.insert(id);
            if name == "subarray" {
                self.share(out, Some(receiver));
            }
        }
        for of in hidden {
            self.touch_by(n, Some(of), &objects);
        }
        if !passes {
            self.touch_given(n, &target, &back, &objects);
        } else if name == "assign" {
            self.touch_by(n, given.first().copied(), &objects);
        } else if target.facts.has(Facts::CHANGES) || is_setter(name) {
            self.touch_by(n, target.receiver, &objects);
        }
    }
    /// A function of the language changed this object, and nobody knows which of its entries.
    pub fn touch_by(&mut self, n: N, changed: Option<Of>, objects: &[Of]) {
        let v = self.v_of(changed);
        let (node, Some(id)) = (Of::walk(n), self.id(v)) else { return };
        if let Some(view) = self.view(v) {
            self.t.raw.clear(&view);
        }
        let entry = self.maybe(node);
        self.touch(v, node, entry, objects, false);
        let name = self.call_name(node).to_string();
        if Facts::of(&name).has(Facts::CHANGES) && name != "set" {
            let (lists, known) = self.known();
            lists.mix(id, &known);
        }
        if let Some(list) = self.list_of(v).filter(|_| is_resizing(&name)) {
            self.t.lists.set_length(list, None);
        }
    }
    /// Functions nobody knows, such as those of the browser, could have changed what they were given.
    fn touch_given(&mut self, n: N, target: &Target, back: &[Of], objects: &[Of]) {
        let (node, name) = (Of::walk(n), &*target.name);
        let is_known = self.is_native(target.code) && !name.is_empty();
        let receiver = self.id(self.v_of(target.receiver));
        for one in objects {
            let v = self.v(*one);
            let Some(id) = self.id(v) else { continue };
            if is_known && target.facts.has(Facts::FILLS) && self.what(v) == Some(Class::Typed) {
                if let Some(view) = self.view(v) {
                    if self.t.raw.write_all(&view, node, self.s.v(n)) {
                        continue;
                    }
                    self.t.raw.clear(&view);
                }
                self.touch(v, node, node, objects, true);
                let (lists, known) = self.known();
                lists.mix(id, &known);
            } else if is_known && receiver == Some(id) {
                // What a method gave is its answer and not a part of its object, but what it was given can be in there
                // now.
                let into = self.made(target.given.iter().chain(back).copied().collect());
                if self.sources(into) != Set::EMPTY {
                    let into = self.maybe(into);
                    self.touch(v, into, into, objects, false);
                }
            } else if !is_known || !self.is_language(v) || target.facts.has(Facts::DEFINES) {
                if name == "defineProperty" && Some(*one) == target.given.first().copied() && self.define(&target.given)
                {
                    continue;
                }
                let may = self.maybe(node);
                self.touch(v, may, may, objects, false);
                if let Some(list) = self.list_of(v) {
                    self.t.lists.set_length(list, None);
                }
            }
        }
    }
    /// Object.defineProperty(object, 'name', { value }), as long as all of it is known
    fn define(&mut self, given: &[Of]) -> bool {
        let at = |n: usize| given.get(n).copied();
        let (Some(object), Some(key)) = (at(0), at(1)) else { return false };
        let name = self.v(key);
        let how = self.v_of(at(2));
        let Some(place) = self.s.key(name) else { return false };
        let Some(id) = self.id(how).filter(|_| self.is_known(how)) else { return false };
        if self.rest(how, false).is_some() {
            return false;
        }
        let [get, set, value] = ["get", "set", "value"].map(|name| self.s.keys.named(name));
        if self.field(id, get).is_some() || self.field(id, set).is_some() {
            return false;
        }
        // A constant has no node. Without any value the field keeps what it has.
        let is_told = self.field(id, value).is_some() || self.s.held_now(Cell::new(id, value)).is_some();
        let has_value = is_told || at(2).is_some_and(|how| self.is_untold(how));
        let (v, value) = (self.v(object), self.field(id, value));
        if !has_value && self.id(v).is_some_and(|id| self.field(id, place).is_some()) {
            return true;
        }
        if value.is_some() || self.is_list(v) {
            self.write(value.unwrap_or(self.t.constant), object, key);
        } else if let Some(fields) = self.id(v).and_then(|id| self.t.lists.fields.get_mut(&id)) {
            fields.delete(place);
        }
        true
    }
    /// Whether this object was written with constants in it, and nobody knows which
    fn is_untold(&self, of: Of) -> bool {
        let Some(mut n) = of.in_walk() else { return true };
        loop {
            let node = self.s.nodes.get(n);
            if node.op != Op::Cell || node.from == NONE {
                return self.s.nodes.call(n).is_some_and(|call| call.kind == Kind::Filled && !call.is_literal);
            }
            n = node.from;
        }
    }
    /// The sources that every entry of a new object has
    fn sure(&mut self, n: N, target: &Target, passes: bool, back: Option<Set>) -> Set {
        let node = Of::walk(n);
        if !passes {
            let own = self.name_told(node);
            return own.map_or(Set::EMPTY, |own| self.t.store.sets.one(own, super::sets::How::Value));
        }
        let receiver = self.v_of(target.receiver);
        let is_text = matches!(receiver, Val::Text(_)) || self.is_list(receiver);
        let data = if is_text { target.receiver } else { target.given.first().copied() };
        let run = target.given.iter().map(|of| self.v(*of)).find(|v| self.s.is_code(*v));
        if let Some(run) = run.filter(|_| matches!(&*target.name, "map" | "flatMap" | "from")) {
            return if self.is_native(run) { Set::EMPTY } else { back.unwrap_or(Set::EMPTY) };
        }
        if target.facts.has(Facts::WHOLE) {
            return self.in_each(data);
        }
        Set::EMPTY
    }

    // ---- Functions that give one entry: which one it is
    fn take(&mut self, n: N, target: &Target) {
        let (receiver, is) = (self.v_of(target.receiver), self.s.v(n));
        let Some(id) = self.id(receiver).filter(|_| target.facts.has(Facts::TAKES)) else { return };
        let (name, first) = (&*target.name, target.given.first().copied());
        if name == "get" && self.t.lists.map_of(id).is_some() {
            let key = self.map_key(self.v_of(first));
            let entry = self.t.lists.map_of(id).and_then(|map| map.get(key)).copied();
            let entry = entry.filter(|entry| self.is_same(self.v(*entry), is));
            let from = entry.or_else(|| self.rest(receiver, true)).unwrap_or(self.t.constant);
            self.got(n, Got { from, key: first, of: target.receiver });
            self.adopt(is, Some(from));
            return;
        }
        if !self.is_list(receiver) {
            return;
        }
        let length = self.length_of(receiver);
        let (at, key) = match name {
            "at" => {
                let v = self.v_of(first);
                let wanted = match v {
                    Val::Undefined | Val::Null => Val::Number(0.0),
                    Val::Number(n) => Val::Number(cut_place(n)),
                    v => v,
                };
                let n = match wanted {
                    Val::Number(n) => n,
                    Val::Text(_) => self.s.texts.number_of(v),
                    Val::Bool(is) => f64::from(u8::from(is)),
                    _ => return,
                };
                let from_end = || place_in(length, n).map(|n| Val::Number(n as f64));
                (if n >= 0.0 { Some(wanted) } else { from_end() }, first)
            }
            "pop" => (place_in(length, -1.0).map(|n| Val::Number(n as f64)), None),
            "shift" => (Some(Val::Number(0.0)), None),
            _ => return,
        };
        let Some(at) = at else { return };
        let end = match name {
            "pop" => self.count_of(receiver),
            "at" => self.from_end(receiver, &[key]),
            _ => None,
        };
        let node = Of::walk(n);
        let from = self.held_there(Some(node), is, receiver, at, None).unwrap_or(self.t.constant);
        self.set_by(node, from);
        self.adopt(is, Some(from));
        let key = self.choice(&[key, end]);
        self.got(n, Got { from, key, of: target.receiver });
    }
    fn got(&mut self, n: N, got: Got) {
        self.t.notes.got.insert(n, got);
        if let Got { key: Some(key), of: Some(of), .. } = got {
            self.took_by(self.s.v(n), self.v(of), key);
        }
    }
    fn found(&mut self, n: N, target: &Target, count: usize) {
        let (list, is) = (self.v_of(target.receiver), self.s.v(n));
        let Some(last) = count.checked_sub(1).filter(|_| self.is_list(list)) else { return };
        let from = match is {
            Val::Undefined => self.t.constant,
            _ => self.took(Some(Of::walk(n)), is, list, last as u64),
        };
        let back = self.t.notes.back.get(&n).map_or(Vec::new(), |back| back.to_vec());
        let key = Some(self.made(back));
        self.got(n, Got { from, key, of: target.receiver });
    }
    /// How many entries V8 says that a list has
    fn count_in(&self, v: Val) -> Option<u64> {
        self.list_of(v).filter(|list| list.is_list)?.first
    }
    /// Lists made of what functions of the script gave, one entry each time
    fn collects(&mut self, n: N, target: &Target, all: &[Of]) -> bool {
        let (out, name) = (self.s.v(n), &*target.name);
        let Some(id) = self.id(out).filter(|_| !self.is_known(out)) else { return false };
        if self.what(out) == Some(Class::Typed) && matches!(name, "map" | "from") {
            return self.bytes_from(out, all);
        }
        if self.what(out) != Some(Class::Array) || all.len() > MOST_PARTS {
            return false;
        }
        let length = self.count_in(out);
        let list = self.v_of(target.receiver);
        let is_all = match name {
            "map" => self.is_list(list),
            _ => name == "from" && target.given.len() == 2,
        };
        if is_all && Some(all.len() as u64) == length {
            let parts: Vec<Part> = all.iter().copied().map(Part::One).collect();
            let is_exact = self.copy_parts(id, &parts);
            return self.copied(out, &[], is_exact);
        }
        let is_filter = name == "filter" && self.what(list) == Some(Class::Array);
        if !is_filter || Some(all.len() as u64) != self.length_of(list) {
            return false;
        }
        let kept: Vec<u64> = (0..).zip(all).filter(|(_, of)| self.is_true(Some(**of))).map(|(n, _)| n).collect();
        if Some(kept.len() as u64) != length {
            return false;
        }
        for (n, from) in (0..).zip(kept) {
            let (from, to) = (self.s.keys.of_entry(from), self.s.keys.of_entry(n));
            if let Some(field) = self.id(list).and_then(|list| self.field(list, from)) {
                self.put_field(id, to, field);
            }
        }
        self.copied(out, &[list], true)
    }
    /// Functions of the language after which it is known where each entry is. True when there is nothing else to do
    fn follows(&mut self, n: N, target: &Target) -> bool {
        let (name, given, out) = (&*target.name, &target.given, self.s.v(n));
        let v = self.v_of(target.receiver);
        let first = given.first().copied();
        if self.is_about_object(target) && self.follows_object(n, target) {
            return true;
        }
        if self.follows_bytes(n, target) {
            return true;
        }
        let id = self.id(v);
        if let Some(id) = id.filter(|id| self.t.lists.map_of(*id).is_some()) {
            if matches!(name, "set" | "delete" | "clear") {
                let key = self.map_key(self.v_of(first));
                let value = given.get(1).copied().unwrap_or(self.t.constant);
                if let Some(map) = self.t.lists.map_mut(id) {
                    match name {
                        "clear" => map.clear(),
                        _ => map.delete(key),
                    }
                    if name == "set" {
                        map.set(key, value);
                    }
                }
                if name == "set" {
                    self.name(v, first);
                }
                return true;
            }
        }
        let new = self.id(out);
        let can_iterate = matches!(v, Val::Text(_)) || self.is_list(v);
        if let (Some(new), Some(receiver), "values" | "[Symbol.iterator]", true) =
            (new, target.receiver, name, can_iterate)
        {
            self.t.lists.iterate(new, receiver);
        }
        if let (Some(new), Some(id), "next") = (new, id, name) {
            let Some((of, at)) = self.next_of(id) else { return false };
            self.t.born.insert(new);
            let next = self.add(What::Next(at), vec![Of::walk(n), of]);
            let value = self.s.keys.named("value");
            self.put_field(new, value, next);
            return true;
        }
        if name == "assign" {
            let into = self.v_of(first);
            return into.is_ref() && self.copy_fields(into, given.get(1..).unwrap_or(&[]));
        }
        if new.is_some() && !self.is_known(out) && self.copies(out, target) {
            return true;
        }
        let Some(list) = self.list_of(v).filter(|_| target.facts.has(Facts::CHANGES)) else { return false };
        let moved = Moved {
            given,
            count: match out {
                Val::Number(n) => whole(n),
                _ => None,
            },
            list: self.list_of(out),
        };
        let (lists, mut known) = self.known();
        if !lists.change(name, list, &moved, &mut known) {
            return false;
        }
        if name == "reverse" {
            let count = self.count_of(v);
            self.chose(v, &[count]);
        }
        if name != "splice" {
            return true;
        }
        self.copied(out, &[v], true); // Before the list tells of where it was cut
        let end = self.from_end(v, &[first]);
        self.chose(out, &[first, end]);
        self.counted(out, &[], given.get(1).copied());
        let end = self.from_end(v, &[first]);
        let keys: Vec<_> = places_in(name, given).into_iter().chain([end]).collect();
        self.chose(v, &keys);
        true
    }
    /// Object.create(object) and the like. True when there is nothing else to do
    fn follows_object(&mut self, n: N, target: &Target) -> bool {
        let given = &target.given;
        let at = |n: usize| given.get(n).copied();
        let (object, key) = (at(0), at(1));
        let out = self.id(self.s.v(n));
        let is_born = match &*target.name {
            "create" => match key.filter(|key| self.v(*key).is_ref()) {
                Some(key) if !self.define_all(Of::walk(n), Some(key)) => return false,
                _ => true,
            },
            "construct" => {
                if !self.is_function(self.v_of(object)) {
                    return false;
                }
                true // Its fields were seen being written.
            }
            "defineProperty" => {
                if !self.define(given) {
                    let objects: Vec<Of> =
                        [key, at(2)].into_iter().flatten().filter(|of| self.v(*of).is_ref()).collect();
                    self.touch_by(n, object, &objects);
                }
                false
            }
            "defineProperties" => {
                if !object.is_some_and(|object| self.define_all(object, key)) {
                    let objects: Vec<Of> = key.into_iter().filter(|of| self.v(*of).is_ref()).collect();
                    self.touch_by(n, object, &objects);
                }
                false
            }
            "__defineGetter__" | "__defineSetter__" => {
                self.touch_by(n, target.receiver, &object.into_iter().collect::<Vec<_>>());
                false
            }
            "setPrototypeOf" => {
                if let Some(id) = self.id(self.v_of(key)) {
                    self.t.parents.set(id, ());
                }
                false
            }
            "getOwnPropertyDescriptor" => {
                let v = self.v_of(object);
                let place = self.s.key(self.v_of(key));
                let fields = if v.is_ref() { self.fields_of(v) } else { Vec::new() };
                let field = fields.into_iter().find(|(key, _)| Some(*key) == place).map(|(_, of)| of);
                let (Some(out), Some(field)) = (out, field) else { return false };
                if self.rest(v, false).is_some() {
                    return false;
                }
                let value = self.s.keys.named("value");
                self.put_field(out, value, field);
                true
            }
            "getOwnPropertySymbols" => true,
            _ => return target.facts.has(Facts::ABOUT),
        };
        if let Some(out) = out.filter(|_| is_born) {
            self.t.born.insert(out);
        }
        true
    }
    fn define_all(&mut self, object: Of, all: Option<Of>) -> bool {
        let all = self.v_of(all);
        let Some(from) = self.id(all).filter(|_| self.is_known(all)) else { return false };
        if self.rest(all, false).is_some() {
            return false;
        }
        if let Some(id) = self.id(self.v(object)) {
            self.copy_names(id, from);
        }
        for (key, how) in self.fields_of(all) {
            let name = self.s.keys.text_of(key).to_vec();
            let name = self.text(name);
            let key = self.s.constant(name);
            self.set_by(Of::walk(key), self.t.constant);
            if !self.define(&[object, Of::walk(key), how]) {
                return false;
            }
        }
        true
    }
    fn copies(&mut self, out: Val, target: &Target) -> bool {
        let (name, given) = (&*target.name, &target.given);
        let (v, first) = (self.v_of(target.receiver), given.first().copied());
        let Some(id) = self.id(out) else { return false };
        if name == "from" && given.len() == 1 {
            return self.copy_list(out, first, &[]);
        }
        if name == "of" {
            return self.put_together(out, id, given.clone());
        }
        let is_array = self.what(v) == Some(Class::Array);
        if name == "slice" && is_array {
            if !self.copy_list(out, target.receiver, given) {
                return false;
            }
            let end = self.from_end(v, &[first]);
            self.chose(out, &[first, end]);
            self.counted(out, &[v], given.get(1).copied());
            return true;
        }
        if name == "concat" && is_array {
            let all: Vec<Of> = target.receiver.into_iter().chain(given.iter().copied()).collect();
            let parts: Vec<Part> = all
                .iter()
                .map(|of| match self.list_of(self.v(*of)) {
                    Some(list) if list.is_list => Part::List(list),
                    _ => Part::One(*of),
                })
                .collect();
            let is_list = |at: &Self, of: &Of| at.what(at.v(*of)) == Some(Class::Array);
            let lists: Vec<Val> = all.iter().filter(|of| is_list(self, of)).map(|of| self.v(*of)).collect();
            let is_exact = self.copy_parts(id, &parts);
            if !self.copied(out, &lists, is_exact) {
                return false;
            }
            // What stands behind a list has another place when that one is longer.
            let before: Vec<Option<Of>> = all[..all.len() - 1]
                .iter()
                .map(|of| self.count_of(self.v(*of)).filter(|_| is_list(self, of)))
                .collect();
            self.chose(out, &before);
            return true;
        }
        let Val::Text(_) = v else { return false };
        let of_first = self.v_of(first);
        if let (Some(pattern), Some(text), 1) = (self.pattern_of(of_first), target.receiver, given.len()) {
            return self.found_in(out, name, text, &pattern);
        }
        let (Val::Text(_), Some(text), "split") = (of_first, target.receiver, name) else { return false };
        let (whole, between) = (self.units_of(v), self.units_of(of_first));
        let texts = split(&whole, &between);
        let is_chosen = first.is_some_and(|first| self.sources(first) != Set::EMPTY);
        if texts.len() > MOST_PARTS || Some(texts.len() as u64) != self.count_in(out) || is_chosen {
            return false;
        }
        self.cut_up(out, id, text, &whole, texts)
    }
    fn put_together(&mut self, out: Val, id: Holder, nodes: Vec<Of>) -> bool {
        let parts: Vec<Part> = nodes.into_iter().map(Part::One).collect();
        let is_exact = self.copy_parts(id, &parts);
        self.copied(out, &[], is_exact)
    }
    /// A list with pieces of a text
    fn cut_up(&mut self, out: Val, id: Holder, text: Of, whole: &[u16], pieces: Vec<(usize, usize)>) -> bool {
        let mut nodes = Vec::with_capacity(pieces.len());
        for (start, end) in pieces {
            let v = self.text(whole[start..end].to_vec());
            nodes.push(self.part_of(text, start, v));
        }
        self.put_together(out, id, nodes)
    }
    /// The list that match(/.../g) or split(/.../) gives
    fn found_in(&mut self, out: Val, name: &str, text: Of, pattern: &super::at::Regex) -> bool {
        let is_match = name == "match" && pattern.flags.contains('g');
        if !is_match && name != "split" {
            return false;
        }
        let whole = self.units_of(self.v(text));
        let Some(places) = self.places(&whole, pattern, !is_match, true) else {
            return false;
        };
        if !is_match && places.iter().any(|Place { start, end, groups }| start == end || !groups.is_empty()) {
            return false;
        }
        let pieces: Vec<(usize, usize)> = if is_match {
            places.iter().map(|place| (place.start, place.end)).collect()
        } else {
            let starts = [0].into_iter().chain(places.iter().map(|place| place.end));
            let ends = places.iter().map(|place| place.start).chain([whole.len()]);
            starts.zip(ends).collect()
        };
        if pieces.len() > MOST_PARTS || Some(pieces.len() as u64) != self.count_in(out) {
            return false;
        }
        match self.id(out) {
            Some(id) => self.cut_up(out, id, text, &whole, pieces),
            None => false,
        }
    }
}
/// Where the pieces are that split() gives
pub(super) fn split(text: &[u16], between: &[u16]) -> Vec<(usize, usize)> {
    if between.is_empty() {
        return (0..text.len()).map(|n| (n, n + 1)).collect();
    }
    let (mut all, mut from, mut at) = (Vec::new(), 0, 0);
    while at + between.len() <= text.len() {
        if text[at..].starts_with(between) {
            all.push((from, at));
            at += between.len();
            from = at;
        } else {
            at += 1;
        }
    }
    all.push((from, text.len()));
    all
}
