//! Which values stay known by how they were made when an instruction of a VM begins. Shadow forgets every formula
//! there, because what an instruction did is told by what was in the places before it. What was made of the number of
//! the instruction, and operands that the interpreter has read ahead, say something about this instruction and stay.
//!
//! A rule is made when an instruction begins and holds all that it goes by: nodes, numbers, and tables that the lift
//! fills. It asks nothing of the lift that can be another one later. So another program can work by the same rule.
//!
//! Programs that write over their own instructions are here as well.

use super::book::Book;
use super::counted::{counted_from, Counted};
use super::names::{place_name, Names, Pieces, PlaceName, Program, Unit};
use super::node::{Op, N, NONE};
use super::place::{Place, Set, Table};
use super::state::State;
use super::words::What;
use crate::value::Val;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

const MOST_OPERANDS: f64 = 16.0;

#[derive(Default)]
struct Span {
    /// Where instructions began
    ends: Option<(f64, f64)>,
    puts: HashSet<u64>,
}
#[derive(Default)]
pub struct Rewritten {
    programs: HashMap<Program, Span>,
}
impl Rewritten {
    pub fn begins(&mut self, program: Program, address: f64) {
        let ends = &mut self.programs.entry(program).or_default().ends;
        *ends = Some(ends.map_or((address, address), |(from, to)| (from.min(address), to.max(address))));
    }
    pub fn put(&mut self, program: Program, address: f64) {
        self.programs.entry(program).or_default().puts.insert(bits(address));
    }
    pub fn was_put(&self, program: Program, address: Val) -> bool {
        let Val::Number(address) = address else { return false };
        self.programs.get(&program).is_some_and(|of| of.puts.contains(&bits(address)))
    }
    /// Whether it wrote over its instructions. The operands of the last one lie behind where it begins.
    pub fn has(&self, program: Program) -> bool {
        let Some(Span { ends: Some((from, to)), puts }) = self.programs.get(&program) else { return false };
        puts.iter().any(|at| (*from..=to + MOST_OPERANDS).contains(&f64::from_bits(*at)))
    }
}
// 0 and -0 are one place.
fn bits(x: f64) -> u64 {
    (x + 0.0).to_bits()
}

/// What the rules go by: the names of variables, which program a read belongs to, and what was written there
pub struct Tables<'a> {
    pub names: &'a Names,
    pub pieces: &'a mut Pieces,
    pub rewritten: &'a Rewritten,
}
impl Tables<'_> {
    pub fn unit_at(&mut self, s: &mut State, n: N) -> Unit {
        self.pieces.unit_of(s, n)
    }
}
/// The program that an instruction belongs to
#[derive(Clone)]
pub struct Run {
    pub program: Program,
    /// The name of the position, and how many places one step of it is
    pub pc: Option<PlaceName>,
    pub by: f64,
    /// Texts of the interpreter that nothing was written to
    pub as_written: Rc<HashSet<PlaceName>>,
}
/// How many steps of the position a value is, counted from the position or from what this instruction was read by, and
/// 0 if it is neither. `origin`: what the address of the instruction was counted from
pub fn steps_of_position(s: &mut State, names: &Names, n: N, run: &Run, origin: Option<Counted>) -> f64 {
    let (Val::Number(_), Some(pc)) = (s.v(n), run.pc) else { return 0.0 };
    let Counted { node: from, by } = counted_from(&s.nodes, n, false);
    // The same as what this instruction was read by: `p` came out of an operand, or off a stack, and was copied.
    if let Some(origin) = origin.filter(|origin| from == origin.node && !s.is_const(from)) {
        return match by {
            _ if by == origin.by => run.by,
            _ if by * run.by == origin.by => 1.0,
            _ => 0.0,
        };
    }
    if place_name(s, names, from) == Some(pc) {
        by
    } else {
        0.0
    }
}

