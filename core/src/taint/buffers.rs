//! Typed arrays, buffers and DataViews: what functions of the language do with their bytes. Which byte holds what is
//! in bytes.rs. The part of `Taint` in src/taint.js between the objects and the calls.

use super::at::{whole, At, Target, Thing, Together, Touched, MOST_FILLED};
use super::bytes::{Entry, Found, Kind, View};
use super::lists::{cut_place, place_in};
use super::names::{places, Facts};
use super::parts::{Kid, Way};
use super::sets::Set;
use super::store::{Label, Of, What};
use crate::value::Val;
use crate::walk::node::N;
use crate::walk::place::{Holder, Key};
use crate::walk::words::What as Class;
use std::rc::Rc;

/// The bytes of a buffer as a text, with the sources of each letter
pub(super) struct Told {
    pub of: Of,
    /// A letter for each byte, because they are no UTF-8
    pub is_bytes: bool,
}

impl At<'_, '_, '_> {
    pub fn length_of(&self, v: Val) -> Option<u64> {
        let of_view = if self.is_list(v) { self.view(v).and_then(|view| view.length) } else { None };
        of_view.or_else(|| self.t.lists.length_of(self.list_of(v)?))
    }
    /// What is in each field, for a buffer the element that these bytes give
    pub fn fields_of(&mut self, v: Val) -> Vec<(Key, Of)> {
        let Some(id) = self.id(v) else { return Vec::new() };
        let view = self.view(v);
        let (lists, mut known) = self.known();
        let own = lists.all(id, &mut known);
        let Some(view) = view else {
            if !self.t.over.contains_key(&id) {
                return own;
            }
            let own = own.into_iter().map(|(key, of)| {
                let is = self.v(of);
                (key, self.or_written(id, key, Some(of), is).unwrap_or(of))
            });
            return own.collect();
        };
        let rest = self.rest(v, true);
        let mut out = super::ordered::Ordered::default();
        for (n, found) in self.t.raw.elements(&view) {
            let is_constant =
                rest.is_none() && found.by.is_none() && found.nodes.iter().all(|of| *of == self.t.constant);
            if !is_constant {
                let of = self.made_of(found, rest); // As everywhere, a constant has no node.
                out.set(self.s.keys.of_entry(n), of);
            }
        }
        own.into_iter().for_each(|(key, of)| out.set(key, of));
        out.iter().map(|(key, of)| (key, *of)).collect()
    }
    /// The node has the value of the element: it can be one byte of a larger number.
    fn made_of(&mut self, found: Found, rest: Option<Of>) -> Of {
        let Found { nodes, is_whole, v, by } = found;
        let v = v.map_or(Val::Other, Val::Number);
        if let ([one], None, true) = (&nodes[..], by, is_whole || rest.is_none()) {
            if self.is_same(self.v(*one), v) {
                return *one;
            }
        }
        // The same parts give the same node each time. A buffer can be in what made its own bytes, and a walk that
        // meets a new node every time it reads the buffer never ends.
        let parts: Vec<Option<Of>> = nodes.into_iter().map(Some).chain([rest.filter(|_| !is_whole), by]).collect();
        let bits = match v {
            Val::Number(n) => Some(n.to_bits()),
            _ => None,
        };
        let key = (parts, bits);
        if let Some(of) = self.t.joined.get(&key) {
            return *of;
        }
        let args = key.0.iter().copied().flatten().collect();
        let of = self.t.store.add(What::Made(Label::Bytes), args, v);
        self.t.joined.insert(key, of);
        of
    }
    /// What V8 read there as `is`. Nothing means that it is a constant.
    pub fn byte_at(&mut self, v: Val, at: i64, kind: Option<Kind>, is_little: bool, is: Val) -> Option<Of> {
        let found = self.view(v).and_then(|view| self.t.raw.read(&view, at, kind, is_little));
        let rest = self.rest(v, true);
        let Some(found) = found.filter(|_| !matches!(is, Val::Undefined)) else { return rest };
        if found.v.is_some_and(|own| !self.is_same(Val::Number(own), is)) {
            return Some(rest.unwrap_or_else(|| self.unknown("a field that changed")));
        }
        Some(self.made_of(found, rest))
    }
    /// `new` of a typed array, a buffer or a DataView. True when it is known what each of its bytes is
    pub fn new_bytes(&mut self, v: Val, about: &str, listed: &[Option<Of>]) -> bool {
        let Some(id) = self.id(v) else { return false };
        let kind = Kind::of_class(about);
        if kind.is_none() && !matches!(about, "DataView" | "ArrayBuffer") {
            return false;
        }
        let at = |n: usize| listed.get(n).copied().flatten();
        let (first, start, count) = (at(0), at(1), at(2));
        let of = self.v_of(first);
        if about != "DataView" && matches!(of, Val::Undefined | Val::Number(_)) {
            if about == "ArrayBuffer" && start.is_some() {
                return false; // One that can grow
            }
            let from = first.filter(|first| self.sources(*first) != Set::EMPTY);
            // V8 rounds it down, and what is no number is 0.
            let length = match of {
                Val::Number(n) => whole(n.trunc()).unwrap_or(0),
                _ => 0,
            };
            self.t.raw.add(id, kind, Some(length), from);
            return true;
        }
        if about == "ArrayBuffer" {
            return false;
        }
        if self.is_list(of) {
            return self.bytes_of_list(v, kind, of);
        }
        let Some(buffer) = self.id(of).filter(|id| self.is_buffer(of) && !self.t.in_together.contains_key(id)) else {
            return false;
        };
        let place = |of: Option<Of>| match self.v_of(of) {
            Val::Undefined => Some(None),
            Val::Number(n) => whole(n).map(Some),
            _ => None,
        };
        let (Some(from), Some(length)) = (place(start), place(count)) else { return false };
        let has_fields = self.t.lists.fields.get(&buffer).is_some_and(|fields| !fields.is_empty());
        if !self.is_known(of) || has_fields {
            return false;
        }
        let window = self.follow(buffer);
        let by = self.choice(&[start, window.by]);
        self.t.raw.share(id, &window, kind, from.unwrap_or(0), length, by);
        self.counted(v, &[], count);
        true
    }
    /// The window onto a buffer that is met for the first time. What touched it before touched its bytes.
    fn follow(&mut self, id: Holder) -> View {
        if let Some(view) = self.t.raw.view_of(id) {
            return view;
        }
        let touched = self.t.touched.get(&Thing::Object(id)).copied();
        let view = self.t.raw.add(id, None, None, None);
        if let Some(touched) = touched {
            self.t.touched.insert(Thing::Bytes(view.buffer), touched);
        }
        view
    }
    pub fn buffer_of(&mut self, v: Val, buffer: Val) {
        let Some(view) = self.view(v) else {
            if self.what(v) == Some(Class::Typed) {
                self.share(v, Some(buffer));
            }
            return;
        };
        let Some(id) = self.id(buffer) else { return };
        if self.view(buffer).is_none() {
            self.t.raw.whole(id, &view);
        }
        self.counted(buffer, &[v], None);
        self.t.born.insert(id);
    }
    /// Two typed arrays, or an array and its buffer, are the same bytes: a number written as one kind is read as
    /// another.
    pub fn share(&mut self, a: Val, b: Option<Val>) {
        let (Some(one), Some(other)) = (self.id(a), b.and_then(|b| self.id(b))) else { return };
        for id in [one, other] {
            self.lose_bytes(id);
        }
        let in_together = &self.t.in_together;
        let all = in_together.get(&one).or_else(|| in_together.get(&other)).copied().unwrap_or_else(|| {
            self.t.together.push(Together::default());
            self.t.together.len() - 1
        });
        for id in [one, other] {
            if self.t.in_together.insert(id, all) == Some(all) {
                continue;
            }
            let fields: Vec<Of> =
                self.t.lists.fields.get(&id).map_or(Vec::new(), |own| own.iter().map(|(_, of)| *of).collect());
            let touched = self.touched(id);
            for of in fields.iter().copied().chain(touched.map(|touched| touched.whole)) {
                self.add_together(all, of);
            }
            let is_born = self.t.born.contains(&id);
            if !fields.is_empty() || !is_born {
                self.t.together[all].sure = Some(Set::EMPTY);
            } else if let Some(touched) = touched {
                let from = self.sources(touched.entry);
                let certain = self.certain(from);
                self.t.together[all].sure = Some(self.both(self.t.together[all].sure, certain));
            }
            if !is_born {
                self.add_together(all, self.t.some_object);
            }
        }
    }
    fn add_together(&mut self, n: usize, of: Of) {
        let all = self.more(self.t.together[n].node, of);
        self.t.together[n].node = Some(all);
    }
    /// A typed array with the entries of a list, each as its kind writes it
    fn bytes_of_list(&mut self, v: Val, kind: Option<Kind>, list: Val) -> bool {
        let (Some(id), Some(kind), Some(length)) = (self.id(v), kind, self.length_of(list)) else { return false };
        let view = self.t.raw.add(id, Some(kind), Some(length), None);
        self.put_list(&view, 0, list);
        if let (Some(whole), Some(entry)) = (self.rest(list, false), self.rest(list, true)) {
            let whole = self.maybe(whole);
            self.t.touched.insert(Thing::Bytes(view.buffer), Touched { whole, entry });
        }
        self.t.born.insert(id);
        true
    }
    pub fn write_bytes(&mut self, view: &View, at: i64, node: Of, kind: Option<Kind>, is_little: bool) {
        let v = self.v(node);
        let kind = kind.or(Some(Kind::U8));
        self.t.raw.write(view, at, Entry { node, v, kind, is_little }, 1);
    }
    fn put_list(&mut self, view: &View, at: i64, list: Val) -> bool {
        let size = view.size as i64;
        if let Some(from) = self.view(list).filter(|from| from.kind == view.kind) {
            let end = from.length.map_or(0, |length| length.saturating_mul(from.size) as i64);
            return self.t.raw.copy(&from, (0, end), view, at * size, &mut self.t.store);
        }
        let fields = self.fields_of(list); // Before anything is written: these can be the same bytes
        let rest = self.rest(list, true);
        if !self.overwrite(view, at, self.length_of(list), rest) {
            return false;
        }
        for (key, of) in fields {
            if let Some(n) = self.s.keys.entry_of(key) {
                self.write_bytes(view, (at + n as i64) * size, of, view.kind, true);
            }
        }
        true
    }
    pub fn bytes_from(&mut self, v: Val, nodes: &[Of]) -> bool {
        let Some(id) = self.id(v) else { return false };
        let Some(kind) = Kind::named(self.s.about(v)) else { return false };
        let view = self.t.raw.add(id, Some(kind), Some(nodes.len() as u64), None);
        for (n, of) in nodes.iter().enumerate() {
            self.write_bytes(&view, n as i64 * view.size as i64, *of, Some(kind), true);
        }
        self.t.born.insert(id);
        true
    }
    /// A DataView reads a number.
    pub fn take_bytes(&mut self, node: N, target: &Target) {
        let given = |n: usize| target.given.get(n).copied();
        let (kind, v) = (Kind::of_method(&target.name), self.v_of(target.receiver));
        let Some(at) = self.integer(given(0), 0) else { return };
        if !target.name.starts_with("get") || kind.is_none() || self.view(v).is_none() {
            return;
        }
        let is_little = self.is_true(given(1));
        let from = self.byte_at(v, at, kind, is_little, self.s.v(node)).unwrap_or(self.t.constant);
        self.t.notes.got.insert(node, super::at::Got { from, key: given(0), of: None });
    }
    /// A whole number, or `or` where nothing was given
    fn integer(&self, of: Option<Of>, or: i64) -> Option<i64> {
        match self.v_of(of) {
            Val::Undefined | Val::Null => Some(or),
            Val::Number(n) if n.fract() == 0.0 && n.abs() < 9e15 => Some(n as i64),
            _ => None,
        }
    }
    pub fn is_true(&mut self, of: Option<Of>) -> bool {
        match self.v_of(of) {
            Val::Undefined | Val::Null => false,
            v => self.s.texts.truth(v),
        }
    }
    /// Functions that write bytes or give new ones. True when it is known what each byte is now
    pub fn follows_bytes(&mut self, node: N, target: &Target) -> bool {
        let (name, given) = (&*target.name, &target.given);
        let (v, out) = (self.v_of(target.receiver), self.s.v(node));
        let is_bytes = self.what(out) == Some(Class::Typed) || self.is_buffer(out);
        let new = self.id(out).filter(|_| is_bytes && !self.is_known(out));
        let first = given.first().copied();
        if let (Some(id), "encode", Some(text), Val::Text(_)) = (new, name, first, self.v_of(first)) {
            let units = self.units_of(self.v(text));
            let width = char::decode_utf16(units.iter().copied())
                .map(|char| char.unwrap_or(char::REPLACEMENT_CHARACTER).len_utf8() as u64);
            let view = self.t.raw.add(id, Some(Kind::U8), Some(width.sum()), Some(text));
            self.t.born.insert(id);
            return self.write_text(&view, text, &units) || self.lose_bytes(id);
        }
        if new.is_some() && matches!(name, "from" | "of") && self.is_native(v) {
            if name == "of" {
                return self.bytes_from(out, given);
            }
            let list = self.v_of(first);
            let kind = Kind::named(self.s.about(out));
            return given.len() == 1 && self.is_list(list) && self.bytes_of_list(out, kind, list);
        }
        if name == "encodeInto" {
            let into = given.get(1).copied();
            let view = self.view(self.v_of(into)).filter(|view| view.length.is_some());
            match (view, first, self.v_of(first)) {
                (Some(view), Some(text), Val::Text(_)) => {
                    let units = self.units_of(self.v(text));
                    self.write_text(&view, text, &units);
                }
                _ if self.v_of(into).is_ref() => self.touch_by(node, into, &[]),
                _ => {}
            }
            return false; // What it gives is an object with two numbers.
        }
        let Some(view) = self.view(v) else { return false };
        self.t.raw.share_buffer(&view);
        if !self.changes_bytes(&view, v, name, given, new.map(|id| (id, out))) {
            return false;
        }
        let at: Vec<Option<Of>> = places_in(name, given);
        if target.facts.has(Facts::VIEW) || places(name).is_some() {
            let end = self.from_end(v, &at);
            let keys: Vec<_> = at.into_iter().chain([end]).collect();
            self.chose(v, &keys);
        }
        if name == "slice" {
            let end = self.from_end(v, &[first]);
            self.chose(out, &[first, view.by, end]);
        }
        true
    }
    fn write_text(&mut self, view: &View, text: Of, units: &[u16]) -> bool {
        let super::at::Taint { raw, store, .. } = &mut *self.t;
        let texts = &mut self.s.texts;
        raw.write_text(view, units, |at, letter| {
            let v = Val::Text(texts.add(letter.to_vec()));
            (store.add(What::Part(at), vec![text], v), v)
        })
    }
    fn place(&self, length: Option<u64>, of: Option<Of>, or: Option<u64>) -> Option<u64> {
        match self.v_of(of) {
            Val::Number(n) => place_in(length, n),
            Val::Undefined | Val::Null => or,
            _ => None,
        }
    }
    fn changes_bytes(&mut self, view: &View, v: Val, name: &str, given: &[Of], out: Option<(Holder, Val)>) -> bool {
        let View { length, size, kind, .. } = *view;
        let Some(id) = self.id(v) else { return false };
        let at = |n: usize| given.get(n).copied();
        let (first, second, third) = (at(0), at(1), at(2));
        // Behind the end is where the length is not known.
        let start = self.place(length, first, length.map(|_| 0)).or_else(|| match self.v_of(first) {
            Val::Undefined | Val::Null => Some(0),
            Val::Number(n) if cut_place(n) >= 0.0 => whole(cut_place(n)),
            _ => None,
        });
        let end = self.place(length, second, length);
        if let (Some((_, out)), "slice" | "subarray") = (out, name) {
            self.counted(out, &[v], second);
        }
        if Facts::of(name).has(Facts::VIEW) {
            let Some(place) = self.integer(first, 0).filter(|_| name.starts_with("set")) else { return false };
            let Some(kind) = Kind::of_method(name) else { return self.lose_bytes(id) };
            let is_little = self.is_true(third);
            self.write_bytes(view, place, second.unwrap_or(self.t.constant), Some(kind), is_little);
            return true;
        }
        match name {
            "subarray" => {
                let (Some((out, _)), Some(start)) = (out, start) else { return false };
                if second.is_some() && end.is_none() {
                    return false;
                }
                let from_end = self.from_end(v, &[first]);
                let by = self.choice(&[first, view.by, from_end]);
                self.t.raw.share(out, view, kind, start * size, end.map(|end| end.saturating_sub(start)), by);
                self.t.born.insert(out);
                true
            }
            "slice" => {
                let (Some((out, _)), Some(start), Some(end)) = (out, start, end) else { return false };
                let count = end.saturating_sub(start);
                let copy = self.t.raw.add(out, kind, Some(count), None);
                if let Some(touched) = self.t.touched.get(&Thing::Bytes(view.buffer)).copied() {
                    self.t.touched.insert(Thing::Bytes(copy.buffer), touched);
                }
                self.t.born.insert(out);
                let bytes = ((start * size) as i64, ((start + count) * size) as i64);
                self.t.raw.copy(view, bytes, &copy, 0, &mut self.t.store) || self.lose_bytes(out)
            }
            "set" => {
                let list = self.v_of(first);
                let Some(at) = self.integer(second, 0).filter(|_| self.is_list(list)) else { return false };
                self.length_of(list).is_some() && self.rest(list, false).is_none() && self.put_list(view, at, list)
            }
            "fill" => {
                let (from, to) = (self.place(length, second, length.map(|_| 0)), self.place(length, third, length));
                let (Some(kind), Some(from), Some(to)) = (kind, from, to) else { return false };
                if to.saturating_sub(from) > MOST_FILLED {
                    return false;
                }
                for n in from..to {
                    self.write_bytes(view, (n * size) as i64, first.unwrap_or(self.t.constant), Some(kind), true);
                }
                true
            }
            "copyWithin" => {
                let none = length.map(|_| 0);
                let into = self.place(length, first, none);
                let (from, to) = (self.place(length, second, none), self.place(length, third, length));
                let (Some(into), Some(from), Some(to), Some(length)) = (into, from, to, length) else { return false };
                let end = to.min(from + length - into);
                let bytes = ((from * size) as i64, (end * size) as i64);
                self.t.raw.copy(view, bytes, view, (into * size) as i64, &mut self.t.store)
            }
            _ => false,
        }
    }
    /// Constants of a list have no node, and what a built-in put there has none either: that is `rest`. Where they are
    /// written, what stood there before is gone.
    fn overwrite(&mut self, view: &View, at: i64, count: Option<u64>, rest: Option<Of>) -> bool {
        let count = count.unwrap_or(0);
        if count > MOST_FILLED {
            return false;
        }
        let node = rest.unwrap_or(self.t.constant);
        let entry = Entry { node, v: self.v(node), kind: None, is_little: true };
        for n in 0..count as i64 {
            self.t.raw.write(view, (at + n) * view.size as i64, entry, view.size);
        }
        true
    }
    /// Something happens to these bytes that is not followed: from now on they are only known all together. Gives
    /// false, as whoever does not follow something.
    pub fn lose_bytes(&mut self, id: Holder) -> bool {
        let Some(view) = self.t.raw.view_of(id) else { return false };
        let touched = self.t.touched.get(&Thing::Bytes(view.buffer)).copied();
        let (objects, nodes) = self.t.raw.forget(&view);
        let mut from = Set::EMPTY;
        for of in nodes {
            let own = self.sources(of);
            from = self.union(from, own);
        }
        let node = Some(self.fixed(from));
        self.t.together.push(Together { node, sure: Some(Set::EMPTY), entry: None });
        let all = self.t.together.len() - 1;
        for id in objects {
            self.t.in_together.insert(id, all);
            if let Some(touched) = touched {
                self.t.touched.insert(Thing::Object(id), touched);
            }
        }
        false
    }
    /// The bytes of a typed array or buffer as a text, UTF-8 if they are that, otherwise a letter for each byte.
    /// Nothing when not all of them are known
    pub fn text_of(&mut self, v: Val) -> Option<Told> {
        let view = self.view(v)?;
        let content = self.t.raw.content_of(&view, &mut self.t.store)?;
        if content.nodes.contains(&None) && self.rest(v, true).is_some() {
            return None;
        }
        let bytes = &content.bytes;
        let text: String = std::str::from_utf8(bytes).map_or_else(|_| latin(bytes), str::to_string);
        let count = text.encode_utf16().count();
        let is_bytes = count == bytes.len() && bytes.iter().any(|byte| *byte > 127);
        let mut letters = Vec::with_capacity(count);
        let mut kids: Vec<Kid> = Vec::new();
        let mut at = 0;
        for char in text.chars() {
            let size = if is_bytes { 1 } else { char.len_utf8() };
            let mut from = Set::EMPTY;
            for of in content.nodes[at..at + size].iter().flatten() {
                let own = self.sources(*of);
                from = self.union(from, own);
            }
            if self.t.wanted.keeps() {
                self.add_kid(&mut kids, content.nodes[at], letters.len(), char.len_utf16());
            }
            at += size;
            letters.extend(std::iter::repeat_n(from, char.len_utf16()));
        }
        let v = self.text(text.encode_utf16().collect());
        let args = content.nodes.iter().flatten().copied().collect();
        let of = self.t.store.add(What::Made(Label::Bytes), args, v);
        self.t.notes.letters.insert(of, Rc::from(letters));
        if self.t.wanted.keeps() {
            self.t.notes.kids.insert(of, kids.into());
        }
        Some(Told { of, is_bytes })
    }
    /// Adds one letter to a list of pieces. Letters that follow each other are one piece.
    fn add_kid(&self, kids: &mut Vec<Kid>, of: Option<Of>, start: usize, size: usize) {
        let Some(of) = of else { return };
        let (node, way) = match self.own(of) {
            Some(What::Part(at)) => (self.args(of)[0], Way::By(at as usize)),
            _ => (of, Way::By(0)),
        };
        let end = start + size;
        if let Some(last) = kids.last_mut().filter(|last| last.node == Some(node) && last.end == start) {
            // Letters of one value that is no part of a text all stand for that value.
            let goes_on = match (&last.way, &way) {
                (Way::By(from), Way::By(at)) if matches!(self.own(of), Some(What::Part(_))) => {
                    from + (start - last.start) == *at
                }
                _ => true,
            };
            if goes_on {
                last.end = end;
                return;
            }
        }
        kids.push(Kid { node: Some(node), start, end, way, put: None });
    }
    /// Something went into bytes that several objects share. No source is in every one of them any more.
    pub fn mark(&mut self, id: Holder, node: Of, is_new: bool) {
        let Some(all) = self.t.in_together.get(&id).copied() else { return };
        self.add_together(all, node);
        if !is_new {
            self.t.together[all].sure = Some(Set::EMPTY);
        }
    }
    /// `whole` is what all of the object is made of from now on, `entry` what one entry can be made of.
    pub fn touch(&mut self, v: Val, whole: Of, entry: Of, given: &[Of], is_new: bool) {
        let Some(id) = self.id(v) else { return };
        let thing = self.thing(id);
        let before = self.t.touched.get(&thing).copied().filter(|_| !is_new);
        let all = match before {
            Some(before) => Touched { whole: self.later(before.whole, whole), entry: self.later(before.entry, entry) },
            None => Touched { whole, entry },
        };
        self.t.touched.insert(thing, all);
        self.mark(id, whole, is_new);
        self.sources(whole); // Now, as with a call
        self.sources(entry);
        for of in given {
            let one = self.v(*of);
            if let Some(other) = self.id(one).filter(|other| *other != id && !self.s.is_code(one)) {
                self.t.holds.entry(id).or_default().set(other, *of);
            }
        }
    }
    /// The later of two reasons, if it says all that the earlier one does
    fn later(&mut self, before: Of, node: Of) -> Of {
        let (old, now) = (self.sources(before), self.sources(node));
        if self.is_covered(old, now) {
            return node;
        }
        if self.is_covered(now, old) {
            return before;
        }
        self.together(vec![before, node])
    }
}
/// The arguments that say where something is written
pub(super) fn places_in(name: &str, given: &[Of]) -> Vec<Option<Of>> {
    places(name).unwrap_or(&[0]).iter().map(|n| given.get(*n).copied()).collect()
}
fn latin(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| char::from(*byte)).collect()
}
