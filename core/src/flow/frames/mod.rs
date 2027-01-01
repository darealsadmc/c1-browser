//! What belongs to one call of a program: its registers, and its part of the stack. The same as src/call-frames.js.
//!
//! An interpreter can keep the registers of all calls in one list, each call behind a base of its own, or have one
//! stack for all of them. Then the code of a program speaks of `regs[base + 3]` and `stack[stack.length - 1]`, and
//! every write may change every place. Here the functions of the program are worked out with addresses: a place is
//! `where the call began + 3`. What always has such an address is a variable of its function, two of them with
//! different numbers are different ones, and what the interpreter asks about them is answered.
//!
//! A list only counts as long as nothing else can reach it and each place in it is known. If one is not, the list stays
//! what it is, and all is worked out again without it. Nothing is taken from the recording but what the interpreter
//! began with, see `Start`.

mod calls;
mod code;
mod meaning;
mod ordered;
mod returns;
mod rounds;
mod values;

pub use meaning::{Found, Start};
pub use returns::Makes;

use super::{Block, Function, Id};
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::value::Val;
use calls::Learned;
use ordered::{Ordered, Several};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
use values::{rooms_in, Env, Fun, Mixed, New, Places, Region, Value, L, P, S};

const ROUNDS: usize = 60;
const MOST_TRIES: usize = 200;
/// Statements that are gone through before objects of the program are given up together and not one by one
const EXACT_WORK: u64 = 20_000;

enum Stop {
    /// Something here is not to be followed: the program stays as it is.
    GivenUp,
    /// These lists are not only the interpreter's, or not every place in them is known.
    Open(Vec<L>),
    /// A number that was there when the program began says where something lies in the memory of the interpreter.
    Addresses(Vec<P>),
}
type Told<T> = Result<T, Stop>;

/// Functions that have parameters
pub struct Opened {
    pub functions: Vec<Function>,
    /// Function -> its parameters
    pub takes: HashMap<Id, Vec<F>>,
    /// The lists of which only entries with a number are left
    pub own: Vec<F>,
    /// The name of a variable, and the place that it stands for when the program begins
    pub begins: Vec<(u32, F)>,
    /// What was taken for granted
    pub taken: Vec<String>,
    /// The places among those with a number that finds the memory of the interpreter
    pub addresses: Vec<Address>,
}
#[derive(Clone, Copy, Debug)]
pub enum Address {
    Variable(u32),
    /// An object and its key
    Entry(u32, F),
}

/// The function, the copy of a block and the number of the statement that calls
type CallKey = (Fun, Id, usize);
/// Where a function is called from, and what holds there
#[derive(Clone)]
struct Site {
    from: Fun,
    env: Env,
    /// What the function calls something -> how its caller calls it. Nothing before the first round is over.
    handed: Option<Rc<Handed>>,
}
struct Handed {
    syms: HashMap<S, (S, f64)>,
    lists: Vec<(L, L)>,
}
/// What holds when a function goes back, and what held when it began
#[derive(Clone)]
struct Exit {
    env: Env,
    from: Env,
}

struct Frames<'a> {
    all: &'a mut Formulas,
    start: &'a mut dyn Start,
    places: &'a mut Places,
    /// What runs first is the first of them.
    bodies: &'a [Function],
    is_exact: bool,
    work: &'a mut u64,
    open: &'a HashSet<L>,
    /// Lists whose length is asked for
    measured: &'a mut HashSet<L>,
    /// Places that hold a number with which the interpreter finds its own memory
    addresses: &'a HashSet<P>,

    mixed: Mixed,
    fun_of: HashMap<Id, Fun>,
    /// For each function where its blocks are
    blocks: Vec<HashMap<Id, usize>>,
    /// The copy of a block -> the block
    copies: HashMap<Id, Id>,
    nothing: F,
    length: F,
    place_kind: Kind,

    /// Variables and lists that some function writes to
    written: Several<u32>,
    is_written: HashSet<L>,
    rooms: HashMap<Id, F>,
    /// What the interpreter adds something to when it looks for an entry
    bases: HashSet<F>,
    /// List -> a formula that stands for it when the program begins
    roots: HashMap<L, F>,
    /// Those lists for which this formula never stands for something else
    fixed_roots: HashSet<L>,
    /// What was taken for granted of the beginning, and whether the code of the page says it
    taken: Ordered<P, bool>,

    entries: HashMap<Fun, Env>,
    exits: HashMap<Fun, Exit>,
    sites: Ordered<Fun, Ordered<CallKey, Site>>,
    /// Those of the round before
    found: Ordered<Fun, Ordered<CallKey, Site>>,
    left: HashMap<Fun, Exit>,
    made: HashMap<L, New>,
    /// For each function what the places of a list are counted from there
    uses: Vec<Ordered<L, S>>,
    /// The highest place that a function names itself
    highest: HashMap<(Fun, Region), f64>,
    /// What addresses are counted from -> the least that it can be
    lowest: HashMap<S, f64>,
    /// For each function the places that held at the beginning what addresses are counted from
    holders: Vec<HashMap<S, P>>,
    /// Objects of the program that others can have, see `tried`
    to_open: HashSet<L>,
    /// For each function the places in lists of which it wants to know what they held when it began
    asked: Vec<HashSet<P>>,
    /// The same when all began again the last time
    was_asked: Vec<HashSet<P>>,
    kinds: HashMap<(Fun, P), Learned>,
    /// Blocks in loops of which nobody knows how often they run
    loops: HashSet<(Fun, Id)>,
    /// The place that told two copies of a block apart
    telling: HashMap<(Fun, Id), P>,
    /// Lists that a call left in places which only it had
    lost: HashSet<L>,

    round: usize,
    /// Something was learned in this round.
    is_news: bool,
    /// Something was learned that nothing was worked out with so far.
    is_other: bool,
    is_known: bool,
    is_gained: bool,
    /// What the parts of the formula are that is worked out now
    parts: HashMap<F, Value>,
    level: u32,
    own: Several<F>,
    begins: Ordered<u32, F>,
}