/// Which addresses count
#[derive(Clone, Copy)]
enum Counts {
    /// Those from the one of this instruction on: `own` for the position itself, `least` for addresses
    Behind {
        origin: Counted,
        own: f64,
        least: f64,
    },
    All(Option<Counted>),
}
/// Which values were made of nothing but the program, at places counted from the position: operands that an interpreter
/// reads ahead, and copies of the position. What was written over during the run is none.
pub struct MadeOfProgram {
    run: Run,
    counts: Counts,
    known: Table<N, bool>,
}
impl MadeOfProgram {
    /// Of a value whether it was made of the program alone, at places counted from the position
    pub fn new(run: Run, origin: Option<Counted>) -> Self {
        MadeOfProgram { run, counts: Counts::All(origin), known: Table::default() }
    }
    fn counts(&self, s: &mut State, names: &Names, n: N) -> bool {
        match self.counts {
            Counts::All(origin) => steps_of_position(s, names, n, &self.run, origin) > 0.0,
            Counts::Behind { origin, own, least } => {
                let by = steps_of_position(s, names, n, &self.run, Some(origin));
                if by == 0.0 || by.is_nan() || (by != 1.0 && by != self.run.by) {
                    return false;
                }
                let from = if by == self.run.by { least } else { own };
                counted_from(&s.nodes, n, false).node == origin.node && matches!(s.v(n), Val::Number(x) if x >= from)
            }
        }
    }
    pub fn swept(&mut self, s: &State) {
        self.known.retain(|n, _| s.nodes.get(*n).op != Op::Free);
    }
    pub fn has(&mut self, s: &mut State, tables: &mut Tables, n: N) -> bool {
        self.is_it(s, tables, n) && self.reads_it(s, tables, n)
    }
    fn is_it(&mut self, s: &mut State, tables: &mut Tables, root: N) -> bool {
        let mut left = vec![root];
        while let Some(n) = left.last().copied() {
            if self.answer(s, tables, n).is_some() {
                left.pop();
                continue;
            }
            match self.made(s, tables, n) {
                Ok(is) => {
                    self.known.insert(n, is);
                    left.pop();
                }
                Err(part) => left.push(part),
            }
        }
        self.answer(s, tables, root) == Some(true)
    }
    // Whether a value counts is asked each time: the names of variables can be other ones later.
    fn answer(&self, s: &mut State, tables: &Tables, n: N) -> Option<bool> {
        let is_direct = n != NONE && (s.is_const(n) || self.counts(s, tables.names, n));
        if is_direct {
            Some(true)
        } else {
            self.known.get(&n).copied().or((n == NONE).then_some(false))
        }
    }
    // Or the part that has to be asked first
    fn made(&self, s: &mut State, tables: &mut Tables, n: N) -> Result<bool, N> {
        let node = *s.nodes.get(n);
        if node.op == Op::Cell {
            let [object, key] = node.args;
            if s.what(s.v(object)) != Some(What::Scope) {
                let Unit { program, .. } = tables.unit_at(s, n);
                return Ok(program == self.run.program
                    && self.answer(s, tables, key).ok_or(key)?
                    && !tables.rewritten.was_put(program, s.v(key)));
            }
            // An alphabet stands in the code.
            let name = place_name(s, tables.names, n);
            return Ok(matches!(node.v, Val::Text(_)) && name.is_some_and(|name| self.run.as_written.contains(&name)));
        }
        // What `Number.parseInt` is taken from says nothing.
        let is_free = s.nodes.call(n).is_some_and(|call| node.op == Op::Call && call.is_pure);
        let args = s.nodes.args(n).to_vec();
        for (k, arg) in args.iter().enumerate() {
            let is_receiver = k == 0 && is_free && *arg != NONE && s.v(*arg).is_ref();
            if !is_receiver && !self.answer(s, tables, *arg).ok_or(*arg)? {
                return Ok(false);
            }
        }
        Ok(!args.is_empty())
    }
    fn reads_it(&self, s: &mut State, tables: &Tables, root: N) -> bool {
        let (mut seen, mut left) = (Set::<N>::default(), vec![root]);
        while let Some(n) = left.pop() {
            if n == NONE || !seen.insert(n) {
                continue;
            }
            let node = *s.nodes.get(n);
            let is_read = node.op == Op::Cell && s.what(s.v(node.args[0])) != Some(What::Scope);
            if is_read || self.counts(s, tables.names, n) {
                return true;
            }
            left.extend(s.nodes.args(n));
        }
        false
    }
}

