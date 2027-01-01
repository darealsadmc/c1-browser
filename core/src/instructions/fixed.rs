//! What holds during the whole run: which objects are found the same way each time, such as the registers in
//! `this.registers`, which lists only the interpreter has, and which conditions are its own checks.

use super::beginning::Beginning;
use super::Known;
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::lifted::{Call, Id, Key, Lifted, Place};
use crate::loops::{Ends, Tables, To};
use crate::value::Val;
use std::collections::{HashMap, HashSet};

/// Where an object was seen
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Spot {
    At(Place),
    InCall,
}
/// Which objects were in a place in memory, or went to a call or came from one
#[derive(Default)]
struct Held {
    objects: HashMap<u32, HashSet<Spot>>,
    /// Formulas that a call was given
    given: HashSet<F>,
}

pub struct Fixed<'a> {
    pub lifted: &'a Lifted,
    pub starts: Vec<Beginning>,
    /// The places that any of the runs wrote
    pub written: HashSet<Place>,
    /// The numbers of all objects that something was written into
    written_into: HashSet<u32>,
    /// Number of an object -> its name
    names: HashMap<u32, Id>,
    /// Name of a scope -> { register, level }, see scopes.rs
    pub(super) registers: HashMap<Id, (Option<f64>, u32)>,
    held: Option<Held>,
}

pub(crate) fn id_of(v: Val) -> Option<u32> {
    if let Val::Object(id) | Val::Cut(id) = v {
        Some(id)
    } else {
        None
    }
}
fn name_in(all: &Formulas, f: F) -> Option<Id> {
    if let Some(Item::Value(Val::Text(name))) = all.item(f, 0) {
        Some(name)
    } else {
        None
    }
}
fn plain(all: &Formulas, f: F) -> Option<Val> {
    if let Some(Item::Value(v)) = all.value(f) {
        Some(v)
    } else {
        None
    }
}

