//! What a run found when it began, and what a formula stands for at that moment.

use crate::explain::Memory;
use crate::formula::evaluate::Moment;
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::lifted::{Call, Id, Key, Lifted, Place, Stretch, Things};
use crate::same_bytes::{Overwritten, SameBytes};
use crate::value::{CutText, Val};
use crate::verdict::after::reads_only;
use crate::walk::place::Table;
use std::collections::{HashMap, HashSet};

/// What one run found when it began, and which places were written until it ended, also by runs inside it
#[derive(Clone)]
pub struct Beginning {
    /// The number of the run
    pub run: usize,
    pub initial: Memory,
    /// The places of `initial` as they were found, the first one in front
    pub order: Vec<Place>,
    pub written: HashSet<Place>,
    /// The names of objects. Those that are found here are added.
    pub things: Things,
    /// Lists that were asked for their length when an entry at their end had been written: they can have been shorter.
    pub grown: HashSet<u32>,
}

/// The memory at an address of the program
pub struct Here<'a> {
    pub memory: &'a Memory,
    pub lifted: &'a Lifted,
    pub things: &'a Things,
    pub program: Val,
    pub pc: f64,
    pub opcode: Val,
    /// What the recording says about formulas of the step. Nothing for one that had several values
    pub known: Option<&'a Table<F, Option<Val>>>,
}
impl Moment for Here<'_> {
    fn read(&mut self, all: &mut Formulas, object: Val, key: Val) -> Option<Val> {
        if let (Val::Text(text), Val::Number(n)) = (object, key) {
            let unit = all.texts.units(text).get(n as usize).filter(|_| n >= 0.0);
            return Some(Val::Number(unit.map_or(f64::NAN, |unit| f64::from(*unit))));
        }
        let place = Place::of(all, object, key)?;
        self.memory.places.get(&place).copied()
    }
    fn variable(&mut self, _: &mut Formulas, name: Id) -> Option<Val> {
        self.memory.places.get(&Place::Variable(name)).copied()
    }
    fn object(&mut self, _: &mut Formulas, name: Id) -> Option<Val> {
        self.things.get(name)
    }
    fn known(&self, f: F) -> Option<Val> {
        self.known.and_then(|known| known.get(&f).copied().flatten())
    }
    fn result(&self, _: f64) -> Option<Val> {
        None
    }
    fn is_code(&self, object: Val) -> bool {
        matches!(object, Val::Object(id) if self.lifted.code.contains(&id))
    }
    fn cuts(&self) -> &[CutText] {
        &self.lifted.cuts
    }
    fn program(&self) -> Val {
        self.program
    }
    fn pc(&self) -> f64 {
        self.pc
    }
    fn next(&self) -> Option<f64> {
        None
    }
    fn here(&self) -> Option<f64> {
        None
    }
    fn opcode(&self) -> Option<Val> {
        Some(self.opcode)
    }
    fn threw(&self) -> Option<Val> {
        None
    }
}

/// The steps between the beginning and the end of a run, as numbers of `lifted.steps`. `order`: all of them by time
pub fn in_time<'a>(lifted: &Lifted, order: &'a [usize], run: usize) -> &'a [usize] {
    let (from, until) = lifted.runs[run].time;
    let low = order.partition_point(|n| lifted.steps[*n].at < from);
    let high = low + order[low..].iter().take_while(|n| lifted.steps[**n].at <= until).count();
    &order[low..high]
}

