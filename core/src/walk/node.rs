//! The formulas of values as `Shadow` of src/shadow.js makes them: a node is a value, and how it was made. They lie in
//! one list and name each other by number. What nobody can reach any more is found now and then, and its places in the
//! list are used again, so a long trace does not keep the formula of every step.

use crate::value::{Sign, Val, SIGNS};
use crate::walk::place::{Place, Table};

pub type N = u32;
pub const NONE: N = u32::MAX;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Op {
    Free,
    Const,
    Cell,
    Reg,
    Call,
    Given,
    In,
    InstanceOf,
    TypeOf,
    IsObject,
    Text,
    Bool,
    Not,
    Neg,
    BitNot,
    Number,
    Imul,
    /// The entries of a list, each by itself
    Spread,
    /// A read of a global that failed, with its name in `p`
    Global,
    /// Whether the call in `from` threw something, or whatever did
    Threw,
    I8,
    U8,
    I16,
    U16,
    I32,
    U32,
    Clamped,
    F32,
    F64,
    Two(Sign),
}
impl Op {
    /// As it is called in src/shadow.js
    pub fn name(self) -> &'static str {
        match self {
            Op::Free => "",
            Op::Const => "const",
            Op::Cell => "cell",
            Op::Reg => "reg",
            Op::Call => "call",
            Op::Given => "given",
            Op::In => "in",
            Op::InstanceOf => "instanceof",
            Op::TypeOf => "typeof",
            Op::IsObject => "isObject",
            Op::Text => "text",
            Op::Bool => "bool",
            Op::Not => "!",
            Op::Neg => "neg",
            Op::BitNot => "not",
            Op::Number => "number",
            Op::Imul => "imul",
            Op::Spread => "spread",
            Op::Global => "global",
            Op::Threw => "threw",
            Op::I8 => "i8",
            Op::U8 => "u8",
            Op::I16 => "i16",
            Op::U16 => "u16",
            Op::I32 => "i32",
            Op::U32 => "u32",
            Op::Clamped => "clamped",
            Op::F32 => "f32",
            Op::F64 => "f64",
            Op::Two(sign) => SIGNS.iter().find(|(_, other)| *other == sign).map_or("", |(name, _)| name),
        }
    }
    /// The conversion of a typed array with entries of this kind
    pub fn of_entries(kind: &str) -> Option<Op> {
        let all = [Op::I8, Op::U8, Op::I16, Op::U16, Op::I32, Op::U32, Op::Clamped, Op::F32, Op::F64];
        all.into_iter().find(|op| op.name() == kind)
    }
    /// `CALC` of src/shadow.js has it
    pub fn is_calculation(self) -> bool {
        !matches!(
            self,
            Op::Free
                | Op::Const
                | Op::Cell
                | Op::Reg
                | Op::Call
                | Op::Given
                | Op::In
                | Op::InstanceOf
                | Op::TypeOf
                | Op::IsObject
                | Op::Spread
                | Op::Global
                | Op::Threw
        )
    }
}

/// `as: 'char'`: the number of a letter
pub const CHAR: u16 = 1;
/// What came to be just now
pub const MADE: u16 = 2;
const ASKED: u16 = 4; // Whether it is fixed, see Nodes::is_fixed()
const FIXED: u16 = 8;
/// One of several nodes with other values, and nobody knows which: whoever is given it has the value V8 says
pub const OPEN: u16 = 16;
/// A function that was made before the variables it uses had values
pub const EARLY: u16 = 32;
/// What a function of the language left in a variable of the one that calls it
pub const LEFT: u16 = 64;
const SIZED: u16 = 128; // How long a list is in the middle of an instruction: see Size
/// Reg: what it holds was found by a name that was worked out
pub const LOOKED_UP: u16 = 256;

