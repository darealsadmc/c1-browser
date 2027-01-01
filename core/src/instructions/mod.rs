//! The instructions of a VM: what each address of its program held and did in all runs that began at one place.

pub mod beginning;
pub mod block;
mod caught;
pub mod fixed;
pub mod functions;
pub mod guests;
pub mod handlers;
pub mod said;
pub mod scopes;
pub mod unseen;
pub mod untried;
pub mod ways;
pub mod written;

use crate::explain::operands::{is_entry, Operands};
use crate::explain::{self, Explained, Memory};
use crate::formula::always::is_one_place;
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::lifted::{is_it, Id, Key, Lifted, Place, Seen, Step, Stretch};
use crate::loops::{is_looked_at, unroll, Asked, Call, Done, Effect, Ends, Instruction, To, Unrolled, Way};
use crate::value::{text_of_number, Val};
use crate::walk::place::Table;
use beginning::{Beginning, Here};
use fixed::Fixed;
use handlers::{pass, HandlerStates, Held};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use written::WrittenOperands;

/// A way through a handler with all that is known of it
#[derive(Clone, Debug)]
pub struct Known {
    pub way: Way,
    pub path: Id,
    /// The questions that part it from others with the same path
    pub split: Vec<(F, bool)>,
    pub ending: Ends,
    /// Its loops were taken out for the paths that were recorded and for no others.
    pub was_recorded: bool,
}
/// The ways from one beginning in a handler
#[derive(Clone, Debug)]
pub struct Block {
    pub at: Id,
    pub ways: Vec<Known>,
}

/// An address of the program. If its code was changed between two visits, each version is an instruction of its own.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Spot {
    pub pc: u64,
    pub version: u32,
}
impl std::fmt::Display for Spot {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        f.write_str(&text_of_number(f64::from_bits(self.pc)))?;
        if self.version == 0 {
            Ok(())
        } else {
            write!(f, "'{}", self.version)
        }
    }
}
/// An instruction, or a loop in it
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct NodeId {
    pub spot: Spot,
    pub at: Id,
}
/// What an instruction knows of its program
#[derive(Clone)]
pub enum Bytes {
    /// By the address, what it read itself
    Read(HashMap<u32, Val>),
    Whole(Rc<[f64]>),
}
impl Bytes {
    fn get(&self, address: f64) -> Option<Val> {
        if address < 0.0 {
            return None;
        }
        match self {
            Bytes::Read(bytes) => bytes.get(&(address as u32)).copied(),
            Bytes::Whole(numbers) => numbers.get(address as usize).map(|n| Val::Number(*n)),
        }
    }
}
/// A number of `Instructions::ways`
pub type WayId = usize;
/// What several visits found: nothing, if they did not agree or it is not known
type Agreed = Option<Val>;

