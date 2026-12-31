//! Reading and writing places: `#load`, `#store` and what belongs to them in src/shadow.js.

use super::code::Kept;
use super::eyes::Eyes;
use super::formula::{is_whole, number};
use super::node::{Node, Op, MADE, N, NONE};
use super::place::{Holder, Key, Place, GLOBAL, LAST_INDEX};
use super::state::{Match, State};
use super::words::What;
use super::Walk;
use crate::value::Val;

pub(super) const MOST_PASSED: usize = 50;

impl<E: Eyes> Walk<'_, E> {
    // A piece of a program that a regular expression found, see found().
    fn piece_of_match(&mut self, list: Holder, name: Val, v: Val) -> Option<N> {
        let s = &mut self.state;
        let own = s.matches.get(&list)?;
        let (is_old, epoch) = (s.is_old(own.epoch), own.epoch);
        let pieces = if is_old { Vec::new() } else { own.pieces.clone() };
        let piece = pieces.into_iter().find(|(key, _)| s.is_same(*key, name)).map(|(_, piece)| piece);
        if let Some(piece) = piece.filter(|piece| s.is_same(s.v(*piece), v)) {
            return Some(piece);
        }
        let groups = Val::Text(s.texts.add_str("groups"));
        if v.is_ref() && s.is_same(name, groups) {
            let pieces = s.matches.get(&list)?.named.clone();
            s.matches.insert(s.id_of(v)?, Match { pieces, named: Vec::new(), epoch });
        }
        None
    }
    // Reads a place. `v` is what V8 got there.
    pub(super) fn load(&mut self, object: N, key: N, v: Val) -> N {
        let s = &mut self.state;
        let (of, name) = (s.v(object), s.v(key));
        let id = s.id_of(of);
        let is_const = s.is_const(key);
        if is_const && v.is_plain() && (id.is_some_and(|id| s.settings.lists.contains(&id)) || s.is_own(object, key)) {
            return s.constant(v);
        }
        if self.is_of_template(object, key, v) {
            return self.state.constant(v);
        }
        if let Some((object, key)) = self.alias(object, key) {
            let s = &mut self.state;
            let cell = s.place(object, key);
            let held = s.held_now(cell).map_or(Val::Undefined, |held| held.v);
            if s.is_same(held, v) {
                return self.load(object, key, v);
            }
        }
        let s = &mut self.state;
        if id.is_some_and(|id| s.is_page(id)) {
            self.names_of_page(name, v);
        }
        self.eyes.touch(&mut self.state, object, key);
        let s = &mut self.state;
        if self.eyes.is_for_code() && of.is_ref() && v.is_ref() && s.key(name) == Some(s.keys.named("buffer")) {
            self.eyes.buffer_of(s, of, v);
        }
        if let Some(piece) = id.and_then(|id| self.piece_of_match(id, name, v)) {
            return piece;
        }
        let s = &mut self.state;
        let cell = s.place(object, key);
        if !s.inners.is_empty() && cell.is_some() {
            self.unpack(cell, v);
        }
        if let Some((again, made)) = self.state.again(cell, key) {
            for one in made.into_iter().filter(|n| self.state.nodes.get(*n).op == Op::Cell).collect::<Vec<N>>() {
                let [object, key] = self.state.nodes.get(one).args;
                self.eyes.load(&mut self.state, one, object, key);
            }
            let s = &mut self.state;
            if s.is_same(s.v(again), v) {
                return again;
            }
        }
        let s = &mut self.state;
        let held = if cell.is_some() { s.held_now(cell) } else { None };
        let is_shared = self.eyes.is_shared(s, of);
        let mut node = held.filter(|_| !is_shared).map_or(NONE, |held| held.node);
        let mut is_known = node != NONE && s.is_same(s.v(node), v);
        let is_length = s.is_length(name) && (s.is_array(of) || node == NONE);
        if cell.is_some() && !is_length && !is_known {
            let is_new = node == NONE && !held.is_some_and(|held| held.is_over);
            self.eyes.surprise(&mut self.state, object, key, v, is_new);
        }
        let s = &mut self.state;
        let is_read = |n: &Node| n.op == Op::Cell && n.cell == cell;
        // Nobody wrote it, so what the browser says there is asked for again.
        let is_told = |n: &Node| is_read(n) && n.from == NONE && v.is_plain();
        if node != NONE && is_told(s.nodes.get(node)) && self.eyes.is_asked(s, of) {
            (node, is_known) = (NONE, false);
        }
        // An earlier read of the same place says how the address was found then. Two operands can name one by chance.
        let is_other = |node: &Node| s.settings.is_precise && is_read(node) && node.args[1] != key && !is_const;
        let is_needed = !is_known || held.is_some_and(|held| s.is_old(held.epoch)) || is_other(s.nodes.get(node));
        let read = Node { cell, ..Node::two(Op::Cell, object, key, v) };
        let is_every = self.eyes.is_every_read();
        // Whether it can be another place the next time, and whether it was found by another object or key before.
        let is_looked_for = !s.is_const(object) || !is_const;
        let is_same = |was: N, now: N| was == now || s.is_const(was) && s.is_const(now);
        let is_other_way = |node: &Node| !is_same(node.args[0], object) || !is_same(node.args[1], key);
        let node = if is_needed {
            let node = s.add(read);
            if cell.is_some() {
                s.put_cell(cell, node);
            }
            node
        } else if (number(name).is_some() || number(v).is_some() || is_every && is_looked_for)
            && !is_read(s.nodes.get(node))
            && s.what(of) != Some(What::Scope)
        {
            // Known, because it was written in this stretch. That it was read all the same matters when a VM runs code
            // it just wrote, or keeps its position as `machine.at`.
            s.add(Node { from: node, ..read })
        } else if is_every && is_read(s.nodes.get(node)) && is_other_way(s.nodes.get(node)) {
            s.add(Node { from: node, ..read }) // The same place, but found in another way
        } else {
            node
        };
        self.eyes.load(&mut self.state, node, object, key);
        node
    }
    // What lay behind the end of a list that got shorter is gone, and must not come up again when it grows.
    fn forget_behind(&mut self, id: Holder, length: f64, was: f64) {
        let s = &mut self.state;
        if was - length < s.cells.len() as f64 {
            let mut n = length;
            while n < was {
                if let Some(key) = s.key(Val::Number(n)) {
                    s.cells.remove(&Place::new(id, key));
                }
                n += 1.0;
            }
            return;
        }
        let keys = &s.keys;
        s.cells.retain(|cell, _| cell.holder() != id || !is_at_least(keys.number_before_point(cell.key()), length));
    }
    // A variable of the page has two names, `answer` and `globalThis[name]`. From when the second one was used it is
    // one place, that of the object. Only for plain values: a list or an object is the same one by either name.
    fn names_of_page(&mut self, name: Val, v: Val) {
        let s = &mut self.state;
        if !matches!(name, Val::Text(_)) || !v.is_plain() {
            return;
        }
        let Some(key) = s.key(name) else { return };
        if !s.shared.page_names.insert(key) {
            return;
        }
        let page = s.id_of(s.page);
        if let (Some(held), Some(page)) = (s.cells.get(&Place::new(GLOBAL, key)).copied(), page) {
            s.cells.insert(Place::new(page, key), held);
        }
    }
    /// The object in which a variable of the page is looked for. The outermost code of a script has only names for
    /// them.
    pub(super) fn of_page(&mut self, name: Val, v: Val) -> N {
        let s = &mut self.state;
        let key = s.key(name);
        if v.is_ref() && key == Some(s.keys.named("globalThis")) {
            s.set_page(v);
        }
        let is_named = s.frames.len() > 1 && key.is_some_and(|key| s.shared.page_names.contains(&key));
        s.constant(if is_named { s.page } else { Val::Object(0) })
    }
    pub(super) fn store(&mut self, object: N, key: N, node: N) {
        if let Some((object, key)) = self.alias(object, key) {
            return self.store(object, key, node);
        }
        let s = &mut self.state;
        let (target, name, v) = (s.v(object), s.v(key), s.v(node));
        if matches!(target, Val::Undefined | Val::Null) {
            return; // It throws, and nothing is written
        }
        let id = s.id_of(target);
        if id.is_some_and(|id| s.is_page(id)) {
            self.names_of_page(name, v);
        }
        self.eyes.touch(&mut self.state, object, key);
        self.is_named(object, key);
        let s = &mut self.state;
        let is_length = s.is_length(name);
        let named = s.key(name);
        if let Some(mut own) = id.filter(|_| !s.matches.is_empty()).and_then(|id| s.matches.remove(&id)) {
            own.pieces.retain(|(key, _)| !s.is_same(*key, name));
            s.matches.insert(id.unwrap_or_default(), own);
        }
        if let (Some(id), Some(LAST_INDEX)) = (id, named) {
            if let Some(pattern) = s.patterns.get_mut(&id) {
                pattern.is_lost = false;
            }
        }
        let mut kept = node;
        if let Some(kind) = s.entries_of(target).filter(|_| v.is_plain()) {
            let made = s.worked(kind, v);
            if !s.is_same(made, v) || !s.fits(node, kind) {
                kept = s.add(Node::one(kind, node, made));
            }
        }
        let cell = s.place(object, key);
        let length = id.and_then(|id| s.lengths.get(&id)).copied();
        let written = number(v).filter(|_| is_length);
        // How long a list was that gets shorter here
        let was = length.filter(|length| written.is_some_and(|now| *length > now));
        if let (Some(id), Some(was), Some(now)) = (id, was, written) {
            self.forget_behind(id, now, was);
        }
        let s = &mut self.state;
        if cell.is_some() {
            s.put_cell(cell, kept);
            s.remember(cell, cell.holder(), key, kept);
            if let Some(id) = id.filter(|id| s.named.contains_key(id)) {
                s.name_in(id, named);
            }
        }
        let mut longer = NONE;
        if let (Some(id), Some(length)) = (id, length) {
            if let Some(at) = number(name).filter(|at| is_whole(name) && *at >= length) {
                s.lengths.insert(id, at + 1.0);
                // Who asks for the length behind that gets another one: `list[list.length] = 1; list[list.length] = 2;`
                longer = s.plus(key, 1.0);
                s.put_cell(State::length_cell(id), longer);
            }
            if let Some(now) = written {
                s.lengths.insert(id, now);
            }
        }
        self.eyes.write(&mut self.state, cell, kept, object, key, was);
        let s = &mut self.state;
        let Some(id) = id else { return };
        if is_length {
            s.sized.insert(id, s.epoch);
        } else if longer != NONE && s.sized.get(&id) == Some(&s.epoch) {
            // An entry behind the end says itself that the list is longer, unless a length was written right before, as
            // pop() does: that one would be told as the last one.
            let length = s.length;
            self.store(object, length, longer);
        }
    }

    // ---- Literals
    // `[[1, 2], x]`: the inner list has a number only when somebody reads it.
    pub(super) fn keeps(&mut self, cell: Place, inner: u32) {
        self.state.inners.insert(cell, inner);
        self.state.name_in(cell.holder(), Some(cell.key()));
    }
    // Nobody wrote it: it was there when the literal was made.
    fn unpack(&mut self, cell: Place, v: Val) {
        let s = &mut self.state;
        let (Some(inner), Some(id)) = (s.inners.get(&cell).copied(), s.id_of(v)) else { return };
        s.inners.remove(&cell);
        s.name_in(id, None);
        let code = s.code;
        if self.is_filled(cell, v) {
            return;
        }
        for entry in &code.inners[inner as usize].entries {
            match entry.kept {
                Kept::Inner(inner) => {
                    if let Some(key) = self.state.key(entry.key) {
                        self.keeps(Place::new(id, key), inner);
                    }
                }
                Kept::Plain(value) => {
                    let s = &mut self.state;
                    if let Some(key) = s.key(entry.key) {
                        s.put_value(Place::new(id, key), value);
                        s.name_in(id, Some(key));
                    }
                }
            }
        }
    }
    /// The entries of a literal that are there once the field `after` is written, or from the start
    pub(super) fn fill(&mut self, node: N, inner: u32, after: Option<Val>) {
        self.state.is_in_literal = true;
        let code = self.state.code;
        let is_outside = self.state.top().is_some_and(|f| f.forms.outside);
        let is_made_here = self.eyes.is_in_step(&self.state) && !is_outside;
        for entry in &code.inners[inner as usize].entries {
            let s = &mut self.state;
            let is_now = match (entry.after, after) {
                (None, None) => true,
                (Some(one), Some(other)) => s.texts.is_same(one, other, &[]),
                _ => false,
            };
            if !is_now {
                continue;
            }
            match entry.kept {
                Kept::Inner(inner) if is_made_here => self.fills(node, entry.key, inner),
                Kept::Inner(inner) => {
                    if let (Some(id), Some(key)) = (s.id_of(s.v(node)), s.key(entry.key)) {
                        self.keeps(Place::new(id, key), inner);
                    }
                }
                Kept::Plain(value) => {
                    let (key, value) = (s.constant(entry.key), s.constant(value));
                    self.store(node, key, value);
                }
            }
        }
        self.state.is_in_literal = false;
    }

    // ---- Lists
    /// What a place of an object holds now, as a read of it, or NONE. `peek` of src/shadow.js
    pub(super) fn peek(&mut self, object: Val, n: f64) -> N {
        let s = &mut self.state;
        let (Some(id), Some(key)) = (s.id_of(object), s.key(Val::Number(n))) else { return NONE };
        let cell = Place::new(id, key);
        let Some(held) = s.held_now(cell) else { return NONE };
        let from = if held.node != NONE && !s.is_old(held.epoch) { held.node } else { NONE };
        let (object, key) = (s.constant(object), s.constant(Val::Number(n)));
        s.add(Node { cell, from, ..Node::two(Op::Cell, object, key, held.v) })
    }
    // What apply() reads out of a list.
    fn held_in(&mut self, list: N, id: Holder, n: usize) -> N {
        let s = &mut self.state;
        let cell = Place::new(id, n as Key);
        let Some(held) = s.held_now(cell) else { return NONE };
        if held.node != NONE && !s.is_old(held.epoch) {
            return held.node;
        }
        let key = s.constant(Val::Number(n as f64));
        s.add(Node { cell, ..Node::two(Op::Cell, list, key, held.v) })
    }
    /// What lies in a list now, as far as apply() passes it on.
    pub(super) fn entries_in(&mut self, list: N) -> Vec<N> {
        if list == NONE {
            return Vec::new();
        }
        let v = self.state.v(list);
        let Some(id) = self.state.id_of(v) else { return Vec::new() };
        let length = self.state.length_of(v).unwrap_or(0.0).min(MOST_PASSED as f64) as usize;
        (0..length).map(|n| self.held_in(list, id, n)).collect()
    }
    /// What came to be just now. If it is an object, the program has no name for it.
    pub(super) fn made_of(&mut self, v: Val, what: u32) -> N {
        let node = self.state.given(v, what);
        self.state.nodes.get_mut(node).flags |= MADE;
        node
    }
    pub(super) fn hold(&mut self, list: Val, entries: &[N]) {
        let s = &mut self.state;
        let Some(id) = s.id_of(list) else { return };
        for (n, node) in entries.iter().enumerate().filter(|(_, node)| **node != NONE) {
            s.put_cell(Place::new(id, n as Key), *node);
        }
    }
    pub(super) fn length_node(&mut self, list: N, length: f64) -> N {
        let key = self.state.length;
        self.load(list, key, Val::Number(length))
    }
}
fn is_at_least(x: f64, length: f64) -> bool {
    x >= length
}
