//! What objects hold: reads and writes, lists that are copied, names that a reading chose. The part of `Taint` in
//! src/taint.js between the events and the bytes.

use super::at::{interface, owner, units, At, Got, Over, Pattern, Touched, DEEPEST, MOST_PARTS, SEEN, UNDER_OTHER};
use super::lists::{MapKey, Part, Where};
use super::names::Facts;
use super::sets::Set;
use super::store::{Label, Of, What};
use crate::value::Val;
use crate::walk::node::{Op, N, NONE};
use crate::walk::place::{Holder, Key, Set as Those, GLOBAL, LENGTH};
use crate::walk::words::What as Class;

impl At<'_, '_, '_> {
    pub fn map_key(&mut self, v: Val) -> MapKey {
        let id = self.id(v);
        MapKey::of(v, id, &mut self.s.keys, &mut self.s.texts)
    }
    pub fn field_at(&mut self, id: Holder, key: Key) -> Option<Of> {
        let (lists, mut known) = self.known();
        lists.at(id, key, &mut known)
    }
    pub fn field(&self, id: Holder, key: Key) -> Option<Of> {
        self.t.lists.fields.get(&id)?.get(key).copied()
    }
    pub fn put_field(&mut self, id: Holder, key: Key, of: Of) {
        self.t.lists.fields.entry(id).or_default().set(key, of);
    }

    // ---- Single entries
    /// `node` is what the list or text `of` holds at `at`. `is`: its value. Gives what the node is made of then.
    pub fn entry(&mut self, node: Option<Of>, is: Val, of: Of, at: u64) -> Option<Of> {
        if !matches!(self.v(of), Val::Text(_)) {
            let from = self.took(node, is, self.v(of), at);
            let from = self.picked_in(from, of);
            if let Some(node) = node {
                self.set_by(node, from);
            }
            return Some(from);
        }
        if matches!(is, Val::Text(_)) {
            let part = self.part_of(of, at as usize, is);
            if let Some(node) = node {
                self.set_by(node, part);
            }
            return Some(part);
        }
        node.and_then(|node| self.by(node))
    }
    /// The same from an object that was chosen itself
    pub fn took_from(&mut self, node: Of, of: Of, at: u64) -> Of {
        let from = self.took(Some(node), self.v(node), self.v(of), at);
        let from = self.picked_in(from, of);
        self.set_by(node, from);
        from
    }
    pub fn took(&mut self, node: Option<Of>, is: Val, v: Val, at: u64) -> Of {
        let from = self.held_there(node, is, v, Val::Number(at as f64), None).unwrap_or(self.t.constant);
        if let Some(node) = node {
            self.set_by(node, from);
        }
        self.adopt(is, Some(from));
        from
    }

    // ---- Lists that are copied
    pub fn copy_parts(&mut self, into: Holder, parts: &[Part]) -> bool {
        let (lists, mut known) = self.known();
        lists.copy(into, parts, &mut known)
    }
    /// A new list with the entries of another one, or with the characters of a text
    pub fn copy_list(&mut self, v: Val, node: Option<Of>, given: &[Of]) -> bool {
        let (Some(id), Some(node)) = (self.id(v), node) else { return false };
        if self.chosen_by(Some(node)) != Set::EMPTY {
            return false;
        }
        let list = self.v(node);
        if let Val::Text(_) = list {
            let parts = self.letters_of(node);
            return parts.len() <= MOST_PARTS && {
                let parts: Vec<Part> = parts.into_iter().map(Part::One).collect();
                let is_exact = self.copy_parts(id, &parts);
                self.copied(v, &[], is_exact)
            };
        }
        if self.view(list).is_some() {
            for (key, field) in self.fields_of(list) {
                self.put_field(id, key, field);
            }
            return self.copied(v, &[list], true);
        }
        let Some(of) = self.list_of(list).filter(|of| of.is_list) else { return false };
        let (lists, mut known) = self.known();
        let is_exact = lists.slice(id, of, given, &mut known);
        self.copied(v, &[list], is_exact)
    }
    /// The letters of a text, each a node of its own
    pub fn letters_of(&mut self, of: Of) -> Vec<Of> {
        let text = self.units_of(self.v(of));
        let mut at = 0;
        let mut all = Vec::new();
        for letter in char::decode_utf16(text.iter().copied()) {
            let end = at + letter.map_or(1, char::len_utf16);
            let v = self.text(text[at..end].to_vec());
            all.push(self.part_of(of, at, v));
            at = end;
        }
        all
    }
    /// What else was in the ones it was copied from can be in the new one too.
    pub fn copied(&mut self, v: Val, from: &[Val], is_exact: bool) -> bool {
        let Some(id) = self.id(v).filter(|_| is_exact) else { return false };
        self.t.born.insert(id);
        self.counted(v, from, None);
        let whole: Vec<Of> = from.iter().filter_map(|one| self.rest(*one, false)).collect();
        if !whole.is_empty() {
            let entries: Vec<Of> = from.iter().filter_map(|one| self.rest(*one, true)).collect();
            let is_several = whole.len() > 1;
            let (whole, entry) = (self.together(whole), self.together(entries));
            let whole = self.maybe(whole);
            let entry = if is_several { self.maybe(entry) } else { entry };
            self.t.touched.insert(super::at::Thing::Object(id), Touched { whole, entry });
        }
        let mut names = super::ordered::Ordered::default();
        let mut has_names = false;
        for one in from.iter().filter_map(|one| self.id(*one)) {
            if let Some(own) = self.t.names.get(&one) {
                has_names = true;
                own.iter().for_each(|(key, of)| names.set(key, *of));
            }
        }
        if has_names {
            self.t.names.insert(id, names);
        }
        true
    }
    /// Object.assign() and `{ ...object }`, as long as all that is in the objects was seen being written
    pub fn copy_fields(&mut self, v: Val, from: &[Of]) -> bool {
        let Some(id) = self.id(v) else { return false };
        for of in from {
            let one = self.v(*of);
            if matches!(one, Val::Text(_)) || !self.is_clear(one) || self.chosen_by(Some(*of)) != Set::EMPTY {
                return false;
            }
        }
        let from: Vec<Holder> = from.iter().filter_map(|of| self.id(self.v(*of))).collect();
        for one in &from {
            let fields: Vec<(Key, Of)> =
                self.t.lists.fields.get(one).map_or(Vec::new(), |own| own.iter().map(|(key, of)| (key, *of)).collect());
            for (key, of) in fields {
                self.put_field(id, key, of);
                let step = self.t.written.get(&(*one, Some(key))).or_else(|| self.t.written.get(&(*one, None)));
                if let Some(step) = step.copied() {
                    self.t.written.insert((id, Some(key)), step);
                }
            }
        }
        for one in from {
            self.copy_names(id, one);
        }
        true
    }
    fn is_clear(&mut self, v: Val) -> bool {
        let Some(id) = self.id(v) else { return true };
        self.is_plain(v) && !self.is_list(v) && self.rest(v, false).is_none() && !self.t.symbols.contains_key(&id)
    }
    /// A field takes along what its name is made of.
    pub fn copy_names(&mut self, id: Holder, one: Holder) {
        let over: Vec<Over> = self.t.over.get(&one).map_or(Vec::new(), |all| {
            all.iter().map(|one| Over { name: one.name.clone(), by: one.by, since: one.since.clone() }).collect()
        });
        if !over.is_empty() {
            self.t.over.insert(id, over);
        }
        let Some(names) = self.t.names.get(&one).cloned() else { return };
        let mut all = self.t.names.get(&id).cloned().unwrap_or_default();
        for (name, of) in names.iter() {
            let of = self.more(all.get(name).copied(), *of);
            all.set(name, of);
        }
        self.t.names.insert(id, all);
    }
    /// The sources that every entry of a list, or every character of a text, has
    pub fn in_each(&mut self, of: Option<Of>) -> Set {
        let Some(of) = of else { return Set::EMPTY };
        let v = self.v(of);
        let mut sure = None;
        if let Val::Text(_) = v {
            for from in self.letters(of).iter() {
                let certain = self.certain(*from);
                sure = Some(self.both(sure, certain));
            }
            return sure.unwrap_or(Set::EMPTY);
        }
        if !self.is_list(v) {
            return Set::EMPTY;
        }
        let fields = self.fields_of(v);
        let fields: Vec<Of> =
            fields.into_iter().filter(|(key, _)| self.s.keys.entry_of(*key).is_some()).map(|(_, of)| of).collect();
        let rest = self.rest(v, true);
        if rest.is_none() && Some(fields.len() as u64) != self.length_of(v) {
            return Set::EMPTY; // The others are constants
        }
        for of in rest.into_iter().chain(fields) {
            let from = self.sources(of);
            let certain = self.certain(from);
            sure = Some(self.both(sure, certain));
        }
        sure.unwrap_or(Set::EMPTY)
    }
    /// `arguments` and `...rest` hold what the function was given.
    pub fn arguments(&mut self, v: Val, is_rest: bool) {
        let (Some(id), Some(frame)) = (self.id(v), self.s.frames.last()) else { return };
        let (passed, code) = (frame.passed.clone(), &self.s.code.functions[frame.code as usize]);
        let at = frame.spread.map_or(passed.len(), |(_, at)| at);
        let named = (code.parameters as usize).saturating_sub(1); // Without `this`
        let from = if is_rest { named } else { 0 };
        let spread = self.running().spread;
        let entries = spread.filter(|_| !passed.is_empty()).and_then(|of| self.spread_of(of));
        let length = entries.as_ref().map(|(length, _)| *length as usize);
        let by_spread = if spread.is_some() { (at + length.unwrap_or(0)).saturating_sub(1) } else { 0 };
        let count = by_spread.max(passed.len().saturating_sub(1));
        let own = |n: usize| passed.get(n + 1).copied().and_then(Self::some);
        for n in from..count.max(named) {
            let register = if n < named { self.held(code.argument(n)) } else { None };
            let node = register.or_else(|| match &entries {
                Some((_, entries)) if n + 1 >= at => entries.get(&((n + 1 - at) as u64)).copied(),
                _ => own(n),
            });
            if let Some(node) = node.filter(|_| n < count || passed.is_empty()) {
                let key = self.s.keys.of_entry((n - from) as u64);
                self.put_field(id, key, node);
            }
        }
        if length.is_some() {
            let list: Vec<Val> = spread.map(|of| self.v(of)).filter(|v| v.is_ref()).into_iter().collect();
            self.copied(v, &list, true);
            return;
        }
        if let Some(spread) = spread.filter(|_| !passed.is_empty()) {
            // The entries of a Set, of an iterator and the like: which one is where is not followed.
            let whole = self.made(vec![spread]);
            let entry = self.maybe(whole);
            self.touch(v, whole, entry, &[], false);
            self.t.born.insert(id);
            return;
        }
        // When nobody saw the call, there can be more of them.
        if !passed.is_empty() && (0..count).all(|n| n < named || own(n).is_some()) {
            self.t.born.insert(id);
        }
    }
    /// What `...value` gives one by one, or nothing when that is not known
    fn spread_of(&mut self, of: Of) -> Option<(u64, std::collections::HashMap<u64, Of>)> {
        let v = self.v(of);
        if let Val::Text(_) = v {
            let letters = self.letters_of(of);
            return Some((letters.len() as u64, (0..).zip(letters).collect()));
        }
        let length = self.length_of(v)?;
        let fields = self.fields_of(v);
        let entries = fields.into_iter().filter_map(|(key, of)| Some((self.s.keys.entry_of(key)?, of)));
        Some((length, entries.collect()))
    }

    // ---- Reads
    pub fn load(&mut self, n: N, object: N, key: N) {
        // Reading a variable that a reading was kept in gives the same node, long after the browser was asked.
        if self.t.notes.when.get(n).is_none() {
            self.t.notes.when.set(n, self.s.steps);
        }
        let about = *self.s.nodes.get(n);
        self.took_by(about.v, self.s.v(object), Of::walk(key));
        if about.op != Op::Cell || about.from != NONE || self.flags(n) & SEEN != 0 {
            return;
        }
        self.flag(n, SEEN);
        let (node, v, is, name) = (Of::walk(n), self.s.v(object), about.v, self.s.v(key));
        // A function that nobody watched is told when it is called, and nothing holds nothing, unless a reading chose
        // what was written there or how many there are.
        let can_be_over = self.id(v).is_some_and(|id| self.t.counts.contains_key(&id) || self.t.is_open(id));
        if (matches!(is, Val::Undefined) && !can_be_over) || self.s.is_code(is) || matches!(v, Val::Text(_)) {
            return;
        }
        let Some(id) = self.id(v) else {
            let by = self.unknown("a property");
            return self.set_by(node, by);
        };
        if let Val::Cut(_) = v {
            return self.set_by(node, Of::walk(object));
        }
        if self.is_scope(v) && !self.s.about(v).is_empty() && self.t.page.is_none() && self.is_page(name, is) {
            self.t.page = self.id(is);
        }
        if let Some(twin) = self.under_other_name(is, v, name) {
            self.flag(n, UNDER_OTHER);
            return self.set_by(node, twin);
        }
        if let Some(outside) = owner(self.s, v).map(str::to_string) {
            if let Some(touched) = self.t.touched.get(&super::at::Thing::Object(id)).copied() {
                self.set_by(node, touched.entry);
            }
            let is_space = match self.as_text(name) {
                Some(name) => String::from_utf16(&name).is_ok_and(|name| Facts::of(&name).has(Facts::SPACES)),
                None => false,
            };
            if let (true, Some(id)) = (is_space, self.id(is)) {
                self.t.born.insert(id);
                self.t.language.insert(id);
            }
            if self.is_plain(is) && !self.is_known(is) {
                let name = self.place_named(&outside, name);
                let from = self.source(&name);
                self.adopt(is, Some(from));
            }
            return;
        }
        let place = self.s.key(name);
        if place == Some(LENGTH) {
            if let Some(list) = self.list_of(v) {
                let length = as_length(is);
                self.t.lists.set_length(list, length);
            }
        }
        let from = self.held_there(Some(node), is, v, name, Some(key));
        if let Some(from) = from {
            self.set_by(node, from);
        }
        self.adopt(is, from);
        let Some(inner) = self.id(is) else { return };
        // What was read there was there, though nobody saw it being put there: an object inside a literal.
        if let Some(place) = place.filter(|place| self.field(id, *place).is_none()) {
            let is_plain_read = self.s.nodes.get(key).op == Op::Const && self.s.nodes.get(object).op == Op::Const;
            let kept = if is_plain_read { n } else { self.without_way(n) };
            self.put_field(id, place, Of::walk(kept));
            if let Some((by, name)) = self.t.around.get(&id).copied().filter(|_| self.s.object(is).is_some()) {
                self.may_have_written(is, by, name);
                self.t.around.insert(inner, (by, name));
            }
        }
        if place == Some(self.s.keys.named("buffer")) {
            self.buffer_of(v, is);
        }
        if place == Some(self.s.keys.named("prototype")) {
            self.t.parents.set(inner, ());
        }
    }
    /// Whether a variable of this name holds the object whose properties the variables are. No page can put something
    /// else into window. The hook does not always know the interface of that object, so none is asked for. The name
    /// self is free.
    fn is_page(&mut self, name: Val, v: Val) -> bool {
        if self.what(v) != Some(Class::Object) {
            return false;
        }
        let name = self.as_text(name).and_then(|name| String::from_utf16(&name).ok()).unwrap_or_default();
        let about = self.s.about(v);
        let is_scope = |about: &str| {
            let word = about.strip_suffix("GlobalScope");
            word.is_some_and(|word| word.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_'))
        };
        match name.as_str() {
            "globalThis" | "this" | "window" => true,
            "self" => matches!(about, "" | "Window") || is_scope(about),
            _ => false,
        }
    }
    /// `T` and `window.T` are one variable, unless T was declared with let. So only the same value counts.
    fn under_other_name(&mut self, is: Val, v: Val, key: Val) -> Option<Of> {
        let other = if self.is_scope(v) && !self.s.about(v).is_empty() {
            self.t.page?
        } else if self.id(v) == self.t.page {
            GLOBAL
        } else {
            return None;
        };
        let key = self.s.key(key)?;
        let written = self.field(other, key)?;
        self.is_same(self.v(written), is).then_some(written)
    }
    /// What a read is made of that the walk did not see being written. Nothing means that it is a constant. `node`: the
    /// read, with the value `is`. `key_node`: a symbol has no name but the place that it was read from.
    pub fn held_there(&mut self, node: Option<Of>, is: Val, v: Val, key: Val, key_node: Option<N>) -> Option<Of> {
        let from = self.held_in(node, is, v, key, key_node);
        let id = self.id(v)?;
        match self.s.key(key) {
            Some(key) => self.or_written(id, key, from, is),
            None => from,
        }
    }
    /// The name under which something is kept that was written under a symbol
    fn symbol_place(&mut self, key: Option<N>) -> Option<Key> {
        let cell = self.s.nodes.get(key?).cell;
        if !cell.is_some() {
            return None;
        }
        let mut name = units(&self.s.id_text(cell.holder()).map_or_else(|text| text, |id| id.to_string()));
        name.push(u16::from(b'.'));
        name.extend(self.s.keys.text_of(cell.key()));
        Some(self.s.keys.of_units(&name))
    }
    fn held_in(&mut self, node: Option<Of>, is: Val, v: Val, key: Val, key_node: Option<N>) -> Option<Of> {
        let id = self.id(v)?;
        if self.is_scope(v) {
            return Some(self.variable(is, id, key));
        }
        let is_nothing = matches!(is, Val::Undefined);
        let Some(place) = self.s.key(key) else {
            let one = self.symbol_place(key_node).and_then(|place| self.field(id, place));
            if let Some(one) = one.filter(|one| self.is_same(self.v(*one), is)) {
                return Some(one);
            }
            let rest = self.rest(v, true);
            let more: Vec<Of> = self.t.symbols.get(&id).copied().into_iter().chain(rest).collect();
            return if is_nothing || more.is_empty() { None } else { Some(self.made(more)) };
        };
        let entry = self.s.keys.entry_of(place);
        let is_number = matches!(key, Val::Number(_)) || entry.is_some();
        let count = self.t.counts.get(&id).copied();
        if is_nothing && is_number && count.is_some() {
            let is_text = matches!(self.v_of(count), Val::Text(_));
            return if is_text { self.choice(&[count]) } else { count };
        }
        let view = self.view(v);
        if let Some(view) = view.filter(|_| is_number) {
            let at = entry.map(|n| n.saturating_mul(view.size).min(i64::MAX as u64) as i64);
            return self.byte_at(v, at.unwrap_or(-1), view.kind, true, is);
        }
        if place == LENGTH || place == self.s.keys.named("byteLength") {
            let count = view.and_then(|view| self.t.raw.length_from(&view)).or(count);
            if count.is_some() {
                return count;
            }
        }
        let field = self.field_at(id, place);
        if let Some(field) = field {
            if let (Some(What::Next(at)), Some(of)) = (self.own(field), self.args(field).get(1).copied()) {
                return self.entry(node, is, of, at);
            }
            if self.is_same(self.v(field), is) || self.is_unseen(field) {
                return Some(field);
            }
        }
        if place == self.s.keys.named("stack") {
            return Some(self.told_now(&units("Error.stack")));
        }
        if self.s.is_code(v) {
            return self.of_function(v, key, place, field.is_some());
        }
        if let Some(rest) = self.rest(v, true) {
            return Some(if place == LENGTH && self.is_list(v) { self.maybe(rest) } else { rest });
        }
        if field.is_some() && place != LENGTH {
            return Some(self.unknown("a field that changed"));
        }
        self.inherited(is, place)
    }
    fn variable(&mut self, is: Val, id: Holder, key: Val) -> Of {
        let field = self.s.key(key).and_then(|key| self.field(id, key));
        if let Some(field) = field.filter(|field| self.is_same(self.v(*field), is)) {
            return field;
        }
        // V8 puts the value of a `catch` there itself.
        let error = self.map_key(is);
        let error = self.t.caught.get(&error).copied();
        error.unwrap_or_else(|| self.unknown("a variable"))
    }
    fn of_function(&mut self, v: Val, key: Val, place: Key, has_field: bool) -> Option<Of> {
        if place == LENGTH || place == self.s.keys.named("name") {
            return None;
        }
        let id = self.id(v)?;
        if let Some(touched) = self.t.touched.get(&super::at::Thing::Object(id)) {
            return Some(touched.entry);
        }
        if !self.is_native(v) {
            return Some(self.unknown(if has_field { "a field that changed" } else { "a field of a function" }));
        }
        // RegExp.$1 and the like tell of the last search.
        let about = self.s.about(v).to_string();
        if self.facts(v).has(Facts::PLAIN) && about != "RegExp" {
            return None;
        }
        let name = self.place_named(if about.is_empty() { "a built-in function" } else { &about }, key);
        Some(self.told_now(&name))
    }
    fn inherited(&mut self, is: Val, key: Key) -> Option<Of> {
        let found: Vec<Of> = self.t.parents.iter().filter_map(|(id, ())| self.field(id, key)).collect();
        if let Some(same) = found.iter().copied().find(|field| self.is_same(self.v(*field), is)) {
            return Some(same);
        }
        if found.is_empty() {
            return None;
        }
        let all = self.made(found);
        Some(self.maybe(all))
    }
    /// An object that was met for the first time where it was read: what it holds came the same way.
    pub fn adopt(&mut self, v: Val, from: Option<Of>) {
        if !self.is_plain(v) || self.is_known(v) {
            return;
        }
        let Some(id) = self.id(v) else { return };
        if let Some(from) = from.filter(|from| *from != self.t.constant) {
            self.t.touched.insert(super::at::Thing::Object(id), Touched { whole: from, entry: from });
        }
        self.t.born.insert(id);
    }
    /// Values that the trace does not tell where they were made, such as the bytes of getRandomValues()
    pub fn is_unseen(&self, of: Of) -> bool {
        let mut of = of;
        while self.own(of) == Some(What::Picked) {
            let Some(inner) = self.args(of).first().copied() else { return false };
            of = inner;
        }
        matches!(self.own(of), Some(What::Made(Label::Bytes | Label::Settled))) && self.v(of).is_other()
    }

    // ---- Writes
    pub fn write(&mut self, node: Of, object: Of, key: Of) {
        let v = self.v(object);
        let Some(id) = self.id(v) else { return };
        let (name, is) = (self.v(key), self.v(node));
        let place = self.s.key(name);
        let view = self.view(v);
        let entry = place.and_then(|place| self.s.keys.entry_of(place));
        match (place, view) {
            (None, _) => {
                if let Some(place) = self.symbol_place(key.in_walk()) {
                    self.put_field(id, place, node);
                }
                let all = self.more(self.t.symbols.get(&id).copied(), node);
                self.t.symbols.insert(id, all);
            }
            (Some(_), Some(view)) if entry.is_some() || matches!(name, Val::Number(_)) => {
                if let Some(entry) = entry {
                    self.write_bytes(&view, entry.saturating_mul(view.size) as i64, node, view.kind, true);
                }
            }
            (Some(place), _) => {
                self.put_field(id, place, node);
                if let Some(list) = self.list_of(v) {
                    let length = as_length(is);
                    self.t.lists.wrote(list, place, length, &self.s.keys);
                }
                let is_bytes = self.what(v) == Some(crate::walk::words::What::Typed);
                if self.t.wanted.keeps() && !self.is_scope(v) && !is_bytes {
                    self.t.written.insert((id, Some(place)), self.s.steps);
                }
            }
        }
        if let Some(parent) = self.id(is).filter(|_| place == Some(self.s.keys.named("__proto__"))) {
            self.t.parents.set(parent, ());
        }
        self.mark(id, node, false);
        if self.is_scope(v) {
            return;
        }
        self.name(v, Some(key));
        let (is_list, is_plain) = (self.is_list(v), self.is_plain(v));
        if is_list || (is_plain && matches!(name, Val::Number(_))) {
            self.chose(v, &[Some(key)]);
        }
        if is_plain && !is_list {
            self.wrote_under(id, key);
        }
        let place = place.filter(|_| self.is_const(key));
        self.wrote_in_one_of(object, place);
        // Setting a property of a browser object, such as document.cookie, hands the value out.
        if let Some(about) = interface(self.s, v).map(str::to_string) {
            let mut to = self.place_named(&about, name);
            to.extend(units(" ="));
            self.hand(&to, node, 0);
        }
    }
    /// What the name of a field or the key of a Map is made of
    pub fn name(&mut self, v: Val, key: Option<Of>) {
        let (Some(id), Some(key)) = (self.id(v), key.filter(|key| !self.is_const(*key))) else { return };
        let from = self.sources(key);
        if from == Set::EMPTY {
            return;
        }
        let name = self.name_of_key(self.v(key));
        let from = if self.is_list(v) { self.as_choice(from) } else { from };
        let from = self.fixed(from);
        let before = self.t.names.get(&id).and_then(|names| names.get(name)).copied();
        let all = self.more(before, from);
        self.t.names.entry(id).or_default().set(name, all);
    }
    /// What chose a place, or nothing when no reading did
    pub fn choice(&mut self, keys: &[Option<Of>]) -> Option<Of> {
        let mut all = Set::EMPTY;
        for key in keys.iter().flatten() {
            let from = self.sources(*key);
            let from = self.as_choice(from);
            all = self.union(all, from);
        }
        (all != Set::EMPTY).then(|| self.fixed(all))
    }
    /// Something was written to a list, or to an object that is used as one, at a place that is made of readings. With
    /// other ones it would stand in another place, so what is in every place tells of them, also where nobody wrote.
    pub fn chose(&mut self, v: Val, keys: &[Option<Of>]) {
        let Some(id) = self.id(v) else { return };
        let view = self.view(v);
        let keys: Vec<_> = keys.iter().copied().chain([view.and_then(|view| view.by)]).collect();
        let Some(by) = self.choice(&keys) else { return };
        self.touch(v, by, by, &[], false);
        let Some(Touched { entry, .. }) = self.touched(id) else { return };
        match view {
            Some(view) => self.t.raw.choose(&view, entry),
            None => self.t.lists.choose(id, entry, Where::Entries),
        }
    }
    /// How many entries a list has can hang on a reading that chose none of them: where slice() ends, or how many there
    /// were in the lists that this one was copied from. With another one there are more or less of the same entries.
    /// What moves by it, is counted from the end or is not there at all does have it, see from_end().
    pub fn counted(&mut self, v: Val, from: &[Val], end: Option<Of>) {
        let keys: Vec<_> = [end].into_iter().chain(from.iter().map(|one| self.count_of(*one))).collect();
        let by = self.choice(&keys);
        // A copy of the bytes of a text is as long as the text lets it, too, see chosen_count().
        let by = match keys.iter().flatten().collect::<Vec<_>>()[..] {
            [text] if matches!(self.v(*text), Val::Text(_)) => by.and(Some(*text)),
            _ => by,
        };
        if let (Some(by), Some(id)) = (by, self.id(v)) {
            self.t.counts.insert(id, by);
        }
    }
    /// What chose how long a list is, if one of these places in it is counted from its end
    pub fn from_end(&self, v: Val, places: &[Option<Of>]) -> Option<Of> {
        let is_from_end = |of: &Option<Of>| matches!(self.v_of(*of), Val::Number(n) if n < 0.0);
        self.count_of(v).filter(|_| places.iter().any(is_from_end))
    }
    /// Something was written under a name that is made of a reading. With another one it would stand in another field:
    /// in each whose name has the letters that do not come from it.
    fn wrote_under(&mut self, id: Holder, key: Of) {
        let v = self.v(key);
        // `String(key)` of a symbol is a text that no field has as its name.
        if let Some(name) = self.s.key(v) {
            for over in self.t.over.get_mut(&id).into_iter().flatten() {
                over.since.insert(name);
            }
        }
        let (Val::Text(_), Some(name)) = (v, self.s.key(v)) else { return };
        let Some(by) = self.choice(&[Some(key)]) else { return };
        let pieces = self.pieces(key);
        let like: Pattern = pieces.into_iter().map(|piece| (piece.from == Set::EMPTY).then_some(piece.text)).collect();
        // A literal defines a field that is not there yet: with another name its value would be the same.
        let last = self.s.frames.last().and_then(|frame| frame.last);
        let is_new = last.is_some_and(|i| self.t.bytecodes[i.name as usize].defines);
        let before = self.t.over.get(&id).and_then(|all| all.iter().find(|over| over.name == like)).map(|over| over.by);
        let may = self.maybe(by);
        let by = match before {
            Some(before) => self.more(Some(before), may),
            None => {
                let from = self.sources(may);
                self.fixed(from)
            }
        };
        let since: Those<Key> = is_new.then_some(name).into_iter().collect();
        let all = self.t.over.entry(id).or_default();
        match all.iter_mut().find(|over| over.name == like) {
            Some(over) => (over.by, over.since) = (by, since),
            None => all.push(Over { name: like, by, since }),
        }
        self.t.shared.insert(id);
    }
    /// The same value, with what may have written another one under this name
    pub fn or_written(&mut self, id: Holder, key: Key, of: Option<Of>, is: Val) -> Option<Of> {
        let Some(all) = self.t.over.get(&id) else { return of };
        let name = self.s.keys.text_of(key);
        let by: Vec<Of> = all
            .iter()
            .filter(|over| !over.since.contains(&key) && fits(&over.name, &name))
            .map(|over| over.by)
            .collect();
        if by.is_empty() {
            return of;
        }
        let by = self.made(by);
        let of = of.unwrap_or_else(|| self.t.store.add(What::Fixed(Set::EMPTY), Vec::new(), is));
        Some(self.picked(of, by))
    }
    pub fn names_over(&self, id: Holder) -> Vec<Of> {
        self.t.over.get(&id).map_or(Vec::new(), |all| all.iter().map(|over| over.by).collect())
    }

    // ---- Objects that were chosen
    /// Something was written to an object that a reading chose. With another one it would stand in another object of the
    /// same list, so all of them tell of it. `name`: where, if that is known
    pub fn wrote_in_one_of(&mut self, object: Of, name: Option<Key>) {
        let way = self.chosen_by(Some(object));
        if way == Set::EMPTY {
            return;
        }
        let by = self.fixed(way);
        let mut seen = Those::default();
        for around in self.among_which(object) {
            self.wrote_inside(around, by, name, &mut seen);
        }
    }
    /// An object was taken out of another one, and `key` is where.
    pub fn took_by(&mut self, v: Val, around: Val, key: Of) {
        if self.is_const(key) || self.s.object(v).is_none() || self.s.object(around).is_none() || self.is_scope(around)
        {
            return;
        }
        let way = self.sources(key);
        let (Some(id), Some(around_id), false) = (self.id(v), self.id(around), way == Set::EMPTY) else { return };
        let all = self.t.chosen.get(&id).map_or(&[][..], |all| all);
        let at = all.iter().position(|(one, _)| self.id(*one) == Some(around_id));
        let before = at.map_or(Set::EMPTY, |at| self.sources(self.t.chosen[&id][at].1));
        let way = self.as_choice(way);
        let way = self.union(before, way);
        if way == before {
            return;
        }
        let by = self.fixed(way);
        let all = self.t.chosen.entry(id).or_default();
        match at {
            Some(at) => all[at].1 = by,
            None => all.push((around, by)),
        }
    }
    /// Those out of which the same readings took it, and took those
    fn taken_out_of(&mut self, object: Of) -> Vec<Val> {
        let chosen = self.chosen_by(Some(object));
        let (mut all, mut open, mut seen) = (Vec::new(), vec![self.v(object)], Those::default());
        while let Some(id) = open.pop().and_then(|v| self.id(v)) {
            if !seen.insert(id) {
                continue;
            }
            for (around, by) in self.t.chosen.get(&id).cloned().unwrap_or_default() {
                let way = self.sources(by);
                let sets = &self.t.store.sets;
                if sets.of(way).any(|(name, _)| sets.how(chosen, name).is_some()) {
                    all.push(around);
                    open.push(around);
                }
            }
        }
        all
    }
    /// The objects around this one out of which a reading chose it. It can have been put into others since then, and was
    /// found again in one of those, so all the places are looked at that it came through.
    fn among_which(&mut self, object: Of) -> Vec<Val> {
        let is = self.id(self.v(object));
        let (mut all, mut open, mut seen) = (self.taken_out_of(object), vec![object], Those::default());
        let mut beyond = Vec::new();
        let mut is_found = !all.is_empty(); // The place that was chosen
        while !open.is_empty() {
            while let Some(node) = open.pop() {
                if seen.len() > DEEPEST || !seen.insert(node) {
                    continue;
                }
                let got: Option<Got> = node.in_walk().and_then(|n| self.t.notes.got.get(&n)).copied();
                let cell = self.node(node).filter(|node| node.op == Op::Cell).map(|node| node.args.map(Of::walk));
                let (around, key, held) = match (cell, got) {
                    (Some([around, key]), _) => (Some(around), Some(key), self.held_by(node)),
                    (None, Some(Got { from, key, of })) => (of, key, Some(from)),
                    _ => (None, None, self.held_by(node)),
                };
                let around = around.filter(|of| self.s.object(self.v(*of)).is_some() && !self.is_scope(self.v(*of)));
                if let Some(around) = around {
                    all.extend(self.cut_out_of(around));
                    let way = key.map_or(Set::EMPTY, |key| self.way(around, key));
                    let is_here = way != Set::EMPTY || self.chosen_by(held) == Set::EMPTY;
                    if is_here && self.chosen_by(Some(node)) != Set::EMPTY {
                        is_found |= key.is_some_and(|key| !self.is_const(key) && self.sources(key) != Set::EMPTY);
                        all.push(self.v(around));
                        open.push(around);
                    } else {
                        beyond.push(around);
                    }
                }
                open.extend(held);
                if self.own(node).is_some() {
                    let args = self.args(node);
                    open.extend(args.into_iter().filter(|of| self.v(*of).is_other() || self.id(self.v(*of)) == is));
                }
            }
            if is_found {
                break;
            }
            // A function took it out of an object, and nobody knows from where: slice(), or a Map made of a list
            let mut through: Vec<Of> = seen.iter().copied().chain(beyond.drain(..)).collect();
            through.sort_unstable();
            for (around, of) in self.holders_of(is, &through) {
                if self.chosen_by(Some(of)) == Set::EMPTY {
                    all.push(around);
                } else if !seen.contains(&of) {
                    open.push(of);
                }
            }
        }
        all
    }
    /// `l.slice(i, i + 1)`: the list that this one was cut out of, where a reading says which part
    fn cut_out_of(&mut self, list: Of) -> Option<Val> {
        let given = self.s.nodes.call(list.in_walk()?).and_then(|_| self.in_walk(list));
        let given = given.map_or(Vec::new(), |n| self.of_walk(self.s.nodes.args(n)));
        let (of, places) = given.split_first()?;
        let of = self.v(*of);
        (self.is_list(of) && places.iter().any(|at| self.sources(*at) != Set::EMPTY)).then_some(of)
    }
    /// The objects that hold this one, and as what, in all that these are made of
    fn holders_of(&mut self, is: Option<Holder>, nodes: &[Of]) -> Vec<(Val, Of)> {
        let given = |of: &Of| of.in_walk().map_or(Vec::new(), |n| self.of_walk(self.s.nodes.args(n)));
        let all = nodes.iter().flat_map(|of| self.args(*of).into_iter().chain(given(of)));
        let mut open: Vec<Val> = all.map(|of| self.v(of)).collect();
        let (mut out, mut seen) = (Vec::new(), Those::default());
        while let Some(v) = open.pop() {
            let Some(id) = self.id(v).filter(|_| self.s.object(v).is_some()) else { continue };
            if self.is_scope(v) || self.s.is_code(v) || seen.len() > MOST_PARTS || !seen.insert(id) {
                continue;
            }
            let entries = self.t.lists.map_of(id).map_or(Vec::new(), |map| map.iter().map(|(_, of)| *of).collect());
            for of in self.fields_of(v).into_iter().map(|(_, of)| of).chain(entries) {
                let one = self.v(of);
                if self.id(one) == is {
                    out.push((v, of));
                }
                open.push(one);
            }
        }
        out
    }
    fn wrote_inside(&mut self, v: Val, by: Of, name: Option<Key>, seen: &mut Those<Holder>) {
        // Not in itself: objects lie in one another as deep as a program likes. The order is that of src/taint.js.
        let mut open = vec![(v, false)];
        while let Some((v, is_inside)) = open.pop() {
            let Some(id) = self.id(v) else { continue };
            if is_inside {
                self.may_have_written(v, by, name);
            }
            if seen.contains(&id) || seen.len() > MOST_PARTS {
                continue;
            }
            seen.insert(id);
            self.t.around.insert(id, (by, name)); // For what is met in there later
            let fields: Vec<Of> = self.fields_of(v).into_iter().map(|(_, of)| of).collect();
            let entries = self.t.lists.map_of(id).map_or(Vec::new(), |map| map.iter().map(|(_, of)| *of).collect());
            for of in fields.into_iter().chain(entries).rev() {
                let one = self.v(of);
                let is_map = self.id(one).is_some_and(|id| self.t.lists.map_of(id).is_some());
                if self.s.object(one).is_none() || self.s.is_code(one) || (interface(self.s, one).is_some() && !is_map)
                {
                    continue;
                }
                open.push((one, true));
            }
        }
    }
    /// What is in this object can have been written where a reading chose it, or not.
    fn may_have_written(&mut self, v: Val, by: Of, name: Option<Key>) {
        let Some(id) = self.id(v) else { return };
        let may = self.maybe(by);
        self.touch(v, may, may, &[], false);
        self.t.shared.insert(id);
        let Some(Touched { entry, .. }) = self.touched(id) else { return };
        if let Some(view) = self.view(v) {
            return self.t.raw.choose(&view, entry);
        }
        self.t.lists.choose(id, entry, name.map_or(Where::Anywhere, Where::Named));
        let entries: Vec<_> =
            self.t.lists.map_of(id).map_or(Vec::new(), |map| map.iter().map(|(key, of)| (key, *of)).collect());
        for (key, of) in entries {
            let of = self.picked(of, may);
            if let Some(map) = self.t.lists.map_mut(id) {
                map.set(key, of);
            }
        }
    }
    /// One node for everything that was put in the same place, however often that was
    pub fn more(&mut self, before: Option<Of>, node: Of) -> Of {
        let was = before.map_or(Set::EMPTY, |before| self.sources(before));
        let new = self.sources(node);
        let from = self.union(was, new);
        match before {
            Some(before) if from == was => before,
            _ => self.fixed(from),
        }
    }
    /// The same read, and nothing of what chose the place
    pub fn without_way(&mut self, first: N) -> N {
        if let Some(plain) = self.t.notes.plain.get(first) {
            return plain;
        }
        let node = *self.s.nodes.get(first);
        let [object, key] = node.args;
        let (of, name) = (self.s.v(object), self.s.v(key));
        let object = if self.s.object(of).is_some() { self.s.constant(of) } else { object };
        let key = self.s.constant(name);
        self.set_by(Of::walk(key), self.t.constant);
        let mut plain = node;
        plain.args = [object, key];
        let plain = self.s.add(plain);
        let notes = &mut self.t.notes;
        notes.plain.set(first, plain);
        if let Some(by) = notes.by.get(first) {
            notes.by.set(plain, by);
        }
        if let Some(when) = notes.when.get(first) {
            notes.when.set(plain, when);
        }
        if let Some(step) = notes.step.get(first) {
            notes.step.set(plain, step);
        }
        let flags = self.flags(first) & UNDER_OTHER;
        self.flag(plain, flags);
        plain
    }
}
fn as_length(v: Val) -> Option<u64> {
    match v {
        Val::Number(n) => super::at::whole(n),
        _ => None,
    }
}
/// Whether a name can be this one: None stands for any letters.
fn fits(like: &Pattern, name: &[u16]) -> bool {
    let (Some(first), Some(last)) = (like.first(), like.last()) else { return name.is_empty() };
    let mut left = name;
    let mut middle = &like[..];
    if let Some(text) = first {
        let Some(rest) = left.strip_prefix(&text[..]) else { return false };
        (left, middle) = (rest, &middle[1..]);
        if middle.is_empty() {
            return left.is_empty();
        }
    }
    if let Some(text) = last {
        let Some(rest) = left.strip_suffix(&text[..]) else { return false };
        (left, middle) = (rest, &middle[..middle.len() - 1]);
    }
    middle.iter().flatten().all(|text| {
        let found = left.windows(text.len().max(1)).position(|one| one == &text[..]);
        found.is_some_and(|at| {
            left = &left[at + text.len()..];
            true
        })
    })
}
