//! Finds places that look like the dispatcher of a VM by what they do, over a whole trace and without formulas.
//!
//! dispatch.rs knows a dispatcher by where its opcode came from: a number that was read from a list. A VM that puts its
//! opcodes together from single bits, or that gets its handlers out of a getter, hides that. What it cannot hide is
//! that it runs a program. One place calls many functions, and some number tells which one comes next:
//!
//!   the same number always leads to the same function, also when the program comes back to it
//!   more numbers than functions, because a program uses an instruction at more than one address
//!   the number does not only count up: programs jump, and their instructions differ in length
//!
//! A list of listeners, or a callback that goes through a list, has one number for each function. Nothing here proves
//! that a place is a dispatcher; it says where to look.
//!
//! The first two looks at the trace need no formulas, see steps.rs, and the third one is in site_program.rs.

use super::code::{Does, Function, Instruction};
use super::dispatch::{Dispatch, Kind, Trace};
use super::host::Host;
use super::lift::{ByCall, Position as Held};
pub use super::site_program::List;
use super::site_program::{self, Sample};
use super::step_programs;
use crate::fault::Fault;
use crate::steps::{Reader, Seen, Watches};
use crate::value::{number_of_text, text_of_number, Texts, Val};
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

const FEWEST_CALLS: usize = 30;
const FEWEST_TARGETS: usize = 5;
const FEWEST_EACH: usize = 3; // Calls of each function, on average
const MOST_COMMON: f64 = 0.6; // Of the calls of a place may go to one function
const MOST_SITES: usize = 16; // Are watched a second time
const MOST_PLACES: usize = 4000; // Numbers that are watched for one place
const TRIAL: usize = 64; // Calls after which a number that seldom changes is no longer watched
const MOSTLY: f64 = 0.75; // Of the calls have a new number
const WRONG: f64 = 0.02; // Of the calls may contradict a number
/// So many functions tell the next one, as a number and as a text
pub const HISTORIES: [(usize, &str); 4] = [(1, "1"), (2, "2"), (3, "3"), (6, "6")];
const SAMPLES: usize = 40; // Calls of a place that are walked back
const EACH: u64 = 1 << 18; // Steps after which the host is asked

/// The number of a function, and the offset of the bytecode in there that calls something
pub type Site = (u32, u32);

/// What counts as one function: each object, or all closures of the same code
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Name<'a> {
    Object(u32),
    Like(&'a [u8], &'a [u8]),
    /// One that the trace says nothing else of
    Alone(&'a [u8], u32),
}
#[derive(Clone, Copy, PartialEq)]
enum By {
    Object,
    Code,
}
impl By {
    fn name<'a>(self, (id, what, about): (u32, &'a [u8], &'a [u8])) -> Name<'a> {
        match self {
            By::Object => Name::Object(id),
            By::Code if about.is_empty() => Name::Alone(what, id),
            By::Code => Name::Like(what, about),
        }
    }
}
/// The calls of one place in one of the two ways to count
struct Counted<'a> {
    by: By,
    sequence: Vec<u32>,
    targets: HashMap<Name<'a>, u32>,
    counts: Vec<usize>,
}
impl Counted<'_> {
    fn most_common(&self) -> f64 {
        self.counts.iter().max().map_or(0.0, |most| *most as f64)
    }
    fn is_many(&self) -> bool {
        let (calls, targets) = (self.sequence.len(), self.counts.len());
        calls >= FEWEST_CALLS
            && targets >= FEWEST_TARGETS
            && calls >= targets * FEWEST_EACH
            && self.most_common() <= calls as f64 * MOST_COMMON
    }
}
/// What was called in one run of the function that calls
struct Run {
    all: Vec<(u32, Val)>,
    known: HashSet<u32>,
}
struct Place<'a> {
    site: Site,
    ways: Vec<Counted<'a>>,
    runs: Vec<Run>,
    run_at: HashMap<u64, usize>,
}
/// The first look: each place that calls something, how often and what
#[derive(Default)]
struct Calls<'a> {
    places: Vec<Place<'a>>,
    at: HashMap<Site, usize>,
    /// Of the objects that were called, by what they are
    described: HashMap<u32, (&'a [u8], &'a [u8])>,
}
impl<'a> Watches<'a> for Calls<'a> {
    fn calls(&mut self, seen: &mut Seen<'_, 'a>, target: Val, offset: u32) {
        let Some(object) = seen.object(target) else { return };
        let site = (seen.code, offset);
        let at = *self.at.entry(site).or_insert_with(|| {
            let ways = [By::Object, By::Code].map(|by| Counted {
                by,
                sequence: Vec::new(),
                targets: HashMap::new(),
                counts: Vec::new(),
            });
            self.places.push(Place { site, ways: ways.into(), runs: Vec::new(), run_at: HashMap::new() });
            self.places.len() - 1
        });
        let Place { ways, runs, run_at, .. } = &mut self.places[at];
        for Counted { by, sequence, targets, counts } in ways {
            let next = targets.len() as u32;
            let number = *targets.entry(by.name(object)).or_insert(next);
            if number == next {
                counts.push(0);
            }
            counts[number as usize] += 1;
            sequence.push(number);
        }
        let run = *run_at.entry(seen.function).or_insert_with(|| {
            runs.push(Run { all: Vec::new(), known: HashSet::new() });
            runs.len() - 1
        });
        let (id, what, about) = object;
        if runs[run].known.insert(id) {
            runs[run].all.push((id, target));
            self.described.insert(id, (what, about));
        }
    }
}

