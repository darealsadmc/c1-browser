//! Functions that a handler makes while the program runs, such as the one in `x.filter((one) => one > y)`: which of
//! them are the program's, and in which scopes the variables lie that they use from outside. The same as
//! `MadeFunctions` in src/made-functions.js. What the text of the script says of a function takes a parser, which is
//! not here: src/made-functions.js reads that, and `read` takes it.

use super::closures::Taken;
use super::code::{Code, Function};
use super::node::{Op, N, NONE};
use super::place::{Holder, Place};
use super::state::{Called, State};
use super::words::What;
use crate::fault::Fault;
use crate::table::Bytes;
use crate::value::Val;
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

const LONG: usize = 200; // Characters of a text that an instruction does not have in itself
const MOST_MADE: usize = 100_000; // Functions whose scopes are kept

/// The scopes that a function found so far, by how many of them are between
pub(super) type Found = Rc<RefCell<HashMap<i64, Holder>>>;

/// A variable that a function uses from outside of itself
struct Use {
    name: String,
    level: i64,
    slot: u32,
    is_written: bool,
    is_fixed: bool,
}
struct Known {
    takes: Vec<Use>,
    is_at_once: bool,
    is_whole: bool,
    /// Of the function that gives this one for the values of its variables
    text: Vec<u16>,
}
/// What the text of a function says
pub struct InText {
    known: Option<Known>, // None if it has to be left as it is
    is_closed: bool,
    name: Vec<u16>,
}
/// Of all functions, in their order in `Code`. `writeMade` in src/core.js writes it.
pub fn read(bytes: &mut Bytes) -> Result<Vec<InText>, Fault> {
    let mut all = Vec::new();
    for _ in 0..bytes.number()? {
        let says = bytes.number()?;
        let is = |bit: u32| says & bit != 0;
        let name = bytes.text()?;
        let mut known = None;
        if is(2) {
            let mut takes = Vec::new();
            for _ in 0..bytes.number()? {
                let (level, slot, how) = (bytes.number()?, bytes.number()?, bytes.number()?);
                let name = String::from_utf16_lossy(&bytes.text()?);
                let (is_written, is_fixed) = (how & 1 != 0, how & 2 != 0);
                takes.push(Use { name, level: level.into(), slot, is_written, is_fixed });
            }
            known = Some(Known { takes, is_at_once: is(4), is_whole: is(8), text: bytes.text()? });
        }
        all.push(InText { known, is_closed: is(1), name });
    }
    Ok(all)
}

/// One function object
struct Made {
    function: u32,
    scopes: HashMap<i64, Holder>,
    found: Found,      // By the function that made it, which goes on finding some
    by: Option<usize>, // What that one is itself, if it is one of these
    /// How many scopes of its own were around what ran when it was made. Nobody knows where a walk began inside.
    inner: Option<i64>,
    maker: Option<Holder>,
}
/// Functions are told apart by `Function::number`, which is the same for those that are the same.
#[derive(Default)]
pub struct MadeFunctions {
    in_text: Rc<[InText]>,
    by_place: HashMap<String, usize>, // What a function object says of itself -> its place in `Code`
    by_number: HashMap<u32, usize>,
    known: HashMap<u32, usize>, // Those that were asked about -> the first of the same, whose text counts
    refused: HashSet<u32>,      // Those that are a part of the interpreter
    calls: HashMap<u32, HashSet<u32>>, // One -> others that it called
    all: Vec<Made>,
    made: HashMap<Holder, usize>,           // A function object -> its place in `all`
    around: HashMap<(Holder, i64), Holder>, // Handler and level -> the scope there
    origins: HashMap<Place, bool>,          // Variable -> whether what a handler put there belongs to the interpreter
    is_settled: bool,
    asked: HashSet<u32>,
}
impl MadeFunctions {
    /// What the script calls a function, by its place in `Code`
    pub fn name_of(&self, n: u32) -> &[u16] {
        self.in_text.get(n as usize).map_or(&[], |text| &text.name)
    }
    pub fn new(code: &Code, in_text: Rc<[InText]>) -> Self {
        let mut own = MadeFunctions { in_text, ..MadeFunctions::default() };
        for (n, of) in code.functions.iter().enumerate() {
            own.by_place.entry(of.about.clone()).or_insert(n);
            own.by_number.entry(of.number).or_insert(n);
        }
        own
    }
    fn code_of(&self, s: &State, v: Val) -> Option<usize> {
        self.by_place.get(s.about(v)).copied().filter(|_| s.what(v) == Some(What::Function))
    }
    /// The number of the function that an object is
    pub fn number_of(&self, s: &State, v: Val) -> Option<u32> {
        self.code_of(s, v).map(|n| s.code.functions[n].number)
    }
    fn is_closed(&self, n: usize) -> bool {
        self.in_text.get(n).is_some_and(|text| text.is_closed)
    }
    fn known(&self, function: u32) -> Option<&Known> {
        self.known.get(&function).and_then(|n| self.in_text.get(*n)?.known.as_ref())
    }