impl Beginning {
    pub fn of(all: &mut Formulas, lifted: &Lifted, order: &[usize], run: usize) -> Self {
        let Run { memory: program, things, .. } = Run::of(lifted, run);
        let steps: Vec<_> = in_time(lifted, order, run).iter().map(|n| &lifted.steps[*n]).collect();
        let stretches = || steps.iter().flat_map(|step| step.stretches.iter().map(move |s| (*step, s)));
        let (mut initial, mut written) = (Memory::default(), HashSet::new());
        let before = Run::of(lifted, run).before;
        let mut order = Vec::new();
        let mut find = |initial: &mut Memory, place: Place, v: Val| {
            initial.places.entry(place).or_insert_with(|| {
                order.push(place);
                v
            });
        };
        let mut by_others = HashSet::new(); // What functions between two runs wrote
        let mut met = HashSet::new(); // Objects that were there and that an instruction came by
        let is_asking = |(f, answer): &(F, bool)| *answer && asked_for(all, *f).is_some();
        let asks = stretches().any(|(step, s)| step.run == run && s.conditions.iter().any(is_asking));
        let mut now = asks.then(Memory::default);
        let length = Key::Name(all.word("length"));
        let (mut ends, mut grown) = (HashMap::new(), HashSet::new()); // How long a list is at least
        let same = SameBytes::new(&lifted.beside.shown);
        let mut bytes = Overwritten::default();
        for (step, s) in stretches() {
            let is_own = step.run == run;
            // What is read before anything wrote it was there from the beginning. Also what only a run inside this one
            // reads, in an object that was there. V8 counts objects when it meets them, so one that lies in such an
            // object can have a higher number.
            for (place, v) in s.reads.iter().filter(|(place, _)| !written.contains(place) && !bytes.has(&same, *place))
            {
                let first = s.began.get(*place).unwrap_or(*v);
                let is_known = |id: &u32| before.is_some_and(|b| *id <= b) || met.contains(id);
                let was_there = !by_others.contains(place) && matches!(place, Place::Entry(id, _) if is_known(id));
                if let (true, Val::Object(id) | Val::Cut(id)) = (was_there, first) {
                    met.insert(id);
                }
                if is_own || was_there {
                    if let (Place::Entry(id, key), Val::Number(long), false) =
                        (place, first, initial.places.contains_key(place))
                    {
                        let is_end = *key == length && ends.get(id).is_some_and(|end| f64::from(*end) >= long);
                        if is_end && lifted.arrays.contains(id) {
                            grown.insert(*id);
                        }
                    }
                    find(&mut initial, *place, first);
                }
            }
            by_others.extend(s.aside.iter().map(|(place, _)| *place));
            if !same.is_empty() {
                s.aside.iter().for_each(|(place, _)| bytes.write(&same, *place));
                for (place, v) in writes_bytes(all, lifted, s, &same, &mut bytes) {
                    if is_own && !written.contains(&place) {
                        find(&mut initial, place, v);
                    }
                }
            }
            let effects = s.effects().filter(|e| is_own || e.target.is_some());
            if let Some(now) = &mut now {
                if is_own {
                    now.found(&s.reads);
                    let (pc, opcode) = (step.pc, step.opcode);
                    let at = Here { memory: now, lifted, things, program, pc, opcode, known: None };
                    for place in found_in(all, s, at) {
                        if !written.contains(&place) {
                            find(&mut initial, place, Val::Undefined);
                        }
                    }
                }
                now.places.extend(effects.clone().map(|e| (e.place, e.v)));
            }
            for place in effects.map(|e| e.place) {
                written.insert(place);
                // What the same instruction wrote can come after its question, and what others wrote can have made it.
                if let Place::Entry(id, Key::Index(n)) = place {
                    let end = ends.entry(id).or_insert(0);
                    *end = n.saturating_add(1).max(*end);
                }
            }
        }
        let things = things.clone();
        without_grown(all, &mut initial, stretches().map(|(_, s)| s));
        order.retain(|place| initial.places.contains_key(place));
        Self { run, initial, order, written, things, grown }
    }
    /// A variable that nobody had before begins with this.
    pub fn begins_with(&mut self, name: Id, v: Val) {
        let place = Place::Variable(name);
        if self.initial.places.insert(place, v).is_none() {
            self.order.push(place);
        }
    }
    /// The place in memory that a formula stood for when the run began
    pub fn place(&self, all: &mut Formulas, lifted: &Lifted, f: F) -> Option<Place> {
        if let Some(Item::Value(Val::Text(name))) = all.item(f, 0).filter(|_| all.is(f, Kind::VAR)) {
            return Some(Place::Variable(name));
        }
        let (holder, key) = all.cell(f)?;
        let (holder, key) = (self.value(all, lifted, holder)?, self.value(all, lifted, key)?);
        Place::of(all, holder, key)
    }
    /// What a formula stood for when the run began
    pub fn value(&self, all: &mut Formulas, lifted: &Lifted, f: F) -> Option<Val> {
        let program = lifted.runs[self.run].memory;
        let (memory, things) = (&self.initial, &self.things);
        let mut at = Here { memory, lifted, things, program, pc: f64::NAN, opcode: Val::Undefined, known: None };
        all.evaluate(f, &mut at)
    }
}
// What a stretch writes into lists that show the same bytes. Gives what it read there before, in a step of its own.
fn writes_bytes(
    all: &mut Formulas,
    lifted: &Lifted,
    s: &Stretch,
    same: &SameBytes,
    bytes: &mut Overwritten,
) -> Vec<(Place, Val)> {
    let mut found = Vec::new();
    let calls: Vec<Call> = s.calls().collect();
    for at in 0..=calls.len() {
        s.effects().filter(|e| e.since.min(calls.len()) == at).for_each(|e| bytes.write(same, e.place));
        let Some(call) = calls.get(at) else { break };
        let given: Vec<u32> = call.given.iter().filter_map(|id| u32::try_from(*id).ok()).collect();
        let given = given.into_iter().filter(|id| same.get(*id).is_some());
        if let Some(key) = call.key {
            let places: Vec<Place> = given.filter_map(|id| Place::of(all, Val::Object(id), key)).collect();
            found.extend(places.into_iter().filter(|place| !bytes.has(same, *place)).map(|place| (place, call.v)));
        } else if !reads_only(all, lifted, call) {
            given.for_each(|id| bytes.write_all(same, id));
        }
    }
    found
}
struct Run<'a> {
    memory: Val,
    things: &'a Things,
    before: Option<u32>,
}
impl<'a> Run<'a> {
    fn of(lifted: &'a Lifted, n: usize) -> Self {
        let crate::lifted::Run { memory, things, before, .. } = &lifted.runs[n];
        Self { memory: *memory, things, before: *before }
    }
}