/// In how many calls the last `n` functions tell the next one, of those where the same `n` came more than once
fn known_from(sequence: &[u32], n: usize) -> Option<f64> {
    let mut after: HashMap<&[u32], HashMap<u32, usize>> = HashMap::new();
    for all in sequence.windows(n + 1) {
        *after.entry(&all[..n]).or_default().entry(all[n]).or_default() += 1;
    }
    let sums = after.values().map(|next| (next.values().sum::<usize>(), next.values().max().copied().unwrap_or(0)));
    let (all, right) = sums.filter(|(sum, _)| *sum > 1).fold((0, 0), |(a, b), (sum, most)| (a + sum, b + most));
    (all > 0).then(|| right as f64 / all as f64)
}
// Numbers as the keys of a Map: 0 and -0 are the same, and so are all that are none.
fn bits(x: f64) -> u64 {
    if x.is_nan() { f64::NAN } else { x + 0.0 }.to_bits()
}

/// What one number has to say about the calls of a place
#[derive(Default)]
struct Teller {
    order: u64, // Among those of its place
    seen: usize,
    wrong: usize,
    again: usize,              // Calls with a value that was there before
    values: HashMap<u64, u32>, // Value -> function
    forward: HashSet<u64>,     // Steps by which it went on
    first: Option<f64>,        // The smallest one
    landings: HashSet<u64>,    // Where it went on after it went back
    last: f64,
}
impl Teller {
    fn take(&mut self, value: f64, target: u32) {
        match self.values.get(&bits(value)) {
            Some(known) => {
                self.again += 1;
                self.wrong += (*known != target) as usize;
            }
            None => {
                self.values.insert(bits(value), target);
            }
        }
        if self.seen > 0 {
            let stride = value - self.last;
            if stride > 0.0 {
                self.forward.insert(bits(stride));
            }
            if value < self.last {
                self.landings.insert(bits(value));
            }
        }
        self.seen += 1;
        self.first = Some(match self.first {
            Some(first) if first.is_nan() || value.is_nan() => f64::NAN,
            Some(first) => first.min(value),
            None => value,
        });
        self.last = value;
    }
    // It went back to somewhere else than the beginning, or on in steps that differ, as no plain counter does.
    fn jumps(&self) -> bool {
        let first = self.first.unwrap_or(f64::NAN);
        self.forward.len() > 1 || self.landings.iter().any(|value| f64::from_bits(*value) != first)
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Slot {
    Number(u64),
    Text(u32), // Its number among the names
}
/// Something that holds a number
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Holder<'a> {
    /// Of the function that calls: its place in the tables
    Register(u32),
    Entry(u32, Slot),
    /// The entry of the object of this kind that got one last: each call of a VM can have a memory of its own.
    Any(&'a [u8], Slot),
    Scope(u64, i32),
}
type Place_ = u32; // Its number in `Watch`

struct Watched {
    way: usize, // Of the two to count
    calls: usize,
    from: usize, // Of the log
    tellers: HashMap<Place_, Teller>,
    count: u64, // Tellers that there ever were
    wanted: HashSet<usize>,
    samples: Vec<Sample>,
}
/// What is kept for a function that runs: where its stretch begins, and its first one
struct Around {
    near: u64,
    first: u64,
    behind: HashMap<u32, u64>, // Where the stretch began that called the last time from this place
}
/// The second look: the numbers that change between two calls of each place
struct Watch<'a, 'c> {
    places: &'c [Place<'a>],
    at: HashMap<Site, usize>,
    sites: Vec<Vec<Watched>>,
    running: HashMap<u64, Around>,
    numbers: HashMap<Holder<'a>, Place_>,
    holders: Vec<Holder<'a>>,
    written: Vec<f64>, // By the number of the place
    log: Vec<Place_>,  // The last places that were written, in their order
    dropped: usize,    // Places that were written before those
    names: HashMap<Vec<u16>, u32>,
    texts: Vec<Vec<u16>>,      // The names by their number
    slots: HashMap<u32, Slot>, // Number of a text -> what it is as a name
}
impl<'a> Watch<'a, '_> {
    fn number(&mut self, holder: Holder<'a>) -> Place_ {
        let next = self.holders.len() as Place_;
        let number = *self.numbers.entry(holder).or_insert(next);
        if number == next {
            self.holders.push(holder);
            self.written.push(0.0);
        }
        number
    }
    fn wrote(&mut self, holder: Holder<'a>, value: Val) {
        let Val::Number(value) = value else { return };
        let place = self.number(holder);
        self.written[place as usize] = value;
        self.log.push(place);
        if self.log.len() >= MOST_PLACES * 2 {
            self.log.drain(..MOST_PLACES);
            self.dropped += MOST_PLACES;
        }
    }
    // `list[1]` and `list['1']` are one place.
    fn slot(&mut self, texts: &mut Texts, key: Val) -> Option<Slot> {
        let n = match key {
            Val::Number(x) => return Some(Slot::Number(bits(x))),
            Val::Text(n) => n,
            _ => return None,
        };
        if let Some(known) = self.slots.get(&n) {
            return Some(*known);
        }
        let units = texts.units(n);
        let text = String::from_utf16_lossy(units);
        let number = number_of_text(&text);
        let slot = if text_of_number(number) == text {
            Slot::Number(bits(number))
        } else {
            let next = self.names.len() as u32;
            let name = *self.names.entry(units.to_vec()).or_insert(next);
            if name == next {
                self.texts.push(units.to_vec());
            }
            Slot::Text(name)
        };
        self.slots.insert(n, slot);
        Some(slot)
    }
}
impl Watched {
    fn tell(&mut self, place: Place_, value: f64, number: u32) {
        if !self.tellers.contains_key(&place) {
            if self.tellers.len() >= MOST_PLACES {
                return;
            }
            self.count += 1;
            self.tellers.insert(place, Teller { order: self.count, ..Teller::default() });
        }
        if let Some(teller) = self.tellers.get_mut(&place) {
            teller.take(value, number);
        }
    }
}
impl<'a> Watches<'a> for Watch<'a, '_> {
    fn opens(&mut self, function: u64, steps: u64) {
        let new = || Around { near: steps, first: steps, behind: HashMap::new() };
        self.running.entry(function).or_insert_with(new).near = steps;
    }
    fn leaves(&mut self, function: u64) {
        self.running.remove(&function);
    }
    fn puts(&mut self, seen: &mut Seen<'_, 'a>, object: Val, key: Val) {
        if !matches!(seen.acc, Val::Number(_)) {
            return;
        }
        let Some((id, what, _)) = seen.object(object) else { return };
        let Some(slot) = self.slot(seen.texts, key) else { return };
        self.wrote(Holder::Entry(id, slot), seen.acc);
        self.wrote(Holder::Any(what, slot), seen.acc);
    }
    fn puts_in_scope(&mut self, seen: &mut Seen<'_, 'a>, scope: u64, slot: i32) {
        self.wrote(Holder::Scope(scope, slot), seen.acc);
    }
    fn calls(&mut self, seen: &mut Seen<'_, 'a>, target: Val, offset: u32) {
        let Some(site) = self.at.get(&(seen.code, offset)).copied() else { return };
        let Some(object) = seen.object(target) else { return };
        let Some(around) = self.running.get_mut(&seen.function) else { return };
        let near = site_program::Start { step: around.near, passed: 0 };
        let wide = match around.behind.insert(offset, around.near) {
            Some(step) => site_program::Start { step, passed: 1 },
            None => site_program::Start { step: around.first, passed: 0 },
        };
        let registers: Vec<(Place_, f64)> = (seen.registers.iter().enumerate())
            .filter_map(|(slot, v)| if let Val::Number(x) = v { Some((slot as u32, *x)) } else { None })
            .map(|(slot, x)| (self.number(Holder::Register(slot)), x))
            .collect();
        for watched in &mut self.sites[site] {
            let way = &self.places[site].ways[watched.way];
            let Some(number) = way.targets.get(&way.by.name(object)).copied() else { continue };
            watched.calls += 1;
            let mut changed = HashSet::new();
            for place in &self.log[watched.from.saturating_sub(self.dropped).min(self.log.len())..] {
                if changed.insert(*place) {
                    watched.tell(*place, self.written[*place as usize], number);
                }
            }
            watched.from = self.dropped + self.log.len();
            for (place, value) in &registers {
                watched.tell(*place, *value, number);
            }
            if watched.wanted.contains(&watched.calls) {
                let values = watched.tellers.iter().map(|(place, teller)| (*place, teller.last)).collect();
                watched.samples.push(Sample { target: object.0, near, wide, now: seen.steps, values });
            }
            if watched.calls % TRIAL == 0 {
                let calls = watched.calls;
                watched.tellers.retain(|_, one| one.seen * 2 >= calls && one.wrong * 4 <= one.seen);
            }
        }
    }
}

