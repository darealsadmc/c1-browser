//! Instructions that no step ever reached. The recording has a copy of the whole program (or the program is a text), and
//! what each opcode does is known from other places, so these can be read as well. They were never tested. The same as
//! src/never-ran.js.

use super::beginning::Here;
use super::{is_explained, Bytes, Instructions, Node, NodeId, Spot, WayId};
use crate::explain::Memory;
use crate::formula::evaluate::Moment;
use crate::formula::kind::Kind;
use crate::formula::Formulas;
use crate::lifted::{Id, Lifted};
use crate::loops::Ends;
use crate::value::{CutText, Val};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

const MOST: usize = 5000;

enum Program {
    Text(Vec<u16>),
    Copy(Rc<[f64]>),
}
impl Program {
    fn at(&self, address: f64) -> Option<f64> {
        if address < 0.0 || address.fract() != 0.0 {
            return None;
        }
        match self {
            Program::Text(text) => text.get(address as usize).map(|unit| f64::from(*unit)),
            Program::Copy(numbers) => numbers.get(address as usize).copied(),
        }
    }
    fn len(&self) -> usize {
        match self {
            Program::Text(text) => text.len(),
            Program::Copy(numbers) => numbers.len(),
        }
    }
}
/// The number at the beginning of the name of an opcode: one whose handler was replaced has more behind it.
fn number_of(kind: &str) -> f64 {
    let number = |end: &usize| kind.get(..*end).and_then(|text| text.parse().ok()).filter(|n: &f64| n.is_finite());
    (1..=kind.len()).rev().find_map(|end| number(&end)).unwrap_or(f64::NAN)
}
/// The memory at the beginning, with the whole program in it
struct Whole<'a> {
    here: Here<'a>,
    copy: &'a Program,
}
impl Moment for Whole<'_> {
    fn read(&mut self, all: &mut Formulas, object: Val, key: Val) -> Option<Val> {
        if !crate::lifted::is_it(all.settled(object), all.settled(self.here.program)) {
            return self.here.read(all, object, key);
        }
        match key {
            Val::Number(address) => self.copy.at(address).map(Val::Number),
            Val::Text(name) if all.is_word(name, "length") && matches!(self.copy, Program::Copy(_)) => {
                Some(Val::Number(self.copy.len() as f64))
            }
            _ => None,
        }
    }
    fn variable(&mut self, all: &mut Formulas, name: Id) -> Option<Val> {
        self.here.variable(all, name)
    }
    fn object(&mut self, all: &mut Formulas, name: Id) -> Option<Val> {
        self.here.object(all, name)
    }
    fn known(&self, _: super::F) -> Option<Val> {
        None
    }
    fn result(&self, _: f64) -> Option<Val> {
        None
    }
    fn is_code(&self, object: Val) -> bool {
        self.here.is_code(object)
    }
    fn cuts(&self) -> &[CutText] {
        self.here.cuts()
    }
    fn program(&self) -> Val {
        self.here.program
    }
    fn pc(&self) -> f64 {
        self.here.pc
    }
    fn next(&self) -> Option<f64> {
        None
    }
    fn here(&self) -> Option<f64> {
        None
    }
    fn opcode(&self) -> Option<Val> {
        Some(self.here.opcode)
    }
    fn threw(&self) -> Option<Val> {
        None
    }
}