pub struct Node {
    pub id: NodeId,
    pub pc: f64,
    pub kind: Id,
    pub opcode: Val,
    /// In the order in which its handler uses them
    pub operands: Vec<(F, Agreed)>,
    pub count: usize,
    pub ways: Vec<WayId>,
    /// What was read of the program, by its address
    pub bytes: Bytes,
    /// Those that a step went
    pub seen: HashSet<WayId>,
    /// Which instructions came behind a way, in the order in which that was seen first
    pub next: HashMap<WayId, Vec<Spot>>,
    /// The ways with such an instruction, in the order in which they were seen first
    went: Vec<WayId>,
    /// What each pointer held when it began
    pub pointers: Vec<(F, Vec<Agreed>)>,
    /// The same of pointers and keys, if it was always one value
    pub holds: HashMap<F, Agreed>,
    /// The handlers that lay in each place, if it was always the same one
    pub handlers: Option<HashMap<Id, Option<Id>>>,
    /// The places of handlers that count from here on, and those of them that held several
    pub leads: Vec<Id>,
    pub several: Vec<Id>,
    pub key: HashMap<F, Agreed>,
    /// Where in the program a loop goes on reading, if that is always the same
    pub here: Option<f64>,
    /// The ways of whole visits, for a handler with loops
    paths: Vec<Vec<Option<WayId>>>,
    /// Where it went, if no formula explains it
    pub unexplained: Option<Vec<Spot>>,
}
impl Node {
    /// What one of its operands is, if it has it
    pub fn operand(&self, f: F) -> Option<Agreed> {
        self.operands.iter().find(|(one, _)| *one == f).map(|(_, v)| *v)
    }
}
pub struct Visit {
    /// Where it ended
    pub node: NodeId,
    pub way: Option<WayId>,
    pub step: usize,
    pub spot: Spot,
}
pub struct Instructions<'a> {
    pub nodes: HashMap<NodeId, Node>,
    /// The loops that were taken out of their instructions
    gone: HashMap<NodeId, Node>,
    /// The instructions in the order in which they were found
    pub order: Vec<NodeId>,
    pub ways: Vec<Known>,
    pub fixed: Fixed<'a>,
    pub live: WrittenOperands,
    pub handlers: HandlerStates,
    pub visits: Vec<Visit>,
    /// The tops of stacks
    pub pointers: Vec<F>,
    pub keys: Vec<F>,
    /// What was read at an address of the program, if it never changed
    bytes: HashMap<u32, Agreed>,
    kinds: HashMap<Id, Handler>,
    /// With the keys under the names that `fixed` gives them
    pub explained: &'a Explained,
    /// Those of the explanation, with the names that keys have in the tables of these runs
    pub operands: Rc<Operands>,
    pub start: Id,
    /// The program, if it is a text
    text: Option<Vec<u16>>,
}
/// What is known of all instructions with one handler
struct Handler {
    blocks: Vec<Block>,
    /// The ways again as `unroll` wants them, and the number of the first of each block
    ways: HashMap<Id, Vec<Way>>,
    first: HashMap<Id, WayId>,
    /// The formulas of its operands
    wanted: Vec<F>,
}

fn is_same(a: Agreed, b: Agreed) -> bool {
    match (a, b) {
        (None, None) => true,
        (Some(a), Some(b)) => is_it(a, b),
        _ => false,
    }
}
fn agree(known: &mut Agreed, v: Agreed) {
    if !is_same(*known, v) {
        *known = None;
    }
}
fn worked_out(all: &mut Formulas, f: F, here: &mut Here) -> Agreed {
    let v = all.evaluate(f, here)?;
    Some(all.settled(v))
}

