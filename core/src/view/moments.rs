//! One step of a VM as its formulas see it: what every place held when it began, and which formula of the explanation
//! gives what it wrote. src/vm-moments.js.

use crate::explain::{Explained, Way};
use crate::formula::evaluate::Moment;
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::lifted::{is_it, Ends, Id, Lifted, Place, Stretch, VmStates};
use crate::value::{number_of_text, CutText, Val};
use crate::walk::place::Table;
use crate::walk::vm_states::PlaceId;
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;

/// The moment at which a part of a step began
#[derive(Clone)]
pub struct At {
    pub step: usize,
    pub run: usize,
    pub pc: f64,
    pub next: Option<f64>,
    here: Option<f64>,
    opcode: Val,
    results: Vec<Option<Val>>,
    /// The place of its step in `Lifted::steps`, and of its stretch in that
    stretch: Option<(usize, usize)>,
    /// What earlier parts of the same step left, by the keys of the places
    written: Rc<HashMap<Id, Val>>,
}
/// Something that a part of a step wrote
#[derive(Clone, Copy)]
pub struct Did {
    pub place: Place,
    /// The name of the place in `VmStates`
    pub key: Id,
    pub target: Option<(F, F)>,
    pub f: F,
    pub v: Val,
}
#[derive(Clone, Copy)]
pub struct Called {
    pub f: F,
    pub v: Val,
    pub callee: Option<Val>,
}
/// A round of a loop inside of a handler, or what is before and behind it
pub struct Part {
    pub at: At,
    /// Its opcode, block and way in `Explained`
    pub way: Option<[usize; 3]>,
    pub effects: Vec<Did>,
    pub calls: Vec<Called>,
    pub conditions: Vec<(F, bool)>,
    pub next: Option<F>,
    pub ends: Ends,
}
impl Part {
    pub fn returns(&self) -> Option<F> {
        if let Ends::Returns(f) = self.ends {
            Some(f)
        } else {
            None
        }
    }
}

