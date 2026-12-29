//! Goes once through a trace of every step, as src/step-check.js does: every value that V8 wrote down and that follows
//! from the ones before is worked out and compared, and what comes out is the index of stretches.
//!
//! Not here yet: going on behind a hole, the state at a stretch, the eyes that others look through, and long texts
//! that only the source of a script has.

use crate::table::{Fault, Program};
use crate::value::{CutText, Sign, Texts, Val, SIGNS};
use std::collections::HashMap;

pub const NO_CALLER: u32 = u32::MAX;
const CUT: &str = "the trace ends inside of a number";
const UNREADABLE: &str = "the trace cannot be read";
// Numbers of texts and objects that one may leave out, so that no trace asks for all memory
const FARTHEST: usize = 1 << 24;
const LONG: usize = 1024;

// What an instruction does, as in src/step-check.js.
const NOTHING: u8 = 0;
const LOAD: u8 = 1;
const STORE: u8 = 2;
const MOVE: u8 = 3;
const NUMBER: u8 = 4;
const FIXED: u8 = 5;
const CONSTANT: u8 = 6;
const CALCULATE: u8 = 7;
const WITH_NUMBER: u8 = 8;
const CHANGE: u8 = 9;
const COMPARE: u8 = 10;
const TYPE: u8 = 11;
const COUNT: u8 = 12;
const PUT: u8 = 13;
const CALL: u8 = 14;
const CONTEXT: u8 = 15;
const SPOIL: u8 = 16;
const GET: u8 = 17;
const PUT_KEPT: u8 = 18;
const VALUES: [Val; 5] = [Val::Undefined, Val::Null, Val::Bool(true), Val::Bool(false), Val::Other];

const WAITS: u8 = 1;
const MOVES: u8 = 2;
const ENDS: u8 = 4;
const SHORT: u8 = 8;
const HEAD: u8 = 16;

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    List,
    Native(Resizes),
    Code, // Another one that can be called
    Else,
}
#[derive(Clone, Copy, PartialEq)]
enum Resizes {
    Push,
    Unshift,
    Splice,
    TakesOne,
    Nothing,
}
struct Object {
    id: u32,
    kind: Kind,
    about: f64, // What its description is as a number: how long a list was
}

struct Resizing {
    how: Resizes,
    list: Option<u32>,
    given: f64,
}
struct Frame<'a> {
    program: &'a Program,
    serial: u64,
    registers: Vec<Val>,
    acc: Val,
    next: i64,
    last: i64,
    ghosts: u64,
    caller: u32,
    site: u32,
    stretch: u32,
    path: Vec<u32>,
    resizing: Option<Resizing>,
}
impl Frame<'_> {
    fn does(&self, what: u8) -> bool {
        self.last >= 0 && self.program.does[self.last as usize] == what
    }
    fn register(&self, n: i32) -> Val {
        usize::try_from(n).ok().and_then(|n| self.registers.get(n).copied()).unwrap_or(Val::Undefined)
    }
    fn put(&mut self, n: i32, v: Val) {
        if let Some(place) = usize::try_from(n).ok().and_then(|n| self.registers.get_mut(n)) {
            *place = v;
        }
    }
}

pub struct Way {
    pub code: u32,
    pub first: u32,
    pub count: u32,
    pub offsets: Vec<u32>,
}
/// Of each stretch, as in src/step-check.js.
#[derive(Default)]
pub struct Stretches {
    pub way: Vec<u32>,
    pub position: Vec<u32>,
    pub caller: Vec<u32>,
    pub site: Vec<u32>,
}

#[derive(PartialEq, Eq, Hash, Clone, Copy)]
enum Waiting {
    Object(u32),
    Frame(u64),
}

pub struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
    programs: &'a HashMap<u32, Program>,
    pub texts: Texts,
    length: u32, // The text "length"
    long: HashMap<usize, Vec<u32>>, // Long texts of the constants, by how long they are
    cuts: Vec<CutText>,
    objects: Vec<Object>,
    text_by_id: Vec<Val>,
    object_by_id: Vec<Val>,
    lengths: HashMap<u32, Option<f64>>,
    frames: Vec<Frame<'a>>,
    ghosts: u64,
    serial: u64,
    suspended: HashMap<u32, HashMap<Waiting, Vec<Val>>>,
    known: HashMap<Vec<u32>, u32>, // Function and offsets -> way
    pub ways: Vec<Way>,
    pub stretches: Stretches,
    pub steps: u64,
    pub bytecodes: u64,
    pub compared: u64,
    pub decided: u64,
    pub odd: u64,
    /// Long texts that no constant has
    pub unknown: u64,
}

