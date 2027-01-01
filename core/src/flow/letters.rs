//! Texts that a program builds letter by letter: `t = []; t.push("a"); t.push("b"); x = t.join("")` and
//! `s = ""; s += "a"; s += "b"`. In the code they stand as one text. Only within one block, where every step runs, and
//! only if nothing else can see the list or the text half done. The same as src/letters-together.js.

use super::places::Places;
use super::{made_of, Block, End, Function, Statement};
use crate::formula::kind::Kind;
use crate::formula::{Item, F};
use crate::value::Val;
use std::collections::{HashMap, HashSet};

/// How often each variable stands in all blocks
type Mentions = HashMap<F, u64>;
/// A new list of a block that only gets constants
struct ConstantList {
    list: F,
    made: Statement,
    /// The statements that fill it
    own: Vec<Statement>,
    /// How often the list is used otherwise
    others: u64,
    values: Vec<Val>,
}
impl ConstantList {
    fn addresses(&self) -> Vec<f64> {
        let all: Vec<&[f64]> = [&self.made].into_iter().chain(&self.own).map(|s| &s.made_of[..]).collect();
        made_of(&all)
    }
    fn is_own(&self, s: &Statement) -> bool {
        s.id == self.made.id || self.own.iter().any(|own| own.id == s.id)
    }
}

/// `a[a.length] = x; a.length = a.length + 1` is a.push(x).
pub fn pushes(places: &mut Places, body: &[Statement]) -> Vec<Statement> {
    let mut out: Vec<Statement> = Vec::new();
    for s in body {
        let count = if places.is_longer(s.to, s.f) { places.all.part(s.f, 1) } else { None };
        let count = count.and_then(|by| places.all.as_number(by)).map_or(0, |by| by as usize);
        let first = out.len().checked_sub(count).filter(|_| count > 0);
        let list = places.all.cell(s.to).map(|(list, _)| list);
        if let Some((first, list)) = first.zip(list) {
            if (0..count).all(|n| is_pushed(places, &out[first + n], n, s.to, list)) {
                for one in &mut out[first..] {
                    one.push = Some(list);
                    one.made_of = made_of(&[&one.made_of, &s.made_of]);
                }
                continue;
            }
        }
        out.push(s.clone());
    }
    out
}
/// Whether this is the n-th value that was put behind the end of the list. The first push makes it longer already, so
/// no later value may ask how long it is.
fn is_pushed(places: &mut Places, one: &Statement, n: usize, length: F, list: F) -> bool {
    let Some((of, key)) = places.all.cell(one.to).filter(|_| one.push.is_none()) else { return false };
    if n == 0 {
        return of == list && key == length;
    }
    let by = places.all.part(key, 1).and_then(|by| places.all.as_number(by));
    let is_at = places.all.is(key, Kind::ADD) && places.all.part(key, 0) == Some(length) && by == Some(n as f64);
    let is_entry = |g: F| places.all.cell(g).is_some_and(|(of, _)| of == list);
    of == list && is_at && !places.all.within(one.f).into_iter().any(is_entry)
}

