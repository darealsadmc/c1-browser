//! Goes once through a trace of every step, as src/step-check.js does: every value that V8 wrote down and that follows
//! from the ones before is worked out and compared, and what comes out is the index of stretches.
//!
//! `Watches` are the eyes that others look through, as far as anybody here needs them. Not here yet: the state at a
//! stretch.

use crate::fault::Fault;
use crate::table::Program;
use crate::value::{CutText, Sign, Texts, Val, BEGINNING, SIGNS};
use std::collections::hash_map::RandomState;
use std::collections::HashMap;
use std::hash::BuildHasher;

pub const NO_CALLER: u32 = u32::MAX;
const PROOF: usize = 300; // Entries that have to fit before the reader begins again behind a hole
const MOST_ARGUMENTS: u64 = 300;
pub const MOST_PIECES: u64 = 512; // Of a BigInt, with 32 bits each
const SPARE: usize = 1 << 16; // Numbers of texts and objects that a trace may have more than bytes
const MOST_REGISTERS: usize = 1 << 25; // Of all functions that run or wait at once

// What an instruction does, as in src/step-check.js.
pub const NOTHING: u8 = 0;
pub const LOAD: u8 = 1;
pub const STORE: u8 = 2;
pub const MOVE: u8 = 3;
pub const NUMBER: u8 = 4;
pub const FIXED: u8 = 5;
pub const CONSTANT: u8 = 6;
pub const CALCULATE: u8 = 7;
pub const WITH_NUMBER: u8 = 8;
pub const CHANGE: u8 = 9;
pub const COMPARE: u8 = 10;
pub const TYPE: u8 = 11;
pub const COUNT: u8 = 12;
pub const PUT: u8 = 13;
pub const CALL: u8 = 14;
pub const CONTEXT: u8 = 15;
pub const SPOIL: u8 = 16;
pub const GET: u8 = 17;
pub const PUT_KEPT: u8 = 18;
pub const LAST: u8 = PUT_KEPT;
const VALUES: [Val; 5] = [Val::Undefined, Val::Null, Val::Bool(true), Val::Bool(false), Val::Other];

pub const WAITS: u8 = 1;
pub const MOVES: u8 = 2;
pub const ENDS: u8 = 4;
pub const SHORT: u8 = 8;
pub const HEAD: u8 = 16;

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
    described: usize, // Where the trace says what it is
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
    mark: u64, // Of the path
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
/// A part of the trace that was passed over.
pub struct Hole {
    pub from: usize,
    pub to: usize,
    pub why: Fault,
}
/// Of each stretch, as in src/step-check.js.
#[derive(Default)]
pub struct Stretches {
    pub way: Vec<u32>,
    pub position: Vec<u32>,
    pub caller: Vec<u32>,
    pub site: Vec<u32>,
}

/// Hears what the reader comes by, each before it is done. What nobody hears costs nothing.
pub trait Watches<'a> {
    /// A stretch of this function begins, and so many steps came before it.
    fn opens(&mut self, _function: u64, _steps: u64) {}
    fn leaves(&mut self, _function: u64) {}
    fn calls(&mut self, _seen: &mut Seen<'_, 'a>, _target: Val, _offset: u32) {}
    /// The accumulator goes into a property.
    fn puts(&mut self, _seen: &mut Seen<'_, 'a>, _object: Val, _key: Val) {}
    /// The same for a variable of a closure: the number of its scope, and its place in there
    fn puts_in_scope(&mut self, _seen: &mut Seen<'_, 'a>, _scope: u64, _slot: i32) {}
}
impl Watches<'_> for () {}
/// What can be asked of the reader meanwhile
pub struct Seen<'r, 'a> {
    pub texts: &'r mut Texts,
    pub steps: u64,
    /// The number that a function has as long as it runs: no other one has it
    pub function: u64,
    /// The number of its code
    pub code: u32,
    pub registers: &'r [Val],
    pub acc: Val,
    bytes: &'a [u8],
    objects: &'r [Object],
}
impl<'a> Seen<'_, 'a> {
    /// The number of an object, what it is, and what the trace says of it
    pub fn object(&self, v: Val) -> Option<(u32, &'a [u8], &'a [u8])> {
        let Val::Object(n) = v else { return None };
        let Object { id, described, .. } = *self.objects.get(n as usize)?;
        let (what, behind) = word_at(self.bytes, described).ok()?;
        let (about, _) = word_at(self.bytes, behind).ok()?;
        Some((id, what, about))
    }
}
// A word with its length before it, and where the next one begins
fn word_at(bytes: &[u8], at: usize) -> Result<(&[u8], usize), Fault> {
    let (size, taken) = varint(bytes.get(at..).ok_or(Fault::Ends)?)?;
    let from = at + taken;
    let end = usize::try_from(size).ok().and_then(|size| from.checked_add(size));
    let word = end.and_then(|end| Some((bytes.get(from..end)?, end)));
    word.ok_or(Fault::Ends)
}