fn zigzag(n: u64) -> i64 {
    if n % 2 == 1 {
        -((n / 2) as i64) - 1
    } else {
        (n / 2) as i64
    }
}
fn set(list: &mut Vec<Val>, id: u64, v: Val) -> Result<u32, Fault> {
    let at = usize::try_from(id).map_err(|_| UNREADABLE)?;
    if at > list.len() + FARTHEST {
        return Err(format!("{UNREADABLE}: number {id} comes too early"));
    }
    if at >= list.len() {
        list.resize(at + 1, Val::Other);
    }
    list[at] = v;
    Ok(at as u32)
}

impl<'a> Reader<'a> {
    pub fn new(programs: &'a HashMap<u32, Program>, mut texts: Texts, bytes: &'a [u8]) -> Self {
        let length = texts.add_str("length");
        let mut long: HashMap<usize, Vec<u32>> = HashMap::new();
        for constant in programs.values().flat_map(|program| &program.constants) {
            let Val::Text(n) = *constant else { continue };
            let size = texts.length(n);
            let same = long.entry(size).or_default();
            if size > LONG && !same.iter().any(|other| texts.is_equal(*other, n)) {
                same.push(n);
            }
        }
        Reader {
            bytes,
            at: 0,
            programs,
            texts,
            length,
            long,
            cuts: Vec::new(),
            objects: Vec::new(),
            text_by_id: Vec::new(),
            object_by_id: Vec::new(),
            lengths: HashMap::new(),
            frames: Vec::new(),
            ghosts: 0,
            serial: 0,
            suspended: HashMap::new(),
            known: HashMap::new(),
            ways: Vec::new(),
            stretches: Stretches::default(),
            steps: 0,
            bytecodes: 0,
            compared: 0,
            decided: 0,
            odd: 0,
            unknown: 0,
        }
    }