impl Places<'_> {
    /// Joins such texts in all functions and gives which places are read at the beginning. `evaluated`: the texts that
    /// became code in the recording. `shorten`: what is written once and used once is one statement after it.
    pub fn join_letters(
        &mut self,
        functions: &mut [Function],
        live: Vec<F>,
        evaluated: &HashSet<u32>,
        shorten: &mut dyn FnMut(&mut Self, &mut [Function]) -> Vec<F>,
    ) -> Vec<F> {
        let is_wild = |b: &Block| b.body.iter().any(|s| s.is_wild);
        if functions.iter().flat_map(|one| &one.blocks).any(is_wild) {
            return live; // It could use anything
        }
        let mut mentions = self.mentions_in(functions);
        let mut is_changed = false;
        for (n, k) in every_block(functions) {
            let b = &mut functions[n].blocks[k];
            let are_joined = [self.join_lists(b, &mentions), self.join_sums(b)];
            if are_joined.contains(&true) {
                is_changed = true;
                mentions = self.mentions_in(functions);
            }
        }
        let now = if is_changed { shorten(self, functions) } else { live };
        // Last, because nothing in the program reads these. Every other object that nothing looks at goes.
        let mut mentions = self.mentions_in(functions);
        let mut texts = HashSet::new();
        for (n, k) in every_block(functions) {
            let found = self.texts_of_code(&mut functions[n].blocks[k], &mentions, evaluated);
            if !found.is_empty() {
                texts.extend(found);
                mentions = self.mentions_in(functions);
            }
        }
        if self.drop_unseen(functions, Some(&texts), &now) && texts.is_empty() {
            shorten(self, functions)
        } else {
            now
        }
    }
    fn mentions_in(&mut self, functions: &[Function]) -> Mentions {
        let mut all = Mentions::new();
        for b in functions.iter().flat_map(|one| &one.blocks) {
            let inside = b.body.iter().flat_map(|s| [Some(s.f), Some(s.to), s.flag]).flatten();
            for f in inside.chain(b.end.formulas()) {
                for place in self.inputs(f).iter().filter(|place| self.all.is(**place, Kind::VAR)) {
                    let sum = all.entry(*place).or_default();
                    *sum = sum.saturating_add(self.all.count(f, *place));
                }
            }
        }
        all
    }
    fn constant_lists(&mut self, b: &Block, mentions: &Mentions) -> Vec<ConstantList> {
        let mut out = Vec::new();
        for (n, made) in b.body.iter().enumerate() {
            if !self.all.is(made.to, Kind::VAR) {
                continue;
            }
            let Some(length) = self.length_made(made.f) else { continue };
            let list = made.to;
            let own: Vec<Statement> = b.body[n + 1..].iter().filter(|s| self.count(s.to, list) > 0).cloned().collect();
            if own.is_empty() || own.iter().any(|s| !is_plain(s)) {
                continue;
            }
            let mut values = self.by_number(&own, list, length);
            if values.is_none() && self.all.is(made.f, Kind::FRESH) {
                values = self.pushed(&own, list);
            }
            let Some(values) = values else { continue };
            let in_own = own.iter().fold(1, |sum, s| sum + self.count(s.f, list) + self.count(s.to, list));
            let others = mentions.get(&list).copied().unwrap_or(0).saturating_sub(in_own);
            out.push(ConstantList { list, made: made.clone(), own, others, values });
        }
        out
    }
    /// How long a new list is, `[]` or `new Array(4)`
    fn length_made(&mut self, f: F) -> Option<f64> {
        if self.all.is(f, Kind::FRESH) {
            return Some(0.0).filter(|_| self.all.name(f, 0).as_deref() == Some("array"));
        }
        let of = self.all.part(f, 0).filter(|_| self.all.is(f, Kind::NEW) && self.all.items(f).len() < 3)?;
        if !self.all.is(of, Kind::GLOBAL) || self.all.name(of, 0).as_deref() != Some("Array") {
            return None;
        }
        let length = self.all.part(f, 1).map_or(Some(0.0), |length| self.all.as_number(length))?;
        Some(length).filter(|length| length.fract() == 0.0)
    }
    /// A value that a person can write down
    fn constant_in(&self, f: F) -> Option<Val> {
        let Some(Item::Value(v)) = self.all.value(f) else { return None };
        Some(v).filter(|v| !matches!(v, Val::Other | Val::Object(_) | Val::Cut(_) | Val::Thing(_)))
    }
    fn pushed(&mut self, own: &[Statement], list: F) -> Option<Vec<Val>> {
        let filling = pushes(self, own);
        filling.iter().map(|s| self.constant_in(s.f).filter(|_| s.push == Some(list))).collect()
    }
    /// What is in a list of which every entry was written once, by its number: `t[0] = "a"; t[1] = "b"; t.length = 2`.
    /// Nothing with a gap, a second write or another length.
    fn by_number(&mut self, own: &[Statement], list: F, made: f64) -> Option<Vec<Val>> {
        let mut values: HashMap<usize, Val> = HashMap::new();
        let mut length = None;
        for s in own {
            let (_, key) = self.all.cell(s.to).filter(|(of, _)| *of == list)?;
            let v = self.constant_in(s.f)?;
            match self.all.value(key)? {
                Item::Value(Val::Text(name)) if length.is_none() && self.all.is_word(name, "length") => {
                    length = Some(v);
                }
                Item::Value(Val::Number(n)) if n >= 0.0 && n.fract() == 0.0 => {
                    if values.insert(n as usize, v).is_some() {
                        return None;
                    }
                }
                _ => return None,
            }
        }
        let count = values.len();
        let is_whole = made <= count as f64 && length.is_none_or(|v| matches!(v, Val::Number(n) if n == count as f64));
        if is_whole {
            (0..count).map(|n| values.get(&n).copied()).collect()
        } else {
            None
        }
    }
    fn join_lists(&mut self, b: &mut Block, mentions: &Mentions) -> bool {
        let mut is_changed = false;
        for one in self.constant_lists(b, mentions) {
            if one.others != 1 {
                continue;
            }
            let last = one.own.last().and_then(|last| b.body.iter().position(|s| s.id == last.id));
            let after = last.map_or(0, |last| last + 1);
            let user = (after..b.body.len()).find(|n| self.count(b.body[*n].f, one.list) > 0);
            if let Some(n) = user {
                let f = self.with_text(b.body[n].f, &one);
                if self.count(f, one.list) > 0 {
                    continue;
                }
                b.body[n].f = self.all.fold(f);
                b.body[n].made_of = made_of(&[&one.addresses(), &b.body[n].made_of]);
            } else {
                let mut end = b.end.clone();
                self.end_with_text(&mut end, &one);
                let formulas = end.formulas();
                if formulas.iter().any(|f| self.count(*f, one.list) > 0) || formulas == b.end.formulas() {
                    continue;
                }
                let (End::Choice { made_of: from, .. } | End::Last(super::Last { made_of: from, .. })) = &mut end;
                *from = made_of(&[&one.addresses(), from]);
                b.end = end;
            }
            b.body.retain(|s| !one.is_own(s));
            is_changed = true;
        }
        is_changed
    }
    fn end_with_text(&mut self, end: &mut End, one: &ConstantList) {
        match end {
            End::Choice { test, yes, no, .. } => {
                let f = self.with_text(*test, one);
                *test = self.all.fold(f);
                self.end_with_text(yes, one);
                self.end_with_text(no, one);
            }
            End::Last(last) => {
                if let Some(f) = last.returns {
                    let f = self.with_text(f, one);
                    last.returns = Some(self.all.fold(f));
                }
            }
        }
    }
    /// The formula with the text instead of `list.join()`, and with the values as arguments instead of
    /// `String.fromCharCode.apply(null, list)`
    fn with_text(&mut self, f: F, one: &ConstantList) -> F {
        self.all.change(f, |all, g| {
            if !all.is(g, Kind::CALL) {
                return g;
            }
            let name = all.name(g, 0);
            let count = all.items(g).len();
            if name.as_deref() == Some("join") && all.part(g, 1) == Some(one.list) && count <= 3 {
                let by = match all.part(g, 2).map(|by| all.value(by)) {
                    None | Some(Some(Item::Value(Val::Undefined))) => vec![u16::from(b',')],
                    Some(Some(Item::Value(v))) => {
                        let n = all.text_of_value(v);
                        all.texts.units(n).to_vec()
                    }
                    _ => return g,
                };
                let mut out = Vec::new();
                for (n, v) in one.values.iter().enumerate() {
                    out.extend(by.iter().filter(|_| n > 0));
                    if !matches!(v, Val::Undefined | Val::Null) {
                        let n = all.text_of_value(*v);
                        out.extend_from_slice(all.texts.units(n));
                    }
                }
                let text = all.text_of(&out);
                return all.constant(Val::Text(text));
            }
            if name.as_deref() != Some("apply") || count != 4 || all.part(g, 3) != Some(one.list) {
                return g;
            }
            let Some((owner, key)) = all.part(g, 1).and_then(|callee| all.cell(callee)) else { return g };
            let Some(Item::Value(Val::Text(name))) = all.value(key) else { return g };
            if !all.is_word(name, "fromCharCode") && !all.is_word(name, "fromCodePoint") {
                return g;
            }
            let mut items = vec![Item::Value(Val::Text(name)), Item::Formula(owner)];
            items.extend(one.values.iter().map(|v| Item::Formula(all.constant(*v))));
            all.make_as(Kind::CALL, &items)
        })
    }
    fn is_text(&self, f: F) -> bool {
        matches!(self.all.value(f), Some(Item::Value(Val::Text(_)))) && self.all.items(f).len() == 1
    }
    /// `x = y + "a"` and later `x += "b"`, if nothing in between asks for x or changes what it is made of
    fn join_sums(&mut self, b: &mut Block) -> bool {
        let mut is_changed = false;
        let mut n = 0;
        while n < b.body.len() {
            let first = b.body[n].clone();
            let is_sum = |places: &Self, f: F| {
                places.all.is(f, Kind::ADD) && places.all.part(f, 1).is_some_and(|by| places.is_text(by))
            };
            if !is_plain(&first) || !self.is_text(first.f) && !is_sum(self, first.f) {
                n += 1;
                continue;
            }
            let mut is_joined = false;
            for k in n + 1..b.body.len() {
                let s = b.body[k].clone();
                if !is_plain(&s) {
                    break;
                }
                if s.to == first.to && is_sum(self, s.f) && self.all.part(s.f, 0) == Some(first.to) {
                    let f = self.all.swap(s.f, first.to, first.f, false);
                    b.body[k].f = self.all.fold(f);
                    b.body[k].made_of = made_of(&[&first.made_of, &s.made_of]);
                    b.body.remove(n);
                    is_joined = true;
                    break;
                }
                let is_touched = self.reads(s.to, s.f, first.to)
                    || self.is_stale(s.f, first.to, first.f)
                    || self.changes(s.to, first.to, Some(s.f));
                // An object has its names in the order in which they were written.
                let is_seen = |place: F| self.all.is(place, Kind::CELL) && !self.is_own(place);
                let is_shown = is_seen(first.to) && is_seen(s.to);
                if is_touched || is_shown || self.is_stale(first.f, s.to, s.f) || self.is_stale(first.to, s.to, s.f) {
                    break;
                }
            }
            is_changed |= is_joined;
            n += usize::from(!is_joined);
        }
        is_changed
    }
    /// A list that the program fills and never reads. If the recording has a text of just these letters that became
    /// code, that is what the list was for: the interpreter joined it and made a handler out of it. Gives the
    /// statements that stand for them then.
    fn texts_of_code(&mut self, b: &mut Block, mentions: &Mentions, evaluated: &HashSet<u32>) -> Vec<u32> {
        let mut out = Vec::new();
        for one in self.constant_lists(b, mentions) {
            let mut units = Vec::new();
            for v in &one.values {
                let Val::Text(n) = v else {
                    units.clear();
                    break;
                };
                units.extend_from_slice(self.all.texts.units(*n));
            }
            let text = self.all.text_of(&units);
            let is_all_text = one.values.iter().all(|v| matches!(v, Val::Text(_)));
            if one.others > 0 || !is_all_text || !evaluated.contains(&text) {
                continue;
            }
            let f = self.all.constant(Val::Text(text));
            b.body.retain(|s| s.id == one.made.id || !one.is_own(s));
            if let Some(s) = b.body.iter_mut().find(|s| s.id == one.made.id) {
                let made_of = one.addresses();
                *s = Statement { f, is_kept: false, flag: None, runs: None, made_of, ..one.made.clone() };
                out.push(s.id);
            }
        }
        out
    }
}
fn is_plain(s: &Statement) -> bool {
    s.is_plain() && !s.is_wild
}
fn every_block(functions: &[Function]) -> Vec<(usize, usize)> {
    functions.iter().enumerate().flat_map(|(n, one)| (0..one.blocks.len()).map(move |k| (n, k))).collect()
}