    // ---- What the first walk sees
    /// Whether calls of this function stay calls
    pub fn stays_whole(&self, function: u32) -> bool {
        self.asked.contains(&function) && self.known(function).is_some_and(|known| known.is_whole)
    }
    pub fn calls_stay(&self, s: &State, v: Val) -> bool {
        self.number_of(s, v).is_some_and(|function| self.stays_whole(function))
    }
    /// The function that runs, a handler, makes one.
    pub fn makes(&mut self, s: &mut State, v: Val) {
        let (Some(id), Some(n), false) = (s.id_of(v), self.code_of(s, v), self.is_settled) else { return };
        let function = s.code.functions[n].number;
        self.known.entry(function).or_insert(n);
        if self.known(function).is_none() {
            return;
        }
        if self.made.len() >= MOST_MADE {
            return self.refuse(function);
        }
        let maker = s.top().and_then(|f| s.id_of(f.itself));
        let Some(f) = s.frames.last_mut() else { return };
        let found = f.forms.found.get_or_insert_with(Found::default).clone();
        // Those that the function has made itself can be others in the next round.
        let own = f.inner.map(|inner| {
            let all = found.borrow();
            all.iter().filter(|(level, _)| **level < 0).map(|(level, id)| (level + inner, *id)).collect()
        });
        let own = own.unwrap_or_default();
        self.made.insert(id, self.all.len());
        self.all.push(Made { function, scopes: own, found, by: f.forms.made, inner: f.inner, maker });
    }
    /// The last function begins: is it one of these, or was it called by one?
    pub fn enter(&mut self, s: &mut State) {
        let Some((f, others)) = s.frames.split_last() else { return };
        let (of, caller) = (s.function(f), others.last());
        let call = caller.and_then(|caller| caller.call.as_deref());
        let id = s.id_of(f.itself).or_else(|| given_to(s, call?, of));
        let made = id.and_then(|id| self.made.get(&id).copied());
        let mut refused = Vec::new();
        if let Some(made) = made {
            // A method of the script can have the name of one of the language, and keep the function.
            let function = self.all[made].function;
            let is_by_language = call.is_some_and(|call| is_native(s, call.callee));
            if !is_by_language && self.known(function).is_some_and(|known| known.is_at_once) {
                refused.push(function);
            }
        }
        let by = caller.and_then(|caller| caller.forms.within);
        let within = self.within(of, by);
        if let (Some(by), Some(within)) = (by, within) {
            if by != within {
                self.calls.entry(by).or_default().insert(within);
            } else if !self.is_inside(s.code, of, by) && !self.is_closed(f.code as usize) {
                refused.push(by);
            }
        }
        self.refused.extend(refused);
        if let Some(f) = s.frames.last_mut() {
            (f.forms.made, f.forms.within) = (made, within);
        }
    }
    /// Says of the last function in which of these it runs, itself or one of them.
    pub fn marks(&self, s: &mut State) {
        let Some((f, others)) = s.frames.split_last() else { return };
        let within = self.within(s.function(f), others.last().and_then(|caller| caller.forms.within));
        if let Some(f) = s.frames.last_mut() {
            f.forms.within = within;
        }
    }
    // Also of one that something else than a call runs, such as a getter: then nobody knows which object it is.
    fn within(&self, of: &Function, by: Option<u32>) -> Option<u32> {
        self.known(of.number).map(|_| of.number).or(by)
    }
    fn is_inside(&self, code: &Code, of: &Function, function: u32) -> bool {
        let outer = self.by_number.get(&function).map(|n| &code.functions[*n]);
        outer.is_some_and(|outer| outer.script == of.script && of.start >= outer.start && of.end <= outer.end)
    }
    /// The function that runs used a scope: `level` counts from the one that it was made in, its own ones are below 0.
    pub fn found(&mut self, s: &mut State, level: Option<i64>, scope: Holder) {
        let itself = s.top().and_then(|f| s.id_of(f.itself));
        let (Some(f), Some(level)) = (s.frames.last_mut(), level) else { return };
        f.forms.found.get_or_insert_with(Found::default).borrow_mut().insert(level, scope);
        if level < 0 {
            return;
        }
        // The scopes around a handler are the same whenever it runs.
        let (mut outer, mut maker) = (level, itself);
        if let Some(made) = f.forms.made {
            let made = &mut self.all[made];
            made.scopes.insert(level, scope);
            let Some(inner) = made.inner else { return };
            (outer, maker) = (level - inner, made.maker);
        }
        if let (Some(maker), true) = (maker, outer >= 0) {
            self.around.insert((maker, outer), scope);
        }
    }
    // A list or a long text that no instruction has read out of its registers or made: the interpreter had it from the
    // beginning. A loop makes the shadow forget where a value is from.
    fn is_of_interpreter(&self, s: &State, node: N) -> bool {
        let v = s.v(node);
        let is_object =
            v.is_ref() && !matches!(s.what(v), Some(What::Function | What::Native | What::Bound | What::Scope));
        if !is_object && !is_long(s, v) {
            return false;
        }
        let mut at = node;
        loop {
            let node = s.nodes.get(at);
            at = match node.op {
                Op::Cell if node.from != NONE => node.from,
                Op::Cell => match self.origins.get(&node.cell) {
                    Some(is) => return *is,
                    None if !s.is_const(node.args[1]) => return false,
                    None => node.args[0],
                },
                op => return op != Op::Call,
            }
        }
    }
    /// The function that runs reads a variable from outside. What holds the registers or the program belongs to the
    /// interpreter.
    pub fn reads(&mut self, s: &State, node: N) {
        if let Some(within) = s.top().and_then(|f| f.forms.within) {
            if self.is_of_interpreter(s, node) {
                self.refuse(within);
            }
        }
    }
    /// A handler puts something into a variable that functions share.
    pub fn wrote(&mut self, s: &State, cell: Place, node: N) {
        let v = s.v(node);
        if v.is_ref() || is_long(s, v) {
            let is = self.is_of_interpreter(s, node);
            self.origins.insert(cell, is);
        } else {
            self.origins.remove(&cell);
        }
    }
    /// One that does the work of the interpreter: a handler, or one that reads the program
    pub fn refuse(&mut self, function: u32) {
        self.refused.insert(function);
    }
    /// The same for all that run now, because an instruction begins
    pub fn refuse_running(&mut self, s: &State) {
        self.refused.extend(s.frames.iter().filter_map(|f| f.forms.within));
    }
    pub fn settle(&mut self, code: &Code, is_copied: impl Fn(&Function) -> bool) {
        self.is_settled = true;
        let made: HashSet<u32> = self.made.values().map(|n| self.all[*n].function).collect();
        let is_first_copied =
            |function: &u32| self.by_number.get(function).is_some_and(|n| is_copied(&code.functions[*n]));
        self.refused.extend(made.iter().copied().filter(is_first_copied));
        loop {
            let refused = &self.refused;
            let is_more = |(by, others): &(&u32, &HashSet<u32>)| !refused.contains(by) && !others.is_disjoint(refused);
            let more: Vec<u32> = self.calls.iter().filter(is_more).map(|(by, _)| *by).collect();
            if more.is_empty() {
                break;
            }
            self.refused.extend(more);
        }
        self.asked = &made - &self.refused;
    }

