//! Loops inside a handler that only the program decides, such as one that reads a text byte by byte: at one address
//! they always run the same way, so their steps are done here and what is left is what the instruction does.
//!
//! Others depend on what the program holds as well, such as a search for a variable from scope to scope. Of these there
//! is one way for each path that was recorded, with the questions it answered on the path as its conditions.

mod buffers;
mod run;

pub use crate::lifted::Marks;
pub use run::is_looked_at;

use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::value::Val;
use crate::walk::place::Table;
use run::Run;
use std::collections::{HashMap, HashSet};

/// The name of a loop or a variable, as a text of `Formulas`
pub type Id = u32;

const MOST: usize = 20_000;
/// Recorded at one address
const PATHS: usize = 8;
/// Of a loop that depends on what the program holds
const ROUNDS: usize = 32;

/// A question that has to have this answer
#[derive(Clone, Copy, Debug)]
pub struct Asked {
    pub f: F,
    pub answer: bool,
    /// It asks whether two places are the same.
    pub is_place: bool,
}
/// Something is written: into an entry of an object, or into a variable
#[derive(Clone, Copy, Debug)]
pub enum To {
    Entry(F, F),
    Variable(Id),
}
#[derive(Clone, Copy, Debug)]
pub struct Effect {
    pub to: To,
    pub f: F,
    /// How many calls there were before it
    pub since: usize,
    pub is_handler: bool,
    /// How far below the end of a list
    pub low: Option<f64>,
    /// A call can have seen it, and it was written again behind the call.
    pub is_seen: bool,
}
#[derive(Clone, Copy, Debug)]
pub struct Call {
    pub f: F,
    /// Where it stands in the code of the script
    pub place: Option<u32>,
    pub marks: Marks,
}
#[derive(Clone, Copy, Debug)]
pub enum Ends {
    Loop(Id),
    Returns(F),
    Open,
}
/// One way through an instruction, or through a round of a loop in it
#[derive(Clone, Debug)]
pub struct Way {
    pub conditions: Vec<Asked>,
    pub effects: Vec<Effect>,
    pub calls: Vec<Call>,
    pub next: Option<F>,
    pub ends: Ends,
    /// Where in the program it goes on reading
    pub here: Option<F>,
    pub is_proven: bool,
}
impl Way {
    fn is_positioned(&self, all: &Formulas) -> bool {
        let into = |to: &To| if let To::Entry(object, key) = to { vec![*object, *key] } else { Vec::new() };
        let returns = if let Ends::Returns(f) = self.ends { Some(f) } else { None };
        let formulas = self.conditions.iter().map(|asked| asked.f);
        let formulas = formulas.chain(self.effects.iter().flat_map(|e| into(&e.to).into_iter().chain([e.f])));
        let mut formulas = formulas.chain(self.calls.iter().map(|call| call.f)).chain(self.next).chain(returns);
        formulas.any(|f| all.within(f).into_iter().any(|g| matches!(all.kind(g), Kind::HERE | Kind::AT)))
    }
}
/// An instruction at one address
pub struct Instruction<'a> {
    pub pc: f64,
    pub opcode: Val,
    /// What the program holds at an address, if it is a plain value
    pub byte: &'a dyn Fn(f64) -> Option<Val>,
    /// The places of a key that moves on at each read, and what they held before the instruction
    pub key: &'a Table<F, Val>,
    pub operands: &'a Table<F, Val>,
    pub ways: &'a [Way],
    /// Whether something failed on one of its ways and the error was caught
    pub is_caught: bool,
    /// The ways that were recorded here, one behind the other
    pub paths: &'a [Vec<&'a Way>],
}
/// What the whole recording says about the objects that formulas stand for
pub trait Tables {
    /// They were never the same.
    fn is_apart(&mut self, all: &mut Formulas, a: F, b: F) -> bool;
    fn is_array(&mut self, all: &mut Formulas, f: F) -> bool;
    /// Only the interpreter has it.
    fn is_kept(&mut self, all: &mut Formulas, f: F) -> bool;
}

