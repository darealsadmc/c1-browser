//! Objects that an instruction makes for itself and nobody finds again, such as the iterator with which V8 takes a list
//! apart and what its next() gives. What was read through them stands in the formulas already, so neither making them
//! nor writing into them is anything that the program does.

use super::{formulas_of, shapes_of, State};
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::lifted::{Called, Effect, Ends, Form, Forms, Id, Lifted, Sorted};
use crate::value::Val;
use std::collections::HashMap;
use std::rc::Rc;

/// What is left of a form: which of its effects and calls, and the same with other numbers for the calls
struct Left {
    form: Rc<Form>,
    effects: Vec<bool>,
    calls: Vec<bool>,
}

fn is_making(all: &Formulas, f: F) -> bool {
    let word = if let Some(Item::Value(Val::Text(word))) = all.item(f, 0) { Some(word) } else { None };
    all.is(f, Kind::ITERATOR) || all.is(f, Kind::FRESH) && word.is_some_and(|word| all.is_word(word, "object"))
}
/// The calls of which a formula has the result
fn results_in(all: &Formulas, f: F) -> impl Iterator<Item = usize> + '_ {
    let is_result = |g: &F| matches!(all.kind(*g), Kind::RESULT | Kind::THREW);
    all.walk(f).into_iter().filter(is_result).filter_map(|g| all.offset(g)).map(|n| n as usize)
}
fn result_of(all: &Formulas, f: F) -> Option<usize> {
    all.offset(f).filter(|_| all.is(f, Kind::RESULT)).map(|n| n as usize)
}