    // ---- What the second one asks
    /// Whether this function is such a one
    pub fn is_asked(&self, function: u32) -> bool {
        self.asked.contains(&function)
    }
    /// The one that the function which runs is a part of
    pub fn running(&self, s: &State) -> Option<u32> {
        s.top().and_then(|f| f.forms.within)
    }
    /// The variables that a function uses from outside
    pub fn takes_of(&self, s: &mut State, v: Val) -> Option<Rc<[Taken]>> {
        let made = &self.all[*self.made.get(&s.id_of(v)?)?];
        let known = self.known(made.function).filter(|_| self.is_asked(made.function))?;
        let taken = known.takes.iter().map(|one| Taken {
            scope: self.scope_of(made, one.level),
            level: one.level,
            slot: one.slot,
            is_fixed: one.is_fixed,
            is_written: one.is_written,
            name: s.words.of(&one.name),
        });
        Some(taken.collect())
    }
    fn scope_of(&self, made: &Made, level: i64) -> Option<Holder> {
        let (mut made, mut level) = (made, level);
        loop {
            if let Some(scope) = made.scopes.get(&level) {
                return Some(*scope);
            }
            level -= made.inner?;
            if level < 0 {
                return None;
            }
            if let Some(scope) = made.found.borrow().get(&level) {
                return Some(*scope);
            }
            let Some(by) = made.by else { return self.around.get(&(made.maker?, level)).copied() };
            made = &self.all[by];
        }
    }
    /// Whether a function that the program holds can be written down
    pub fn is_written(&self, s: &State, v: Val) -> bool {
        if s.what(v) != Some(What::Function) {
            return true;
        }
        self.code_of(s, v).is_some_and(|n| self.is_closed(n) || self.is_asked(s.code.functions[n].number))
    }
    /// The place of each such function, and the text of the one that makes it
    pub fn texts<'a>(&'a self, code: &'a Code) -> impl Iterator<Item = (&'a str, &'a [u16])> {
        self.asked.iter().filter_map(|function| {
            let of = &code.functions[*self.by_number.get(function)?];
            Some((of.about.as_str(), self.known(*function)?.text.as_slice()))
        })
    }
}
fn is_long(s: &State, v: Val) -> bool {
    matches!(v, Val::Text(n) if s.texts.length(n) as usize > LONG)
}
fn is_native(s: &State, callee: N) -> bool {
    callee != NONE && s.is_native(s.v(callee))
}
// Which function a call of the language runs: the one with this code that it was given. None if there are two.
fn given_to(s: &State, call: &Called, of: &Function) -> Option<Holder> {
    if !is_native(s, call.callee) {
        return None;
    }
    let given = call.args.iter().filter(|n| **n != NONE).map(|n| s.v(*n));
    let mut ids = given.filter(|v| s.what(*v) == Some(What::Function) && s.about(*v) == of.about).map(|v| s.id_of(v));
    let first = ids.next()?;
    first.filter(|_| ids.all(|id| id == first))
}
