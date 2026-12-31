//! What a program and its interpreter say before the first instruction runs: the names of objects of the browser,
//! constants that lie in lists, and numbers that were read ahead. The same as globalOf(), sameEverywhere(),
//! programSays() and readAhead() of src/decompile.js.

use super::beginning::Beginning;
use super::fixed::{id_of, Fixed};
use crate::explain::Explained;
use crate::flow::carried::Says;
use crate::formula::builtin::is_standard;
use crate::formula::kind::Kind;
use crate::formula::text::NoNames;
use crate::formula::{Formulas, Item, F};
use crate::lifted::{is_it, Id, Lifted, Place};
use crate::value::Val;
use std::collections::{HashMap, HashSet};

/// What a run of the same function found when it began, in a recording with other input
pub struct Elsewhere<'a> {
    pub lifted: &'a Lifted,
    pub start: Beginning,
}
/// What was taken for true and nothing proves
#[derive(Debug, Default)]
pub struct Taken {
    /// What it says -> the place and its value
    pub assumed: Vec<(String, String)>,
    /// The checks that are marked in the code
    pub rests: Vec<String>,
}
impl Taken {
    pub fn rests_on(&mut self, check: String) {
        if !self.rests.contains(&check) {
            self.rests.push(check);
        }
    }
}

fn written(all: &mut Formulas, f: F) -> String {
    all.text(f, &NoNames).unwrap_or_default()
}
/// The one value that all of them have, by `Object.is`
fn same(all: &mut Formulas, values: &[Option<Val>]) -> Option<Val> {
    let first = values.first().copied().flatten().map(|v| all.settled(v))?;
    values.iter().all(|v| v.is_some_and(|v| is_it(all.settled(v), first))).then_some(first)
}
fn as_name(all: &Formulas, f: F) -> Option<Id> {
    match all.item(f, 0) {
        Some(Item::Value(Val::Text(name))) if all.is(f, Kind::VAR) => Some(name),
        _ => None,
    }
}

/// The lists that any instruction of the VM writes to: registers, stacks and memory
pub struct Targets {
    lists: HashSet<F>,
    /// Writing to `lists[x]` can change any list that lies in another one.
    is_reaching: bool,
}
impl Targets {
    pub fn of(all: &mut Formulas, explained: &Explained, fixed: &Fixed) -> Self {
        let ways = explained.opcodes.iter().flat_map(|one| &one.blocks).flat_map(|(_, ways)| ways);
        let lists: HashSet<F> = ways.flat_map(|w| &w.effects).filter_map(|e| Some(e.target?.0)).collect();
        let is_reaching = lists.iter().any(|list| !fixed.is_set(all, *list));
        Self { lists, is_reaching }
    }
    pub fn is_changing(&self, all: &mut Formulas, fixed: &Fixed, list: F) -> bool {
        self.lists.contains(&list) || self.is_reaching && fixed.was_listed(all, list)
    }
}