/// What a call has beside its arguments, the receiver first
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Kind {
    Plain,
    Array,
    Object,
    Filled,
    List,
    Instance,
    Function,
    Closure,
    Regexp,
    Iterator,
    Names,
    Copy,
    Rest,
    /// The larger of two lengths, which no function of the script asked for
    Longest,
}
impl Kind {
    /// As it is called in src/shadow.js
    pub fn name(self) -> &'static str {
        match self {
            Kind::Plain | Kind::Longest => "",
            Kind::Array => "array",
            Kind::Object => "object",
            Kind::Filled => "filled object",
            Kind::List => "list",
            Kind::Instance => "instance",
            Kind::Function => "function",
            Kind::Closure => "closure",
            Kind::Regexp => "regexp",
            Kind::Iterator => "iterator",
            Kind::Names => "names",
            Kind::Copy => "copy",
            Kind::Rest => "rest",
        }
    }
}
#[derive(Clone)]
pub struct Call {
    pub args: Vec<N>,
    pub callee: N,
    pub name: u32, // A word
    pub is_pure: bool,
    pub is_namesake: bool,
    pub is_literal: bool,
    pub is_passed: bool, // A list that holds what the caller gave
    /// The last argument is a list, and its entries are what the function got.
    pub is_spread: bool,
    pub kind: Kind,
    pub length: f64,
    /// Which literal of the code it is a copy of, as CodeLiterals counts them, or 0
    pub site: u32,
}

#[derive(Clone, Copy)]
pub struct Node {
    pub op: Op,
    pub flags: u16,
    pub(super) count: u8, // Of the arguments, or MANY
    pub args: [N; 2],     // Or the number of its call
    /// Cell: what was written there just before. Given: the object of a `with`
    pub from: N,
    /// Reg: the function and the register. Given: the word for what it is
    pub p: u32,
    pub q: u32,
    /// Const and Reg: which function it is, where only that is known
    pub cell: Place,
    pub v: Val,
}
const MANY: u8 = 255;
impl Node {
    pub fn new(op: Op, v: Val) -> Self {
        Node { op, flags: 0, count: 0, args: [NONE; 2], from: NONE, p: NONE, q: NONE, cell: Place::NONE, v }
    }
    pub fn one(op: Op, a: N, v: Val) -> Self {
        Node { count: 1, args: [a, NONE], ..Node::new(op, v) }
    }
    pub fn two(op: Op, a: N, b: N, v: Val) -> Self {
        Node { count: 2, args: [a, b], ..Node::new(op, v) }
    }
    /// Reg: which run of the function it belongs to
    pub fn frame(&self) -> u64 {
        u64::from(self.args[0]) << 32 | u64::from(self.args[1])
    }
    pub fn in_frame(self, id: u64) -> Self {
        Node { args: [(id >> 32) as N, id as N], ..self }
    }
    pub fn is(&self, flag: u16) -> bool {
        self.flags & flag != 0
    }
}

/// What is known of the length of a list that an instruction changes
#[derive(Clone, Copy)]
pub struct Size {
    /// How many entries below its length at the beginning the list was at the least, or 0
    pub low: f64,
    /// How long another list is there, once somebody asked
    pub exact: N,
    /// The length that this one is that for
    pub of: N,
}
const NO_SIZE: Size = Size { low: 0.0, exact: NONE, of: NONE };

pub struct Nodes {
    all: Vec<Node>,
    calls: Vec<Option<Call>>,
    free: Vec<N>,
    free_calls: Vec<u32>,
    marks: Vec<u64>,
    left: Vec<N>, // Of a mark that is going on
    most: usize,  // How many there may be before the next look
    /// By number, for whoever asks for them
    notes: Option<Vec<Note>>,
    serials: u32,
    sizes: Table<N, Size>,
}
/// What is known of a node beside its formula
#[derive(Clone, Copy, Default)]
pub struct Note {
    /// The function and the bytecode that read it first, both one more than they are, or 0
    pub by: (u32, u32),
    serial: u32,
}
const FIRST_LOOK: usize = 1 << 18;