/// What is known of an instruction when it begins
pub struct About {
    pub run: Run,
    /// What picked its code, how that was read, and at which address
    pub value: N,
    pub read: N,
    pub key: N,
    /// What the address was counted from, or nothing if values that were read ahead are not looked for
    pub origin: Option<Counted>,
    /// What the program counter got last, or NONE
    pub position: N,
    /// Its number, and higher for each one
    pub now: u64,
}
/// What an instruction keeps
pub struct KeptByInstruction {
    about: About,
    ahead: Option<MadeOfProgram>,
}
/// The rules of one walk
#[derive(Default)]
pub struct KeptFormulas {
    elsewhere: Book<u64>, // What was put into a place of the program, such as a register or stack, and when
    // Twice the number of the instruction that a node was asked for, and one more if it is a part of it
    belongs: Book<u64>,
}
impl KeptFormulas {
    /// A value was put into a place that not every instruction writes to, while the instruction `now` ran.
    pub fn was_put(&mut self, n: N, now: u64) {
        if self.elsewhere.get(n).is_none() {
            self.elsewhere.set(n, now);
        }
    }
    pub fn of_instruction(&self, s: &mut State, names: &Names, about: About) -> KeptByInstruction {
        let ahead = about.origin.map(|origin| MadeOfProgram {
            run: about.run.clone(),
            counts: behind_address(s, names, &about, origin),
            known: [about.read, about.value].into_iter().map(|n| (n, false)).collect(),
        });
        KeptByInstruction { about, ahead }
    }
    /// `cell` is the place that is read now, or none. Read once more at its own place, an entry of the program is found
    /// by the position of now.
    pub fn keeps(&mut self, s: &mut State, tables: &mut Tables, by: &mut KeptByInstruction, n: N, cell: Place) -> bool {
        if self.is_own(s, &by.about, n) {
            return true;
        }
        if cell.is_some() && s.nodes.get(n).cell == cell {
            return false;
        }
        // The position itself begins anew with each instruction, or its formula would grow with every step.
        let is_before = self.elsewhere.get(n).is_some_and(|then| then < by.about.now);
        let Some(ahead) = by.ahead.as_mut().filter(|_| n != by.about.position && !is_before) else { return false };
        ahead.has(s, tables, n)
    }
    // The numbers of this instruction stay known as what they are. Each is asked only once: a value that is used twice
    // in each of many calculations would be asked without an end.
    fn is_own(&mut self, s: &State, about: &About, root: N) -> bool {
        let yes = 2 * about.now + 1;
        let known = |belongs: &Book<u64>, n: N| match belongs.get(n) {
            _ if n == about.value || n == about.read => Some(true),
            _ if n == NONE || s.nodes.args(n).is_empty() => Some(false),
            Some(known) if known == yes || known == yes - 1 => Some(known == yes),
            _ => None,
        };
        let mut left = vec![root];
        while let Some(n) = left.last().copied() {
            if known(&self.belongs, n).is_some() {
                left.pop();
                continue;
            }
            let args = s.nodes.args(n);
            if let Some(part) = args.iter().find(|a| known(&self.belongs, **a).is_none()) {
                left.push(*part);
                continue;
            }
            let is_part = |a: &N| known(&self.belongs, *a) == Some(true);
            let is_own = args.iter().any(is_part) && args.iter().all(|a| is_part(a) || (*a != NONE && s.is_const(*a)));
            self.belongs.set(n, if is_own { yes } else { yes - 1 });
            left.pop();
        }
        known(&self.belongs, root) == Some(true)
    }
    pub fn swept(&mut self, s: &State) {
        self.elsewhere.swept(&s.nodes);
        self.belongs.swept(&s.nodes);
    }
}
impl KeptByInstruction {
    fn origin(&self) -> N {
        self.about.origin.map_or(NONE, |origin| origin.node)
    }
    /// The nodes that it still asks about
    pub fn nodes(&self) -> impl Iterator<Item = N> + '_ {
        let About { value, read, key, position, .. } = &self.about;
        let from = self.origin();
        [*value, *read, *key, *position, from].into_iter().filter(|n| *n != NONE)
    }
    pub fn swept(&mut self, s: &State) {
        if let Some(ahead) = &mut self.ahead {
            ahead.swept(s);
        }
    }
}
// Which addresses count: those from the one of this instruction on. The position can have moved on since.
fn behind_address(s: &mut State, names: &Names, about: &About, origin: Counted) -> Counts {
    let number = |v: Val| if let Val::Number(x) = v { x } else { f64::NAN };
    // The position that this instruction was read with, and its address without what stands before the program
    let (mut own, mut least) = (None, number(s.v(about.key)));
    let mut n = about.key;
    while n != NONE && n != origin.node {
        let by = steps_of_position(s, names, n, &about.run, Some(origin));
        if by == 1.0 {
            own = own.or(Some(number(s.v(n))));
        } else if by == about.run.by {
            least = least.min(number(s.v(n)));
        }
        n = s.nodes.args(n).iter().copied().find(|a| !s.is_const(*a)).unwrap_or(NONE);
    }
    let own = own.unwrap_or(number(s.v(origin.node)));
    // An operand of the instruction before this one says nothing about this one: another way can lead here.
    Counts::Behind { origin, own, least: if about.run.by == 1.0 { own } else { least } }
}
