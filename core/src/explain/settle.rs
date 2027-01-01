//! Sorts the stretches into ways, and finds the shapes that predict every step of their way. Shapes that went the same
//! way through the same handler are candidates for one another.

use super::memory::{Memory, Now};
use super::{formulas_of, Shape, State};
use crate::formula::kind::Kind;
use crate::formula::{Formulas, F};
use crate::lifted::{is_it, Ends, Id, Lifted, Place, Seen, Step, Stretch};
use crate::repairs;
use crate::value::Val;
use std::collections::{HashMap, HashSet};

pub struct Way {
    pub opcode: Id,
    pub at: Id,
    pub path: Id,
    pub split: Vec<(F, bool)>,
    /// How it ended. What it gave is no part of it.
    pub ending: Ends,
    pub count: usize,
    pub aliases: Vec<Alias>,
    /// A shape, and at how many steps something in it was not known
    pub candidates: Vec<(usize, usize)>,
}
#[derive(Clone)]
pub struct Alias {
    pub f: F,
    pub was_yes: bool,
    pub was_no: bool,
    pub is_over: bool,
    pub is_read: bool,
    pub is_of_address: bool,
}
impl Way {
    /// Whether two operands name the same place, or where it stands, made a difference, or can have.
    fn doubts(&self) -> impl Iterator<Item = &Alias> {
        self.aliases.iter().filter(|alias| alias.was_yes && alias.was_no)
    }
    /// Whether it asked something else where a read found what was written just before: `r[a] = x; if (r[b]) …`. That
    /// both questions had one answer in all steps says nothing about another input. The same holds for what it gave to
    /// calls, and for what it wrote over again.
    fn asks_apart(&self, all: &Formulas, shapes: &[Shape]) -> bool {
        let Some(((first, _), others)) = self.candidates.split_first() else { return false };
        let seen = |s: &Shape| s.effects.iter().filter(|e| e.is_seen != Seen::No).map(|e| e.f).collect::<Vec<F>>();
        let is_other = |a: &Shape, b: &Shape| a.conditions != b.conditions || a.calls != b.calls || seen(a) != seen(b);
        let read: Vec<Option<F>> =
            self.doubts().filter(|alias| alias.is_read).map(|alias| all.part(alias.f, 0)).collect();
        // `r[a] = x; r[b] = x; y = r[c]` found one of the two each time, and nobody saw what it finds otherwise.
        let is_either = |key: &F| {
            let is_cell = |g: &F| all.is(*g, Kind::CELL) && all.part(*g, 1) == Some(*key);
            read.iter().filter(|one| **one == Some(*key)).count() > 1
                && !formulas_of(&shapes[*first]).into_iter().any(|f| all.within(f).iter().any(is_cell))
        };
        !read.is_empty() && others.iter().any(|(n, _)| is_other(&shapes[*n], &shapes[*first]))
            || read.iter().flatten().any(is_either)
    }
    fn is_open(&self) -> bool {
        !self.candidates.iter().any(|(_, open)| *open == 0)
    }
}
type Look = (Id, Id, Id, Ends, Vec<(F, bool)>);

/// All ways that there ever were, and those that count, in their order
#[derive(Default)]
struct Ways {
    all: Vec<Way>,
    known: HashMap<Look, usize>,
    order: Vec<usize>,
}
/// `end` stands for whatever it gave.
pub(crate) fn ending_of(ends: Ends) -> Ends {
    if matches!(ends, Ends::Returns(_)) {
        Ends::Returns(0)
    } else {
        ends
    }
}
impl Ways {
    fn add(&mut self, step: &Step, s: &Stretch, shape: usize, split: Vec<(F, bool)>) -> usize {
        let ending = ending_of(s.ends);
        let look = (step.kind, s.at, s.path, ending, split);
        let n = self.known.get(&look).copied().unwrap_or_else(|| {
            let (opcode, at, path, split) = (step.kind, s.at, s.path, look.4.clone());
            let (aliases, candidates) = (Vec::new(), Vec::new());
            self.all.push(Way { opcode, at, path, split, ending, count: 0, aliases, candidates });
            self.order.push(self.all.len() - 1);
            self.known.insert(look, self.all.len() - 1);
            self.all.len() - 1
        });
        let way = &mut self.all[n];
        way.count += 1;
        match way.candidates.iter_mut().find(|(one, _)| *one == shape) {
            Some((_, open)) => *open = 0,
            None => way.candidates.push((shape, 0)),
        }
        for alias in &s.aliases {
            let at = way.aliases.iter().position(|one| one.f == alias.f).unwrap_or_else(|| {
                let f = alias.f;
                let is_of_address = alias.is_of_address;
                let (was_yes, was_no, is_over, is_read) = (false, false, false, false);
                way.aliases.push(Alias { f, was_yes, was_no, is_over, is_read, is_of_address });
                way.aliases.len() - 1
            });
            let one = &mut way.aliases[at];
            one.was_yes |= alias.answer;
            one.was_no |= !alias.answer;
            one.is_over |= alias.is_over;
            one.is_read |= alias.is_read;
        }
        n
    }
}

