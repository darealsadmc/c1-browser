//! What an interpreter began a program with, as far as the frames of its calls may go by it: which lists are only its
//! own, and the plain values that it set itself. The same as src/frame-start.js.

use crate::flow::frames::{Found, Start};
use crate::flow::settled::used_otherwise;
use crate::flow::Function;
use crate::formula::{Formulas, Item, F};
use crate::instructions::beginning::Beginning;
use crate::instructions::fixed::{id_of, Fixed};
use crate::instructions::guests::AllGuests;
use crate::lifted::{is_it, Id, Key, Lifted, Place};
use crate::value::Val;
use std::collections::{HashMap, HashSet};

/// Of a text that stands in the code of the program instead of its place
const MOST_LETTERS: usize = 200;

/// Whom an object came from
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Passed {
    No,
    /// A call got it in which the program runs.
    Now,
    /// All calls that got it were over before, such as `new VM(code, constants)`.
    Early,
}
/// What the walk saw before the first instruction: src/before-run.js. A variable in a scope has the number of that in
/// its name, `c12.x`.
pub trait BeforeRun {
    /// The interpreter put it there, and made it of nothing that came in.
    fn is_own(&self, place: Place) -> bool;
    /// The code of the page worked this number out.
    fn is_of_code(&self, place: Place) -> bool;
    /// A value of the code stands there.
    fn is_said(&self, place: Place) -> bool;
    /// It was put there on a way that an input chose.
    fn is_chosen(&self, place: Place) -> bool;
    /// It is that in every run.
    fn is_fixed(&self, place: Place) -> bool;
    /// An input found this object among others.
    fn is_picked(&self, object: u32) -> bool;
    fn is_passed(&self, object: u32) -> Passed;
    /// The interpreter was made with it, and the call that runs the program got something else.
    fn is_set_up_with(&self, object: u32) -> bool;
    /// The code of the interpreter made it.
    fn is_made(&self, object: u32) -> bool;
    fn is_empty_map(&self, object: u32) -> bool;
    /// Learns that a place holds this object. Whether that says something new
    fn finds(&mut self, place: Place, object: u32) -> bool;
}

/// Where a way to an object begins
#[derive(Clone, Copy, PartialEq, Eq)]
enum From {
    /// A variable or a name
    Own,
    /// A variable that other runs use as well
    Shared,
    /// An object, or nothing for one without a number, such as `global`
    Object(Option<u32>),
}
pub struct FrameStart<'a> {
    lifted: &'a Lifted,
    start: &'a Beginning,
    guests: &'a AllGuests<'a>,
    before: &'a mut dyn BeforeRun,
    /// The objects that only the interpreter has
    own: Option<HashSet<u32>>,
    /// The same with those that it was made with
    set_up: Option<HashSet<u32>>,
    /// The names of everything that was looked up in an object
    names: Option<HashSet<Key>>,
    /// Number of an object -> the objects that lay in it
    inside: HashMap<u32, Vec<u32>>,
}

