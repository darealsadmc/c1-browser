//! A walk that begins in the middle of a trace, or in several places one after the other: `begin` of src/shadow.js. What
//! is known there comes from `statesAt` of src/step-check.js, which has read the trace before.

use super::code::{Slot, CLOSURE, CONTEXT, THIS};
use super::eyes::Eyes;
use super::node::{N, NONE};
use super::place::{small_id, Holder};
use super::state::{Frame, Object, Pending, Register, State, Suspended, NEVER};
use super::words::What;
use super::Walk;
use crate::fault::Fault;
use crate::table::Bytes;
use crate::value::{CutText, Val};

/// A function that runs there
pub struct Began {
    pub code: u32, // Its place in `Code`
    pub registers: Vec<(Slot, Val)>,
    pub acc: Val,
    pub next: i64,
    /// The last bytecode that ran, if there was one
    pub last: i64,
    /// What that one gave comes with the next step.
    pub waits: bool,
    pub ghosts: i64,
    pub id: u64,
}
/// A generator or an async function that waits there
pub struct Stopped {
    pub code: u32,
    /// The number of its object, if that is known
    pub generator: Option<u64>,
    pub registers: Vec<(Slot, Val)>,
}
pub struct Beginning {
    pub position: usize,
    pub ghosts: i64,
    pub lengths: Vec<(Holder, f64)>,
    pub frames: Vec<Began>,
    pub suspended: Vec<Stopped>,
}

// The words of a trace are bytes.
fn latin(units: &[u16]) -> Vec<u8> {
    units.iter().map(|unit| *unit as u8).collect()
}

