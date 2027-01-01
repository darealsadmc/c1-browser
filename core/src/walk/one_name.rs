//! An interpreter hands its state from function to function, so one object has many names: `f4.r0`, `f11.a0`, `f20.a0`.
//! Each of them gets the name of a variable that holds this object during the whole run and is never written, if it
//! held nothing else in any step, and if it was only handed on: `current = lists[x]` can find another list next time.
//! The same as src/one-name.js.

use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::lifted::{each_once, is_it, Alias, Called, Effect, Ends, Form, Forms, Id, Place, Sorted, Step, Stretch};
use crate::value::Val;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

/// What a variable held in each run: an object, or nothing if there were several things
struct Held {
    place: Place,
    by_run: HashMap<usize, Option<Val>>,
}
impl Held {
    fn see(&mut self, run: usize, v: Val) {
        let v = Some(v).filter(|v| v.is_ref());
        let was = self.by_run.entry(run).or_insert(v);
        if !are_same(*was, v) {
            *was = None;
        }
    }
    fn is_one(&self) -> bool {
        self.by_run.values().all(Option::is_some)
    }
    fn is_in(&self, home: &Held) -> bool {
        self.by_run.iter().all(|(run, v)| home.by_run.get(run).is_some_and(|other| are_same(*other, *v)))
    }
}
fn are_same(a: Option<Val>, b: Option<Val>) -> bool {
    matches!((a, b), (Some(a), Some(b)) if is_it(a, b))
}
/// The variables of a lift, in the order in which they were met
#[derive(Default)]
struct Variables {
    at: HashMap<Id, usize>,
    all: Vec<(Id, Held)>,
    /// What was put into each of them: another variable, or nothing for anything else
    written: HashMap<Id, HashSet<Option<Id>>>,
}
impl Variables {
    fn held(&mut self, name: Id, place: Place) -> &mut Held {
        let at = *self.at.entry(name).or_insert(self.all.len());
        if at == self.all.len() {
            self.all.push((name, Held { place, by_run: HashMap::new() }));
        }
        &mut self.all[at].1
    }
    fn of(&self, name: Id) -> &Held {
        &self.all[self.at[&name]].1
    }
}

fn variable_in(all: &Formulas, f: F) -> Option<Id> {
    match all.item(f, 0) {
        Some(Item::Value(Val::Text(name))) if all.is(f, Kind::VAR) => Some(name),
        _ => None,
    }
}
fn variable(all: &mut Formulas, name: Id) -> F {
    all.make_as(Kind::VAR, &[Item::Value(Val::Text(name))])
}
/// `f4.r0`: a register or a parameter of a function
fn is_register(all: &mut Formulas, name: Id) -> bool {
    let [0x66, rest @ ..] = all.texts.units(name) else { return false };
    let digits = rest.iter().take_while(|unit| (0x30..=0x39).contains(*unit)).count();
    digits > 0 && rest.get(digits) == Some(&0x2e)
}
fn name_of(place: Place) -> Option<Id> {
    match place {
        Place::Variable(name) | Place::Named(name) => Some(name),
        Place::Entry(..) => None,
    }
}
fn seen(all: &Formulas, steps: &[Step]) -> Variables {
    let mut found = Variables::default();
    for step in steps {
        for s in &step.stretches {
            for (place, v) in &s.reads {
                if let Some(name) = name_of(*place) {
                    found.held(name, *place).see(step.run, *v);
                }
            }
            for e in s.effects().filter(|e| e.target.is_none()) {
                let Some(name) = name_of(e.place) else { continue };
                found.written.entry(name).or_default().insert(variable_in(all, e.f));
                found.held(name, e.place).see(step.run, e.v);
            }
        }
    }
    found
}
/// The new name of each register that gets one, in the order in which they were met
fn homes(all: &mut Formulas, found: &Variables) -> Vec<(Id, Id)> {
    let ones: Vec<&(Id, Held)> = found.all.iter().filter(|(_, held)| held.is_one()).collect();
    // One that every run has is the best name for the others.
    let mut homes: Vec<_> = ones.iter().filter(|(name, _)| !found.written.contains_key(name)).collect();
    homes.sort_by_key(|(_, held)| std::cmp::Reverse(held.by_run.len()));
    let mut names = HashMap::new();
    for (name, held) in &ones {
        let home = homes.iter().find(|(_, home)| held.is_in(home)).map(|(home, _)| *home);
        if let Some(home) = home.filter(|home| home != name && is_register(all, *name)) {
            names.insert(*name, home);
        }
    }
    loop {
        let is_handed_on = |name: Id, home: Id| {
            let from = found.written.get(&name).into_iter().flatten();
            from.into_iter().all(|from| from.is_some_and(|from| from == home || names.get(&from) == Some(&home)))
        };
        let others: Vec<Id> =
            names.iter().filter(|(name, home)| !is_handed_on(**name, **home)).map(|(n, _)| *n).collect();
        if others.is_empty() {
            break;
        }
        for name in others {
            names.remove(&name);
        }
    }
    ones.iter().filter_map(|(name, _)| Some((*name, *names.get(name)?))).collect()
}