/// `of`: the shape of each stretch, one behind the other
pub fn settle(all: &mut Formulas, lifted: &Lifted, shapes: &[Shape], of: &[usize], state: &State) -> Vec<Way> {
    let mut ways = Ways::default();
    let stretches = || lifted.steps.iter().flat_map(|step| step.stretches.iter().map(move |s| (step, s)));
    let mut way_of: Vec<usize> = Vec::with_capacity(of.len());
    for ((step, s), shape) in stretches().zip(of) {
        way_of.push(ways.add(step, s, *shape, Vec::new()));
    }
    let asks_apart: Vec<bool> = ways.all.iter().map(|way| repairs::are_on() && way.asks_apart(all, shapes)).collect();
    predict_all(all, lifted, shapes, state, &mut ways.all, &way_of, |_| true);
    // Where nothing predicts every step, it can matter whether two operands name the same place: then these are two
    // ways.
    let is_failed = |way: &Way| way.is_open() && way.doubts().next().is_some();
    let failed: HashSet<usize> =
        ways.order.iter().copied().filter(|n| asks_apart[*n] || is_failed(&ways.all[*n])).collect();
    if !failed.is_empty() {
        ways.known.retain(|_, n| !failed.contains(n));
        ways.order.retain(|n| !failed.contains(n));
        let mut parts: HashMap<usize, HashSet<usize>> = HashMap::new();
        let mut whole: Vec<Option<usize>> = vec![None; of.len()];
        for (n, ((step, s), shape)) in stretches().zip(of).enumerate() {
            let before = way_of[n];
            if !failed.contains(&before) {
                continue;
            }
            let answer = |f: F| s.aliases.iter().rev().find(|alias| alias.f == f).map(|alias| (f, alias.answer));
            let split = ways.all[before].doubts().filter_map(|alias| answer(alias.f)).collect();
            way_of[n] = ways.add(step, s, *shape, split);
            whole[n] = Some(before);
            parts.entry(before).or_default().insert(way_of[n]);
        }
        predict_all(all, lifted, shapes, state, &mut ways.all, &way_of, |n| whole[n].is_some());
        // One that a formula fits, but for what nobody can tell, is only taken apart if that explains all of it.
        let mut wholes: Vec<usize> = parts.keys().copied().collect();
        wholes.sort_unstable();
        for before in wholes {
            let is_back = !asks_apart[before]
                && !ways.all[before].candidates.is_empty()
                && parts[&before].iter().any(|part| ways.all[*part].is_open());
            if is_back {
                ways.order.retain(|n| !parts[&before].contains(n));
                ways.order.push(before);
            }
        }
    }
    let mut left: Vec<Option<Way>> = ways.all.into_iter().map(Some).collect();
    ways.order.into_iter().filter_map(|n| left[n].take()).collect()
}

/// One pass over the run, in which each candidate has to predict every step of its way
fn predict_all(
    all: &mut Formulas,
    lifted: &Lifted,
    shapes: &[Shape],
    state: &State,
    ways: &mut [Way],
    way_of: &[usize],
    is_asked: impl Fn(usize) -> bool,
) {
    let mut memories: Vec<Memory> = vec![Memory::default(); lifted.runs.len()];
    let mut n = 0;
    for step in &lifted.steps {
        let memory = &mut memories[step.run];
        for s in &step.stretches {
            memory.found(&s.reads);
            if is_asked(n) {
                let has_thrown = s.conditions.iter().any(|(f, _)| all.is(*f, Kind::THREW));
                let real = written_by(state, step, s);
                let now = Now { memory, lifted, step, stretch: s, has_thrown };
                ways[way_of[n]].candidates.retain_mut(|(shape, open)| {
                    let verdict = predicts(all, &shapes[*shape], now, &real);
                    *open += usize::from(verdict.is_none());
                    verdict != Some(false)
                });
            }
            after(memory, lifted, step, s, state);
            n += 1;
        }
    }
}
/// What a stretch really wrote, without scratch paper
pub(crate) fn written_by(state: &State, step: &Step, s: &Stretch) -> HashMap<Place, Val> {
    s.effects().filter(|e| state.keeps(step.kind, e)).map(|e| (e.place, e.v)).collect()
}
/// The memory behind a stretch
pub(crate) fn after(memory: &mut Memory, lifted: &Lifted, step: &Step, s: &Stretch, state: &State) {
    memory.places.extend(written_by(state, step, s));
    memory.places.extend(s.aside.iter().copied());
    if let Some(pc) = lifted.runs[step.run].pc {
        memory.places.remove(&Place::Variable(pc));
    }
}
/// Whether a condition had this answer
pub(crate) fn is_met(all: &mut Formulas, (f, answer): (F, bool), now: &mut Now) -> bool {
    all.evaluate(f, now).is_some_and(|v| (v.is_ref() || all.texts.truth(v)) == answer)
}