pub struct Moments {
    pub lifted: Rc<Lifted>,
    pub explained: Rc<Explained>,
    /// Name of an opcode and of a stretch in it -> its place in `explained`
    blocks: HashMap<(Id, Id), [usize; 2]>,
    /// Of each run
    scopes: Vec<HashMap<Id, Id>>,
    keys: RefCell<HashMap<(usize, Place), Id>>,
    /// Of each in `Lifted::steps`, which one it is of all
    pub numbers: Vec<usize>,
}
impl Moments {
    /// Nothing if the lift does not say what the VM held
    pub fn new(lifted: Rc<Lifted>, explained: Rc<Explained>) -> Option<Self> {
        let mut numbers = vec![0; lifted.steps.len()];
        for (n, at) in lifted.states.as_ref()?.with_formulas.iter().enumerate() {
            if let Some(at) = at {
                numbers[at.get() as usize - 1] = n;
            }
        }
        let mut blocks = HashMap::new();
        for (n, opcode) in explained.opcodes.iter().enumerate() {
            for (k, (at, _)) in opcode.blocks.iter().enumerate() {
                blocks.insert((opcode.opcode, *at), [n, k]);
            }
        }
        let scopes = lifted.runs.iter().map(|run| run.scopes.iter().copied().collect()).collect();
        Some(Moments { lifted, explained, blocks, scopes, keys: RefCell::default(), numbers })
    }
    pub fn held(&self) -> &VmStates {
        self.lifted.states.as_ref().expect("new() looked")
    }
    pub fn way(&self, [opcode, block, way]: [usize; 3]) -> &Way {
        &self.explained.opcodes[opcode].blocks[block].1[way]
    }
    /// How a place is called in `VmStates`: `17.3`, `c4.2` or `0:f3.r4`
    pub fn key_of(&self, all: &mut Formulas, place: Place, run: usize) -> Id {
        if let Some(key) = self.keys.borrow().get(&(run, place)) {
            return *key;
        }
        let key = match place {
            Place::Entry(id, key) => {
                let mut units: Vec<u16> = format!("{id}.").encode_utf16().collect();
                match key {
                    crate::lifted::Key::Index(n) => units.extend(n.to_string().encode_utf16()),
                    crate::lifted::Key::Name(name) => units.extend(all.texts.units(name)),
                }
                all.text_of(&units)
            }
            Place::Named(name) => name,
            Place::Variable(name) => {
                let units = all.texts.units(name).to_vec();
                let mut key: Vec<u16> = match self.scopes[run].get(&name) {
                    Some(scope) => all.texts.units(*scope).to_vec(),
                    None => format!("{run}:").encode_utf16().collect(),
                };
                let is_in_scope = self.scopes[run].contains_key(&name);
                let dot = units.iter().rposition(|unit| *unit == u16::from(b'.')).unwrap_or(0);
                key.extend(if is_in_scope { &units[dot..] } else { &units });
                all.text_of(&key)
            }
        };
        self.keys.borrow_mut().insert((run, place), key);
        key
    }
    pub fn id(&self, key: Id) -> Option<PlaceId> {
        self.held().ids.get(&key).copied()
    }
    /// The moment when a step begins
    pub fn at(&self, all: &mut Formulas, n: usize) -> At {
        let states = &self.held().states;
        let kind = all.written(states.kind(n));
        // `12'1` is the opcode 12 after its handler was replaced.
        let digits = kind.split('\'').next().unwrap_or_default();
        At {
            step: n,
            run: states.run(n) as usize,
            pc: states.address(n),
            next: states.next(n).map(|next| states.address(next)),
            here: None,
            opcode: Val::Number(number_of_text(digits)),
            results: Vec::new(),
            stretch: None,
            written: Rc::default(),
        }
    }
    /// What a formula gives at that moment, if that is known
    pub fn evaluate(&self, all: &mut Formulas, f: F, at: &At) -> Option<Val> {
        all.evaluate(f, &mut Now { moments: self, at })
    }
    /// The same for everything that is in it
    pub fn evaluate_all(&self, all: &mut Formulas, f: F, at: &At) -> Table<F, Option<Val>> {
        all.evaluate_all(f, &mut Now { moments: self, at })
    }
    fn is_met(&self, all: &mut Formulas, (f, answer): (F, bool), at: &At) -> bool {
        self.evaluate(all, f, at).is_some_and(|v| (v.is_ref() || all.texts.truth(v)) == answer)
    }
    /// What a step did, part by part, or nothing when it has no formula
    pub fn parts(&self, all: &mut Formulas, n: usize) -> Option<Vec<Part>> {
        match self.held().with_formulas.get(n).copied().flatten() {
            Some(step) => Some(self.recorded(all, n, step.get() as usize - 1)),
            None => self.guessed(all, n).map(|part| vec![part]),
        }
    }
    fn recorded(&self, all: &mut Formulas, n: usize, place: usize) -> Vec<Part> {
        let step = &self.lifted.steps[place];
        let begins = self.at(all, n);
        let mut written: HashMap<Id, Val> = HashMap::new();
        let mut parts = Vec::new();
        for (count, s) in step.stretches.iter().enumerate() {
            let at = At {
                results: s.calls().map(|call| Some(call.v)).collect(),
                stretch: Some((place, count)),
                here: s.from,
                next: step.next,
                written: Rc::new(written.clone()),
                ..begins.clone()
            };
            let way = self.way_of(all, step.kind, s, &at);
            let mut effects = Vec::new();
            for e in s.effects() {
                let key = self.key_of(all, e.place, step.run);
                effects.push(Did { place: e.place, key, target: e.target, f: e.f, v: e.v });
                written.insert(key, e.v);
            }
            for (cell, v) in &s.aside {
                written.insert(self.key_of(all, *cell, step.run), *v);
            }
            let calls = s.calls().map(|call| Called { f: call.f, v: call.v, callee: call.callee }).collect();
            let (conditions, next, ends) = (s.conditions.clone(), s.next, s.ends);
            parts.push(Part { at, way, effects, calls, conditions, next, ends });
        }
        parts
    }
    fn way_of(&self, all: &mut Formulas, opcode: Id, s: &Stretch, at: &At) -> Option<[usize; 3]> {
        let [opcode, block] = *self.blocks.get(&(opcode, s.at))?;
        let ways = &self.explained.opcodes[opcode].blocks[block].1;
        let is_same_end = |way: &Way| match (way.ending, s.ends) {
            (Ends::Returns(_), Ends::Returns(_)) => true,
            (a, b) => a == b,
        };
        let way = ways.iter().position(|way| {
            way.path == s.path && is_same_end(way) && way.split.iter().all(|asked| self.is_met(all, *asked, at))
        })?;
        Some([opcode, block, way])
    }
    // For a step behind those with formulas: the way of its opcode that fits what it wrote.
    fn guessed(&self, all: &mut Formulas, n: usize) -> Option<Part> {
        let held = self.held();
        let [opcode, block] = *self.blocks.get(&(held.states.kind(n), self.lifted.start))?;
        let begins = self.at(all, n);
        let places = held.states.places();
        let real = held.states.own_writes(n).into_iter().map(|(id, v)| (places[id as usize].name.key, v));
        let real: HashMap<Id, Val> = real.collect();
        for (count, way) in self.explained.opcodes[opcode].blocks[block].1.iter().enumerate() {
            let is_possible = !matches!(way.ends, Ends::Loop(_)) && way.is_explained(all);
            if !is_possible || !way.conditions.iter().all(|asked| self.is_met(all, *asked, &begins)) {
                continue;
            }
            let mut at = begins.clone();
            let Some(effects) = self.as_written(all, way, &mut at, &real) else { continue };
            let result = |k: usize| at.results.get(k).copied().flatten().unwrap_or(Val::Other);
            let results: Vec<Val> = (0..way.calls.len()).map(result).collect();
            let calls = way.calls.iter().zip(results);
            let calls = calls.map(|(f, v)| Called { f: *f, v, callee: self.callee(all, *f, &at) }).collect();
            let (conditions, next, ends) = (way.conditions.clone(), way.next, way.ends);
            return Some(Part { at, way: Some([opcode, block, count]), effects, calls, conditions, next, ends });
        }
        None
    }
    // The function that a step without formulas called, as far as the values at it say
    fn callee(&self, all: &mut Formulas, call: F, at: &At) -> Option<Val> {
        if !all.is(call, Kind::INVOKE) && !all.is(call, Kind::NEW) {
            return None;
        }
        let function = all.part(call, 0)?;
        if let Some(v @ Val::Object(_)) = self.evaluate(all, function, at) {
            return Some(v);
        }
        // Nobody can put another function into a text, so its name says which one it is.
        let (text, key) = all.cell(function)?;
        let Some(Val::Text(_) | Val::Cut(_)) = self.evaluate(all, text, at) else { return None };
        let Some(Val::Text(name)) = self.evaluate(all, key, at) else { return None };
        let (native, name) = (all.word("native"), all.texts.units(name).to_vec());
        let kinds = self.held().kinds.iter().filter(|(_, kind)| kind.what == native);
        let same = kinds.filter(|(_, kind)| *all.texts.units(kind.about) == name);
        same.map(|(id, _)| *id).min().map(Val::Object)
    }
    // What a way writes, if that is what was written
    fn as_written(&self, all: &mut Formulas, way: &Way, at: &mut At, real: &HashMap<Id, Val>) -> Option<Vec<Did>> {
        let mut effects = Vec::new();
        for e in &way.effects {
            let place = match e.target {
                Some((object, key)) => {
                    let [object, key] = [object, key].map(|f| self.evaluate(all, f, at));
                    Place::of(all, object?, key?)?
                }
                None => e.place,
            };
            let key = self.key_of(all, place, at.run);
            let real = *real.get(&key)?;
            // What a call gave was not kept for this step, but it is what stands where the result was put.
            if let (Kind::RESULT, Some(Item::Value(Val::Number(n)))) = (all.kind(e.f), all.item(e.f, 0)) {
                let n = n as usize;
                at.results.resize(at.results.len().max(n + 1), None);
                at.results[n] = Some(real);
            }
            let v = self.evaluate(all, e.f, at).filter(|v| is_it(all.settled(*v), all.settled(real)))?;
            effects.push(Did { place, key, target: e.target, f: e.f, v });
        }
        Some(effects)
    }
    pub fn is_explained(&self, all: &mut Formulas, n: usize) -> bool {
        let parts = self.parts(all, n).unwrap_or_default();
        !parts.is_empty() && parts.iter().all(|part| part.way.is_some_and(|way| self.way(way).is_explained(all)))
    }
    pub fn is_code(&self, all: &Formulas, v: Val) -> bool {
        let Val::Object(id) = v else { return false };
        let kind = self.held().kinds.get(&id);
        kind.is_some_and(|kind| ["function", "native", "bound"].iter().any(|what| all.is_word(kind.what, what)))
    }
}