impl<'a> FrameStart<'a> {
    pub fn new(
        lifted: &'a Lifted,
        start: &'a Beginning,
        guests: &'a AllGuests<'a>,
        before: &'a mut dyn BeforeRun,
    ) -> Self {
        Self { lifted, start, guests, before, own: None, set_up: None, names: None, inside: HashMap::new() }
    }
    /// In a scope a variable has the number of that there.
    fn place_of(&self, all: &mut Formulas, name: Id) -> Place {
        let scopes = &self.lifted.runs[self.start.run].scopes;
        let Some((_, scope)) = scopes.iter().find(|(one, _)| *one == name) else { return Place::Variable(name) };
        let text = all.written(name);
        let last = text.rsplit('.').next().unwrap_or(&text);
        let scope = all.written(*scope);
        let name = all.word(&format!("{scope}.{last}"));
        if let Ok(id) = scope.parse() {
            let key = all.word(last);
            Place::Entry(id, Key::named(all, key))
        } else if scope.starts_with('c') {
            Place::Variable(name)
        } else {
            Place::Named(name)
        }
    }
    /// The value that the code of the page put into an entry of a list that only the interpreter has. Also of one that
    /// it was made with, `new VM(['a', 'b'])`, if the call that runs the program brings something else.
    pub fn said_in(&mut self, all: &mut Formulas, list: u32, key: Val) -> Option<Val> {
        if self.before.is_picked(list) {
            return None;
        }
        if self.set_up.is_none() {
            self.set_up = Some(self.find_own(all, true));
        }
        if !self.set_up.as_ref().is_some_and(|own| own.contains(&list)) {
            return None;
        }
        let found = self.entry_of(all, list, key)?;
        found.value.filter(|v| found.is_said && !matches!(v, Val::Undefined))
    }
    fn entry_of(&mut self, all: &mut Formulas, object: u32, key: Val) -> Option<Found> {
        let place = Place::of(all, Val::Object(object), key)?;
        let v = *self.start.initial.places.get(&place)?;
        self.about(all, v, place)
    }
    fn about(&mut self, all: &mut Formulas, v: Val, place: Place) -> Option<Found> {
        if let Some(id) = id_of(v) {
            let is_taken = !self.before.is_own(place);
            return self.is_own(all, id).then(|| Found { object: Some(id), is_taken, ..Found::default() });
        }
        let is_plain = match v {
            Val::Text(text) => all.texts.units(text).len() <= MOST_LETTERS,
            v => !v.is_other(),
        };
        let found = Found { value: Some(v), is_said: self.before.is_said(place), ..Found::default() };
        if is_plain && self.before.is_fixed(place) {
            return Some(Found { is_sure: true, ..found });
        }
        // What an input may have decided is only taken for what it was where the interpreter finds its memory with it.
        let is_own = self.before.is_own(place);
        if is_plain && is_own && !self.before.is_chosen(place) && (!matches!(v, Val::Text(_)) || found.is_said) {
            return Some(found);
        }
        let is_of_code = is_own || self.before.is_of_code(place);
        (matches!(v, Val::Number(_)) && is_of_code).then_some(Found { is_said: false, is_given: true, ..found })
    }
    fn is_own(&mut self, all: &mut Formulas, object: u32) -> bool {
        self.own(all).contains(&object)
    }
    fn own(&mut self, all: &mut Formulas) -> &HashSet<u32> {
        if self.own.is_none() {
            self.own = Some(self.find_own(all, false));
        }
        self.own.get_or_insert_default()
    }
    /// Every way to such an object has to be known, or it could be changed on another one: a variable that other runs
    /// use as well holds it, or an object that others have.
    fn find_own(&mut self, all: &mut Formulas, is_set_up: bool) -> HashSet<u32> {
        let start = self.start;
        let places = &start.initial.places;
        let entries = start.order.iter().filter(|place| !matches!(place, Place::Variable(_)));
        let cells: Vec<(Place, u32)> =
            entries.filter_map(|place| Some((*place, id_of(*places.get(place)?)?))).collect();
        while cells.iter().any(|(place, id)| self.before.finds(*place, *id)) {}
        let mut ways: Vec<(Val, From)> = Vec::new();
        for (place, v) in places {
            let Place::Variable(name) = place else { continue };
            ways.push((*v, if self.guests.shared.contains(name) { From::Shared } else { From::Own }));
        }
        for (place, _) in &cells {
            let holder = if let Place::Entry(holder, _) = place { Some(*holder) } else { None };
            ways.push((places[place], From::Object(holder)));
        }
        let things = &start.things;
        ways.extend(things.names.iter().filter_map(|name| Some((things.get(*name)?, From::Own))));
        ways.retain(|(v, _)| v.is_ref());
        let mut own = HashSet::new();
        for (v, from) in &ways {
            let Some(id) = id_of(*v) else { continue };
            if !own.contains(&id) && self.is_candidate(all, *v, is_set_up) {
                own.insert(id);
            }
            if let From::Object(Some(holder)) = from {
                let inside = self.inside.entry(*holder).or_default();
                if !inside.contains(&id) {
                    inside.push(id);
                }
            }
        }
        loop {
            let size = own.len();
            for (v, from) in &ways {
                let is_known = match from {
                    From::Own => true,
                    From::Shared => false,
                    From::Object(holder) => holder.is_some_and(|holder| own.contains(&holder)),
                };
                if let Some(id) = id_of(*v).filter(|_| !is_known) {
                    own.remove(&id);
                }
            }
            if own.len() == size {
                return own;
            }
        }
    }
    /// A table of constants that the interpreter was made with, and not what it is to work on: names that the program
    /// looks things up with lie in it, `memory['length']`.
    fn is_table(&mut self, all: &mut Formulas, object: u32) -> bool {
        let places = &self.start.initial.places;
        let names = self.names.get_or_insert_with(|| {
            let mut names = HashSet::new();
            for place in places.keys() {
                match place {
                    Place::Entry(_, key) => names.insert(*key),
                    Place::Named(name) => {
                        let text = all.written(*name);
                        let last = all.word(text.split_once('.').map_or(text.as_str(), |(_, last)| last));
                        names.insert(Key::named(all, last))
                    }
                    Place::Variable(_) => false,
                };
            }
            names
        });
        let texts = places.iter().filter(|(place, _)| matches!(place, Place::Entry(holder, _) if *holder == object));
        let texts: Vec<Val> = texts.map(|(_, v)| *v).collect();
        texts.into_iter().any(|v| match all.settled(v) {
            Val::Text(text) => names.contains(&Key::named(all, text)),
            _ => false,
        })
    }
    fn is_candidate(&mut self, all: &mut Formulas, v: Val, is_set_up: bool) -> bool {
        let Val::Object(id) = v else { return false };
        let run = &self.lifted.runs[self.start.run];
        let is_list = self.lifted.arrays.contains(&id) || self.lifted.plain.contains(&id);
        if !is_list || !self.before.is_made(id) || id_of(run.memory) == Some(id) {
            return false;
        }
        let is_passed = match self.before.is_passed(id) {
            Passed::No => false,
            Passed::Now => true,
            Passed::Early => !(is_set_up && self.before.is_set_up_with(id)) && !self.is_table(all, id),
        };
        let is_given = || run.values.iter().flatten().any(|given| is_it(*given, v));
        !is_passed && !self.lifted.listed.contains(&id) && !self.guests.is_shared(v, self.start.run) && !is_given()
    }
}
impl Start for FrameStart<'_> {
    fn variable(&mut self, all: &mut Formulas, name: Id) -> Option<Found> {
        let v = *self.start.initial.places.get(&Place::Variable(name))?;
        let place = self.place_of(all, name);
        self.about(all, v, place)
    }
    fn entry(&mut self, all: &mut Formulas, object: u32, key: Val) -> Option<Found> {
        self.entry_of(all, object, key)
    }
    fn object(&mut self, all: &mut Formulas, name: Id) -> Option<u32> {
        let id = id_of(self.lifted.runs[self.start.run].things.get(name)?)?;
        self.is_own(all, id).then_some(id)
    }
    fn reached_from(&mut self, all: &mut Formulas, object: u32) -> Vec<u32> {
        self.own(all);
        let mut found = vec![object];
        let mut next = 0;
        while let Some(one) = found.get(next).copied() {
            next += 1;
            for inner in self.inside.get(&one).into_iter().flatten() {
                if !found.contains(inner) {
                    found.push(*inner);
                }
            }
        }
        found
    }
    fn is_map(&mut self, object: u32) -> bool {
        self.before.is_empty_map(object)
    }
    fn is_shared(&self, name: Id) -> bool {
        self.guests.shared.contains(&name)
    }
}

/// Constants that the interpreter keeps in a list which its code spells out, and in which it does nothing but look.
/// The same as saidFor() in src/decompile.js.
#[derive(Default)]
pub struct Constants {
    /// The objects that the code does more with, once anybody asked. Nothing in it if one instruction could do
    /// anything
    used: Option<Option<HashSet<u32>>>,
}
impl Constants {
    /// `start`: made after the frames gave their variables
    pub fn said_for(
        &mut self,
        all: &mut Formulas,
        f: F,
        start: &mut FrameStart,
        fixed: &Fixed,
        functions: &[Function],
    ) -> Option<F> {
        let (list, key) = all.cell(f)?;
        let Some(Item::Value(key @ Val::Number(_))) = all.value(key) else { return None };
        let (lifted, begun) = (start.lifted, start.start);
        let object = id_of(begun.value(all, lifted, list)?)?;
        if fixed.was_listed(all, list) {
            return None;
        }
        let v = start.said_in(all, object, key)?;
        let find = || used_otherwise(all, functions, &mut |all, f| begun.value(all, lifted, f));
        let is_used = self.used.get_or_insert_with(find).as_ref().is_none_or(|used| used.contains(&object));
        (!is_used).then(|| all.constant(v))
    }
}