/// The number that tells which function is called
pub struct Position {
    pub place: String,
    pub is: Where,
    pub addresses: usize,
    pub seen: usize,
    pub wrong: usize,
    pub again: usize,
    pub rivals: usize,
}
/// Where a lift finds it
#[derive(Clone)]
pub enum Where {
    Register(String),
    /// In the object with this number, or in the one of this kind that got such an entry last
    Entry(u32, String),
    Any(String, String),
    /// A variable of a scope, which a lift does not ask for
    Scope,
}
pub struct CallSite {
    pub site: Site,
    /// Where the function begins that calls
    pub script: u32,
    pub start: u32,
    pub calls: usize,
    pub targets: usize,
    /// Number of a function -> its name, if each run has functions of its own
    pub handlers: Option<Vec<(u32, String)>>,
    pub common: f64,
    pub runs: usize,
    /// How well the last functions tell the next one, for each of `HISTORIES`
    pub known: [Option<f64>; 4],
    pub position: Option<Position>,
    /// The list that the choice was read from at that position
    pub program: Option<List>,
}

// A VM that is set up anew for each run has other functions each time. Those of one code are told apart by when they
// were made after the first that ran.
fn handler_names(place: &Place, described: &HashMap<u32, (&[u8], &[u8])>) -> Vec<(u32, String)> {
    let mut names = Vec::new();
    let mut known = HashSet::new();
    for run in &place.runs {
        let mut first: HashMap<Name, u32> = HashMap::new();
        let name = |id: u32| described.get(&id).map(|(what, about)| By::Code.name((id, what, about)));
        for (id, _) in &run.all {
            let Some(name) = name(*id) else { continue };
            let least = first.entry(name).or_insert(*id);
            *least = (*least).min(*id);
        }
        // One name after the other, each with its functions
        let mut order: Vec<Name> = Vec::new();
        for (id, _) in &run.all {
            order.extend(name(*id).filter(|name| !order.contains(name)));
        }
        for one in order {
            let least = first[&one];
            for (id, _) in run.all.iter().filter(|(id, _)| name(*id) == Some(one)) {
                if !known.insert(*id) {
                    continue;
                }
                let text = |bytes: &[u8]| bytes.iter().map(|b| *b as char).collect::<String>();
                let name = match one {
                    Name::Object(id) => id.to_string(),
                    Name::Like(what, about) => format!("{} {}", text(what), text(about)),
                    Name::Alone(what, id) => format!("{} {id}", text(what)),
                };
                names.push((*id, format!("{name} {}", id - least)));
            }
        }
    }
    names
}