/// Behind the length that a list began with nothing can have been. unshift() and splice() moved it there, and what was
/// read there later is no part of the beginning. Neither is the length that they left. Only for lists that a built-in
/// function got as a whole.
fn without_grown<'a>(all: &mut Formulas, initial: &mut Memory, stretches: impl Iterator<Item = &'a Stretch> + Clone) {
    let id_of = |place: &Place| if let Place::Entry(id, _) = place { Some(*id) } else { None };
    let given: HashSet<u32> =
        stretches.clone().flat_map(|s| s.began.iter().filter_map(|(place, _)| id_of(place))).collect();
    if given.is_empty() {
        return;
    }
    let length = Key::Name(all.word("length"));
    // Object -> how long it was when one of those functions got it, or when the script itself asked before that. With a
    // push() in front of such a function only the second is known.
    let mut lengths: HashMap<u32, f64> = HashMap::new();
    for s in stretches {
        for (place, v) in s.began.iter().chain(&s.reads) {
            if let (Place::Entry(id, key), Val::Number(n)) = (place, v) {
                if *key == length && given.contains(id) {
                    lengths.entry(*id).or_insert(*n);
                }
            }
        }
    }
    initial.places.retain(|place, v| match place {
        Place::Entry(id, Key::Index(n)) if !matches!(v, Val::Undefined) => {
            lengths.get(id).is_none_or(|length| f64::from(*n) < *length)
        }
        Place::Entry(id, key) if *key == length => {
            *v = lengths.get(id).map_or(*v, |length| Val::Number(*length));
            true
        }
        _ => true,
    });
}
/// The object and the key of a question whether something is there
pub fn asked_for(all: &Formulas, f: F) -> Option<(F, F)> {
    if all.is(f, Kind::IN) {
        return Some((all.part(f, 1)?, all.part(f, 0)?));
    }
    let Some(Item::Value(Val::Text(name))) = all.item(f, 0).filter(|_| all.is(f, Kind::CALL)) else { return None };
    if all.is_word(name, "hasOwn") {
        Some((all.part(f, 2)?, all.part(f, 3)?))
    } else if all.is_word(name, "hasOwnProperty") {
        Some((all.part(f, 1)?, all.part(f, 2)?))
    } else {
        None
    }
}
/// What every object has
const EVERYWHERE: [&str; 12] = [
    "constructor",
    "__proto__",
    "hasOwnProperty",
    "isPrototypeOf",
    "propertyIsEnumerable",
    "toLocaleString",
    "toString",
    "valueOf",
    "__defineGetter__",
    "__defineSetter__",
    "__lookupGetter__",
    "__lookupSetter__",
];
/// Places that a stretch was told are there. Nobody has to have read them: a variable can be written first.
fn found_in(all: &mut Formulas, s: &Stretch, mut at: Here) -> Vec<Place> {
    let mut places = Vec::new();
    for (f, _) in s.conditions.iter().filter(|(_, answer)| *answer) {
        let Some((object, key)) = asked_for(all, *f) else { continue };
        let (Some(object), Some(key)) = (all.evaluate(object, &mut at), all.evaluate(key, &mut at)) else { continue };
        let is_name = match all.settled(key) {
            Val::Text(name) => !EVERYWHERE.iter().any(|word| all.is_word(name, word)),
            Val::Number(_) => true,
            _ => false,
        };
        if is_name && matches!(object, Val::Object(id) if at.lifted.plain.contains(&id)) {
            places.extend(Place::of(all, object, key));
        }
    }
    places
}