    // ---- The numbers of the trace
    #[inline]
    fn varint(&mut self) -> Result<u64, Fault> {
        let mut value = 0;
        let mut shift = 0;
        loop {
            let b = *self.bytes.get(self.at).ok_or(CUT)?;
            self.at += 1;
            if shift > 56 {
                return Err(format!("{UNREADABLE}: a number without an end"));
            }
            value |= ((b & 127) as u64) << shift;
            if b < 128 {
                return Ok(value);
            }
            shift += 7;
        }
    }
    fn small(&mut self) -> Result<u32, Fault> {
        u32::try_from(self.varint()?).map_err(|_| UNREADABLE.into())
    }
    fn value(&mut self) -> Result<Val, Fault> {
        Ok(match self.varint()? {
            0 => Val::Undefined,
            1 => Val::Null,
            2 => Val::Bool(false),
            3 => Val::Bool(true),
            4 => Val::Number(zigzag(self.varint()?) as f64),
            5 => {
                let high = self.small()? as u64;
                Val::Number(f64::from_bits(high << 32 | self.small()? as u64))
            }
            6 => {
                let id = self.varint()? as usize;
                self.text_by_id.get(id).copied().unwrap_or(Val::Other)
            }
            7 => {
                let id = self.varint()? as usize;
                self.object_by_id.get(id).copied().unwrap_or(Val::Other)
            }
            _ => Val::Other,
        })
    }
    fn word(&mut self) -> Result<&'a [u8], Fault> {
        let size = self.varint()? as usize;
        let end = self.at.checked_add(size).filter(|end| *end <= self.bytes.len()).ok_or(CUT)?;
        let word = &self.bytes[self.at..end];
        self.at = end;
        Ok(word)
    }
    fn define(&mut self) -> Result<(), Fault> {
        let is_text = self.varint()? != 0;
        let id = self.varint()?;
        if !is_text {
            let (what, about) = (self.word()?, self.word()?);
            let kind = match what {
                b"Array" => Kind::List,
                b"native" => Kind::Native(match about {
                    b"push" => Resizes::Push,
                    b"unshift" => Resizes::Unshift,
                    b"splice" => Resizes::Splice,
                    b"pop" | b"shift" => Resizes::TakesOne,
                    _ => Resizes::Nothing,
                }),
                b"function" | b"bound" => Kind::Code,
                _ => Kind::Else,
            };
            // One character for each byte, as latin1Slice() reads them.
            let about = crate::value::number_of_text(&about.iter().map(|b| *b as char).collect::<String>());
            let id = set(&mut self.object_by_id, id, Val::Object(self.objects.len() as u32))?;
            self.objects.push(Object { id, kind, about });
            if kind == Kind::List {
                self.lengths.insert(id, Some(about));
            }
            return Ok(());
        }
        let length = self.varint()?;
        let count = self.varint()? as usize;
        if count > self.bytes.len() - self.at {
            return Err(CUT.into()); // Each letter has a byte at least
        }
        let mut units = Vec::with_capacity(count);
        for _ in 0..count {
            units.push(self.varint()? as u16);
        }
        let beginning = self.texts.add(units);
        let v = if count as u64 == length {
            Val::Text(beginning)
        } else if let Some(whole) = self.whole(beginning, length) {
            Val::Text(whole)
        } else {
            self.unknown += 1;
            self.cuts.push(CutText { id, length, beginning });
            Val::Cut(self.cuts.len() as u32 - 1)
        };
        set(&mut self.text_by_id, id, v)?;
        Ok(())
    }
    // The only long text of the constants that begins like this and is this long.
    fn whole(&mut self, beginning: u32, length: u64) -> Option<u32> {
        let all = self.long.get(&usize::try_from(length).ok()?)?;
        let mut fitting = None;
        for n in all {
            if self.texts.starts_with(*n, beginning) && fitting.replace(*n).is_some() {
                return None;
            }
        }
        fitting
    }

    // ---- Values
    fn is_same(&mut self, mine: Val, v: Val) -> bool {
        self.texts.is_same(mine, v, &self.cuts)
    }
    fn two(&mut self, sign: Sign, a: Val, b: Val) -> Val {
        self.texts.two(sign, a, b, &self.cuts)
    }
    fn calculated(&mut self, sign: i32, a: Val, b: Val) -> Val {
        let sign = SIGNS[sign as usize].1;
        match (a, b) {
            (Val::Number(a), Val::Number(b)) => crate::value::numbers(sign, a, b),
            _ => self.two(sign, a, b),
        }
    }
    // The number of a type is the number of its name in the texts.
    fn type_of(&self, v: Val) -> Val {
        Val::Text(match v {
            Val::Other => return Val::Other,
            Val::Number(_) => 0,
            Val::Text(_) | Val::Cut(_) => 1,
            Val::Bool(_) => 3,
            Val::Undefined => 5,
            Val::Object(n) if matches!(self.objects[n as usize].kind, Kind::Native(_) | Kind::Code) => 6,
            _ => 7,
        })
    }
    // The number that the trace has for an object or a text.
    fn id_of(&self, v: Val) -> Option<u32> {
        match v {
            Val::Object(n) => Some(self.objects[n as usize].id),
            Val::Cut(n) => u32::try_from(self.cuts[n as usize].id).ok(),
            _ => None,
        }
    }
    // V8 gave `v` where `mine` was worked out.
    #[inline]
    fn check(&mut self, mine: Val, v: Val) -> Val {
        let are_known = !v.is_other() && !mine.is_other();
        self.compared += are_known as u64;
        if self.is_same(mine, v) {
            // The trace has only the beginning of a long text, and now it is known whole.
            if let (Val::Text(_), Val::Cut(n)) = (mine, v) {
                let id = self.cuts[n as usize].id as usize;
                self.text_by_id[id] = mine;
            }
            return mine;
        }
        self.odd += are_known as u64;
        v
    }

    // ---- Functions and stretches
    /// Reads all of it.
    pub fn run(&mut self) -> Result<(), Fault> {
        while self.at < self.bytes.len() {
            let from = self.at;
            let head = self.varint()?;
            let rest = head / 4;
            match head % 4 {
                0 => self.step(from, zigzag(rest / 2), rest % 2 == 1)?,
                3 => self.define()?,
                kind => {
                    self.leave(rest);
                    if kind == 1 {
                        self.enter()?;
                    }
                }
            }
        }
        while let Some(frame) = self.frames.pop() {
            self.close(&frame);
        }
        self.ghosts = 0;
        Ok(())
    }
    fn enter(&mut self) -> Result<(), Fault> {
        self.end_finished();
        let number = self.small()?;
        let programs = self.programs;
        let program = programs.get(&number).ok_or("A function without its bytecodes: the trace cannot be read")?;
        let mut registers = vec![Val::Other; program.slots];
        for n in 0..self.varint()? as usize {
            let v = self.value()?;
            // Those behind the last one that has a name are used by no bytecode.
            let slot = program.parameters.get(n).map_or(usize::MAX, |slot| *slot as usize);
            if let Some(place) = registers.get_mut(slot) {
                *place = v;
            }
        }
        let (caller, site) = self.frames.last().map_or((NO_CALLER, 0), |f| (f.stretch, f.last.max(0) as u32));
        self.serial += 1;
        self.frames.push(Frame {
            program,
            serial: self.serial,
            registers,
            acc: Val::Undefined,
            next: 0,
            last: -1,
            ghosts: std::mem::take(&mut self.ghosts),
            caller,
            site,
            stretch: NO_CALLER,
            path: Vec::new(),
            resizing: None,
        });
        Ok(())
    }
    fn leave(&mut self, count: u64) {
        for _ in 0..count {
            if self.ghosts > 0 && !self.frames.is_empty() {
                self.ghosts -= 1;
            } else if let Some(gone) = self.frames.pop() {
                self.ghosts = gone.ghosts;
                self.close(&gone);
            } else {
                return;
            }
        }
    }
    // Another function begins. One that has run its last bytecode did not call it; see Shadow.
    fn end_finished(&mut self) {
        let Some(top) = self.frames.last() else { return };
        if top.last < 0 || top.program.flags[top.last as usize] & ENDS == 0 {
            return;
        }
        let (above, below) = (self.ghosts, top.ghosts);
        self.leave(above + 1);
        self.ghosts = below + 1 + above;
    }
    fn open(&mut self, f: &mut Frame, from: usize) -> Result<(), Fault> {
        f.stretch = u32::try_from(self.stretches.way.len()).map_err(|_| UNREADABLE)?;
        f.path.clear();
        f.path.push(f.program.number);
        self.stretches.way.push(0);
        self.stretches.position.push(u32::try_from(from).map_err(|_| "the trace is longer than 4 GB")?);
        self.stretches.caller.push(f.caller);
        self.stretches.site.push(f.site);
        Ok(())
    }
    fn close(&mut self, f: &Frame) {
        if f.stretch == NO_CALLER {
            return;
        }
        let way = match self.known.get(&f.path) {
            Some(way) => *way,
            None => {
                let way = self.ways.len() as u32;
                let offsets = f.path[1..].to_vec();
                self.ways.push(Way { code: f.program.number, first: f.stretch, count: 0, offsets });
                self.known.insert(f.path.clone(), way);
                way
            }
        };
        self.ways[way as usize].count += 1;
        self.bytecodes += f.path.len() as u64 - 1;
        self.stretches.way[f.stretch as usize] = way;
    }

    // ---- Steps
    fn step(&mut self, from: usize, moved: i64, has_value: bool) -> Result<(), Fault> {
        // Taken out while it runs, so that both can be changed. Nothing in between asks for the one on top.
        let mut frame = self.frames.pop().ok_or("A step outside any function")?;
        let done = self.step_of(&mut frame, from, moved, has_value);
        self.frames.push(frame);
        done
    }
    fn step_of(&mut self, f: &mut Frame, from: usize, moved: i64, has_value: bool) -> Result<(), Fault> {
        let program = f.program;
        let v = if has_value { self.value()? } else { Val::Undefined };
        let offset = f.next + moved;
        let next = program.behind(offset).ok_or_else(|| format!("No bytecode at {offset}: {UNREADABLE}"))?;
        let at = offset as usize;
        if f.last < 0 {
            if has_value {
                f.acc = v;
            }
        } else {
            let last = f.last as usize;
            let moves = program.flags[last] & MOVES != 0;
            if moves {
                self.jump(program.jumps[last], f.acc, moved != 0);
            }
            let jumped = moved != 0 && !moves;
            let is_stored =
                jumped && program.behind(f.next) == Some(offset) && program.flags[f.next as usize] & SHORT != 0;
            // It went on somewhere else, and no jump took it there: an error was caught.
            if jumped && !is_stored {
                f.acc = v;
            } else if program.flags[last] & WAITS != 0 {
                self.answered(f, v);
            } else if has_value {
                f.acc = self.check(f.acc, v);
            }
            if let Some(resizing) = f.resizing.take() {
                self.resized(resizing, f.acc);
            }
            if is_stored {
                f.put(program.x[f.next as usize], f.acc);
                f.path.push(f.next as u32);
            }
        }
        if program.flags[at] & HEAD != 0 || f.stretch == NO_CALLER {
            self.close(f);
            self.open(f, from)?;
        }
        f.path.push(offset as u32);
        self.steps += 1;
        f.last = offset;
        f.next = next;
        self.execute(f, at)
    }
    fn jump(&mut self, question: u8, acc: Val, was_taken: bool) {
        if acc.is_other() {
            return;
        }
        let is_plain = !acc.is_ref();
        let answer = match question {
            1 => matches!(acc, Val::Bool(true)),
            2 => matches!(acc, Val::Bool(false)),
            3 if is_plain => self.texts.truth(acc),
            4 if is_plain => !self.texts.truth(acc),
            5 => matches!(acc, Val::Null),
            6 => !matches!(acc, Val::Null),
            7 => matches!(acc, Val::Undefined),
            8 => !matches!(acc, Val::Undefined),
            9 => matches!(acc, Val::Null | Val::Undefined),
            _ => return,
        };
        if answer == was_taken {
            self.decided += 1;
        } else {
            self.odd += 1;
        }
    }
    // V8 said what the last bytecode gave. If that is how long a list is, something unseen can have changed it.
    fn answered(&mut self, f: &mut Frame, v: Val) {
        let last = f.last as usize;
        let is_length = f.does(GET) && self.is_length(key_of(f, last));
        f.acc = v;
        if !is_length {
            return;
        }
        let Some(list) = self.id_of(f.register(f.program.x[last])) else { return };
        if let Some(length) = self.lengths.get_mut(&list) {
            *length = if let Val::Number(n) = v { Some(n) } else { None };
        }
    }
    fn is_length(&mut self, key: Val) -> bool {
        matches!(key, Val::Text(n) if self.texts.is_equal(n, self.length))
    }
    // V8 has said what a built-in function gave that makes a list longer or shorter.
    fn resized(&mut self, Resizing { how, list, given }: Resizing, acc: Val) {
        let Some(list) = list else { return };
        let Some(Some(before)) = self.lengths.get(&list).copied() else { return };
        let after = match (how, acc) {
            (Resizes::Push | Resizes::Unshift, Val::Number(n)) => n,
            (Resizes::Push, _) => before + given,
            (Resizes::Splice, Val::Object(n)) => before - self.objects[n as usize].about + (given - 2.0).max(0.0),
            (Resizes::Unshift | Resizes::Splice, _) => before,
            _ => (before - 1.0).max(0.0),
        };
        self.lengths.insert(list, Some(after));
    }
    fn execute(&mut self, f: &mut Frame, at: usize) -> Result<(), Fault> {
        let program = f.program;
        let (x, y) = (program.x[at], program.y[at]);
        match program.does[at] {
            NOTHING | GET => {}
            LOAD => f.acc = f.register(x),
            STORE => f.put(x, f.acc),
            MOVE => f.put(y, f.register(x)),
            NUMBER => f.acc = Val::Number(x as f64),
            FIXED => f.acc = VALUES[x as usize],
            CONSTANT => f.acc = program.constants.get(x as usize).copied().unwrap_or(Val::Undefined),
            CALCULATE => f.acc = self.calculated(x, f.register(y), f.acc),
            WITH_NUMBER => f.acc = self.calculated(x, f.acc, Val::Number(y as f64)),
            CHANGE => {
                if x != 2 || !matches!(f.acc, Val::Number(_)) {
                    f.acc = self.texts.one(x, f.acc);
                }
            }
            COMPARE => f.acc = self.two(Sign::Same, f.acc, VALUES[x as usize]),
            TYPE => {
                f.acc = self.type_of(f.acc);
                if x >= 0 {
                    f.acc = self.two(Sign::Same, f.acc, Val::Text(x as u32));
                }
            }
            COUNT => f.put(x, self.two(Sign::Add, f.register(x), Val::Number(1.0))),
            PUT | PUT_KEPT => {
                self.put(f, at);
                if program.does[at] == PUT {
                    f.acc = Val::Other;
                }
            }
            CALL => self.call(f, at),
            CONTEXT => {
                self.varint()?;
            }
            SPOIL => self.spoil(f, at),
            other => return Err(format!("no bytecode does {other}")),
        }
        Ok(())
    }
    // An entry behind the end makes a list longer.
    fn put(&mut self, f: &Frame, at: usize) {
        let Val::Object(n) = f.register(f.program.x[at]) else { return };
        let Object { id, kind: Kind::List, .. } = self.objects[n as usize] else { return };
        let key = key_of(f, at);
        match (key, f.acc) {
            (Val::Number(key), _) => {
                if matches!(self.lengths.get(&id), Some(Some(length)) if key >= *length) {
                    self.lengths.insert(id, Some(key + 1.0));
                }
            }
            (_, Val::Number(length)) if self.is_length(key) => {
                self.lengths.insert(id, Some(length));
            }
            _ => {}
        }
    }
    fn call(&mut self, f: &mut Frame, at: usize) {
        if f.program.z[at] != 1 {
            return;
        }
        let Val::Object(n) = f.register(f.program.x[at]) else { return };
        let Kind::Native(how) = self.objects[n as usize].kind else { return };
        if how == Resizes::Nothing {
            return;
        }
        let registers = f.program.list(at);
        let list = registers.first().and_then(|n| self.id_of(f.register(*n)));
        f.resizing = Some(Resizing { how, list, given: registers.len() as f64 - 1.0 });
    }
    fn spoil(&mut self, f: &mut Frame, at: usize) {
        let program = f.program;
        let v = if program.z[at] != 0 && f.acc.is_ref() { f.acc } else { Val::Other };
        for register in program.list(at) {
            f.put(*register, v);
        }
        match program.y[at] {
            1 => {
                let generator = self.id_of(f.register(program.x[at]));
                let name = generator.map_or(Waiting::Frame(f.serial), Waiting::Object);
                self.suspended.entry(program.number).or_default().insert(name, f.registers.clone());
            }
            2 => self.resume(f),
            _ => {}
        }
    }
    // The one goes on whose next() was called. Without such a call it is only certain when no other one waits.
    fn resume(&mut self, f: &mut Frame) {
        let asked = self.frames.last().and_then(|caller| self.receiver_of(caller)).map(Waiting::Object);
        let Some(all) = self.suspended.get_mut(&f.program.number) else { return };
        let name = match asked.filter(|name| all.contains_key(name)) {
            Some(name) => name,
            None if all.len() == 1 => *all.keys().next().unwrap_or(&Waiting::Frame(0)),
            None => return,
        };
        let Some(held) = all.remove(&name) else { return };
        for (now, before) in f.registers.iter_mut().zip(held) {
            if now.is_other() {
                *now = before;
            }
        }
    }
    // The object whose method a function calls now, if it does.
    fn receiver_of(&self, f: &Frame) -> Option<u32> {
        if !f.does(CALL) || f.program.z[f.last as usize] == 0 {
            return None;
        }
        self.id_of(f.register(*f.program.list(f.last as usize).first()?))
    }
}
fn key_of(f: &Frame, at: usize) -> Val {
    let (y, z) = (f.program.y[at], f.program.z[at]);
    if y >= 0 {
        return f.register(y);
    }
    match usize::try_from(z) {
        Ok(z) => f.program.constants.get(z).copied().unwrap_or(Val::Undefined),
        Err(_) => f.acc,
    }
}