/// Reads the first `most` steps.
fn look<'a, W: Watches<'a>>(reader: &mut Reader<'a, W>, host: &dyn Host, size: usize, most: u64) -> Result<(), Fault> {
    let mut next = 0;
    while next < most {
        next = most.min(next + EACH);
        let at = reader.run_to(next)?;
        if at >= size {
            break;
        }
        if !host.goes_on(0, at, reader.steps) {
            return Err(Fault::Stopped);
        }
    }
    Ok(())
}
/// All places in the first `most` steps of a trace that call many functions, the most used first
pub(super) fn call_sites(trace: &mut Trace, most: u64) -> Result<Vec<CallSite>, Fault> {
    let (programs, host) = (step_programs::programs(trace.code)?, trace.host);
    // This reader looks back and ahead, so it takes all of it at once.
    let mut steps = vec![0; trace.size];
    host.read(0, &mut steps);
    let (steps, size) = (&steps[..], trace.size);
    let (texts, in_source) = (trace.texts.clone(), trace.in_source.clone());
    let mut reader = Reader::new(&programs, texts, &trace.constants, in_source.clone(), steps, Calls::default());
    look(&mut reader, host, size, most)?;
    let Reader { watcher: Calls { mut places, described, .. }, texts, .. } = reader;
    for place in &mut places {
        place.ways.retain(Counted::is_many);
        // Both ways to count give the same if no code has more than one closure.
        if let [one, other] = &place.ways[..] {
            if other.counts.len() >= one.counts.len() {
                place.ways.truncate(1);
            }
        }
    }
    places.retain(|place| !place.ways.is_empty());
    places.sort_by_key(|place| Reverse(place.ways[0].sequence.len()));
    places.truncate(MOST_SITES);
    if places.is_empty() {
        return Ok(Vec::new());
    }
    let watched = |(way, counted): (usize, &Counted)| {
        let all = counted.sequence.len();
        let count = SAMPLES.min(all);
        let wanted = (0..count).map(|k| k * all / count + 1).collect();
        Watched { way, calls: 0, from: 0, tellers: HashMap::new(), count: 0, wanted, samples: Vec::new() }
    };
    let watch = Watch {
        places: &places,
        at: places.iter().enumerate().map(|(n, place)| (place.site, n)).collect(),
        sites: places.iter().map(|place| place.ways.iter().enumerate().map(watched).collect()).collect(),
        running: HashMap::new(),
        numbers: HashMap::new(),
        holders: Vec::new(),
        written: Vec::new(),
        log: Vec::new(),
        dropped: 0,
        names: HashMap::new(),
        texts: Vec::new(),
        slots: HashMap::new(),
    };
    let mut reader = Reader::new(&programs, texts, &trace.constants, in_source, steps, watch);
    look(&mut reader, host, size, most)?;
    let Watch { sites, holders, texts, .. } = reader.watcher;
    let mut out = Vec::new();
    for (place, watched) in places.iter().zip(sites) {
        let found = watched.iter().enumerate().find_map(|(n, one)| Some((n, best_of(place, one)?)));
        let best = found.as_ref().map_or(0, |(n, _)| *n);
        let Watched { way, samples, .. } = &watched[best];
        let Counted { by, sequence, counts, .. } = &place.ways[*way];
        let mut program = None;
        if let Some((_, (number, _))) = &found {
            program = site_program::list_behind(trace, place.site, samples, *number)?;
        }
        let position = found.map(|(_, (number, position))| {
            let slot = |slot: Slot| match slot {
                Slot::Number(x) => text_of_number(f64::from_bits(x)),
                Slot::Text(n) => String::from_utf16_lossy(&texts[n as usize]),
            };
            let is = match holders[number as usize] {
                Holder::Register(n) => Where::Register(programs[&place.site.0].register(n)),
                Holder::Entry(id, key) => Where::Entry(id, slot(key)),
                Holder::Any(what, key) => Where::Any(what.iter().map(|b| *b as char).collect(), slot(key)),
                Holder::Scope(..) => Where::Scope,
            };
            let text = match (&is, holders[number as usize]) {
                (Where::Register(name), _) => format!("register {name}"),
                (Where::Entry(id, key), _) => format!("{id}.{key}"),
                (Where::Any(what, key), _) => format!("any {what}.{key}"),
                (_, Holder::Scope(scope, slot)) => format!("scope {scope}.{slot}"),
                _ => String::new(),
            };
            Position { place: text, is, ..position }
        });
        let function = trace.code.by_number.get(&place.site.0).ok_or(Fault::NoCode(place.site.0))?;
        let Function { script, start, .. } = trace.code.functions[*function as usize];
        out.push(CallSite {
            site: place.site,
            script,
            start,
            calls: sequence.len(),
            targets: counts.len(),
            handlers: (*by == By::Code).then(|| handler_names(place, &described)),
            common: place.ways[*way].most_common() / sequence.len() as f64,
            runs: place.runs.len(),
            known: HISTORIES.map(|(n, _)| known_from(sequence, n)),
            position,
            program,
        });
    }
    Ok(out)
}
/// What a lift needs to cut a trace at such a place, or nothing if its position or its program is not known
pub(super) fn dispatch_from(one: &CallSite, trace: &mut Trace) -> Option<(Dispatch, ByCall)> {
    let (position, program) = (one.position.as_ref()?, one.program.as_ref()?);
    let code = *trace.code.by_number.get(&one.site.0)?;
    let (of, offset) = (&trace.code.functions[code as usize], one.site.1);
    let mut words = trace.shared.words.take().unwrap_or_default();
    let mut key = |key: &String| {
        let is_index = !key.is_empty() && key.bytes().all(|b| b.is_ascii_digit());
        if is_index {
            Val::Number(number_of_text(key))
        } else {
            Val::Text(trace.texts.add_str(key))
        }
    };
    let position = match &position.is {
        Where::Register(name) => of.slot_of(name).map(Held::Register),
        Where::Entry(id, name) => Some(Held::Entry(Some(*id), words.of(""), key(name))),
        Where::Any(what, name) => Some(Held::Entry(None, words.of(what), key(name))),
        Where::Scope => None,
    };
    trace.shared.words = Some(words);
    let site = (code, offset);
    let is_around = |i: &&Instruction| {
        i.does == Does::JumpLoop && i.offset > offset && u32::try_from(of.goal(i)).is_ok_and(|head| head <= offset)
    };
    let mut heads: Vec<(u32, u32)> = of.all.iter().filter(is_around).map(|i| (code, of.goal(i) as u32)).collect();
    heads.dedup();
    let dispatch = Dispatch {
        kind: Kind::Calls,
        site,
        places: vec![(Kind::Calls, site)],
        count: one.calls as u64,
        opcodes: one.targets,
        paths: vec![Rc::new([])],
        fetch: None,
        heads,
        passed: Vec::new(),
        checks: Vec::new(),
    };
    let names = one.handlers.as_ref().map(|all| {
        let mut numbers: HashMap<&str, u32> = HashMap::new();
        let mut number = |name| {
            let next = numbers.len() as u32;
            *numbers.entry(name).or_insert(next)
        };
        all.iter().map(|(id, name)| (*id, number(name.as_str()))).collect()
    });
    Some((dispatch, ByCall { site, position: position?, program: program.id, names }))
}

// The number that tells best what a place calls, by its number, or nothing. What it is called is not known here yet.
fn best_of(place: &Place, watched: &Watched) -> Option<(Place_, Position)> {
    // Functions with one code can be different handlers, as those of a maker are. In one run they are told apart.
    let targets = place.ways[watched.way].counts.len();
    let handlers = place.runs.iter().map(|run| run.all.len()).fold(targets, usize::max);
    let is_good = |one: &Teller| {
        one.seen as f64 >= watched.calls as f64 * MOSTLY
            && one.wrong as f64 <= one.seen as f64 * WRONG
            && one.again > 0
            && one.values.len() > handlers
            && one.jumps()
    };
    let mut good: Vec<_> = watched.tellers.iter().filter(|(_, one)| is_good(one)).collect();
    good.sort_by_key(|(_, one)| (one.wrong, Reverse(one.seen), one.values.len(), one.order));
    let (number, one) = good.first()?;
    let Teller { seen, wrong, again, values, .. } = one;
    let position = Position {
        place: String::new(),
        is: Where::Scope,
        addresses: values.len(),
        seen: *seen,
        wrong: *wrong,
        again: *again,
        rivals: good.len() - 1,
    };
    Some((**number, position))
}