/// Whether a text has nothing but digits
pub fn digits(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit())
}
/// The number of the object that a place lies in, and its name there
pub fn apart(key: &str) -> Option<(u32, &str)> {
    let (holder, name) = key.split_once('.')?;
    Some((holder.parse().ok().filter(|_| digits(holder))?, name))
}

struct Now<'a> {
    moments: &'a Moments,
    at: &'a At,
}
impl Now<'_> {
    fn get(&self, key: Id) -> Option<Val> {
        if let Some(v) = self.at.written.get(&key) {
            return Some(*v);
        }
        self.moments.held().states.value(self.moments.id(key)?, self.at.step)
    }
}
impl Moment for Now<'_> {
    fn read(&mut self, all: &mut Formulas, object: Val, key: Val) -> Option<Val> {
        if let (Val::Text(text), Val::Number(n)) = (object, key) {
            let unit = all.texts.units(text).get(n as usize).filter(|_| n >= 0.0);
            return Some(Val::Number(unit.map_or(f64::NAN, |unit| f64::from(*unit))));
        }
        let place = Place::of(all, object, key)?;
        let key = self.moments.key_of(all, place, self.at.run);
        self.get(key)
    }
    fn variable(&mut self, all: &mut Formulas, name: Id) -> Option<Val> {
        let key = self.moments.key_of(all, Place::Variable(name), self.at.run);
        self.get(key)
    }
    fn object(&mut self, _: &mut Formulas, name: Id) -> Option<Val> {
        self.moments.lifted.runs[self.at.run].things.get(name)
    }
    fn known(&self, f: F) -> Option<Val> {
        let (step, stretch) = self.at.stretch?;
        self.moments.lifted.steps[step].stretches[stretch].known.get(f)
    }
    fn result(&self, n: f64) -> Option<Val> {
        self.at.results.get(n as usize).filter(|_| n >= 0.0).copied().flatten()
    }
    fn is_code(&self, object: Val) -> bool {
        matches!(object, Val::Object(id) if self.moments.lifted.code.contains(&id))
    }
    fn cuts(&self) -> &[CutText] {
        &self.moments.lifted.cuts
    }
    fn program(&self) -> Val {
        self.moments.lifted.runs[self.at.run].memory
    }
    fn pc(&self) -> f64 {
        self.at.pc
    }
    fn next(&self) -> Option<f64> {
        self.at.next
    }
    fn here(&self) -> Option<f64> {
        self.at.here
    }
    fn opcode(&self) -> Option<Val> {
        Some(self.at.opcode)
    }
    fn threw(&self) -> Option<Val> {
        None
    }
}