impl Fixed<'_> {
    /// The name of an object of the browser, such as Math, that every run found in this place. One that was given to
    /// the interpreter can be another one next time.
    pub fn global_of(&self, all: &mut Formulas, f: F, taken: &mut Taken) -> Option<F> {
        let name_of = |v: Val| id_of(v).and_then(|id| self.lifted.globals.get(&id).copied());
        let mut names = self.values(all, f).into_iter().flatten().map(name_of);
        let name = names.next().flatten()?;
        if names.any(|other| other != Some(name)) {
            return None;
        }
        let spoken = all.written(name);
        if !is_standard(&spoken) {
            return None;
        }
        // The code of the interpreter names it, where it uses it or when it put it there.
        let global = all.word("global");
        let variable = as_name(all, f);
        let is_global = variable.is_some_and(|name| all.written(name).ends_with(&format!(".{spoken}")));
        let is_own = (0..self.starts.len()).all(|n| {
            let run = &self.lifted.runs[self.starts[n].run];
            is_global && run.scopes.iter().any(|(name, scope)| Some(*name) == variable && *scope == global)
                || self.cell_of(all, n, f).is_some_and(|place| run.named.contains(&place))
        });
        if !is_own {
            taken.rests_on(format!("{} being {spoken}", written(all, f)));
        }
        Some(all.make_as(Kind::GLOBAL, &[Item::Value(Val::Text(name))]))
    }
    /// The place in memory that a formula stood for when a run began
    fn cell_of(&self, all: &mut Formulas, start: usize, f: F) -> Option<Place> {
        if let Some(name) = as_name(all, f) {
            return Some(Place::Variable(name));
        }
        let (holder, key) = all.cell(f)?;
        let start = &self.starts[start];
        let (holder, key) = (start.value(all, self.lifted, holder)?, start.value(all, self.lifted, key)?);
        Place::of(all, holder, key)
    }
    /// An entry of the program, where its operands are put together from pieces of them
    pub fn of_program(&self, all: &mut Formulas, f: F) -> Option<F> {
        let program = self.lifted.runs[self.starts[0].run].memory;
        let (list, key) = all.cell(f)?;
        if all.as_number(key).is_none() || !program.is_ref() {
            return None;
        }
        if !self.values(all, list).into_iter().all(|v| v.is_some_and(|v| is_it(v, program))) {
            return None;
        }
        let numbers: Option<Vec<f64>> = self
            .values(all, f)
            .into_iter()
            .map(|v| if let Some(Val::Number(n)) = v { Some(n) } else { None })
            .collect();
        let numbers = numbers?;
        #[allow(clippy::float_cmp, reason = "it is the same number of the program")]
        let is_one = numbers[1..].iter().all(|n| *n == numbers[0]);
        is_one.then(|| all.number(numbers[0]))
    }
    /// An interpreter can keep the constants of its program in a list of their own. An entry of a list that no
    /// instruction writes to is taken for one if it was the same in every recording. Nothing proves that, so it is
    /// marked in the code. Everything else, such as the length of a text that was given, stays what it is: where it
    /// came from is known.
    pub fn same_everywhere(&self, all: &mut Formulas, f: F, elsewhere: &[Elsewhere], taken: &mut Taken) -> Option<F> {
        let (list, key) = all.cell(f)?;
        all.as_number(key)?;
        let is_named = |all: &Formulas, f: F| matches!(all.kind(f), Kind::VAR | Kind::OBJECT);
        if !is_named(all, list) && !all.cell(list).is_some_and(|(of, _)| all.is(of, Kind::OBJECT)) {
            return None;
        }
        let there: Vec<Val> = elsewhere.iter().filter_map(|one| one.start.value(all, one.lifted, f)).collect();
        if there.is_empty() {
            return None;
        }
        let known: Vec<Option<Val>> = self.values(all, f).into_iter().filter(Option::is_some).collect();
        let v = same(all, &[known, there.into_iter().map(Some).collect()].concat())?;
        if v.is_ref() || v.is_other() {
            return None;
        }
        let constant = all.constant(v);
        let (place, value) = (written(all, f), written(all, constant));
        let check = format!("{value} is a constant: {place} was the same in every recording");
        if !taken.assumed.iter().any(|(one, _)| *one == check) {
            taken.assumed.push((check, format!("{place} = {value}")));
        }
        taken.rests_on(format!("{place} being {value}")); // The mark in the code goes when it is calculated with
        let mark = all.word("assumed");
        Some(all.make_as(Kind::NUM, &[Item::Value(v), Item::Value(Val::Text(mark))]))
    }
    /// What a place holds all the time, if that is known. `said`: constants that the interpreter keeps in a list which
    /// its code spells out.
    pub fn always(
        &self,
        all: &mut Formulas,
        f: F,
        (targets, elsewhere): (&Targets, &[Elsewhere]),
        said: &mut dyn FnMut(&mut Formulas, F) -> Option<F>,
        taken: &mut Taken,
    ) -> Option<F> {
        if let Some(global) = self.global_of(all, f, taken) {
            return Some(global);
        }
        if all.cell(f).is_some_and(|(list, _)| targets.is_changing(all, self, list)) {
            return None;
        }
        let known = self.of_program(all, f).or_else(|| said(all, f));
        known.or_else(|| self.same_everywhere(all, f, elsewhere, taken))
    }
    /// The numbers that the interpreter had read from the program before its first instruction began, by the names of
    /// the variables. `is_own`: whether only the interpreter has a place.
    pub fn read_ahead(&self, all: &mut Formulas, is_own: &dyn Fn(&Formulas, F) -> bool) -> HashMap<Id, Val> {
        let mut first = HashMap::new();
        for name in &self.lifted.runs[self.starts[0].run].ahead {
            let held = self.starts.iter().map(|start| {
                let is_read = self.lifted.runs[start.run].ahead.contains(name);
                start.initial.places.get(&Place::Variable(*name)).copied().filter(|_| is_read)
            });
            let held: Vec<_> = held.collect();
            let place = all.make_as(Kind::VAR, &[Item::Value(Val::Text(*name))]);
            if let Some(v @ Val::Number(_)) = same(all, &held).filter(|_| is_own(all, place)) {
                first.insert(*name, v);
            }
        }
        first
    }
}

