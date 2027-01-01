//! What a place holds all the time stands in the code itself, and a question that always has the same answer goes. The
//! same as settle() and usedOtherwise() of src/decompile.js and withoutKnownMethods() of src/known-methods.js.

use super::places::Places;
use super::{Block, End, Function, Statement};
use crate::formula::builtin::has_method;
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::value::Val;
use std::collections::{HashMap, HashSet};

type Value<'a> = dyn FnMut(&mut Formulas, F) -> Option<Val> + 'a;

/// All that the statements write to
pub fn written_in(functions: &[Function]) -> HashSet<F> {
    functions.iter().flat_map(|one| &one.blocks).flat_map(|b| &b.body).map(|s| s.to).collect()
}

fn swap_end(end: &mut End, swap: &mut impl FnMut(F) -> F) {
    match end {
        End::Choice { test, yes, no, .. } => {
            *test = swap(*test);
            swap_end(yes, swap);
            swap_end(no, swap);
        }
        End::Last(last) => last.returns = last.returns.map(swap),
    }
}
/// All formulas in some code, each once, in the order in which the code has them
fn used_in(all: &Formulas, functions: &[Function]) -> Vec<F> {
    let mut seen = HashSet::new();
    let mut found = Vec::new();
    for b in functions.iter().flat_map(|one| &one.blocks) {
        let written = b.body.iter().flat_map(|s| [Some(s.f), Some(s.to), s.flag]).flatten();
        for f in written.chain(b.end.formulas()) {
            let mut open = vec![f];
            while let Some(one) = open.pop() {
                if seen.insert(one) {
                    found.push(one);
                    let parts: Vec<F> = all.parts(one).collect();
                    open.extend(parts.into_iter().rev());
                }
            }
        }
    }
    found
}
/// `live`: the places that have to be right at the beginning. `know` says what one of them always holds. That stands
/// in the code itself then, unless the place gets another value later. It gets the code as it was. Gives whether there
/// was one.
pub fn settle(
    all: &mut Formulas,
    functions: &mut [Function],
    live: &[F],
    know: &mut dyn FnMut(&mut Formulas, &[Function], F) -> Option<F>,
) -> bool {
    let written = written_in(functions);
    let mut names = HashMap::new();
    for f in used_in(all, functions).into_iter().filter(|f| live.contains(f) && !written.contains(f)) {
        // `table[x % 3][0]`: which place that is changes with x, whatever lay there in the beginning.
        if crate::repairs::are_on() && all.walk(f).iter().any(|g| written.contains(g)) {
            continue;
        }
        names.extend(know(all, functions, f).map(|known| (f, known)));
    }
    if names.is_empty() {
        return false;
    }
    let mut swap = |f: F| {
        let known = all.change(f, |_, g| names.get(&g).copied().unwrap_or(g));
        all.fold(known)
    };
    for b in functions.iter_mut().flat_map(|one| &mut one.blocks) {
        for s in &mut b.body {
            s.f = swap(s.f);
            s.to = swap(s.to);
        }
        swap_end(&mut b.end, &mut swap);
    }
    true
}

/// The objects that some code does more with than to look into them, under any name: it writes to them, deletes from
/// them, gives them another name or hands them to a call, `sort(list)`. `at_start`: what lay there. Nothing if one
/// statement could do anything.
pub fn used_otherwise(all: &mut Formulas, functions: &[Function], at_start: &mut Value) -> Option<HashSet<u32>> {
    let blocks = || functions.iter().flat_map(|one| &one.blocks);
    if blocks().flat_map(|b| &b.body).any(|s| s.is_wild) {
        return None;
    }
    let mut asked = HashSet::new();
    let mut ids = HashSet::new();
    let mut used = |all: &mut Formulas, f: F| {
        let is_place = matches!(all.kind(f), Kind::VAR | Kind::CELL | Kind::OBJECT);
        if is_place && asked.insert(f) {
            if let Some(Val::Object(id) | Val::Cut(id)) = at_start(all, f) {
                ids.insert(id);
            }
        }
    };
    for b in blocks() {
        let written = b.body.iter().flat_map(|s| [Some(s.f), Some(s.to), s.flag]).flatten();
        for f in written.chain(b.end.formulas()) {
            used(all, f);
            for g in all.within(f) {
                // Looking into it is all that is allowed.
                let looks = usize::from(all.is(g, Kind::CELL));
                for item in all.items(g)[looks..].to_vec() {
                    if let Item::Formula(part) = item {
                        used(all, part);
                    }
                }
            }
        }
        for s in &b.body {
            if let Some((list, _)) = all.cell(s.to) {
                used(all, list);
            }
        }
    }
    Some(ids)
}