/// A way without its loops
pub struct Unrolled<'a> {
    pub first: &'a Way,
    pub last: &'a Way,
    pub conditions: Vec<Asked>,
    pub effects: Vec<Effect>,
    pub calls: Vec<Call>,
    pub next: Option<F>,
    pub ends: Ends,
}
/// What a loop finds at one address however it is reached: where in the program it goes on reading, and the variables
/// that nothing changes, each with its constant
#[derive(Clone, Debug, Default)]
pub struct Known {
    pub here: Option<f64>,
    pub variables: Vec<(F, F)>,
}
pub enum Done<'a> {
    /// No loop is left. `was_recorded`: only for the paths that were recorded
    All { ways: Vec<Unrolled<'a>>, was_recorded: bool },
    /// The rounds that the program alone decides are gone, and the loops behind them stay. `is_whole`: with what is
    /// known of them they are good for every input.
    Partly { ways: Vec<Unrolled<'a>>, known: Vec<(Id, Known)>, is_whole: bool },
}
/// It cannot be known here what a loop does.
struct Unknown;
type Told<T> = Result<T, Unknown>;

/// The instruction without its loops, or nothing if nothing can be done. `lasting`: variables that outlive an
/// instruction
pub fn unroll<'a>(
    all: &mut Formulas,
    n: &Instruction<'a>,
    blocks: &'a HashMap<Id, Vec<Way>>,
    lasting: &HashSet<Id>,
    tables: &mut dyn Tables,
) -> Option<Done<'a>> {
    if n.ways.iter().any(|w| !w.is_proven) || !n.ways.iter().any(|w| matches!(w.ends, Ends::Loop(_))) {
        return None;
    }
    if let Ok(ways) = decided(all, n, blocks, lasting, tables) {
        return Some(Done::All { ways, was_recorded: false });
    }
    let first = first_rounds(all, n, blocks, tables).ok();
    // A loop that stays is good for every input, the paths of a recording only for the rounds that it had. How often one
    // goes round that asks what a call gave, such as next(), is for the input to say.
    if matches!(first, Some(Done::Partly { is_whole: true, .. })) || asks_calls(all, n, blocks) {
        return first;
    }
    match recorded(all, n, lasting, tables) {
        Ok(Some(ways)) => Some(Done::All { ways, was_recorded: true }),
        _ => first,
    }
}
/// Whether a round of a loop asks for something that a call in it gave
fn asks_calls(all: &Formulas, n: &Instruction, blocks: &HashMap<Id, Vec<Way>>) -> bool {
    let (mut left, mut seen): (Vec<Ends>, _) = (n.ways.iter().map(|w| w.ends).collect(), HashSet::new());
    while let Some(ends) = left.pop() {
        let Ends::Loop(at) = ends else { continue };
        if !seen.insert(at) {
            continue;
        }
        let ways = blocks.get(&at).map_or(&[][..], |ways| ways);
        let asked = ways.iter().flat_map(|w| &w.conditions).flat_map(|asked| all.within(asked.f));
        if asked.into_iter().any(|f| all.is(f, Kind::RESULT)) {
            return true;
        }
        left.extend(ways.iter().map(|w| w.ends));
    }
    false
}
/// The ways of a loop that it can go now
fn fitting<'a>(
    all: &mut Formulas,
    run: &mut Run<'a, '_>,
    blocks: &'a HashMap<Id, Vec<Way>>,
    at: Id,
) -> Told<Vec<&'a Way>> {
    let mut fits = Vec::new();
    for way in blocks.get(&at).into_iter().flatten() {
        if run.goes(all, way)? {
            fits.push(way);
        }
    }
    Ok(fits)
}
/// The program alone decides.
fn decided<'a>(
    all: &mut Formulas,
    n: &Instruction<'a>,
    blocks: &'a HashMap<Id, Vec<Way>>,
    lasting: &HashSet<Id>,
    tables: &mut dyn Tables,
) -> Told<Vec<Unrolled<'a>>> {
    let mut out = Vec::new();
    for way in n.ways {
        let mut run = Run::new(n, &mut *tables, false);
        if !run.goes(all, way)? {
            continue;
        }
        let (mut now, mut rounds) = (way, 0);
        run.does(all, now)?;
        while let Ends::Loop(at) = now.ends {
            // Two of them fit if one depends on more than the program and both answers were recorded.
            let fits = fitting(all, &mut run, blocks, at)?;
            let [one] = fits[..] else { return Err(Unknown) };
            if !one.is_proven || rounds > MOST {
                return Err(Unknown);
            }
            (now, rounds) = (one, rounds + 1);
            run.does(all, now)?;
        }
        out.push(run.result(all, way, now, Some(lasting)));
    }
    Ok(out)
}
/// Which loops are reached, and what is known in each of them on every way to it
#[derive(Default)]
struct Reached {
    known: Vec<(Id, Known)>,
    left: Vec<Id>,
}
impl Reached {
    fn at(&self, id: Id) -> Option<&Known> {
        self.known.iter().find(|(at, _)| *at == id).map(|(_, known)| known)
    }
    fn reach(&mut self, id: Id, now: Known) {
        match self.known.iter_mut().find(|(at, _)| *at == id) {
            Some((_, before)) => {
                let count = before.variables.len() + usize::from(before.here.is_some());
                before.here = before.here.filter(|here| now.here == Some(*here));
                before.variables.retain(|pair| now.variables.contains(pair));
                if before.variables.len() + usize::from(before.here.is_some()) == count {
                    return;
                }
            }
            None => self.known.push((id, now)),
        }
        self.left.push(id);
    }
}
/// The rounds that the program alone decides are done here, such as reading the operands of a call.
fn first_rounds<'a>(
    all: &mut Formulas,
    n: &Instruction<'a>,
    blocks: &'a HashMap<Id, Vec<Way>>,
    tables: &mut dyn Tables,
) -> Told<Done<'a>> {
    let (mut reached, mut is_shorter, mut ways) = (Reached::default(), false, Vec::new());
    for way in n.ways {
        let mut run = Run::new(n, &mut *tables, false);
        if !run.goes(all, way)? {
            continue;
        }
        let (mut now, mut rounds) = (way, 0);
        run.does(all, now)?;
        while let Ends::Loop(at) = now.ends {
            let fits = fitting(all, &mut run, blocks, at)?;
            let Some(one) = Some(&fits).filter(|fits| fits.len() == 1 && fits[0].is_proven).map(|fits| fits[0]) else {
                reached.reach(at, run.numbers(all));
                break;
            };
            if rounds > MOST {
                return Err(Unknown);
            }
            (now, rounds) = (one, rounds + 1);
            run.does(all, now)?;
            is_shorter = true;
        }
        ways.push(run.result(all, way, now, None));
    }
    while let Some(at) = reached.left.pop() {
        for way in blocks.get(&at).into_iter().flatten() {
            let Ends::Loop(next) = way.ends else { continue };
            let Some(before) = reached.at(at) else { continue };
            let now = after(all, way, before);
            reached.reach(next, now);
        }
    }
    let is_known = |(at, now): &(Id, Known)| {
        let ways = blocks.get(at);
        ways.is_some_and(|ways| ways.iter().all(|w| w.is_proven && (now.here.is_some() || !w.is_positioned(all))))
    };
    // #515: a loop that the program decides nothing of is as good as one behind a loop that it decides.
    let is_whole = (is_shorter || crate::repairs::are_on()) && reached.known.iter().all(is_known);
    Ok(Done::Partly { ways, known: reached.known, is_whole })
}
impl Known {
    /// A formula of the loop with what is known in it. `byte`: what the program holds at an address
    pub fn fill(&self, all: &mut Formulas, f: F, byte: &dyn Fn(f64) -> Option<Val>) -> F {
        all.change(f, |all, g| {
            if let Some((_, constant)) = self.variables.iter().find(|(name, _)| *name == g) {
                return *constant;
            }
            let Some(address) = self.here.zip(all.offset(g)).map(|(here, n)| here + n) else { return g };
            match all.kind(g) {
                Kind::HERE => all.number(address),
                Kind::AT => byte(address).filter(|v| !v.is_ref()).map_or(g, |v| all.constant(v)),
                _ => g,
            }
        })
    }
}
/// What is known when a block is through, by what was known before
fn after(all: &mut Formulas, way: &Way, before: &Known) -> Known {
    let mut now = Known { here: None, variables: before.variables.clone() };
    if let (Some(here), Some(to)) = (before.here, way.here.filter(|f| all.is(*f, Kind::HERE))) {
        now.here = all.offset(to).map(|n| here + n);
    }
    let held: HashMap<F, F> = before.variables.iter().copied().collect();
    for e in &way.effects {
        let To::Variable(name) = e.to else { continue };
        let place = all.variable(name);
        let f = all.change(e.f, |_, g| held.get(&g).copied().unwrap_or(g));
        let f = all.fold(f);
        let at = now.variables.iter().position(|(one, _)| *one == place);
        match (at, all.is(f, Kind::NUM)) {
            (Some(at), true) => now.variables[at].1 = f,
            (None, true) => now.variables.push((place, f)),
            (Some(at), false) => drop(now.variables.remove(at)),
            (None, false) => {}
        }
    }
    now
}
fn recorded<'a>(
    all: &mut Formulas,
    n: &Instruction<'a>,
    lasting: &HashSet<Id>,
    tables: &mut dyn Tables,
) -> Told<Option<Vec<Unrolled<'a>>>> {
    if n.paths.is_empty() || n.paths.len() > PATHS {
        return Ok(None);
    }
    let mut out = Vec::new();
    for path in n.paths {
        let (Some(first), Some(last)) = (path.first(), path.last()) else { return Err(Unknown) };
        if path.len() > ROUNDS || path.iter().any(|w| !w.is_proven) {
            return Err(Unknown);
        }
        let mut run = Run::new(n, &mut *tables, true);
        for way in path {
            if !run.goes(all, way)? {
                return Err(Unknown);
            }
            run.does(all, way)?;
        }
        out.push(run.result(all, first, last, Some(lasting)));
    }
    Ok(Some(out))
}

impl Formulas {
    pub fn variable(&mut self, name: Id) -> F {
        self.make_as(Kind::VAR, &[Item::Value(Val::Text(name))])
    }
    /// The number in `pc + 2`, `op 1` or `here + 3`
    pub(crate) fn offset(&self, f: F) -> Option<f64> {
        if let Some(Item::Value(Val::Number(n))) = self.item(f, 0) {
            Some(n)
        } else {
            None
        }
    }
    /// Of which call this is the result
    fn result(&self, f: F) -> Option<i64> {
        if self.is(f, Kind::RESULT) {
            self.offset(f).map(|n| n as i64)
        } else {
            None
        }
    }
}