/// Whether it says what happened, or nothing when something in it cannot be worked out
pub(crate) fn predicts(all: &mut Formulas, shape: &Shape, mut now: Now, real: &HashMap<Place, Val>) -> Option<bool> {
    for (f, answer) in &shape.conditions {
        let v = all.evaluate(*f, &mut now)?;
        if (v.is_ref() || all.texts.truth(v)) != *answer {
            return Some(false);
        }
    }
    let is_number = |v: Val, n: f64| matches!(v, Val::Number(x) if x == n);
    if let (Some(f), Some(next)) = (shape.next, now.step.next) {
        if all.evaluate(f, &mut now).is_some_and(|v| !is_number(v, next)) {
            return Some(false);
        }
    }
    // The recording says what a read behind a call gave, and the formula which entry that was.
    for (n, f) in shape.calls.iter().enumerate() {
        let call = now.stretch.calls().nth(n);
        let Some((_, key)) = all.cell(*f).filter(|_| !call.is_some_and(|call| call.marks.is_tried)) else { continue };
        let Some(key) = all.evaluate(key, &mut now).map(|key| all.settled(key)) else { continue };
        if !call.and_then(|call| call.key).is_some_and(|is| is_it(is, key)) {
            return Some(false);
        }
    }
    if let Some(here) = shape.here {
        let v = all.evaluate(here, &mut now);
        let is_there = match (v, now.stretch.to) {
            (Some(v), Some(to)) => is_number(v, to),
            (Some(Val::Undefined), None) => true,
            _ => false,
        };
        if !is_there {
            return Some(false);
        }
    }
    let mut said: HashMap<Option<Place>, (Option<Val>, F)> = HashMap::new();
    let mut lost = 0; // Written to a place that is not known
    for e in &shape.effects {
        let v = all.evaluate(e.f, &mut now).map(|v| all.settled(v));
        let Some((object, key)) = e.target else {
            said.insert(Some(e.place), (v, e.f));
            continue;
        };
        match (all.evaluate(object, &mut now), all.evaluate(key, &mut now)) {
            (Some(object), Some(key)) => {
                said.insert(Place::of(all, object, key), (v, e.f));
            }
            _ => lost += 1,
        }
    }
    if said.len() > real.len() || said.len() + lost < real.len() {
        return Some(false);
    }
    let mut is_open = lost > 0;
    for (place, (v, f)) in said {
        let Some(is) = place.and_then(|place| real.get(&place)) else { return Some(false) };
        match v {
            None => is_open = true,
            // What was written to an unknown place later may have been this one.
            Some(v) if lost == 0 && !is_it(*is, v) && !is_named_function(all, now.lifted, f, [*is, v]) => {
                return Some(false)
            }
            Some(_) => {}
        }
    }
    if is_open {
        None
    } else {
        Some(true)
    }
}
/// Whether the formula names a function of the script, and both values are that function. What names it is its text, and
/// each time a handler comes by there it makes another object of it.
fn is_named_function(all: &Formulas, lifted: &Lifted, f: F, [is, said]: [Val; 2]) -> bool {
    let kind = |v: Val| match v {
        Val::Object(id) => lifted.kinds.get(&id).filter(|kind| all.is_word(kind.what, "function")),
        _ => None,
    };
    let is_one = || kind(is).zip(kind(said)).is_some_and(|(is, said)| is.about == said.about);
    repairs::are_on() && all.is(f, Kind::OBJECT) && is_one()
}