/// The way as it was recorded. Whether two places of one list were the same was the same each time in some ways, and the
/// formulas are only right for that answer. So it is a condition of the way like any other.
fn known_of(all: &mut Formulas, fixed: &mut Fixed, at: Id, w: &explain::Way) -> Known {
    let places: Vec<F> = w.split.iter().map(|(f, _)| *f).filter(|f| all.is(*f, Kind::SAME)).collect();
    let asked = w.conditions.iter().map(|(f, answer)| Asked { f: *f, answer: *answer, is_place: places.contains(f) });
    let assumed = w.assumes.iter().map(|(f, answer)| Asked { f: *f, answer: *answer, is_place: true });
    let calls = w.calls.iter().zip(&w.marks).map(|(f, marks)| Call { f: *f, place: None, marks: *marks });
    let calls: Vec<Call> = calls.collect();
    let mut effects = Vec::new();
    for (n, e) in w.effects.iter().enumerate() {
        // Of a write that another one follows, whether a call between them can have seen it
        if let (Seen::Perhaps, Some((object, _))) = (e.is_seen, e.target) {
            let next = w.effects.iter().enumerate().find(|(k, o)| *k != n && o.place == e.place && o.since > e.since);
            let until = next.map_or(calls.len(), |(_, next)| next.since);
            if !is_looked_at(all, object, calls.get(e.since..until).unwrap_or(&[]), fixed) {
                continue;
            }
        }
        let to = match (e.target, e.place) {
            (Some((object, key)), _) => To::Entry(object, key),
            (None, Place::Variable(name) | Place::Named(name)) => To::Variable(name),
            (None, Place::Entry(..)) => continue,
        };
        let (since, is_handler, low) = (e.since, e.is_handler, e.low);
        effects.push(Effect { to, f: e.f, since, is_handler, low, is_seen: e.is_seen != Seen::No });
    }
    let ends = |ends| match ends {
        crate::lifted::Ends::Loop(id) => Ends::Loop(id),
        crate::lifted::Ends::Returns(f) => Ends::Returns(f),
        crate::lifted::Ends::Open => Ends::Open,
    };
    let way = Way {
        conditions: asked.chain(assumed).collect(),
        effects,
        calls,
        next: w.next,
        ends: ends(w.ends),
        here: w.here,
        is_proven: w.is_proven,
    };
    let (split, ending) = (w.split.clone(), ends(w.ending));
    let mut known = fixed.way(all, &Known { way, path: w.path, split, ending, was_recorded: false }, &mut |_, f| f);
    // Where each call stands in its handler. It keeps that name when the loops around it are opened later.
    let (at, path) = (all.written(at), all.written(w.path));
    for (n, call) in known.way.calls.iter_mut().enumerate() {
        call.place = Some(all.word(&format!("{at} | {path} | {n}")));
    }
    known
}
/// Whether formulas say all that it does
pub fn is_explained(all: &Formulas, w: &Way) -> bool {
    let is_open = |f: F| {
        all.within(f).into_iter().any(|g| {
            let is_unknown =
                || matches!(all.item(g, 0), Some(Item::Value(Val::Text(what))) if all.is_word(what, "unknown"));
            all.is(g, Kind::GIVEN) || (all.is(g, Kind::FRESH) && is_unknown())
        })
    };
    let returns = if let Ends::Returns(f) = w.ends { Some(f) } else { None };
    let written =
        w.effects
            .iter()
            .flat_map(|e| if let To::Entry(object, key) = e.to { vec![object, key, e.f] } else { vec![e.f] });
    w.is_proven && !written.chain(w.calls.iter().map(|call| call.f)).chain(w.next).chain(returns).any(is_open)
}
/// Whether all loops of a handler begin and end at one place of the program, whichever way it goes. One that reads
/// operands can take more of them for another input than it did in the recording.
fn is_staying(all: &Formulas, blocks: &[Block], start: Id) -> bool {
    let goes_on = blocks.iter().flat_map(|block| block.ways.iter().map(|w| (block.at, &w.way)));
    let goes_on: Vec<_> = goes_on.filter(|(_, w)| matches!(w.ends, Ends::Loop(_))).collect();
    let begins: HashSet<Option<F>> = goes_on.iter().filter(|(at, _)| *at == start).map(|(_, w)| w.here).collect();
    let is_there = |here: Option<F>| here.is_some_and(|f| all.is(f, Kind::HERE) && all.offset(f) == Some(0.0));
    begins.len() == 1 && goes_on.iter().filter(|(at, _)| *at != start).all(|(_, w)| is_there(w.here))
}
/// The formulas of the operands of an opcode
fn operands_of(all: &Formulas, blocks: &[Block], operands: &Operands) -> Vec<F> {
    let mut found: Vec<F> = Vec::new();
    for w in blocks.iter().flat_map(|block| &block.ways).map(|w| &w.way) {
        let mut formulas = Vec::new();
        for asked in &w.conditions {
            // Of a question about two places each side counts: as values 7 and '7' are not the same.
            if asked.is_place {
                formulas.extend(all.parts(asked.f))
            } else {
                formulas.push(asked.f)
            }
        }
        formulas.extend(w.next);
        formulas.extend(if let Ends::Returns(f) = w.ends { Some(f) } else { None });
        formulas.extend(w.calls.iter().map(|call| call.f));
        for e in w.effects.iter().filter(|e| !operands.is_key_at(e.to)) {
            formulas.push(e.f);
            formulas.extend(if let To::Entry(object, key) = e.to { vec![object, key] } else { Vec::new() });
        }
        for g in formulas.into_iter().flat_map(|f| operands.within(all, f)) {
            let entries = all.walk(g).into_iter().filter(|h| *h != g && is_entry(all, *h));
            for h in [g].into_iter().chain(entries) {
                let is_ahead = |part: F| matches!(all.kind(part), Kind::NEXT | Kind::TO);
                if !found.contains(&h) && !all.within(h).into_iter().any(is_ahead) {
                    found.push(h);
                }
            }
        }
    }
    found
}
/// `x - 1 - 1 + 1` as x and -1. A handler that takes two entries off and puts one on writes it like that.
pub(crate) fn steps_from(all: &Formulas, mut f: F) -> (F, f64) {
    let mut sum = 0.0;
    loop {
        let parts = all.part(f, 0).zip(all.part(f, 1).and_then(|by| all.as_number(by)));
        (f, sum) = match (all.kind(f), parts) {
            (Kind::ADD, Some((from, by))) => (from, sum + by),
            (Kind::SUBTRACT, Some((from, by))) => (from, sum - by),
            _ => return (f, sum),
        };
    }
}
pub fn place_of(all: &mut Formulas, to: To) -> F {
    match to {
        To::Entry(object, key) => all.make_as(Kind::CELL, &[Item::Formula(object), Item::Formula(key)]),
        To::Variable(name) => all.variable(name),
    }
}
/// The tops of stacks: places that move both up and down and are used to find other places, also to write there. A place
/// that only reads is a cursor: where it begins and goes is a matter of the program and its input.
pub(crate) fn pointers_of(all: &mut Formulas, explained: &Explained) -> Vec<F> {
    #[derive(Default)]
    struct Moves {
        up: bool,
        down: bool,
        other: bool,
    }
    let (mut order, mut moves, mut keys) = (Vec::new(), HashMap::<F, Moves>::new(), HashSet::new());
    for w in explained.opcodes.iter().flat_map(|o| &o.blocks).flat_map(|(_, ways)| ways) {
        for e in &w.effects {
            let to = match (e.target, e.place) {
                (Some((object, key)), _) => {
                    keys.insert(steps_from(all, key).0);
                    To::Entry(object, key)
                }
                (None, Place::Variable(name) | Place::Named(name)) => To::Variable(name),
                (None, Place::Entry(..)) => continue,
            };
            let place = place_of(all, to);
            let known = moves.entry(place).or_insert_with(|| {
                order.push(place);
                Moves::default()
            });
            let (from, by) = steps_from(all, e.f);
            if from == place {
                known.up |= by > 0.0;
                known.down |= by < 0.0;
            } else {
                known.other |= all.as_number(e.f).is_none();
            }
        }
    }
    order.retain(|place| moves[place].up && moves[place].down && !moves[place].other && keys.contains(place));
    order
}
/// What the recording says about formulas of a step. In a loop one has a value for each round, so it has none here.
fn known_in(step: &Step) -> Table<F, Agreed> {
    let mut known: Table<F, Agreed> = Table::default();
    for (f, v) in step.stretches.iter().flat_map(|s| &s.known) {
        known.entry(*f).and_modify(|known| agree(known, Some(*v))).or_insert(Some(*v));
    }
    known
}
/// Whether a stretch went this way
fn went_by(all: &mut Formulas, w: &Known, s: &Stretch, here: &mut Here) -> bool {
    let ending = match s.ends {
        crate::lifted::Ends::Loop(id) => matches!(w.ending, Ends::Loop(at) if at == id),
        crate::lifted::Ends::Returns(_) => matches!(w.ending, Ends::Returns(_)),
        crate::lifted::Ends::Open => matches!(w.ending, Ends::Open),
    };
    // Two operands name one place, or two, as they did in this way.
    let mut is_as_before = |f: F, answer: bool| {
        if !all.is(f, Kind::SAME) {
            return all.evaluate(f, here).is_some_and(|v| (v.is_ref() || all.texts.truth(v)) == answer);
        }
        let (Some(a), Some(b)) = (all.part(f, 0), all.part(f, 1)) else { return false };
        match (all.evaluate(a, here), all.evaluate(b, here)) {
            (Some(a), Some(b)) => is_one_place(all, a, b) == answer,
            _ => false,
        }
    };
    w.path == s.path && ending && w.split.iter().all(|(f, answer)| is_as_before(*f, *answer))
}