impl<E: Eyes> Walk<'_, E> {
    /// Goes on in another place, up to the byte `end`. What was calculated before counts as already there, as after
    /// cut(), and what was known of another part is forgotten. The number of the step stays, unless the caller sets it.
    pub fn begin(&mut self, from: Beginning, end: usize) {
        self.steps.size = end;
        (self.at, self.gone, self.looks_at) = (from.position, 0, 0);
        self.state.begin(from);
    }
}
impl State<'_> {
    fn begin(&mut self, from: Beginning) {
        self.cells.clear();
        self.suspended.clear();
        self.set_aside.clear();
        self.lengths = from.lengths.into_iter().collect();
        self.ghosts = from.ghosts;
        self.epochs += 1;
        self.epoch = self.epochs;
        let before = self.words.of("before");
        let count = from.suspended.len();
        for (n, Stopped { code, generator, registers }) in from.suspended.into_iter().enumerate() {
            let held = self.registers(registers, |s, v| s.given(v, before));
            let id = generator.unwrap_or(u64::MAX - n as u64);
            // They stopped before all that stop from now on.
            let run = Suspended { since: n as i64 - count as i64, registers: held };
            self.suspended.entry(code).or_default().insert(id, run);
        }
        let mut frames = Vec::new();
        for f in from.frames {
            let of = &self.code.functions[f.code as usize];
            let last = of.at(f.last);
            let held = self.registers(f.registers, |s, v| s.constant(v));
            let mut registers = Vec::new();
            for (slot, register) in &held {
                if registers.len() <= *slot as usize {
                    registers.resize(*slot as usize + 1, Register { node: NONE, epoch: 0, since: 0 });
                }
                registers[*slot as usize] = *register;
            }
            let acc = self.given(f.acc, before);
            frames.push(Frame {
                code: f.code,
                registers,
                count: held.len() as u32,
                acc,
                next: f.next,
                last,
                pending: last.filter(|_| f.waits).map(|_| Pending::With(NONE)),
                id: f.id,
                newest: self.newest,
                ghosts: f.ghosts,
                inner: None,
                ..Frame::default()
            });
        }
        self.frames = frames;
    }
    fn registers(&mut self, all: Vec<(Slot, Val)>, node: impl Fn(&mut Self, Val) -> N) -> Vec<(Slot, Register)> {
        let held = all.into_iter().enumerate();
        held.map(|(n, (slot, v))| (slot, Register { node: node(self, v), epoch: NEVER, since: n as u32 + 1 })).collect()
    }

    /// Reads all objects and texts of a trace, for a walk that begins behind the place where they were told. What the
    /// trace says of them later changes nothing.
    pub fn read_things(&mut self, bytes: &mut Bytes) -> Result<(), Fault> {
        self.is_told = true;
        for _ in 0..bytes.number()? {
            let id = small_id(bytes.number()? as u64)?;
            let what_word = self.words.of_bytes(&latin(&bytes.text()?));
            let about = self.words.of_bytes(&latin(&bytes.text()?));
            let what = What::of(self.words.text(what_word).as_bytes());
            self.objects.push(Object { id, what, what_word, about });
            super::run::set(&mut self.by_object, id, Val::Object(self.objects.len() as u32 - 1));
        }
        for _ in 0..bytes.number()? {
            let id = small_id(bytes.number()? as u64)?;
            let length = bytes.long()?;
            let beginning = self.texts.add(bytes.text()?);
            let v = if self.texts.length(beginning) as u64 == length {
                Val::Text(beginning)
            } else {
                self.cuts.push(CutText { name: self.cuts.len() as u32, id: id as u64, length, beginning });
                Val::Cut(self.cuts.len() as u32 - 1)
            };
            super::run::set(&mut self.by_text, id, v);
        }
        Ok(())
    }
    fn read_value(&mut self, bytes: &mut Bytes) -> Result<Val, Fault> {
        let one = |all: &[Val], id: u32| all.get(id as usize).copied().unwrap_or(Val::Undefined);
        Ok(match bytes.number()? {
            0 => bytes.constant(&mut self.texts, &mut 0)?,
            1 => one(&self.by_object, bytes.number()?),
            2 => one(&self.by_text, bytes.number()?),
            // A constant of a function that is no plain value
            3 => {
                let code = self.read_code(bytes)?;
                let all = &self.code.functions[code as usize].constants;
                one(all, bytes.number()?)
            }
            _ => Val::Other,
        })
    }
    fn read_registers(&mut self, bytes: &mut Bytes, code: u32) -> Result<Vec<(Slot, Val)>, Fault> {
        let all_code = self.code;
        let of = &all_code.functions[code as usize];
        let count = bytes.number()?;
        let mut all = Vec::new();
        for _ in 0..count {
            let slot = match (bytes.number()?, bytes.number()?) {
                (2, 0) => THIS,
                (2, 1) => CONTEXT,
                (2, _) => CLOSURE,
                (3, n) => CLOSURE + 1 + n,
                (_, n) => of.argument(n as usize),
            };
            if slot as usize >= of.slots() + (1 << 16) {
                return Err(Fault::Wrong("the number of a register"));
            }
            all.push((slot, self.read_value(bytes)?));
        }
        Ok(all)
    }
    fn read_code(&mut self, bytes: &mut Bytes) -> Result<u32, Fault> {
        let number = bytes.number()?;
        let at = self.code.functions.iter().position(|f| f.number == number);
        at.map(|at| at as u32).ok_or(Fault::Wrong("the number of a function"))
    }
    /// What `statesAt` gives for one place
    pub fn read_beginning(&mut self, bytes: &mut Bytes) -> Result<Beginning, Fault> {
        let position = bytes.long()? as usize;
        let ghosts = bytes.long()? as i64;
        let count = bytes.number()?;
        let lengths = (0..count).map(|_| Ok((small_id(bytes.number()? as u64)?, bytes.long()? as f64)));
        let lengths = lengths.collect::<Result<_, Fault>>()?;
        let mut frames = Vec::new();
        for _ in 0..bytes.number()? {
            let code = self.read_code(bytes)?;
            let registers = self.read_registers(bytes, code)?;
            let acc = self.read_value(bytes)?;
            let (next, last) = (bytes.long()? as i64, bytes.long()? as i64 - 1);
            let (waits, ghosts, id) = (bytes.number()? != 0, bytes.long()? as i64, bytes.long()?);
            frames.push(Began { code, registers, acc, next, last, waits, ghosts, id });
        }
        let mut suspended = Vec::new();
        for _ in 0..bytes.number()? {
            let code = self.read_code(bytes)?;
            let generator = if bytes.number()? != 0 { Some(bytes.long()?) } else { None };
            suspended.push(Stopped { code, generator, registers: self.read_registers(bytes, code)? });
        }
        Ok(Beginning { position, ghosts, lengths, frames, suspended })
    }
}
