//! Which letter of a text came from where. The part of `Taint` in src/taint.js that begins with `pieces`.

use super::at::{units, At, Target, DEEPEST, MOST_PARTS};
use super::hand::Piece;
use super::lists::place_in;
use super::names::Facts;
use super::parts::{
    along, as_json, cut, escaped, from_base64, join, letterwise, part_of, range, replaced, to_base64, to_lower,
    to_upper, unescaped, written, Kid, Part,
};
use super::sets::{Note, Set};
use super::store::{Label, Of, What};
use super::written::{read, Written};
use crate::value::{is_space, text_of_number, Sign, Val};
use crate::walk::node::{Op, N, NONE};
use crate::walk::place::{Holder, Key};
use std::rc::Rc;

/// Of a long row of texts that were put together piece by piece, every one of so many keeps its letters.
const BLOCK: usize = 100;
/// Texts in the middle of which another one is cut up, and values that are looked through behind a text
const NESTED: usize = 300;

/// What a text was joined of or read from, `next` being the longest
struct Under {
    parts: Vec<Of>,
    next: Of,
}

impl At<'_, '_, '_> {
    /// One character of a text has its own sources, not those of the whole text.
    pub fn letter_at(&mut self, of: Of) -> Option<Set> {
        if self.t.nested > NESTED || self.real(of) != of {
            return None;
        }
        if let Some(What::Part(start)) = self.own(of) {
            let text = *self.args(of).first()?;
            let length = self.length_in(of);
            self.t.nested += 1;
            let letters = self.letters(text);
            self.t.nested -= 1;
            let (start, end) = (f64::from(start), start as usize + length);
            let piece = cut(&letters, start, end as f64, &mut self.t.store.sets);
            return Some(self.union_of(piece));
        }
        let node = *self.node(of).filter(|node| node.op == Op::Cell && node.from == NONE)?;
        if self.is_vm(of) {
            return None;
        }
        let [object, key] = node.args.map(Of::walk);
        let (Val::Text(text), Val::Number(at)) = (self.v(object), self.v(key)) else { return None };
        if !(at >= 0.0 && at < self.s.texts.length(text) as f64) {
            return None;
        }
        self.t.nested += 1;
        let letters = self.letters(object);
        let chosen = self.sources(key);
        self.t.nested -= 1;
        let piece = cut(&letters, at, at + 1.0, &mut self.t.store.sets);
        let chosen = self.as_choice(chosen);
        Some(self.union(piece.first().copied().unwrap_or(Set::EMPTY), chosen))
    }
    fn length_in(&self, of: Of) -> usize {
        match self.v(of) {
            Val::Text(n) => self.s.texts.length(n),
            _ => 0,
        }
    }
    /// Which part of a text came from where
    pub fn pieces(&mut self, of: Of) -> Vec<Piece> {
        let v = self.v(of);
        let Val::Text(_) = v else {
            let text = self.as_text(v).unwrap_or_default();
            return vec![Piece { text, from: self.sources(of), steps: None }];
        };
        let letters = self.letters(of);
        let mut out: Vec<Piece> = Vec::new();
        for (unit, from) in self.units_of(v).into_iter().zip(letters.iter()) {
            match out.last_mut().filter(|last| self.t.store.sets.is_same(last.from, *from)) {
                Some(last) => last.text.push(unit),
                None => out.push(Piece { text: vec![unit], from: *from, steps: None }),
            }
        }
        out
    }
    /// The sources of every single character
    pub fn letters(&mut self, of: Of) -> Rc<[Set]> {
        self.letters_in(of, 0)
    }
    fn letters_in(&mut self, of: Of, depth: usize) -> Rc<[Set]> {
        if let Some(letters) = self.t.notes.letters.get(&of) {
            return letters.clone();
        }
        if self.t.splitting.contains(&of) {
            return vec![self.sources(of); self.length_in(of)].into();
        }
        self.climb(of);
        if let Some(letters) = self.t.notes.letters.get(&of) {
            return letters.clone();
        }
        self.t.splitting.insert(of);
        let letters: Rc<[Set]> = self.split(of, depth).into();
        self.t.notes.letters.insert(of, letters.clone());
        self.t.splitting.remove(&of);
        letters
    }
    /// A text that was put together piece by piece hangs on the one before it, thousands of times. So that the calls
    /// here do not, and not every text on the way keeps a list of its letters, it is done from the first one on in
    /// blocks.
    fn climb(&mut self, of: Of) {
        let mut row: Vec<(Of, Under)> = Vec::new();
        let mut next = of;
        while !self.t.notes.letters.contains_key(&next) && !self.t.splitting.contains(&next) {
            let Some(under) = self.under(next) else { break }; // Not put together, or nobody knows how
            let before = std::mem::replace(&mut next, under.next);
            row.push((before, under));
        }
        // JavaScript counts the last one as well, where nothing is under it.
        let is_end = !self.t.notes.letters.contains_key(&next) && !self.t.splitting.contains(&next);
        if row.len() + usize::from(is_end) <= BLOCK || row.is_empty() {
            return;
        }
        let mut letters = self.letters(next).to_vec();
        for (n, (one, Under { parts, next })) in row.iter().enumerate().rev() {
            let (mut before, mut after) = (Vec::new(), Vec::new());
            for (k, part) in parts.iter().enumerate().filter(|(_, part)| *part != next) {
                let own = self.text_at(*part, 0).map_or(Vec::new(), |own| own.from);
                if k > 0 {
                    after.extend(own);
                } else {
                    before.extend(own);
                }
            }
            if !before.is_empty() {
                before.append(&mut letters);
                letters = before;
            }
            letters.extend(after);
            if n % BLOCK == 0 {
                self.t.notes.letters.insert(*one, letters.clone().into());
            }
        }
    }
    /// Nothing for what is neither joined nor read
    fn under(&mut self, of: Of) -> Option<Under> {
        let (Val::Text(whole), node) = (self.v(of), *self.node(of)?) else { return None };
        if self.is_vm(of) {
            return None;
        }
        match node.op {
            Op::Cell => {
                let [object, key] = node.args.map(Of::walk);
                let by = self.held_by(of)?;
                let Val::Text(own) = self.v(by) else { return None };
                let is_it = self.s.texts.is_equal(own, whole) && self.way(object, key) == Set::EMPTY;
                is_it.then(|| Under { parts: vec![by], next: by })
            }
            Op::Two(Sign::Add) => {
                let parts = self.args(of);
                let [first, last] = parts[..] else { return None };
                let mut texts = Vec::with_capacity(2);
                for v in [self.v(first), self.v(last)] {
                    match v {
                        Val::Text(n) => texts.push(n),
                        Val::Number(_) => texts.push(self.s.texts.text_of(v)),
                        _ => return None,
                    }
                }
                let lengths = [texts[0], texts[1]].map(|n| self.s.texts.length(n));
                if lengths[0] + lengths[1] != self.s.texts.length(whole) || !self.s.texts.starts_with(whole, texts[0]) {
                    return None;
                }
                let end = self.s.texts.units(texts[1]).to_vec();
                if !self.s.texts.units(whole).ends_with(&end) {
                    return None;
                }
                let next = if lengths[0] >= lengths[1] { first } else { last };
                matches!(self.v(next), Val::Text(_)).then_some(Under { parts, next })
            }
            _ => None,
        }
    }
    /// The pieces of a text that `under` knows
    pub(super) fn kids_under(&mut self, of: Of) -> Option<Vec<Kid>> {
        let Under { parts, .. } = self.under(of)?;
        let mut all = Part::default();
        for part in parts {
            let text = self.as_text(self.v(part))?;
            all.push(&Part { node: Some(part), ..Part::new(text, Set::EMPTY) });
        }
        Some(all.kids)
    }
    /// Where it is not known how it was made, every letter has the sources of all of it.
    fn whole(&mut self, of: Of) -> Vec<Set> {
        let length = self.length_in(of);
        let all = self.sources(of);
        let is_joined = match self.in_walk(of).filter(|n| self.s.nodes.get(*n).op == Op::Call) {
            Some(n) if all != Set::EMPTY && !self.is_new(of) => self.target(n).facts.has(Facts::JOINS),
            _ => false,
        };
        let from = if is_joined { self.t.store.sets.noted(all, Note::Loose(length)) } else { all };
        vec![from; length]
    }
    fn split(&mut self, of: Of, depth: usize) -> Vec<Set> {
        let units = self.units_of(self.v(of));
        let made = if depth > DEEPEST || self.is_vm(of) { None } else { self.rule(of, &units, depth) };
        let Some(mut made) = made.filter(|made| made.text == units) else { return self.whole(of) };
        let from = std::mem::take(&mut made.from);
        if self.t.wanted.keeps() {
            self.t.notes.kids.insert(of, made.into_kids().into());
        }
        from
    }
    /// The text of a value with the sources of its letters
    fn text_at(&mut self, of: Of, depth: usize) -> Option<Part> {
        let v = self.v(of);
        let node = Some(of).filter(|_| self.t.wanted.keeps());
        if let Val::Text(_) = v {
            let from = self.letters_in(of, depth + 1).to_vec();
            return Some(Part { text: self.units_of(v), from, node, ..Part::default() });
        }
        let text = self.as_text(v)?;
        let from = self.sources(of);
        Some(Part { node, ..Part::new(text, from) })
    }
    fn glue(&mut self, all: &[Of], depth: usize) -> Option<Part> {
        let parts: Vec<Option<Part>> = all.iter().map(|of| self.text_at(*of, depth)).collect();
        Some(join(&parts.into_iter().collect::<Option<Vec<Part>>>()?))
    }
    fn along(&mut self, part: Option<Part>, more: Set) -> Option<Part> {
        Some(along(part?, more, &mut self.t.store.sets))
    }
    /// A piece of a text whose place `chosen` decided
    fn part(&mut self, whole: Option<Part>, start: f64, end: f64, chosen: Set) -> Option<Part> {
        let whole = whole.filter(|_| start >= 0.0)?;
        let (first, last) = range(whole.text.len(), start, end);
        let chosen = self.as_choice(chosen);
        Some(along(part_of(&whole, first, last, &mut self.t.store.sets), chosen, &mut self.t.store.sets))
    }
    fn rule(&mut self, of: Of, units: &[u16], depth: usize) -> Option<Part> {
        let real = self.real(of);
        if real != of {
            return self.text_at(real, depth);
        }
        if let Some(what) = self.own(of) {
            let args = self.args(of);
            return match what {
                What::Picked => {
                    let text = self.text_at(args[0], depth);
                    let more = self.sources(args[1]);
                    self.along(text, more)
                }
                What::Part(start) => {
                    let text = self.text_at(args[0], depth);
                    let start = f64::from(start);
                    self.part(text, start, start + units.len() as f64, Set::EMPTY)
                }
                _ => None,
            };
        }
        let n = self.in_walk(of)?;
        let node = *self.s.nodes.get(n);
        match node.op {
            Op::Two(Sign::Add) => {
                let args = self.args(of);
                return self.glue(&args, depth);
            }
            Op::Cell => {
                let [object, key] = node.args.map(Of::walk);
                if let Some(by) = self.held_by(of) {
                    if self.is_same(self.v(by), node.v) {
                        let text = self.text_at(by, depth);
                        let way = self.way(object, key);
                        return self.along(text, way);
                    }
                }
                let (Val::Text(_), Val::Number(at)) = (self.v(object), self.v(key)) else { return None };
                let text = self.text_at(object, depth);
                let chosen = self.sources(key);
                return self.part(text, at, at + 1.0, chosen);
            }
            Op::Given => return self.of_given(of, node.v, depth),
            _ => {}
        }
        if let Some(got) = self.t.notes.got.get(&n).copied() {
            return self.text_at(got.from, depth);
        }
        if node.op != Op::Call || self.is_new(of) {
            return None;
        }
        let is_replace = matches!(self.call_name(of), "replace" | "replaceAll");
        if self.t.notes.back.contains_key(&n) && !is_replace {
            return None;
        }
        let target = self.target(n);
        if !self.passes(&target) {
            return None;
        }
        self.of_call(n, &target, units, depth)
    }
    /// A template asks for the text of a value.
    fn of_given(&mut self, of: Of, v: Val, depth: usize) -> Option<Part> {
        let by = self.by(of)?;
        if let Some(What::Made(label)) = self.own(by) {
            let args = self.args(by);
            let [opaque] = args[..] else { return None };
            let last = self.args(opaque).last().copied().filter(|_| label == Label::Text)?;
            return self.text_at(last, depth);
        }
        if self.is_same(self.v(by), v) {
            self.text_at(by, depth)
        } else {
            None
        }
    }
    /// A number that was given, or `or` where nothing was
    fn number(&self, of: Option<Of>, or: f64) -> Option<f64> {
        match self.v_of(of) {
            Val::Undefined => Some(or),
            Val::Null => Some(0.0),
            Val::Bool(is) => Some(f64::from(u8::from(is))),
            Val::Number(n) => Some(n),
            _ => None,
        }
    }
    fn of_call(&mut self, n: N, target: &Target, units: &[u16], depth: usize) -> Option<Part> {
        let (name, given) = (&*target.name, &target.given);
        let at = |n: usize| given.get(n).copied();
        let (first, second) = (at(0), at(1));
        let of = match target.receiver {
            Some(receiver) if matches!(self.v(receiver), Val::Text(_)) => self.text_at(receiver, depth),
            _ => None,
        };
        let length = of.as_ref().map_or(0, |of| of.text.len());
        let size = length as f64;
        let mut chosen = Set::EMPTY;
        if matches!(name, "charAt" | "slice" | "substring" | "substr" | "at") {
            for of in given {
                let from = self.sources(*of);
                chosen = self.union(chosen, from);
            }
        }
        match name {
            "fromCharCode" => {
                if let Some(list) = first.map(|of| self.v(of)).filter(|v| given.len() == 1 && self.is_list(*v)) {
                    return self.of_codes(units, list);
                }
                let mut all = Part::default();
                for of in given {
                    let Val::Number(code) = self.v(*of) else { return None };
                    let from = self.sources(*of);
                    let node = Some(*of).filter(|_| self.t.wanted.keeps());
                    all.push(&Part { node, ..Part::new(vec![crate::value::int32(code) as u16], from) });
                }
                Some(all)
            }
            "concat" => {
                let more = self.glue(given, depth);
                Some(join(&[of?, more?]))
            }
            "charAt" => {
                let at = self.number(first, 0.0)?;
                self.part(of, at, at + 1.0, chosen)
            }
            "slice" | "substring" => {
                let is_number = |of: &Of| matches!(self.v(*of), Val::Number(_) | Val::Undefined);
                if !given.iter().all(is_number) {
                    return None;
                }
                let place = |n: f64| if name == "slice" && n < 0.0 { (size + n).max(0.0) } else { n };
                let (start, end) = (self.number(first, 0.0)?, self.number(second, size)?);
                self.part(of, place(start), place(end), chosen)
            }
            "toUpperCase" => letterwise(&of?, to_upper),
            "toLowerCase" => letterwise(&of?, to_lower),
            "substr" => {
                let start = self.number(first, 0.0)?;
                let from = if start < 0.0 { (size + start).max(0.0) } else { start };
                let count = self.number(second, f64::INFINITY)?;
                self.part(of, from, from + count, chosen)
            }
            "at" => {
                let start = place_in(Some(length as u64), self.number(first, 0.0)?)? as f64;
                self.part(of, start, start + 1.0, chosen)
            }
            "trim" | "trimStart" | "trimEnd" => {
                let is_blank = |unit: &&u16| char::from_u32(u32::from(**unit)).is_some_and(is_space);
                let blanks = of.as_ref().map_or(0, |of| of.text.iter().take_while(is_blank).count());
                let start = if name == "trimEnd" { 0.0 } else { blanks as f64 };
                self.part(of, start, start + units.len() as f64, Set::EMPTY)
            }
            "padStart" | "padEnd" => {
                let of = of?;
                let missing = units.len().checked_sub(length)?;
                let filler = match self.v_of(second) {
                    Val::Undefined => Part::plain(" "),
                    _ => self.text_at(second?, depth)?,
                };
                // How many there are follows from the length of the text.
                let why = self.union_of(of.from.iter().copied());
                let why = self.as_choice(why);
                let filler = along(filler, why, &mut self.t.store.sets);
                let mut pad = Part::default();
                for n in 0..if filler.text.is_empty() { 0 } else { missing } {
                    pad.text.push(filler.text[n % filler.text.len()]);
                    pad.from.push(filler.from[n % filler.from.len()]);
                }
                Some(if name == "padStart" { join(&[pad, of]) } else { join(&[of, pad]) })
            }
            "repeat" => {
                let count = self.number(first, 0.0).filter(|count| *count <= MOST_PARTS as f64)?;
                Some(join(&vec![of?; count as usize]))
            }
            "String" => self.text_at(first?, depth),
            "toString" | "valueOf" => of,
            "replace" | "replaceAll" => self.of_replace(n, &of?, target, depth),
            "atob" => {
                let coded = self.text_at(first?, depth)?;
                let is_one = !self.is_put_together(first?);
                from_base64(&coded, is_one, &mut self.t.store.sets)
            }
            "decodeURIComponent" | "decodeURI" => {
                let coded = self.text_at(first?, depth)?;
                unescaped(&coded, name == "decodeURI", &mut self.t.store.sets)
            }
            "encodeURIComponent" | "encodeURI" => {
                letterwise(&self.text_at(first?, depth)?, |letter| escaped(letter, name == "encodeURI"))
            }
            "btoa" => to_base64(&self.text_at(first?, depth)?, &mut self.t.store.sets),
            "join" => self.of_join(target, units, depth),
            "decode" => {
                let told = self.text_of(self.v_of(first)).filter(|told| !told.is_bytes)?;
                self.text_at(told.of, depth)
            }
            "stringify" if given.len() == 1 => {
                let is = read(units)?;
                Some(self.of_json(first, &is, None))
            }
            _ => None,
        }
    }
    fn of_join(&mut self, target: &Target, units: &[u16], depth: usize) -> Option<Part> {
        let (list, by) = (self.v_of(target.receiver), target.given.first().copied());
        let fields = if self.is_list(list) { self.fields_of(list) } else { Vec::new() };
        if fields.is_empty() {
            return None;
        }
        let between = match self.v_of(by) {
            Val::Undefined => Part::new(vec![u16::from(b',')], by.map_or(Set::EMPTY, |by| self.sources(by))),
            Val::Text(_) => Part { node: None, ..self.text_at(by?, depth)? },
            _ => return None,
        };
        let length = self.length_of(list).unwrap_or(fields.len() as u64);
        let count = self.count_from(list);
        let between = along(between, count, &mut self.t.store.sets);
        // Constants of a literal have no node. They are what stands between the separators.
        let texts = if between.text.is_empty() { Vec::new() } else { super::calls::split(units, &between.text) };
        let is_plain = texts.len() as u64 == length && self.rest(list, false).is_none();
        let fields: crate::walk::place::Table<Key, Of> = fields.into_iter().collect();
        let mut all = Part::default();
        for n in 0..length {
            let key = self.s.keys.of_entry(n);
            let part = match (fields.get(&key), texts.get(n as usize)) {
                (Some(of), _) => self.text_at(*of, depth)?,
                (None, Some((start, end))) if is_plain => Part::new(units[*start..*end].to_vec(), Set::EMPTY),
                _ => return None,
            };
            if n > 0 {
                all.push(&between);
            }
            all.push(&part);
        }
        Some(all)
    }
    /// What chose how many entries a list has
    fn count_from(&mut self, v: Val) -> Set {
        self.chosen_count(v).map_or(Set::EMPTY, |count| self.sources(count))
    }
    /// The text of fromCharCode(...list), with a letter for each entry
    fn of_codes(&mut self, units: &[u16], list: Val) -> Option<Part> {
        let fields: crate::walk::place::Table<Key, Of> = self.fields_of(list).into_iter().collect();
        if self.length_of(list) != Some(units.len() as u64)
            || (fields.len() < units.len() && self.rest(list, true).is_some())
        {
            return None;
        }
        let mut all = Part::default();
        for (n, unit) in units.iter().enumerate() {
            let key = self.s.keys.of_entry(n as u64);
            let field = fields.get(&key).copied();
            let v = field.filter(|of| *of != self.t.constant).map(|of| self.v(of));
            if matches!(v, Some(Val::Number(code)) if crate::value::int32(code) as u16 != *unit) {
                return None;
            }
            let from = field.map_or(Set::EMPTY, |of| self.sources(of));
            let node = field.filter(|_| self.t.wanted.keeps());
            all.push(&Part { node, ..Part::new(vec![*unit], from) });
        }
        Some(all)
    }
    /// Whether a text was made of several, as far as that was seen
    fn is_put_together(&mut self, of: Of) -> bool {
        let mut made = of;
        for _ in 0..NESTED {
            let Some(node) = self.node(made).filter(|node| matches!(node.op, Op::Cell | Op::Given)) else { break };
            let Some(before) = Self::some(node.from).or_else(|| self.by(made)) else { break };
            made = before;
        }
        match self.op(made) {
            Some(Op::Two(Sign::Add)) => true,
            Some(Op::Call) if !self.is_new(made) => {
                made.in_walk().is_some_and(|n| self.target(n).facts.has(Facts::JOINS))
            }
            _ => false,
        }
    }
    /// What replace() gives, with a text, or with what a function of the script gave for each place
    fn of_replace(&mut self, n: N, of: &Part, target: &Target, depth: usize) -> Option<Part> {
        let (what, by) = (target.given.first().copied(), target.given.get(1).copied());
        let places = self.places_in(&of.text, what, &target.name)?;
        let mut puts = Vec::with_capacity(places.len());
        if self.s.is_code(self.v_of(by)) {
            let answers = self.t.notes.answers.get(&n).cloned().unwrap_or_else(|| Vec::new().into());
            if answers.len() != places.len() {
                return None;
            }
            for of in answers.iter() {
                puts.push(self.text_at(*of, depth)?);
            }
        } else {
            let put = self.text_at(by?, depth)?;
            for place in &places {
                puts.push(written(&put, place, of, &mut self.t.store.sets)?);
            }
        }
        let mut puts = puts.into_iter();
        replaced(of, &places, &mut self.t.store.sets, |_, _| puts.next())
    }

    // ---- JSON
    fn say(&self, text: &str, from: Set) -> Part {
        Part::new(units(text), from)
    }
    /// What an object is made of that nobody saw being put into this one. It can be one that this one got from another
    /// object, and that has changed since.
    fn with_held(&mut self, id: Option<Holder>, rest: Option<Of>) -> Option<Of> {
        let Some(id) = id else { return rest };
        let mut held: Vec<Of> = self.t.holds.get(&id).map_or(Vec::new(), |all| all.iter().map(|(_, of)| *of).collect());
        held.extend(self.t.around.get(&id).map(|(by, _)| *by));
        if held.is_empty() {
            return rest;
        }
        let held = self.made(held);
        let held = self.maybe(held);
        Some(self.made(rest.into_iter().chain([held]).collect()))
    }
    fn value_of(&mut self, is: &Written) -> Val {
        match is {
            Written::Null => Val::Null,
            Written::Bool(is) => Val::Bool(*is),
            Written::Number(n) => Val::Number(*n),
            Written::Text(text) => self.text(text.clone()),
            _ => Val::Other,
        }
    }
    /// As JSON.stringify() writes it. `is` is what came out. What the script did not write itself while it was
    /// watched, such as the constants of a literal, has the sources of the call that made the object, or none.
    /// `put`: the step in which it was written to where it stands
    fn of_json(&mut self, of: Option<Of>, is: &Written, put: Option<u64>) -> Part {
        let v = self.v_of(of);
        let (list, mut fields): (bool, Vec<(Key, &[u16], &Written)>) = match is {
            Written::List(all) => {
                (true, (0..).zip(all).map(|(n, is)| (self.s.keys.of_entry(n), &[][..], is)).collect())
            }
            Written::Object(all) => {
                (false, all.iter().map(|(name, is)| (self.s.keys.of_units(name), &name[..], is)).collect())
            }
            _ => return self.of_plain_json(of, v, is, put),
        };
        // Names that are whole numbers come first in JavaScript, the lowest before the others.
        fields.sort_by_key(|(key, ..)| self.s.keys.entry_of(*key).unwrap_or(u64::MAX));
        let id = self.id(v);
        let known: crate::walk::place::Table<Key, Of> =
            if id.is_some() { self.fields_of(v).into_iter().collect() } else { Default::default() };
        let rest = if id.is_some() { self.rest(v, true) } else { of };
        let names = id.and_then(|id| self.t.names.get(&id)).cloned().unwrap_or_default();
        // The name of a field that a built-in put there came the same way as its value, also in an object inside
        // another.
        let unseen = match rest.filter(|_| !list) {
            Some(rest) => {
                let rest = self.maybe(rest);
                self.sources(rest)
            }
            None => Set::EMPTY,
        };
        let count = if list { self.count_from(v) } else { Set::EMPTY };
        let mut all = vec![self.say(if list { "[" } else { "{" }, count)];
        for (n, (key, name, is)) in fields.into_iter().enumerate() {
            let field = known.get(&key).copied();
            let value = self.value_of(is);
            // One that is something else now was changed by what else the object holds, or by nobody that was seen.
            let own = field.map(|field| {
                let v = self.v(field);
                if v.is_ref() || v.is_other() || (!value.is_other() && self.is_same(v, value)) {
                    return field;
                }
                let maybe = self.maybe(field);
                let rest = rest.unwrap_or(self.t.some_object);
                self.made(vec![maybe, rest])
            });
            let mut from = own.or(rest);
            if own.is_none() && matches!(is, Written::List(_) | Written::Object(_)) {
                from = self.with_held(id, rest);
            }
            if let Some(id) = id.filter(|_| field.is_none()) {
                let value = if matches!(value, Val::Null) { Val::Undefined } else { value };
                from = self.or_written(id, key, from, value);
            }
            all.push(self.say(if n > 0 { "," } else { "" }, Set::EMPTY));
            if !list {
                let by = match names.get(key).copied() {
                    Some(by) => self.sources(by),
                    None if field.is_some() => Set::EMPTY,
                    None => unseen,
                };
                all.push(self.say(&crate::formula::text::quoted(name), by));
                all.push(self.say(":", Set::EMPTY));
            }
            let step =
                id.and_then(|id| self.t.written.get(&(id, Some(key))).or_else(|| self.t.written.get(&(id, None))));
            all.push(self.of_json(from, is, step.copied().or(put)));
        }
        all.push(self.say(if list { "]" } else { "}" }, count));
        let way = if id.is_some() { self.chosen_by(of) } else { Set::EMPTY };
        let whole = along(join(&all), way, &mut self.t.store.sets);
        // Where something stands in a list can tell something too.
        let mut places = Set::EMPTY;
        for (_, by) in names.iter().filter(|_| list) {
            let by = self.sources(*by);
            places = self.union(places, by);
        }
        along(whole, places, &mut self.t.store.sets)
    }
    fn of_plain_json(&mut self, of: Option<Of>, v: Val, is: &Written, put: Option<u64>) -> Part {
        let all = match of {
            Some(of) => {
                let of = self.made(vec![of]);
                self.sources(of)
            }
            None => Set::EMPTY,
        };
        let text = match is {
            Written::Null => "null".to_string(),
            Written::Bool(is) => is.to_string(),
            Written::Number(n) => text_of_number(*n),
            _ => {
                let value = self.value_of(is);
                let known = of.filter(|_| matches!(v, Val::Text(_)) && self.is_same(v, value));
                let text = self.units_of(value);
                let (inner, quote) = match known.and_then(|of| self.text_at(of, 0)) {
                    Some(known) => (known, Set::EMPTY),
                    None => (Part::new(text, all), all),
                };
                let inner = Part { put, ..letterwise(&inner, as_json).unwrap_or(inner) };
                let quote = self.say("\"", quote);
                return join(&[quote.clone(), inner, quote]);
            }
        };
        Part { node: of.filter(|_| self.t.wanted.keeps()), put, ..self.say(&text, all) }
    }
}