/// Goes through runs that began at one address and gives what each address held and did.
pub fn instructions_of<'a>(
    all: &mut Formulas,
    lifted: &'a Lifted,
    explained: &'a Explained,
    runs: &[usize],
) -> Instructions<'a> {
    let mut order: Vec<usize> = (0..lifted.steps.len()).collect();
    order.sort_by(|a, b| lifted.steps[*a].at.total_cmp(&lifted.steps[*b].at));
    let starts: Vec<Beginning> = runs.iter().map(|run| Beginning::of(all, lifted, &order, *run)).collect();
    let mut memories: HashMap<usize, Memory> = starts.iter().map(|s| (s.run, s.initial.clone())).collect();
    let pointers = pointers_of(all, explained);
    let mut fixed = Fixed::new(lifted, starts);
    let (mut ways, mut kinds) = (Vec::new(), HashMap::new());
    for o in &explained.opcodes {
        let mut blocks = Vec::new();
        let (mut plain, mut first) = (HashMap::new(), HashMap::new());
        for (at, block) in &o.blocks {
            let known: Vec<Known> = block.iter().map(|w| known_of(all, &mut fixed, *at, w)).collect();
            first.insert(*at, ways.len());
            plain.insert(*at, known.iter().map(|w| w.way.clone()).collect());
            ways.extend(known.iter().cloned());
            blocks.push(Block { at: *at, ways: known });
        }
        kinds.insert(o.opcode, Handler { blocks, ways: plain, first, wanted: Vec::new() });
    }
    let mut operands = explained.operands.clone();
    let keys = operands.name_keys(all, |all, f| fixed.formula(all, f));
    for handler in kinds.values_mut() {
        handler.wanted = operands_of(all, &handler.blocks, &operands);
    }
    let text = match lifted.runs[runs[0]].memory {
        Val::Text(text) => Some(all.texts.units(text).to_vec()),
        _ => None,
    };
    let live = WrittenOperands::of(all, lifted, &runs.iter().copied().collect());
    let mut made = Instructions {
        nodes: HashMap::new(),
        gone: HashMap::new(),
        order: Vec::new(),
        ways,
        fixed,
        live,
        handlers: HandlerStates::of(&lifted.steps),
        visits: Vec::new(),
        pointers,
        keys,
        bytes: HashMap::new(),
        kinds,
        explained,
        operands: Rc::new(operands),
        start: lifted.start,
        text,
    };
    let unexplained = made.visit(all, lifted, &mut memories);
    made.follow(all, lifted, explained, &unexplained);
    for id in made.order.clone() {
        if made.nodes.contains_key(&id) {
            made.without_loops(all, id);
        }
    }
    let nodes = &made.nodes;
    made.order.retain(|id| nodes.contains_key(id));
    made
}