/// Gives nothing if nothing is gained. `functions`: blocks of one instruction each, not joined yet, and `main` is what
/// runs first. `work` counts the statements that it goes through.
pub fn open_frames(
    all: &mut Formulas,
    functions: &[Function],
    main: Id,
    start: &mut dyn Start,
    makes: &mut Makes,
    work: &mut u64,
) -> Option<Opened> {
    let mut ready = returns::take_returns_out(all, functions, main, makes)?;
    let first = ready.iter().position(|one| one.id == main)?;
    ready[..=first].rotate_right(1);
    let mut places = Places::new(all);
    let (mut open, mut measured, mut addresses) = (HashSet::new(), HashSet::new(), HashSet::new());
    for _ in 0..MOST_TRIES {
        let is_exact = *work < EXACT_WORK;
        // Others can have the list that the addresses lead into: a large program is not worth looking on then.
        let is_lost = |p: &P| places.list_with(*p).is_some_and(|list| open.contains(&list));
        if !is_exact && addresses.iter().any(is_lost) {
            return None;
        }
        let known = Known { open: &open, measured: &mut measured, addresses: &addresses, work, is_exact };
        let mut frames = Frames::new(all, start, &mut places, &ready, known).ok()?;
        match frames.opened(makes) {
            Ok(opened) => return opened,
            Err(Stop::GivenUp) => return None,
            Err(Stop::Addresses(those)) => addresses.extend(those),
            // What lies in a list can be found by everybody who has it.
            Err(Stop::Open(lists)) => {
                for list in lists {
                    open.insert(list);
                    if let Some(object) = places.object_of(list) {
                        let reached = start.reached_from(all, object);
                        open.extend(reached.into_iter().map(|id| places.object(all, id)));
                    }
                }
            }
        }
    }
    None
}
struct Known<'a> {
    open: &'a HashSet<L>,
    measured: &'a mut HashSet<L>,
    addresses: &'a HashSet<P>,
    work: &'a mut u64,
    is_exact: bool,
}
impl<'a> Frames<'a> {
    fn new(
        all: &'a mut Formulas,
        start: &'a mut dyn Start,
        places: &'a mut Places,
        bodies: &'a [Function],
        Known { open, measured, addresses, work, is_exact }: Known<'a>,
    ) -> Told<Self> {
        let blocks: Vec<&Block> = bodies.iter().flat_map(|one| &one.blocks).collect();
        if blocks.iter().any(|b| b.body.iter().any(|s| s.is_wild)) {
            return Err(Stop::GivenUp);
        }
        let word = all.word("length");
        let mut frames = Self {
            rooms: rooms_in(all, &blocks),
            nothing: all.constant(Val::Undefined),
            length: all.constant(Val::Text(word)),
            place_kind: Kind(all.word("place")),
            fun_of: bodies.iter().enumerate().map(|(n, one)| (one.id, n)).collect(),
            blocks: bodies.iter().map(|one| one.blocks.iter().enumerate().map(|(n, b)| (b.id, n)).collect()).collect(),
            uses: vec![Ordered::default(); bodies.len()],
            holders: vec![HashMap::new(); bodies.len()],
            asked: vec![HashSet::new(); bodies.len()],
            was_asked: vec![HashSet::new(); bodies.len()],
            all,
            start,
            places,
            bodies,
            is_exact,
            work,
            open,
            measured,
            addresses,
            mixed: Mixed::default(),
            copies: HashMap::new(),
            written: Several::default(),
            is_written: HashSet::new(),
            bases: HashSet::new(),
            roots: HashMap::new(),
            fixed_roots: HashSet::new(),
            taken: Ordered::default(),
            entries: HashMap::new(),
            exits: HashMap::new(),
            sites: Ordered::default(),
            found: Ordered::default(),
            left: HashMap::new(),
            made: HashMap::new(),
            highest: HashMap::new(),
            lowest: HashMap::new(),
            to_open: HashSet::new(),
            kinds: HashMap::new(),
            loops: HashSet::new(),
            telling: HashMap::new(),
            lost: HashSet::new(),
            round: 0,
            is_news: false,
            is_other: false,
            is_known: false,
            is_gained: false,
            parts: HashMap::new(),
            level: 0,
            own: Several::default(),
            begins: Ordered::default(),
        };
        frames.sees_writes(&blocks);
        Ok(frames)
    }
    /// Variables and entries that no function writes to hold what they held.
    fn sees_writes(&mut self, blocks: &[&Block]) {
        let statements = || blocks.iter().flat_map(|b| &b.body);
        for s in statements() {
            for f in [Some(s.to), s.flag].into_iter().flatten() {
                if let Some(name) = self.variable(f) {
                    self.written.add(name);
                }
            }
        }
        let mut seen = HashSet::new();
        for f in statements().flat_map(|s| [s.f, s.to]) {
            let mut open = vec![f];
            while let Some(g) = open.pop() {
                if !seen.insert(g) {
                    continue;
                }
                open.extend(self.all.parts(g));
                let key = self.all.part(g, 1).filter(|key| self.all.is(g, Kind::CELL) && self.all.is(*key, Kind::ADD));
                let Some(base) = key.and_then(|key| self.all.part(key, 0)) else { continue };
                // A variable, or an entry with a name such as `state.base`
                let name = self.all.part(base, 1).and_then(|key| self.all.item(key, 0));
                let is_entry = self.all.is(base, Kind::CELL) && matches!(name, Some(Item::Value(Val::Text(_))));
                if is_entry || self.all.is(base, Kind::VAR) {
                    self.bases.insert(base);
                }
            }
        }
        self.sees_lists(blocks);
    }
    /// The lists of the interpreter that some statement writes to, whatever way leads there
    fn sees_lists(&mut self, blocks: &[&Block]) {
        let mut held: HashMap<Holder, HashSet<u32>> = HashMap::new();
        let statements: Vec<(F, F)> =
            blocks.iter().flat_map(|b| &b.body).filter(|s| s.runs.is_none()).map(|s| (s.to, s.f)).collect();
        let size = |held: &HashMap<Holder, HashSet<u32>>| held.values().map(|those| those.len() + 1).sum::<usize>();
        let mut before = None;
        while before != Some(size(&held)) {
            before = Some(size(&held));
            for (to, f) in &statements {
                let lists = self.lists_of(*f, &mut held);
                for place in self.holders_of(*to, &mut held) {
                    held.entry(place).or_default().extend(&lists);
                }
            }
        }
        for (to, f) in statements {
            let list = self.all.part(to, 0).filter(|_| self.all.is(to, Kind::CELL));
            let is_set = self.all.is(f, Kind::CALL) && self.all.name(f, 0).as_deref() == Some("set");
            let map = self.all.part(f, 1).filter(|_| is_set);
            for (list, is_map) in [(list, false), (map, true)] {
                let Some(list) = list else { continue };
                for object in self.lists_of(list, &mut held) {
                    if is_map && !self.start.is_map(object) {
                        continue;
                    }
                    let list = self.places.object(self.all, object);
                    self.is_written.insert(list);
                }
            }
        }
    }
    fn lists_of(&mut self, f: F, held: &mut HashMap<Holder, HashSet<u32>>) -> Vec<u32> {
        match (self.all.kind(f), self.all.item(f, 0)) {
            (Kind::OBJECT, Some(Item::Value(Val::Text(name)))) => {
                self.start.object(self.all, name).into_iter().collect()
            }
            (Kind::CHOICE, _) => {
                let sides = [self.all.part(f, 1), self.all.part(f, 2)];
                sides.into_iter().flatten().flat_map(|side| self.lists_of(side, held)).collect()
            }
            _ => self.holders_of(f, held).iter().flat_map(|place| held[place].iter().copied()).collect(),
        }
    }
    fn holders_of(&mut self, f: F, held: &mut HashMap<Holder, HashSet<u32>>) -> Vec<Holder> {
        if let Some(name) = self.variable(f) {
            if self.start.is_shared(name) {
                return Vec::new();
            }
            let place = Holder::Variable(name);
            if !held.contains_key(&place) {
                let object = self.start.variable(self.all, name).and_then(|found| found.object);
                held.insert(place, object.into_iter().collect());
            }
            return vec![place];
        }
        let (true, Some(list), Some(key)) = (self.all.is(f, Kind::CELL), self.all.part(f, 0), self.all.part(f, 1))
        else {
            return Vec::new();
        };
        let Some(Item::Value(key)) = self.all.value(key) else { return Vec::new() };
        let text = self.all.texts.text_of(key);
        let Val::Text(text) = self.all.settled(Val::Text(text)) else { return Vec::new() };
        let mut out = Vec::new();
        for object in self.lists_of(list, held) {
            let place = Holder::Entry(object, text);
            if !held.contains_key(&place) {
                let inside = self.start.entry(self.all, object, key).and_then(|found| found.object);
                held.insert(place, inside.into_iter().collect());
            }
            out.push(place);
        }
        out
    }
}
/// A place that can hold a list of the interpreter
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Holder {
    Variable(u32),
    Entry(u32, u32),
}