/// Formulas with their new names. Those of many steps share their parts, so each is worked out once.
struct Renaming<'a> {
    names: HashMap<Id, Id>,
    done: HashMap<F, F>,
    forms: HashMap<*const Form, [Rc<Form>; 2]>, // The old one, which keeps its address, and the new one
    new_forms: Forms,
    all: &'a mut Formulas,
}
impl Renaming<'_> {
    fn of(&mut self, f: F) -> F {
        let mut open = vec![f];
        while let Some(&one) = open.last() {
            if self.done.contains_key(&one) {
                open.pop();
                continue;
            }
            let before = open.len();
            open.extend(self.all.parts(one).filter(|part| !self.done.contains_key(part)));
            if open.len() > before {
                continue;
            }
            open.pop();
            let made = self.made(one);
            self.done.insert(one, made);
        }
        self.done[&f]
    }
    // All parts of it have theirs already.
    fn made(&mut self, f: F) -> F {
        if let Some(home) = variable_in(self.all, f).and_then(|name| self.names.get(&name)) {
            return variable(self.all, *home);
        }
        if self.all.parts(f).all(|part| self.done[&part] == part) {
            return f;
        }
        let items = self.all.items(f).iter().map(|item| match item {
            Item::Formula(part) => Item::Formula(self.done[part]),
            item => *item,
        });
        let items: Vec<Item> = items.collect();
        self.all.make_as(self.all.kind(f), &items)
    }
    // Nobody writes a variable that has another name now.
    fn stays(&self, e: &Effect) -> bool {
        e.variable.and_then(name_of).is_none_or(|name| !self.names.contains_key(&name))
    }
    fn form(&mut self, old: &Rc<Form>) -> Rc<Form> {
        if let Some([_, new]) = self.forms.get(&Rc::as_ptr(old)) {
            return new.clone();
        }
        let mut of = |f: F| self.of(f);
        let conditions = old.conditions.iter().map(|(f, answer)| (of(*f), *answer)).collect();
        let aliases = old.aliases.iter().map(|alias| Alias { f: of(alias.f), ..*alias }).collect();
        let calls = old.calls.iter().map(|call| Called { f: of(call.f), ..*call }).collect();
        let [next, here] = [old.next, old.here].map(|f| f.map(&mut of));
        let ends = if let Ends::Returns(f) = old.ends { Ends::Returns(of(f)) } else { old.ends };
        let mut effects = Vec::new();
        for e in &old.effects {
            if self.stays(e) {
                let target = e.target.map(|(object, key)| (self.of(object), self.of(key)));
                effects.push(Effect { target, f: self.of(e.f), ..*e });
            }
        }
        let (at, path) = (old.at, old.path);
        let new = Form { at, path, conditions, effects, calls, next, ends, here, aliases };
        let new = self.new_forms.share(new);
        self.forms.insert(Rc::as_ptr(old), [old.clone(), new.clone()]);
        new
    }
    fn stretch(&mut self, s: &mut Stretch) {
        let old = s.form.clone();
        s.form = self.form(&old);
        if s.form.effects.len() < old.effects.len() {
            let own = old.effects.iter().zip(&s.written).filter(|(e, _)| self.stays(e));
            s.written = own.map(|(_, own)| *own).collect();
        }
        // Two names of one object can ask the same thing. What was asked last holds, and the formula of that is newer.
        if !s.known.is_empty() {
            s.known = Sorted::new(s.known.iter().map(|(f, v)| (self.of(*f), *v)).collect());
        }
    }
}

/// Rewrites the formulas of all steps, and gives the old and the new names.
pub fn give_one_name(all: &mut Formulas, steps: &mut [Step]) -> Vec<(Id, Id)> {
    let found = seen(all, steps);
    let names = homes(all, &found);
    if names.is_empty() {
        return names;
    }
    let (done, forms, new_forms) = (HashMap::new(), HashMap::new(), Forms::default());
    let mut renaming = Renaming { names: names.iter().copied().collect(), done, forms, new_forms, all };
    for step in steps {
        for s in &mut step.stretches {
            let mut at_home = Vec::new();
            for (place, _) in &s.reads {
                let Some(home) = name_of(*place).and_then(|name| renaming.names.get(&name)) else { continue };
                let v = found.of(*home).by_run.get(&step.run).copied().flatten();
                at_home.push((found.of(*home).place, v.unwrap_or(Val::Undefined)));
            }
            if !at_home.is_empty() {
                s.reads = each_once(s.reads.iter().copied().chain(at_home));
            }
            renaming.stretch(s);
        }
    }
    names
}

/// What a run left behind for the script is read by code around the VM, which finds the list in its own way. The program
/// wrote to it by the name of a variable, if one held this list during the whole run, so the output gets that name too.
/// `outputs`: the places that were read when the run was over, and their formulas
pub fn name_outputs(all: &mut Formulas, steps: &[Step], run: usize, outputs: &mut [(Place, F)]) {
    if outputs.is_empty() {
        return;
    }
    let mine =
        || steps.iter().filter(|step| step.run == run).flat_map(|step| &step.stretches).flat_map(|s| s.effects());
    let changed: HashSet<Id> = mine().filter(|e| e.target.is_none()).filter_map(|e| name_of(e.place)).collect();
    // The variable that the list of a place was found in, or nothing for several
    let mut finder: HashMap<Place, Option<Id>> = HashMap::new();
    for e in mine() {
        let Some((object, _)) = e.target else { continue };
        let name = variable_in(all, object).filter(|name| !changed.contains(name));
        let found = finder.entry(e.place).or_insert(name);
        if *found != name {
            *found = None;
        }
    }
    for (place, f) in outputs {
        let Some(name) = finder.get(place).copied().flatten() else { continue };
        if let Some(key) = all.item(*f, 1) {
            let object = variable(all, name);
            *f = all.make_as(all.kind(*f), &[Item::Formula(object), key]);
        }
    }
}