impl Instructions<'_> {
    /// Goes along with the steps. Gives the instructions that no formula explains.
    fn visit(&mut self, all: &mut Formulas, lifted: &Lifted, memories: &mut HashMap<usize, Memory>) -> HashSet<Spot> {
        let mut unexplained = HashSet::new();
        let mut versions: HashMap<u64, Vec<Vec<u32>>> = HashMap::new();
        let mut held: Option<Held> = (!self.handlers.is_fixed()).then(|| self.handlers.beginning());
        for (number, step) in lifted.steps.iter().enumerate() {
            if let Some(memory) = memories.get_mut(&step.run) {
                self.visit_one(all, lifted, (number, step), memory, held.as_ref(), &mut versions, &mut unexplained);
            }
            if let Some(held) = &mut held {
                pass(held, step);
            }
        }
        unexplained
    }
    #[allow(clippy::too_many_arguments)]
    fn visit_one(
        &mut self,
        all: &mut Formulas,
        lifted: &Lifted,
        (number, step): (usize, &Step),
        memory: &mut Memory,
        held: Option<&Held>,
        versions: &mut HashMap<u64, Vec<Vec<u32>>>,
        unexplained: &mut HashSet<Spot>,
    ) {
        let start = self.fixed.starts.iter().position(|start| start.run == step.run).unwrap_or(0);
        let run = &lifted.runs[step.run]; // Its list can be another one with the same program
        let (program, pc, opcode) = (run.memory, step.pc, step.opcode);
        memory.found(&step.stretches[0].reads);
        let known = known_in(step);
        let handler = &self.kinds[&step.kind];
        let things = &self.fixed.starts[start].things;
        let mut here = Here { memory, lifted, things, program, pc, opcode, known: Some(&known) };
        self.live.look(all, &handler.blocks, &mut here);
        let mut code = vec![step.kind];
        let mut operands = Vec::new();
        for f in &handler.wanted {
            let is_live = self.live.has(all, &handler.blocks, *f, step.kind, pc);
            let v = if is_live { None } else { worked_out(all, *f, &mut here) };
            code.push(match v {
                None => u32::MAX,
                Some(v) if v.is_ref() => u32::MAX - 1,
                Some(v) => {
                    let text = Val::Text(all.text_of_value(v));
                    if let Val::Text(text) = all.settled(text) {
                        text
                    } else {
                        0
                    }
                }
            });
            operands.push((*f, v));
        }
        // What the key was before this instruction
        let key: HashMap<F, Agreed> = self.keys.iter().map(|f| (*f, worked_out(all, *f, &mut here))).collect();
        // The same instruction, but what comes behind it means something else
        let several = self.handlers.at(step.run, pc, false);
        code.extend(several.iter().filter_map(|place| held?.get(place).copied()));
        let those = versions.entry(pc.to_bits()).or_default();
        let version = those.iter().position(|one| *one == code).unwrap_or_else(|| {
            those.push(code);
            those.len() - 1
        });
        let spot = Spot { pc: pc.to_bits(), version: version as u32 };
        let (mut path, mut visit) = (Vec::new(), None);
        for s in &step.stretches {
            memory.found(&s.reads);
            let mut now = Here { memory, lifted, things, program, pc, opcode, known: None };
            let id = NodeId { spot, at: s.at };
            let first = handler.first[&s.at];
            let count = handler.ways[&s.at].len();
            let node = self.nodes.entry(id).or_insert_with(|| {
                self.order.push(id);
                Node {
                    id,
                    pc,
                    kind: step.kind,
                    opcode,
                    operands: operands.clone(),
                    count: 0,
                    ways: (first..first + count).collect(),
                    bytes: Bytes::Read(HashMap::new()),
                    seen: HashSet::new(),
                    next: HashMap::new(),
                    went: Vec::new(),
                    pointers: self.pointers.iter().map(|f| (*f, Vec::new())).collect(),
                    holds: HashMap::new(),
                    handlers: held.map(|held| held.iter().map(|(place, handler)| (*place, Some(*handler))).collect()),
                    leads: self.handlers.at(step.run, pc, true),
                    several: several.clone(),
                    key: key.clone(),
                    here: s.from,
                    paths: Vec::new(),
                    unexplained: None,
                }
            });
            node.count += 1;
            for (place, handler) in held.into_iter().flatten() {
                // One that nobody knew before held something else then.
                let known = node.handlers.get_or_insert_default().entry(*place).or_insert(None);
                *known = known.filter(|known| known == handler);
            }
            for (f, v) in &key {
                node.key.entry(*f).and_modify(|known| agree(known, *v));
            }
            if s.at != self.start && node.here != s.from {
                node.here = None;
            }
            let way = (first..first + count).find(|n| went_by(all, &self.ways[*n], s, &mut now));
            if way.is_none_or(|n| !is_explained(all, &self.ways[n].way)) {
                unexplained.insert(spot);
            }
            node.seen.extend(way);
            path.push(way);
            for (f, values) in &mut node.pointers {
                let v = worked_out(all, *f, &mut now);
                if !values.iter().any(|known| is_same(*known, v)) {
                    values.push(v);
                }
            }
            for f in self.pointers.iter().chain(&self.keys) {
                let v = worked_out(all, *f, &mut now);
                node.holds.entry(*f).and_modify(|known| agree(known, v)).or_insert(v);
            }
            for (place, v) in &s.reads {
                let Place::Entry(id, Key::Index(address)) = place else { continue };
                if Some(*id) != run.program {
                    continue;
                }
                let v = all.settled(*v);
                let start = self.nodes.get_mut(&NodeId { spot, at: self.start });
                if let Some(Node { bytes: Bytes::Read(bytes), .. }) = start {
                    bytes.entry(*address).or_insert(v);
                }
                self.bytes.entry(*address).and_modify(|known| agree(known, Some(v))).or_insert(Some(v));
            }
            visit = Some(Visit { node: id, way, step: number, spot });
            memory.places.extend(s.written.iter().copied());
        }
        self.visits.extend(visit);
        if path.len() > 1 {
            if let Some(node) = self.nodes.get_mut(&NodeId { spot, at: self.start }) {
                if !node.paths.contains(&path) {
                    node.paths.push(path);
                }
            }
        }
    }
    /// Which instruction came behind which, and where loops go on reading
    fn follow(&mut self, all: &Formulas, lifted: &Lifted, explained: &Explained, unexplained: &HashSet<Spot>) {
        let run_of = |visit: &Visit| lifted.steps[visit.step].run;
        for pair in self.visits.windows(2) {
            let [visit, next] = pair else { continue };
            if run_of(visit) != run_of(next) {
                continue;
            }
            let Some((way, node)) = visit.way.zip(self.nodes.get_mut(&visit.node)) else { continue };
            if !node.went.contains(&way) {
                node.went.push(way);
            }
            let went = node.next.entry(way).or_default();
            if !went.contains(&next.spot) {
                went.push(next.spot);
            }
        }
        let staying: HashSet<Id> = explained
            .opcodes
            .iter()
            .filter(|o| self.kinds.get(&o.opcode).is_some_and(|kind| is_staying(all, &kind.blocks, self.start)))
            .map(|o| o.opcode)
            .collect();
        for node in self.nodes.values_mut().filter(|node| !staying.contains(&node.kind)) {
            node.here = None;
        }
        for spot in unexplained {
            let mut went = Vec::new();
            for pair in self.visits.windows(2) {
                if pair[0].spot == *spot && run_of(&pair[0]) == run_of(&pair[1]) && !went.contains(&pair[1].spot) {
                    went.push(pair[1].spot);
                }
            }
            let start = NodeId { spot: *spot, at: self.start };
            let loops: Vec<NodeId> = self.nodes.keys().filter(|id| id.spot == *spot && **id != start).copied().collect();
            for id in loops {
                self.gone.extend(self.nodes.remove(&id).map(|node| (id, node)));
            }
            if let Some(node) = self.nodes.get_mut(&start) {
                node.unexplained = Some(went);
            }
        }
    }
    /// Whether the program itself writes an operand of an instruction while it runs
    pub fn is_live(&mut self, all: &Formulas, f: F, node: NodeId) -> bool {
        let Node { kind, pc, .. } = self.nodes[&node];
        self.live.has(all, &self.kinds[&kind].blocks, f, kind, pc)
    }
    /// Whether the program is a text. Then all of it is known, and no instruction keeps what it read.
    pub fn is_text(&self) -> bool {
        self.text.is_some()
    }
    /// What the program holds at an address, if it was read and never changed
    pub fn byte_at(&self, address: f64) -> Option<Val> {
        byte_in(self.text.as_deref(), &self.bytes, address)
    }
    /// The loops of an instruction are done, as far as the program alone decides them.
    pub fn without_loops(&mut self, all: &mut Formulas, id: NodeId) {
        let node = &self.nodes[&id];
        if id.at != self.start || node.unexplained.is_some() {
            return;
        }
        let kind = &self.kinds[&node.kind];
        let has_thrown = |n: &WayId| self.ways[*n].way.conditions.iter().any(|asked| all.is(asked.f, Kind::THREW));
        let parts = kind.blocks.iter().filter_map(|block| self.nodes.get(&NodeId { at: block.at, ..id }));
        let is_caught = parts.chain([node]).any(|node| node.seen.iter().any(has_thrown));
        let (text, bytes) = (self.text.clone(), node.bytes.clone());
        let byte = move |address: f64| {
            if let Some(text) = &text {
                let unit = text.get(address as usize).filter(|_| address >= 0.0);
                return Some(Val::Number(unit.map_or(f64::NAN, |unit| f64::from(*unit))));
            }
            bytes.get(address)
        };
        // Without those that are not known, as nothing can be worked out with them.
        let key: Table<F, Val> = node.key.iter().filter_map(|(f, v)| Some((*f, (*v)?))).collect();
        let operands: Table<F, Val> = node.operands.iter().filter_map(|(f, v)| Some((*f, (*v)?))).collect();
        let first = kind.first[&self.start];
        let of_id = |n: WayId| {
            let (at, from) = kind.first.iter().filter(|(_, from)| **from <= n).max_by_key(|(_, from)| **from)?;
            kind.ways[at].get(n - from)
        };
        let lost = Way {
            conditions: Vec::new(),
            effects: Vec::new(),
            calls: Vec::new(),
            next: None,
            ends: Ends::Open,
            here: None,
            is_proven: false,
        };
        let paths: Vec<Vec<&Way>> =
            node.paths.iter().map(|path| path.iter().map(|n| n.and_then(of_id).unwrap_or(&lost)).collect()).collect();
        let instruction = Instruction {
            pc: node.pc,
            opcode: node.opcode,
            byte: &byte,
            key: &key,
            operands: &operands,
            ways: &kind.ways[&self.start],
            is_caught,
            paths: &paths,
        };
        let Some(done) = unroll(all, &instruction, &kind.ways, &self.explained.state.lasting, &mut self.fixed) else { return };
        // Which of the ways it was before
        let number_of = |way: &Way| {
            let known = kind
                .ways
                .iter()
                .find_map(|(at, ways)| ways.iter().position(|one| std::ptr::eq(one, way)).map(|n| kind.first[at] + n));
            known.unwrap_or(first)
        };
        let (unrolled, was_recorded, stays) = match done {
            Done::All { ways, was_recorded } => (ways, was_recorded, None),
            Done::Partly { ways, known, .. } => (ways, false, Some(known)),
        };
        let made: Vec<(WayId, Known)> = unrolled
            .into_iter()
            .map(|one| {
                let Unrolled { first, last, conditions, effects, calls, next, ends } = one;
                let (first, last) = (number_of(first), number_of(last));
                let Way { here, is_proven, .. } = self.ways[last].way;
                let way = Way { conditions, effects, calls, next, ends, here, is_proven };
                let Known { split, ending, .. } = self.ways[last].clone();
                (first, Known { way, path: self.ways[first].path, split, ending, was_recorded })
            })
            .collect();
        let blocks: Vec<Id> = kind.blocks.iter().map(|block| block.at).collect();
        // The loops are gone, and with them the entries for them. Where those went next is where these go.
        let mut went = Vec::new();
        if stays.is_none() {
            for at in &blocks {
                let Some(l) = self.nodes.get(&NodeId { at: *at, ..id }).filter(|_| *at != self.start) else { continue };
                for spot in l.went.iter().filter_map(|n| l.next.get(n)).flatten() {
                    if !went.contains(spot) {
                        went.push(*spot);
                    }
                }
            }
        }
        let mut now = Vec::new();
        for (first, known) in made {
            let known = self.fixed.way(all, &known, &mut |_, f| f);
            self.ways.push(known);
            let n = self.ways.len() - 1;
            now.push(n);
            let Some(node) = self.nodes.get_mut(&id) else { return };
            if node.seen.contains(&first) {
                node.seen.insert(n);
            }
            let next = node.next.get(&first).cloned().unwrap_or_else(|| went.clone());
            node.next.insert(n, next);
        }
        if let Some(node) = self.nodes.get_mut(&id) {
            node.ways = now;
        }
        for at in blocks.into_iter().filter(|at| *at != self.start) {
            let id = NodeId { at, ..id };
            let known = stays.as_ref().and_then(|stays| stays.iter().find(|(one, _)| *one == at));
            let Some((_, known)) = known else {
                self.gone.extend(self.nodes.remove(&id).map(|node| (id, node)));
                continue;
            };
            // Loops behind a list of operands stay.
            let Some(ways) = self.nodes.get(&id).map(|node| node.ways.clone()) else { continue };
            let mut filled = Vec::new();
            for n in ways {
                let was = self.ways[n].clone();
                let one = self.fixed.way(all, &was, &mut |all, f| known.fill(all, f, &byte));
                self.ways.push(one);
                filled.push(self.ways.len() - 1);
                let Some(node) = self.nodes.get_mut(&id) else { continue };
                if node.seen.contains(&n) {
                    node.seen.insert(self.ways.len() - 1);
                }
                if let Some(next) = node.next.get(&n).cloned() {
                    node.next.insert(self.ways.len() - 1, next);
                }
            }
            if let Some(node) = self.nodes.get_mut(&id) {
                node.ways = filled;
            }
        }
    }
}
fn byte_in(text: Option<&[u16]>, bytes: &HashMap<u32, Agreed>, address: f64) -> Option<Val> {
    if let Some(text) = text {
        let unit = text.get(address as usize).filter(|_| address >= 0.0);
        return Some(Val::Number(unit.map_or(f64::NAN, |unit| f64::from(*unit))));
    }
    bytes.get(&(address as u32)).copied().flatten().filter(|_| address >= 0.0)
}