impl Default for Nodes {
    fn default() -> Self {
        let (all, calls, free, free_calls) = Default::default();
        Nodes {
            all,
            calls,
            free,
            free_calls,
            marks: Vec::new(),
            left: Vec::new(),
            most: FIRST_LOOK,
            notes: None,
            serials: 0,
            sizes: Table::default(),
        }
    }
}
impl Nodes {
    #[inline]
    pub fn get(&self, n: N) -> &Node {
        &self.all[n as usize]
    }
    pub fn get_mut(&mut self, n: N) -> &mut Node {
        &mut self.all[n as usize]
    }
    #[inline]
    pub fn v(&self, n: N) -> Val {
        self.all[n as usize].v
    }
    pub fn add(&mut self, node: Node) -> N {
        if let Some(n) = self.free.pop() {
            self.all[n as usize] = node;
            return n;
        }
        self.all.push(node);
        (self.all.len() - 1) as N
    }
    /// A node with a list of arguments: a call, or `imul` with any number of them
    pub fn add_call(&mut self, op: Op, call: Call, v: Val) -> N {
        let at = match self.free_calls.pop() {
            Some(at) => at,
            None => {
                self.calls.push(None);
                self.calls.len() as u32 - 1
            }
        };
        self.calls[at as usize] = Some(call);
        self.add(Node { count: MANY, args: [at, NONE], ..Node::new(op, v) })
    }
    pub fn call_mut(&mut self, n: N) -> Option<&mut Call> {
        let node = self.all[n as usize];
        if node.count == MANY {
            self.calls[node.args[0] as usize].as_mut()
        } else {
            None
        }
    }
    pub fn call(&self, n: N) -> Option<&Call> {
        let node = self.get(n);
        if node.count == MANY {
            self.calls[node.args[0] as usize].as_ref()
        } else {
            None
        }
    }
    pub fn args(&self, n: N) -> &[N] {
        let node = self.get(n);
        match node.count {
            MANY => self.calls[node.args[0] as usize].as_ref().map_or(&[], |call| &call.args),
            count => &node.args[..count as usize],
        }
    }
    pub fn arg(&self, n: N, k: usize) -> N {
        self.args(n).get(k).copied().unwrap_or(NONE)
    }
    /// The same node once more with another value
    pub fn with_value(&mut self, n: N, v: Val) -> N {
        let made = self.copy(n, v, None);
        if self.notes.is_some() {
            self.serial_of(n);
            *self.note(made) = *self.note(n);
        }
        made
    }
    /// The same calculation once more with other values
    pub fn with_args(&mut self, n: N, args: &[N]) -> N {
        let made = self.copy(n, self.v(n), Some(args));
        if self.notes.is_some() {
            *self.note(made) = Note { serial: 0, ..*self.note(n) };
        }
        made
    }
    fn copy(&mut self, n: N, v: Val, args: Option<&[N]>) -> N {
        let mut node = *self.get(n);
        node.v = v;
        node.flags &= !(ASKED | FIXED);
        let size = self.size(n);
        let made = match self.call(n).cloned() {
            Some(mut call) => {
                if let Some(args) = args {
                    call.args = args.to_vec();
                }
                let made = self.add_call(node.op, call, v);
                let args = self.get(made).args;
                *self.get_mut(made) = Node { args, ..node };
                made
            }
            None => {
                for (one, arg) in node.args.iter_mut().zip(args.unwrap_or_default()) {
                    *one = *arg;
                }
                self.add(node)
            }
        };
        if node.is(SIZED) {
            self.sizes.insert(made, size);
        }
        made
    }
    #[inline]
    pub fn size(&self, n: N) -> Size {
        if self.get(n).is(SIZED) {
            self.sizes.get(&n).copied().unwrap_or(NO_SIZE)
        } else {
            NO_SIZE
        }
    }
    pub fn set_size(&mut self, n: N, size: Size) {
        self.get_mut(n).flags |= SIZED;
        self.sizes.insert(n, size);
    }
    pub fn keep_notes(&mut self) {
        self.notes.get_or_insert_default();
    }
    pub fn note(&mut self, n: N) -> &mut Note {
        let count = self.all.len();
        let notes = self.notes.get_or_insert_default();
        if notes.len() <= n as usize {
            notes.resize(count.max(n as usize + 1), Note::default());
        }
        &mut notes[n as usize]
    }
    /// A number that no other node ever had. One that is there twice with two values has one.
    pub fn serial_of(&mut self, n: N) -> u32 {
        if self.note(n).serial == 0 {
            self.serials += 1;
            self.note(n).serial = self.serials;
        }
        self.note(n).serial
    }