pub struct NeverRan {
    program: Option<Program>,
    /// What was read there -> the opcode, or nothing if that depends on more
    kinds: HashMap<u64, Option<Id>>,
    left: usize,
}
impl NeverRan {
    pub fn new(lifted: &Lifted, made: &Instructions) -> Self {
        let mut one = Self { program: None, kinds: HashMap::new(), left: MOST };
        // A key that changes with every read cannot be known for a place that was never reached.
        if !made.explained.operands.keys.is_empty() {
            return one;
        }
        let program = lifted.runs[made.fixed.starts[0].run].program;
        let copy = lifted.programs.iter().rev().find(|copy| Some(copy.object) == program);
        one.program = match copy {
            Some(copy) => Some(Program::Copy(copy.numbers.clone())),
            None => made.text.clone().map(Program::Text),
        };
        for step in &lifted.steps {
            let Some(Val::Number(n)) = step.read else { continue };
            let known = one.kinds.entry((n + 0.0).to_bits()).or_insert(Some(step.kind));
            *known = known.filter(|kind| *kind == step.kind);
        }
        one
    }
    /// Adds the instruction at an address, which the instruction `from` goes to on `way`. Gives its entry, if there is
    /// one.
    pub fn add(
        &mut self,
        all: &mut Formulas,
        made: &mut Instructions,
        address: f64,
        (from, way): (NodeId, WayId),
    ) -> Option<NodeId> {
        let program = self.program.as_ref()?;
        let byte = program.at(address).filter(|n| !n.is_nan() && self.left > 0)?;
        let kind = (*self.kinds.get(&(byte + 0.0).to_bits())?)?;
        // What a number leads to is a state if the program puts handlers into other places.
        let is_known = made.explained.opcodes.iter().any(|o| o.opcode == kind && o.is_explained);
        if !is_known || !made.handlers.is_fixed() {
            return None;
        }
        let opcode = Val::Number(number_of(&all.written(kind)));
        let handler = &made.kinds[&kind];
        let start = &made.fixed.starts[0];
        let (lifted, memory) = (made.fixed.lifted, Memory { places: start.initial.places.clone() });
        let run = &lifted.runs[start.run];
        let (things, pc) = (&start.things, address);
        let here = Here { memory: &memory, lifted, things, program: run.memory, pc, opcode, known: None };
        let mut here = Whole { here, copy: program };
        let mut operands = HashMap::new();
        for f in &handler.wanted {
            // Where a round of a loop reads is known when the loop is taken out, below.
            if all.within(*f).into_iter().any(|g| matches!(all.kind(g), Kind::HERE | Kind::AT)) {
                continue;
            }
            // Something that only a run would tell
            let v = all.evaluate(*f, &mut here).map(|v| all.settled(v))?;
            if v.is_ref() || matches!(v, Val::Number(n) if n.is_nan()) {
                return None;
            }
            operands.insert(*f, Some(v));
        }
        let from = made.nodes.get(&from)?;
        let at = |address: f64| program.at(address).map(Val::Number);
        let holds: HashMap<_, _> =
            made.pointers.iter().map(|p| (*p, made.held_behind(all, from, (way, *p), &at))).collect();
        let first = *handler.first.get(&made.start)?;
        let ways: Vec<WayId> = (first..first + handler.ways[&made.start].len()).collect();
        if !ways.iter().all(|n| is_explained(all, &made.ways[*n].way)) {
            return None;
        }
        let id = NodeId { spot: Spot { pc: (address + 0.0).to_bits(), version: 0 }, at: made.start };
        let node = Node {
            id,
            pc: address,
            kind,
            opcode,
            operands,
            count: 0,
            ways,
            bytes: match program {
                Program::Text(_) => Bytes::Read(HashMap::new()), // The instructions have the text
                Program::Copy(numbers) => Bytes::Whole(numbers.clone()),
            },
            seen: HashSet::new(),
            next: HashMap::new(),
            went: Vec::new(),
            pointers: holds.iter().map(|(f, v)| (*f, vec![*v])).collect(),
            holds,
            handlers: None,
            leads: Vec::new(),
            several: Vec::new(),
            key: HashMap::new(),
            here: None,
            paths: Vec::new(),
            unexplained: None,
        };
        made.nodes.insert(id, node);
        made.without_loops(all, id);
        if made.nodes[&id].ways.iter().any(|n| matches!(made.ways[*n].way.ends, Ends::Loop(_))) {
            made.nodes.remove(&id);
            return None;
        }
        made.order.push(id);
        self.left -= 1;
        Some(id)
    }
}