#[derive(PartialEq, Eq, Hash, Clone, Copy)]
enum Waiting {
    Object(u32),
    Frame(u64),
}

pub struct Reader<'a, W = ()> {
    pub watcher: W,
    bytes: &'a [u8],
    at: usize,
    begun: usize, // Where the entry begins that is read now
    programs: &'a HashMap<u32, Program>,
    pub texts: Texts,
    length: u32,                    // The text "length"
    long: HashMap<usize, Vec<u32>>, // Long texts of the constants, by how long they are
    in_source: Vec<u32>,            // Those that only the source has, until one is looked for
    cuts: Vec<CutText>,
    objects: Vec<Object>,
    text_by_id: Vec<Val>,
    object_by_id: Vec<Val>,
    lengths: HashMap<u32, Option<f64>>,
    frames: Vec<Frame<'a>>,
    ghosts: u64,
    serial: u64,
    suspended: HashMap<u32, HashMap<Waiting, Vec<Val>>>,
    held: usize,                   // Registers of all functions that run or wait
    known: HashMap<u64, Vec<u32>>, // What `mark` made of a function and its offsets -> the ways it can be
    factor: u64,
    spare: Vec<(Vec<Val>, Vec<u32>)>, // Of functions that are over, for the next ones
    pub ways: Vec<Way>,
    pub stretches: Stretches,
    pub steps: u64,
    pub bytecodes: u64,
    pub compared: u64,
    pub decided: u64,
    pub odd: u64,
    /// Long texts of which only the beginning is known
    pub unknown: u64,
    pub holes: Vec<Hole>,
    /// The first stretch behind a hole
    pub first_behind: u32,
}

// A number, seven bits in each byte, the lowest first, and how many bytes it has.
pub(crate) fn varint(bytes: &[u8]) -> Result<(u64, usize), Fault> {
    let mut value = 0;
    for (n, b) in bytes.iter().take(9).enumerate() {
        value |= ((b & 127) as u64) << (7 * n);
        if *b < 128 {
            return Ok((value, n + 1));
        }
    }
    Err(if bytes.len() < 9 { Fault::Ends } else { Fault::Wrong("a number without an end") })
}
pub(crate) fn zigzag(n: u64) -> i64 {
    if n % 2 == 1 {
        -((n / 2) as i64) - 1
    } else {
        (n / 2) as i64
    }
}
// `most`: numbers go up by one, so there are no more of them than bytes in the trace.
fn set(list: &mut Vec<Val>, id: u64, v: Val, most: usize) -> Result<u32, Fault> {
    let at =
        usize::try_from(id).ok().filter(|at| *at < most).ok_or(Fault::Wrong("the number of a text or an object"))?;
    if at >= list.len() {
        list.resize(at + 1, Val::Other);
    }
    list[at] = v;
    Ok(at as u32)
}