/// A VM that calls a method often looks whether it is there: `f = Math.imul; if (f) x = f.call(Math, x, 31);`. The
/// language always has it, so nothing is asked.
struct Methods<'a, 'b, 'c> {
    places: &'a mut Places<'b>,
    is_text: &'a mut dyn FnMut(&mut Formulas, F) -> bool,
    leave: &'a mut (dyn FnMut(&mut Formulas, F, f64) + 'c),
    is_found: bool,
}
impl Methods<'_, '_, '_> {
    fn is_touched(&mut self, s: &Statement, f: F) -> bool {
        s.is_wild
            || s.runs.is_some()
            || self.places.changes(s.to, f, Some(s.f))
            || s.flag.is_some_and(|flag| self.places.changes(flag, f, None))
    }
    /// What a place got before a statement of this block, or the formula itself. Nothing if it is not known.
    fn held(&mut self, body: &[Statement], f: F) -> Option<F> {
        if !matches!(self.places.all.kind(f), Kind::VAR | Kind::CELL) {
            return Some(f);
        }
        let Some(at) = body.iter().rposition(|s| self.is_touched(s, f)) else { return Some(f) };
        let s = &body[at];
        if s.to != f || s.flag.is_some() || s.runs.is_some() || s.is_wild {
            return None;
        }
        let Some((holder, key)) = self.places.all.cell(s.f) else { return Some(s.f) };
        let holder = self.held(&body[..at], holder)?;
        Some(self.places.all.make_as(Kind::CELL, &[Item::Formula(holder), Item::Formula(key)]))
    }
    /// Whether it is a method that the language has in an object of its own, or in every text
    fn is_always(&mut self, f: F) -> bool {
        let Some((holder, key)) = self.places.all.cell(f) else { return false };
        let Some(Item::Value(Val::Text(name))) = self.places.all.value(key) else { return false };
        let name = self.places.all.written(name);
        if self.places.all.is(holder, Kind::GLOBAL) {
            return self.places.all.name(holder, 0).is_some_and(|holder| has_method(&holder, &name));
        }
        (self.is_text)(self.places.all, holder) && has_method("", &name)
    }
    fn settled(&mut self, body: &[Statement], pc: f64, end: &End) -> End {
        let End::Choice { test, yes, no, made_of } = end else { return end.clone() };
        if let Some(f) = self.held(body, *test) {
            if self.is_always(f) {
                self.is_found = true;
                (self.leave)(self.places.all, f, pc);
                return self.settled(body, pc, yes);
            }
        }
        let yes = Box::new(self.settled(body, pc, yes));
        let no = Box::new(self.settled(body, pc, no));
        End::Choice { test: *test, yes, no, made_of: made_of.clone() }
    }
}
impl Places<'_> {
    /// Takes the questions out of the blocks of one function whose answer is a method that is always there. `is_text`
    /// says whether a formula is a text for sure. `leave(f, pc)` is told each of them. Gives whether there was one.
    pub fn without_known_methods(
        &mut self,
        blocks: &mut [Block],
        is_text: &mut dyn FnMut(&mut Formulas, F) -> bool,
        leave: &mut dyn FnMut(&mut Formulas, F, f64),
    ) -> bool {
        let mut methods = Methods { places: self, is_text, leave, is_found: false };
        for b in blocks {
            b.end = methods.settled(&b.body, b.pc, &b.end);
        }
        methods.is_found
    }
}