impl<'a> Fixed<'a> {
    pub fn new(lifted: &'a Lifted, starts: Vec<Beginning>) -> Self {
        let written: HashSet<Place> = starts.iter().flat_map(|start| start.written.iter().copied()).collect();
        let into = written.iter().filter_map(|place| if let Place::Entry(id, _) = place { Some(*id) } else { None });
        let things = &starts[0].things;
        let named = things.names.iter().filter_map(|name| Some((id_of(things.get(*name)?)?, *name)));
        let (written_into, names) = (into.collect(), named.collect());
        Self { lifted, starts, written, written_into, names, registers: HashMap::new(), held: None }
    }
    /// What a formula stood for when each run began
    pub fn values(&self, all: &mut Formulas, f: F) -> Vec<Option<Val>> {
        self.starts.iter().map(|start| start.value(all, self.lifted, f)).collect()
    }
    fn value(&self, all: &mut Formulas, f: F) -> Option<Val> {
        self.starts[0].value(all, self.lifted, f)
    }
    fn place_of(&self, all: &mut Formulas, start: usize, object: F, key: F) -> Option<Place> {
        let object = self.starts[start].value(all, self.lifted, object)?;
        let key = plain(all, key)?;
        Place::of(all, object, key)
    }
    /// The object that a formula always stands for
    fn object(&mut self, all: &mut Formulas, f: F) -> Option<F> {
        match all.kind(f) {
            Kind::VAR => {
                let name = name_in(all, f)?;
                if self.written.contains(&Place::Variable(name)) || !all.written(name).ends_with(".<this>") {
                    return None;
                }
            }
            Kind::CELL => {
                let (holder, key) = (all.part(f, 0)?, all.part(f, 1)?);
                if !all.is(holder, Kind::OBJECT) || !matches!(plain(all, key), Some(Val::Text(_))) {
                    return None;
                }
                if self.place_of(all, 0, holder, key).is_some_and(|place| self.written.contains(&place)) {
                    return None;
                }
            }
            _ => return None,
        }
        let Some(Val::Object(id)) = self.value(all, f) else { return None };
        if self.lifted.code.contains(&id) {
            return None;
        }
        let known = self.name_of(all, id);
        // `object:Window` is no name: the lift had none and said what it is. Only a function is called like that.
        let is_told = self.lifted.kinds.get(&id).is_some_and(|kind| {
            let told = format!("{}:{}", all.written(kind.what), all.written(kind.about));
            !all.is_word(kind.what, "function") && all.written(known) == told
        });
        let name = if is_told { all.word(&format!("o#{id}")) } else { known };
        // In another run it is another object, but it has to be found the same way there.
        let values = self.values(all, f);
        for (start, v) in self.starts.iter().zip(&values) {
            let is_other = |known: Val| v.and_then(id_of) != id_of(known);
            if v.and_then(id_of).is_none() || start.things.get(name).is_some_and(is_other) {
                return None;
            }
        }
        Some(self.call_it(all, name, &values))
    }
    pub(super) fn name_of(&mut self, all: &mut Formulas, id: u32) -> Id {
        self.names.get(&id).copied().unwrap_or_else(|| all.word(&format!("o#{id}")))
    }
    pub(super) fn call_it(&mut self, all: &mut Formulas, name: Id, values: &[Option<Val>]) -> F {
        self.names.extend(values[0].and_then(id_of).map(|id| (id, name)));
        for (start, v) in self.starts.iter_mut().zip(values) {
            start.things.set(name, v.unwrap_or(Val::Undefined));
        }
        all.make_as(Kind::OBJECT, &[Item::Value(Val::Text(name))])
    }
    pub fn formula(&mut self, all: &mut Formulas, f: F) -> F {
        all.change(f, |all, g| self.object(all, g).unwrap_or(g))
    }
    /// The way with the names of such objects. `fill` puts in what else is known about a formula.
    pub fn way(&mut self, all: &mut Formulas, known: &Known, fill: &mut dyn FnMut(&mut Formulas, F) -> F) -> Known {
        let mut now = known.clone();
        let mut formula = |f: &mut F| {
            let filled = fill(all, *f);
            *f = self.formula(all, filled);
        };
        now.way.conditions.iter_mut().for_each(|asked| formula(&mut asked.f));
        for e in &mut now.way.effects {
            if let To::Entry(object, key) = &mut e.to {
                formula(object);
                formula(key);
            }
            formula(&mut e.f);
        }
        now.way.calls.iter_mut().for_each(|call| formula(&mut call.f));
        now.way.next.as_mut().map(&mut formula);
        if let Ends::Returns(f) = &mut now.way.ends {
            formula(f);
        }
        now
    }
    /// Whether a formula stands for one thing during the whole run
    pub fn is_set(&self, all: &mut Formulas, f: F) -> bool {
        match all.kind(f) {
            Kind::OBJECT => true,
            Kind::VAR => name_in(all, f).is_some_and(|name| !self.written.contains(&Place::Variable(name))),
            // Such as the scope around a scope
            Kind::CELL => {
                let (Some(holder), Some(key)) = (all.part(f, 0), all.part(f, 1)) else { return false };
                if !all.is(key, Kind::NUM) || !self.is_set(all, holder) {
                    return false;
                }
                (0..self.starts.len()).all(|n| {
                    self.starts[n].value(all, self.lifted, holder).is_some_and(|v| v.is_ref())
                        && self.place_of(all, n, holder, key).is_none_or(|place| !self.written.contains(&place))
                })
            }
            _ => false,
        }
    }
    /// Whether it lay in a list under a number at any time
    pub fn was_listed(&self, all: &mut Formulas, f: F) -> bool {
        self.values(all, f).into_iter().flatten().filter_map(id_of).any(|id| self.lifted.listed.contains(&id))
    }
    /// Whether it was seen in an object under one of these names
    pub fn was_named(&mut self, all: &mut Formulas, f: F, names: &HashSet<Key>) -> bool {
        if names.is_empty() {
            return false;
        }
        let lifted = self.lifted;
        let seen: Vec<u32> = self.values(all, f).into_iter().flatten().filter_map(id_of).collect();
        let held = self.held.get_or_insert_with(|| held_in(all, lifted));
        let mut spots = seen.iter().filter_map(|id| held.objects.get(id)).flatten();
        spots.any(|spot| match *spot {
            Spot::At(Place::Entry(_, key)) => names.contains(&key),
            Spot::At(Place::Named(name)) => {
                let text = all.written(name);
                let name = all.word(text.split_once('.').map_or(text.as_str(), |(_, name)| name));
                names.contains(&Key::named(all, name))
            }
            _ => false,
        })
    }
    /// Whether a formula, with the operands of an address filled in, asks only about the program and the lists of
    /// handlers, and nothing ever writes there. That makes it a check of the interpreter, as long as it never fails. Any
    /// other list that is only read can be the input: that a question about it had one answer so far proves nothing.
    pub fn is_table(&self, all: &mut Formulas, f: F) -> bool {
        match all.kind(f) {
            Kind::NUM | Kind::OBJECT => return true,
            // A number in a variable can be the input as well, if the code did not set it itself.
            Kind::VAR => {
                let Some(name) = name_in(all, f) else { return false };
                let is_constant = |start: &Beginning| self.lifted.runs[start.run].constants.contains(&name);
                return !self.written.contains(&Place::Variable(name))
                    && (self.starts.iter().all(is_constant) || self.is_interpreters(all, f, None));
            }
            Kind::CELL => {
                // The program can lie in an object that changes otherwise, `context.code`.
                if self.is_set(all, f) && self.is_program(self.value(all, f)) {
                    return true;
                }
                let parts: Vec<F> = all.parts(f).collect();
                return self.is_interpreters(all, parts[0], None)
                    && parts.into_iter().all(|part| self.is_table(all, part));
            }
            _ => {}
        }
        if let Some((object, key)) = member_of(all, f) {
            return self.is_interpreters(all, object, Some(key)) && self.is_table(all, key);
        }
        let is_comparison = matches!(
            all.kind(f),
            Kind::LESS | Kind::MORE | Kind::AT_MOST | Kind::AT_LEAST | Kind::EQUAL | Kind::SAME | Kind::NOT
        );
        let parts: Vec<F> = all.parts(f).collect();
        is_comparison && parts.into_iter().all(|part| self.is_table(all, part))
    }
    fn is_program(&self, v: Option<Val>) -> bool {
        match (v, self.lifted.runs[self.starts[0].run].memory) {
            (Some(Val::Text(a)), Val::Text(b)) => a == b,
            (Some(v), program) => id_of(v).is_some() && id_of(v) == id_of(program),
            _ => false,
        }
    }
    /// Whether it asks if a register of the program is one that the interpreter has a name for, `NAMES.POSITION`
    pub fn asks_for_own_place(&self, all: &mut Formulas, f: F) -> bool {
        let sides: Vec<F> = all.parts(f).collect();
        sides.iter().any(|side| all.is(*side, Kind::NUM))
            && sides.into_iter().any(|side| {
                let (Some(object), Some(key)) = (all.part(side, 0), all.part(side, 1)) else { return false };
                all.is(side, Kind::CELL)
                    && matches!(plain(all, key), Some(Val::Text(_)))
                    && self.is_set(all, object)
                    && self.place_of(all, 0, object, key).is_none_or(|place| !self.written.contains(&place))
            })
    }
    /// `key`: only this place of the list may never be written to. Without it that holds for the whole list.
    fn is_interpreters(&self, all: &mut Formulas, f: F, key: Option<F>) -> bool {
        let Some(id) = self.value(all, f).and_then(id_of) else { return false };
        let is_written = match key.filter(|key| all.is(*key, Kind::NUM)) {
            Some(key) => self.place_of(all, 0, f, key).is_some_and(|place| self.written.contains(&place)),
            None => self.written_into.contains(&id),
        };
        if is_written {
            return false;
        }
        let is_handler = |v: &Val| id_of(*v).is_some_and(|v| self.lifted.handlers.contains(&v));
        let is_in = |place: &Place| matches!(place, Place::Entry(holder, _) if *holder == id);
        id_of(self.lifted.runs[self.starts[0].run].memory) == Some(id)
            || self.starts[0].initial.places.iter().any(|(place, v)| is_in(place) && is_handler(v))
    }
    /// Whether a question only looks for the place that this way uses then: "is there a variable with this name in the
    /// inner scope, or in the one around it", "may this register be overwritten". A list can have two names, as a proxy
    /// and as what is behind it, so only the key is compared. That an input is never asked like this is an assumption
    /// and no proof, so a program without the question is `assumed` and not `checked`.
    pub fn asks_for_place(&self, all: &mut Formulas, f: F, known: &Known) -> bool {
        let member = member_of(all, f);
        if !self.is_set(all, member.map_or(f, |(object, _)| object)) {
            return false;
        }
        // Of a register that is asked about by what it holds, the place counts.
        let place = member.map(|(_, key)| if all.is(key, Kind::CELL) { all.part(key, 1).unwrap_or(key) } else { key });
        let is_it = |object: Option<F>, key: Option<F>| match place {
            Some(place) => key == Some(place),
            None => object == Some(f),
        };
        let way = &known.way;
        let returns = if let Ends::Returns(f) = way.ends { Some(f) } else { None };
        for e in &way.effects {
            if let To::Entry(object, key) = e.to {
                if is_it(Some(object), Some(key)) || self.uses(all, object, &is_it) || self.uses(all, key, &is_it) {
                    return true;
                }
            }
        }
        let formulas = way.effects.iter().map(|e| e.f).chain(way.calls.iter().map(|call| call.f));
        formulas.chain(way.next).chain(returns).any(|g| self.uses(all, g, &is_it))
    }
    /// The objects that show the same bytes
    fn others(&self, id: u32) -> &[u32] {
        let others = self.lifted.beside.views.get(&id).filter(|_| crate::repairs::are_on());
        others.map_or(&[], |others| others)
    }
    fn uses(&self, all: &Formulas, f: F, is_it: &dyn Fn(Option<F>, Option<F>) -> bool) -> bool {
        let cells = all.within(f).into_iter().filter(|g| all.is(*g, Kind::CELL));
        cells.into_iter().any(|g| is_it(all.part(g, 0), all.part(g, 1)))
    }
}
impl Tables for Fixed<'_> {
    /// Whether two formulas stand for different objects during the whole run, and for none that show the same bytes
    fn is_apart(&mut self, all: &mut Formulas, a: F, b: F) -> bool {
        self.is_set(all, a) && self.is_set(all, b) && {
            let pairs = self.values(all, a).into_iter().zip(self.values(all, b));
            pairs.into_iter().all(|(a, b)| match (a.and_then(id_of), b.and_then(id_of)) {
                (Some(a), Some(b)) => a != b && !self.others(a).contains(&b),
                _ => false,
            })
        }
    }
    /// Whether it is an array each time, so that an entry behind its end makes it longer
    fn is_array(&mut self, all: &mut Formulas, f: F) -> bool {
        let is_array = |v: Option<Val>| v.and_then(id_of).is_some_and(|id| self.lifted.arrays.contains(&id));
        self.is_set(all, f) && self.values(all, f).into_iter().all(is_array)
    }
    /// Whether only the interpreter has this object, such as its stack: then no value of the program can be it. It can
    /// lie in an object of the interpreter, `context.stack`, but in no other place.
    fn is_kept(&mut self, all: &mut Formulas, f: F) -> bool {
        let entry = all.is(f, Kind::CELL).then(|| all.part(f, 0).zip(all.part(f, 1))).flatten();
        if !self.is_set(all, f) || entry.is_some_and(|(object, _)| !self.is_kept(all, object)) {
            return false;
        }
        let lifted = self.lifted;
        if self.held.get_or_insert_with(|| held_in(all, lifted)).given.contains(&f) {
            return false;
        }
        (0..self.starts.len()).all(|n| {
            let Some(id) = self.starts[n].value(all, lifted, f).and_then(id_of) else { return false };
            let own = entry.and_then(|(object, key)| self.place_of(all, n, object, key)).map(Spot::At);
            let held = self.held.as_ref().and_then(|held| held.objects.get(&id));
            self.others(id).is_empty() && held.is_none_or(|spots| spots.iter().all(|spot| Some(*spot) == own))
        })
    }
}
/// What a question about membership asks for: the object and the key
fn member_of(all: &Formulas, f: F) -> Option<(F, F)> {
    super::beginning::asked_for(all, f).or_else(|| {
        let is_has = all.is(f, Kind::CALL) && name_in(all, f).is_some_and(|name| all.is_word(name, "has"));
        if is_has {
            Some((all.part(f, 1)?, all.part(f, 2)?))
        } else {
            None
        }
    })
}
fn held_in(all: &Formulas, lifted: &Lifted) -> Held {
    let mut held = Held::default();
    let mut hold = |v: Val, spot: Spot| {
        if let Some(id) = id_of(v) {
            held.objects.entry(id).or_default().insert(spot);
        }
    };
    for s in lifted.steps.iter().flat_map(|step| &step.stretches) {
        for (place, v) in s.reads.iter().filter(|(place, _)| !matches!(place, Place::Variable(_))) {
            hold(*v, Spot::At(*place));
        }
        for e in s.effects().filter(|e| e.target.is_some()) {
            hold(e.v, Spot::At(e.place));
        }
        for (_, v) in &s.aside {
            hold(*v, Spot::InCall);
        }
        for Call { f, v, .. } in s.calls() {
            hold(v, Spot::InCall);
            held.given.extend(all.items(f).iter().skip(2).filter_map(|item| {
                if let Item::Formula(g) = item {
                    Some(*g)
                } else {
                    None
                }
            }));
        }
    }
    held
}