    /// The function that a node is, if only that is known of it
    pub fn itself(&self, n: N) -> Option<Val> {
        let node = self.get(n);
        let is_one = matches!(node.op, Op::Const | Op::Reg) && node.cell.is_some();
        is_one.then(|| Val::Object(node.cell.key()))
    }
    pub fn set_itself(&mut self, n: N, v: Val) {
        if let Val::Object(at) = v {
            self.get_mut(n).cell = Place::new(0, at);
        }
    }
    /// Written in the code, or read from a list of constants by a number that is written in the code. `is_list`:
    /// whether a value is a list. Each part is asked once.
    pub fn is_fixed(&mut self, n: N, is_list: impl Fn(Val) -> bool) -> bool {
        let mut open: Vec<(N, usize)> = vec![(n, 0)];
        let mut answer = true;
        while let Some((n, at)) = open.pop() {
            let node = self.get(n);
            if at == 0 {
                let known = match node.op {
                    Op::Const => Some(true),
                    Op::Given | Op::Reg | Op::Call => Some(false),
                    Op::Cell if !is_list(self.v(node.args[0])) || !node.v.is_plain() => Some(false),
                    Op::Cell => {
                        open.push((n, 1));
                        open.push((node.args[1], 0));
                        continue;
                    }
                    _ if self.args(n).is_empty() => Some(false),
                    _ if node.is(ASKED) => Some(node.is(FIXED)),
                    _ => None,
                };
                if let Some(known) = known {
                    answer = known;
                    continue;
                }
            } else if node.op == Op::Cell {
                continue; // As fixed as its key
            } else if !answer || at == self.args(n).len() {
                self.get_mut(n).flags |= ASKED | if answer { FIXED } else { 0 };
                continue;
            }
            open.push((n, at + 1));
            open.push((self.args(n)[at], 0));
        }
        answer
    }

    // ---- What nobody can reach any more
    /// How many there were at the same time at most
    pub fn most_at_once(&self) -> usize {
        self.all.len()
    }
    pub fn is_full(&self) -> bool {
        self.all.len() - self.free.len() > self.most
    }
    pub fn count(&self) -> usize {
        self.all.len() - self.free.len()
    }
    pub fn begin_marks(&mut self) {
        self.marks.clear();
        self.marks.resize(self.all.len().div_ceil(64), 0);
    }
    /// It stays, with all that it was made of. `hangs_on` hears of each node that stays, once, and adds what somebody
    /// noted about it: that stays as long as the node does, and not longer.
    pub fn mark(&mut self, n: N, hangs_on: &mut impl FnMut(N, &mut Vec<N>)) {
        self.left.push(n);
        while let Some(n) = self.left.pop() {
            if n == NONE {
                continue;
            }
            let (at, bit) = (n as usize / 64, 1u64 << (n % 64));
            if self.marks[at] & bit != 0 {
                continue;
            }
            self.marks[at] |= bit;
            hangs_on(n, &mut self.left);
            let node = self.all[n as usize];
            self.left.push(node.from);
            if node.is(SIZED) {
                let size = self.size(n);
                self.left.extend([size.exact, size.of]);
            }
            if node.is(SIZED) {
                let size = self.size(n);
                self.left.extend([size.exact, size.of].iter().filter(|n| **n != NONE));
            }
            if node.count == MANY {
                if let Some(call) = &self.calls[node.args[0] as usize] {
                    self.left.extend(&call.args);
                    self.left.push(call.callee);
                }
            } else {
                self.left.extend(&node.args[..node.count as usize]);
            }
        }
    }
    /// Only between begin_marks() and sweep()
    pub fn is_marked(&self, n: N) -> bool {
        self.marks[n as usize / 64] & 1 << (n % 64) != 0
    }
    pub fn sweep(&mut self) {
        self.free.clear();
        for (n, node) in self.all.iter_mut().enumerate().rev() {
            if self.marks[n / 64] & 1 << (n % 64) != 0 {
                continue;
            }
            if node.count == MANY {
                self.calls[node.args[0] as usize] = None;
                self.free_calls.push(node.args[0]);
            }
            if node.is(SIZED) {
                self.sizes.remove(&(n as N));
            }
            *node = Node::new(Op::Free, Val::Other);
            self.free.push(n as N);
            if let Some(note) = self.notes.as_mut().and_then(|notes| notes.get_mut(n)) {
                *note = Note::default();
            }
        }
        self.most = FIRST_LOOK.max(self.count() * 2);
    }
}