/// What the program says at each place, and the texts that the interpreter holds in variables, such as an alphabet:
/// only what nothing ever writes to
pub struct ProgramSays<'a, 'b> {
    fixed: &'b Fixed<'a>,
    program: Val,
    variables: HashMap<Id, Option<Val>>,
}
impl<'a, 'b> ProgramSays<'a, 'b> {
    pub fn new(fixed: &'b Fixed<'a>) -> Self {
        let program = fixed.lifted.runs[fixed.starts[0].run].memory;
        Self { fixed, program, variables: HashMap::new() }
    }
    fn is_program(&self, all: &mut Formulas, v: Val) -> bool {
        is_it(all.settled(v), all.settled(self.program))
    }
    fn find(&self, all: &mut Formulas, name: Id) -> Option<Val> {
        let (fixed, place) = (self.fixed, Place::Variable(name));
        if fixed.written.contains(&place) {
            return None;
        }
        let held: Vec<_> = fixed.starts.iter().map(|start| start.initial.places.get(&place).copied()).collect();
        let v = same(all, &held)?;
        if self.is_program(all, v) {
            return Some(v);
        }
        let is_said = |start: &Beginning| fixed.lifted.runs[start.run].said.contains(&place);
        if !matches!(v, Val::Text(_)) || !fixed.starts.iter().all(is_said) {
            return None;
        }
        let mut reads = fixed.lifted.steps.iter().flat_map(|step| &step.stretches).filter_map(|s| s.reads.get(&place));
        reads.all(|read| is_it(all.settled(*read), v)).then_some(v)
    }
}
impl Says for ProgramSays<'_, '_> {
    fn variable(&mut self, all: &mut Formulas, name: Id) -> Option<Val> {
        if let Some(known) = self.variables.get(&name) {
            return *known;
        }
        let v = self.find(all, name);
        self.variables.insert(name, v);
        v
    }
    fn object(&mut self, all: &mut Formulas, name: Id) -> Option<Val> {
        let v = self.fixed.lifted.runs[self.fixed.starts[0].run].things.get(name)?;
        self.is_program(all, v).then_some(self.program)
    }
    fn read(&mut self, all: &mut Formulas, object: Val, key: Val) -> Option<Val> {
        if !self.is_program(all, object) {
            return None;
        }
        if let (Val::Text(text), Val::Number(n)) = (object, key) {
            let unit = all.texts.units(text).get(n as usize).filter(|_| n >= 0.0);
            return Some(Val::Number(unit.map_or(f64::NAN, |unit| f64::from(*unit))));
        }
        let place = Place::of(all, object, key)?;
        if self.fixed.written.contains(&place) {
            return None;
        }
        let held: Vec<_> = self.fixed.starts.iter().map(|s| s.initial.places.get(&place).copied()).collect();
        same(all, &held)
    }
}