impl<'a, W: Watches<'a>> Reader<'a, W> {
    /// `constants` and `in_source`: long texts that a trace may have the beginning of. Those of the source are only
    /// looked at if one is not among the constants.
    pub fn new(
        programs: &'a HashMap<u32, Program>,
        mut texts: Texts,
        constants: &[u32],
        in_source: Vec<u32>,
        bytes: &'a [u8],
        watcher: W,
    ) -> Self {
        let length = texts.add_str("length");
        let mut reader = Reader {
            watcher,
            bytes,
            at: 0,
            begun: 0,
            programs,
            texts,
            length,
            long: HashMap::new(),
            in_source,
            cuts: Vec::new(),
            objects: Vec::new(),
            text_by_id: Vec::new(),
            object_by_id: Vec::new(),
            lengths: HashMap::new(),
            frames: Vec::new(),
            ghosts: 0,
            serial: 0,
            suspended: HashMap::new(),
            held: 0,
            known: HashMap::new(),
            // Another one each time, so that no script can be written that has many ways with the same mark.
            factor: RandomState::new().hash_one(0u8) | 1,
            spare: Vec::new(),
            ways: Vec::new(),
            stretches: Stretches::default(),
            steps: 0,
            bytecodes: 0,
            compared: 0,
            decided: 0,
            odd: 0,
            unknown: 0,
            holes: Vec::new(),
            first_behind: NO_CALLER,
        };
        reader.adds(constants);
        reader
    }
    fn adds(&mut self, long: &[u32]) {
        for n in long {
            let same = self.long.entry(self.texts.length(*n)).or_default();
            if !same.iter().any(|other| self.texts.is_equal(*other, *n)) {
                same.push(*n);
            }
        }
    }

    // ---- The numbers of the trace
    #[inline]
    fn varint(&mut self) -> Result<u64, Fault> {
        // Most numbers have one byte.
        if let Some(b) = self.bytes.get(self.at).copied().filter(|b| *b < 128) {
            self.at += 1;
            return Ok(b as u64);
        }
        let (value, size) = varint(&self.bytes[self.at..])?;
        self.at += size;
        Ok(value)
    }
    fn small(&mut self) -> Result<u32, Fault> {
        u32::try_from(self.varint()?).map_err(|_| Fault::Wrong("a number that is too large"))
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
            8 => {
                self.pass_big_int()?;
                Val::Other
            }
            _ => Val::Other,
        })
    }
    /// How many pieces of 32 bits times 2, and 1 more for one below 0; then the pieces. V8 says what is made of them.
    fn pass_big_int(&mut self) -> Result<(), Fault> {
        let head = self.varint()?;
        if head > MOST_PIECES * 2 + 1 {
            return Err(Fault::Wrong("the length of a BigInt"));
        }
        for _ in 0..head / 2 {
            self.varint()?;
        }
        Ok(())
    }
    fn word(&mut self) -> Result<&'a [u8], Fault> {
        let (word, end) = word_at(self.bytes, self.at)?;
        self.at = end;
        Ok(word)
    }
    // What the watcher hears, and what it can ask
    fn heard<'r>(&'r mut self, f: &'r Frame) -> (&'r mut W, Seen<'r, 'a>) {
        let Reader { watcher, texts, steps, bytes, objects, .. } = self;
        let Frame { serial: function, program, registers, acc, .. } = f;
        let code = program.number;
        (watcher, Seen { texts, steps: *steps, function: *function, code, registers, acc: *acc, bytes, objects })
    }
    fn define(&mut self) -> Result<(), Fault> {
        let is_text = self.varint()? != 0;
        let id = self.varint()?;
        if !is_text {
            let described = self.at;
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
            let most = self.most();
            let id = set(&mut self.object_by_id, id, Val::Object(self.objects.len() as u32), most)?;
            self.objects.push(Object { id, kind, described, about });
            if kind == Kind::List {
                self.lengths.insert(id, Some(about));
            }
            return Ok(());
        }
        let length = self.varint()?;
        let count = self.varint()?;
        if count > BEGINNING as u64 {
            return Err(Fault::Wrong("the length of a text"));
        }
        let mut units = Vec::with_capacity(count as usize);
        for _ in 0..count {
            units.push(self.varint()? as u16);
        }
        let beginning = self.texts.add(units);
        let v = if count == length {
            Val::Text(beginning)
        } else if let Some(whole) = self.whole(beginning, length) {
            Val::Text(whole)
        } else {
            self.unknown += 1;
            self.cuts.push(CutText { id, length, beginning });
            Val::Cut(self.cuts.len() as u32 - 1)
        };
        let most = self.most();
        set(&mut self.text_by_id, id, v, most)?;
        Ok(())
    }
    fn most(&self) -> usize {
        self.bytes.len() + SPARE
    }
    // The only long text of the script that begins like this and is this long. Several can be.
    fn whole(&mut self, beginning: u32, length: u64) -> Option<u32> {
        let length = usize::try_from(length).ok()?;
        let mut fitting = self.fitting(beginning, length);
        if fitting.is_empty() && !self.in_source.is_empty() {
            let more = std::mem::take(&mut self.in_source);
            self.adds(&more);
            fitting = self.fitting(beginning, length);
        }
        if let [only] = fitting[..] {
            Some(only)
        } else {
            None
        }
    }
    fn fitting(&mut self, beginning: u32, length: usize) -> Vec<u32> {
        let Some(all) = self.long.get(&length) else { return Vec::new() };
        all.iter().copied().filter(|n| self.texts.starts_with(*n, beginning)).collect()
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
    /// Reads all of it. With `goes_on` it begins again behind what cannot be read, at the next place where a known
    /// function starts and the entries behind it fit, and `holes` says what was passed over.
    pub fn run(&mut self, goes_on: bool) -> Result<(), Fault> {
        self.read(goes_on, u64::MAX)?;
        self.end();
        Ok(())
    }
    /// Reads on until there were so many steps, and says how many bytes it has read by then.
    pub fn run_to(&mut self, steps: u64) -> Result<usize, Fault> {
        self.read(false, steps)?;
        Ok(self.at)
    }
    fn read(&mut self, goes_on: bool, steps: u64) -> Result<(), Fault> {
        while self.at < self.bytes.len() && self.steps < steps {
            self.begun = self.at;
            let done = self.entry(self.at);
            let from = self.begun; // Of the last one that it read
            if self.texts.is_full {
                return Err(Fault::TooMuch("texts that are put together"));
            }
            match done {
                Ok(()) => {}
                Err(why) if goes_on && !matches!(why, Fault::TooMuch(_)) => {
                    self.end();
                    self.first_behind = self.first_behind.min(self.stretches.way.len() as u32);
                    self.at = self.next_place(from + 1);
                    self.holes.push(Hole { from, to: self.at, why });
                }
                Err(why) => return Err(why),
            }
        }
        Ok(())
    }
    fn entry(&mut self, from: usize) -> Result<(), Fault> {
        let head = self.varint()?;
        let rest = head / 4;
        match head % 4 {
            0 => self.step(from, zigzag(rest / 2), rest % 2 == 1),
            3 => self.define(),
            kind => {
                self.leave(rest);
                if kind == 1 {
                    self.enter()?;
                }
                Ok(())
            }
        }
    }
    // Nothing more comes.
    fn end(&mut self) {
        while let Some(frame) = self.frames.pop() {
            self.close(&frame);
        }
        self.held = 0;
        self.suspended.values().flat_map(HashMap::values).for_each(|held| self.held += held.len() + 1);
        self.ghosts = 0;
    }

    // ---- Behind a hole
    // Where a known function starts and the next entries fit, or the end.
    fn next_place(&mut self, from: usize) -> usize {
        let fits = |at: &usize| self.bytes[*at] % 4 == 1 && self.fits(*at);
        (from..self.bytes.len()).find(fits).unwrap_or(self.bytes.len())
    }
    fn fits(&self, at: usize) -> bool {
        let mut there = Glance { bytes: self.bytes, at, running: Vec::new(), programs: self.programs };
        // What ends in the middle does not fit.
        (0..PROOF).all(|_| there.at >= self.bytes.len() || there.fits_next().unwrap_or(false))
    }
    fn enter(&mut self) -> Result<(), Fault> {
        self.end_finished();
        let number = self.small()?;
        let programs = self.programs;
        let program = programs.get(&number).ok_or(Fault::NoCode(number))?;
        self.holds(program.slots)?;
        let (mut registers, mut path) = self.spare.pop().unwrap_or_default();
        registers.clear();
        registers.resize(program.slots, Val::Other);
        path.clear();
        for n in 0..self.varint()? {
            let v = self.value()?;
            // Those behind the last one that has a name are used by no bytecode.
            let slot = usize::try_from(n).ok().and_then(|n| program.parameters.get(n));
            let slot = slot.and_then(|slot| usize::try_from(*slot).ok());
            if let Some(place) = slot.and_then(|slot| registers.get_mut(slot)) {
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
            path,
            mark: 0,
            resizing: None,
        });
        Ok(())
    }
    fn holds(&mut self, registers: usize) -> Result<(), Fault> {
        self.held += registers + 1;
        if self.held > MOST_REGISTERS {
            return Err(Fault::TooMuch("functions that run at once"));
        }
        Ok(())
    }
    fn leave(&mut self, count: u64) {
        for _ in 0..count {
            if self.ghosts > 0 && !self.frames.is_empty() {
                self.ghosts -= 1;
            } else if let Some(gone) = self.frames.pop() {
                self.ghosts = gone.ghosts;
                self.held = self.held.saturating_sub(gone.registers.len() + 1);
                self.close(&gone);
                self.watcher.leaves(gone.serial);
                self.spare.push((gone.registers, gone.path));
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
        f.stretch = u32::try_from(self.stretches.way.len()).map_err(|_| Fault::TooMuch("stretches"))?;
        f.path.clear();
        f.mark = f.program.number as u64;
        self.stretches.way.push(0);
        self.stretches.position.push(u32::try_from(from).map_err(|_| Fault::TooMuch("a trace of more than 4 GB"))?);
        self.stretches.caller.push(f.caller);
        self.stretches.site.push(f.site);
        self.watcher.opens(f.serial, self.steps);
        Ok(())
    }
    fn close(&mut self, f: &Frame) {
        if f.stretch == NO_CALLER {
            return;
        }
        let same = self.known.entry(f.mark).or_default();
        let is_this = |way: &&u32| {
            let Way { code, offsets, .. } = &self.ways[**way as usize];
            *code == f.program.number && *offsets == f.path
        };
        let way = same.iter().find(is_this).copied().unwrap_or_else(|| {
            let way = self.ways.len() as u32;
            self.ways.push(Way { code: f.program.number, first: f.stretch, count: 0, offsets: f.path.clone() });
            same.push(way);
            way
        });
        self.ways[way as usize].count += 1;
        self.bytecodes += f.path.len() as u64;
        self.stretches.way[f.stretch as usize] = way;
    }

    // ---- Steps
    // This step and all behind it until another function begins or this one ends.
    fn step(&mut self, from: usize, moved: i64, has_value: bool) -> Result<(), Fault> {
        // Taken out while it runs, so that both can be changed. Nothing in between asks for the one on top.
        let mut frame = self.frames.pop().ok_or(Fault::Outside)?;
        let mut done = self.step_of(&mut frame, from, moved, has_value);
        let goes_on = |all: &Self| !all.texts.is_full && all.bytes.get(all.at).is_some_and(|b| b % 4 == 0);
        while done.is_ok() && goes_on(self) {
            self.begun = self.at;
            done = self.varint().and_then(|head| {
                let rest = head / 4;
                self.step_of(&mut frame, self.begun, zigzag(rest / 2), rest % 2 == 1)
            });
        }
        self.frames.push(frame);
        done
    }
    fn marks(&self, f: &mut Frame, offset: u32) {
        f.path.push(offset);
        f.mark = (f.mark.rotate_left(5) ^ offset as u64).wrapping_mul(self.factor);
    }
    fn step_of(&mut self, f: &mut Frame, from: usize, moved: i64, has_value: bool) -> Result<(), Fault> {
        let program = f.program;
        let v = if has_value { self.value()? } else { Val::Undefined };
        let offset = f.next.saturating_add(moved);
        let next = program.behind(offset).ok_or(Fault::NoBytecode { code: program.number, offset })?;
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
                // Nobody knows how far a built-in function came that made a list longer or shorter.
                if let Some(list) = f.resizing.take().and_then(|resizing| resizing.list) {
                    self.lengths.remove(&list);
                }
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
                self.marks(f, f.next as u32);
            }
        }
        if program.flags[at] & HEAD != 0 || f.stretch == NO_CALLER {
            self.close(f);
            self.open(f, from)?;
        }
        self.marks(f, offset as u32);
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
                let scope = self.varint()?;
                if x == 1 {
                    let (watcher, mut seen) = self.heard(f);
                    watcher.puts_in_scope(&mut seen, scope, y);
                }
            }
            SPOIL => self.spoil(f, at)?,
            _ => return Err(Fault::Tables("a bytecode that does nothing known")),
        }
        Ok(())
    }
    // An entry behind the end makes a list longer.
    fn put(&mut self, f: &Frame, at: usize) {
        let (object, key) = (f.register(f.program.x[at]), key_of(f, at));
        let (watcher, mut seen) = self.heard(f);
        watcher.puts(&mut seen, object, key);
        let Val::Object(n) = object else { return };
        let Object { id, kind: Kind::List, .. } = self.objects[n as usize] else { return };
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
        let target = f.register(f.program.x[at]);
        let (watcher, mut seen) = self.heard(f);
        watcher.calls(&mut seen, target, at as u32);
        if f.program.z[at] != 1 {
            return;
        }
        let Val::Object(n) = target else { return };
        let Kind::Native(how) = self.objects[n as usize].kind else { return };
        if how == Resizes::Nothing {
            return;
        }
        let registers = f.program.list(at);
        let list = registers.first().and_then(|n| self.id_of(f.register(*n)));
        f.resizing = Some(Resizing { how, list, given: registers.len() as f64 - 1.0 });
    }
    fn spoil(&mut self, f: &mut Frame, at: usize) -> Result<(), Fault> {
        let program = f.program;
        let v = if program.z[at] != 0 && f.acc.is_ref() { f.acc } else { Val::Other };
        for register in program.list(at) {
            f.put(*register, v);
        }
        match program.y[at] {
            1 => {
                let generator = self.id_of(f.register(program.x[at]));
                let name = generator.map_or(Waiting::Frame(f.serial), Waiting::Object);
                self.holds(f.registers.len())?;
                let before = self.suspended.entry(program.number).or_default().insert(name, f.registers.clone());
                self.held = self.held.saturating_sub(before.map_or(0, |held| held.len() + 1));
            }
            2 => self.resume(f),
            _ => {}
        }
        Ok(())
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
        self.held = self.held.saturating_sub(held.len() + 1);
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
// Reads entries without believing them: nothing is kept but where each function stands.
struct Glance<'a> {
    bytes: &'a [u8],
    at: usize,
    running: Vec<(&'a Program, i64)>,
    programs: &'a HashMap<u32, Program>,
}
impl Glance<'_> {
    fn varint(&mut self) -> Option<u64> {
        let (value, size) = varint(&self.bytes[self.at..]).ok()?;
        self.at += size;
        Some(value)
    }
    fn fits_next(&mut self) -> Option<bool> {
        let head = self.varint()?;
        let rest = head / 4;
        match head % 4 {
            0 => {
                if self.running.is_empty() || (rest % 2 == 1 && !self.passes_value()?) {
                    return Some(false);
                }
                let (program, next) = *self.running.last()?;
                let offset = next.saturating_add(zigzag(rest / 2));
                let behind = program.behind(offset)?;
                if program.does[offset as usize] == CONTEXT {
                    self.varint()?;
                }
                *self.running.last_mut()? = (program, behind);
                Some(true)
            }
            1 => {
                let number = u32::try_from(self.varint()?).ok()?;
                let given = self.varint()?;
                let program = self.programs.get(&number)?;
                self.running.truncate(self.running.len().saturating_sub(rest as usize));
                self.running.push((program, 0));
                for _ in 0..Some(given).filter(|given| *given <= MOST_ARGUMENTS)? {
                    if !self.passes_value()? {
                        return Some(false);
                    }
                }
                Some(true)
            }
            2 => {
                let left = self.running.len().checked_sub(usize::try_from(rest).ok()?)?;
                self.running.truncate(left);
                Some(true)
            }
            _ => self.passes_definition(),
        }
    }
    fn passes_value(&mut self) -> Option<bool> {
        let kind = self.varint()?;
        if kind == 5 {
            self.varint()?;
        }
        if (4..=7).contains(&kind) {
            self.varint()?;
        }
        if kind == 8 {
            let head = self.varint()?;
            if head > MOST_PIECES * 2 + 1 {
                return Some(false);
            }
            for _ in 0..head / 2 {
                self.varint()?;
            }
        }
        Some(kind <= 9)
    }
    fn passes_definition(&mut self) -> Option<bool> {
        let is_text = self.varint()?;
        self.varint()?;
        if is_text > 0 {
            self.varint()?;
            for _ in 0..self.varint().filter(|count| *count <= BEGINNING as u64)? {
                self.varint()?;
            }
        } else {
            for _ in 0..2 {
                let size = usize::try_from(self.varint()?).ok()?;
                self.at = self.at.checked_add(size).filter(|at| *at <= self.bytes.len())?;
            }
        }
        Some(is_text < 2)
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