/// Takes them out of all instructions in which V8 went through a list.
pub fn drop_unused(all: &mut Formulas, lifted: &mut Lifted) {
    let has_iterator = |form: &Form| form.calls.iter().any(|call| all.is(call.f, Kind::ITERATOR));
    let stretches = || lifted.steps.iter().flat_map(|step| &step.stretches);
    if !crate::repairs::are_on() || !stretches().any(|s| has_iterator(&s.form)) {
        return;
    }
    let (shapes, _) = shapes_of(lifted);
    let state = State::of(all, &shapes, lifted);
    // Which list an iterator goes through is only worth a word if another instruction asks for it.
    let is_asked = |f: F| {
        let is_it = |g: &F| all.is(*g, Kind::CELL) && is_list(all, all.part(*g, 1)) && !is_made(all, all.part(*g, 0));
        all.walk(f).iter().any(is_it)
    };
    let has_list = shapes.iter().flat_map(formulas_of).any(is_asked);
    drop(shapes);
    let keeps = |kind: Id, e: &Effect| match e.variable {
        Some(crate::lifted::Place::Variable(name)) => state.has(kind, name),
        _ => true,
    };
    let mut known: HashMap<(Id, *const Form), Option<Left>> = HashMap::new();
    let mut forms = Forms::default();
    let mut numbers: HashMap<(usize, usize), Vec<bool>> = HashMap::new();
    for (n, step) in lifted.steps.iter_mut().enumerate() {
        for (part, s) in step.stretches.iter_mut().enumerate() {
            let left = known.entry((step.kind, Rc::as_ptr(&s.form))).or_insert_with(|| {
                let has_iterator = s.form.calls.iter().any(|call| all.is(call.f, Kind::ITERATOR));
                if has_iterator {
                    left_of(all, &s.form, &mut forms, has_list, |e| keeps(step.kind, e))
                } else {
                    None
                }
            });
            let Some(Left { form, effects, calls }) = left else { continue };
            let is_left = |all: &[bool]| all.to_vec().into_iter();
            let written = s.written.iter().zip(is_left(effects)).filter(|(_, is)| *is).map(|(one, _)| *one);
            let gave = s.gave.iter().zip(is_left(calls)).filter(|(_, is)| *is).map(|(one, _)| one.clone());
            let (written, gave) = (written.collect(), gave.collect());
            let said: Vec<(F, Val)> = s.known.iter().copied().collect();
            let said = said.into_iter().filter_map(|(f, v)| Some((renumbered(all, f, calls)?, v)));
            s.known = Sorted::new(said.collect());
            (s.written, s.gave, s.form) = (written, gave, form.clone());
            numbers.insert((n, part), calls.clone());
        }
    }
    for caller in lifted.runs.iter_mut().filter_map(|run| run.caller.as_mut()) {
        let Some(calls) = caller.step.and_then(|step| numbers.get(&(step, caller.stretch))) else { continue };
        caller.call = calls[..caller.call.min(calls.len())].iter().filter(|is| **is).count();
    }
}
/// The same formula where some calls are gone. Nothing if it has the result of one of these
fn renumbered(all: &mut Formulas, f: F, calls: &[bool]) -> Option<F> {
    if results_in(all, f).any(|n| !calls.get(n).copied().unwrap_or(true)) {
        return None;
    }
    Some(all.change(f, |all, g| {
        let kind = all.kind(g);
        let Some(n) = all.offset(g).filter(|_| matches!(kind, Kind::RESULT | Kind::THREW)) else { return g };
        let gone = calls.iter().take(n as usize).filter(|is| !**is).count();
        all.make_as(kind, &[Item::Value(Val::Number(n - gone as f64))])
    }))
}
fn is_list(all: &Formulas, key: Option<F>) -> bool {
    matches!(key.and_then(|key| all.item(key, 0)), Some(Item::Value(Val::Text(name))) if all.is_word(name, "list"))
}
fn is_made(all: &Formulas, object: Option<F>) -> bool {
    object.is_some_and(|object| all.is(object, Kind::RESULT))
}
/// `has_list`: whether the list of an iterator is asked for by others
fn left_of(
    all: &mut Formulas,
    form: &Form,
    forms: &mut Forms,
    has_list: bool,
    keeps: impl Fn(&Effect) -> bool,
) -> Option<Left> {
    let is_idle = |all: &Formulas, e: &Effect| {
        let object = e.target.filter(|(_, key)| !has_list && is_list(all, Some(*key))).map(|(object, _)| object);
        let made = object.and_then(|object| result_of(all, object)).and_then(|n| form.calls.get(n));
        made.is_some_and(|call| all.is(call.f, Kind::ITERATOR))
    };
    let idle: Vec<bool> = form.effects.iter().map(|e| is_idle(all, e)).collect();
    let mut is_used: Vec<bool> = form.calls.iter().map(|call| !is_making(all, call.f)).collect();
    let into = |all: &Formulas, e: &Effect| e.target.and_then(|(object, _)| result_of(all, object));
    let mut open: Vec<F> = form.conditions.iter().map(|(f, _)| *f).chain(form.next).chain(form.here).collect();
    open.extend(if let Ends::Returns(f) = form.ends { Some(f) } else { None });
    open.extend(form.calls.iter().zip(&is_used).filter(|(_, is)| **is).map(|(call, _)| call.f));
    let others = || form.effects.iter().zip(&idle).filter(|(_, idle)| !**idle).map(|(e, _)| e);
    for e in others().filter(|e| keeps(e) && into(all, e).is_none_or(|n| is_used[n])) {
        open.extend([Some(e.f), e.target.map(|t| t.0), e.target.map(|t| t.1)].into_iter().flatten());
    }
    while let Some(f) = open.pop() {
        for n in results_in(all, f).collect::<Vec<_>>() {
            if std::mem::replace(is_used.get_mut(n)?, true) {
                continue;
            }
            open.push(form.calls[n].f);
            for e in others().filter(|e| into(all, e) == Some(n)) {
                open.extend([Some(e.f), e.target.map(|t| t.1)].into_iter().flatten());
            }
        }
    }
    if is_used.iter().all(|is| *is) && !idle.contains(&true) {
        return None;
    }
    let calls = is_used;
    let before = |n: usize| calls.iter().take(n).filter(|is| **is).count();
    let (mut effects, mut left) = (Vec::new(), Vec::new());
    for (e, is_idle) in form.effects.iter().zip(&idle) {
        let target = match e.target {
            Some((object, key)) => renumbered(all, object, &calls).zip(renumbered(all, key, &calls)).map(Some),
            None => Some(None),
        };
        // One that has something of them is an effect on them, or a variable that nobody reads.
        let now = target.zip(renumbered(all, e.f, &calls)).filter(|_| !is_idle);
        effects.push(now.is_some());
        left.extend(now.map(|(target, f)| Effect { target, f, since: before(e.since), ..*e }));
    }
    let mut same = |f: F| renumbered(all, f, &calls);
    let left = Form {
        at: form.at,
        path: form.path,
        conditions: form.conditions.iter().map(|(f, answer)| Some((same(*f)?, *answer))).collect::<Option<_>>()?,
        effects: left,
        calls: {
            let used = form.calls.iter().zip(&calls).filter(|(_, is)| **is);
            used.map(|(call, _)| Some(Called { f: same(call.f)?, ..*call })).collect::<Option<_>>()?
        },
        next: form.next.map(|f| same(f).unwrap_or(f)),
        ends: if let Ends::Returns(f) = form.ends { Ends::Returns(same(f)?) } else { form.ends },
        here: form.here.map(|f| same(f).unwrap_or(f)),
        aliases: form.aliases.iter().filter_map(|one| Some(crate::lifted::Alias { f: same(one.f)?, ..*one })).collect(),
    };
    Some(Left { form: forms.share(left), effects, calls })
}
