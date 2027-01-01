//! Functions that a handler makes while the program runs, such as the one in `x.filter((one) => one > y)`. It uses
//! variables of the handler, so in the code of the program it is made of their values: `make328(r1)`, with `const
//! make328 = (y) => (one) => one > y;` before the program. What it does when a function of the language calls it is not
//! a part of the instruction: that was decided by what is in the list, and is another thing for another list.
//!
//! The trace knows variables that functions share by the number of their scope and their place in it, and the text of
//! the script knows their names. V8 gives them their places in the order of the text, which brings the two together.
//! The bytecodes of the function have to use exactly those places in the same way, or nothing is said.
//!
//! in_text.rs has what the text of the script says of them.

use super::closures::Taken;
use super::code::{Code, Function};
use super::in_text::{InText, Known};
use super::node::{Op, N, NONE};
use super::place::{Holder, Place};
use super::state::{Called, Frame, State};
use super::words::What;
use crate::value::Val;
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

const LONG: usize = 200; // Characters of a text that an instruction does not have in itself
const MOST_MADE: usize = 100_000; // Functions whose scopes are kept

/// The scopes that a function found so far, by how many of them are between
pub(super) type Found = Rc<RefCell<HashMap<i64, Holder>>>;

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
    repeated: HashSet<u32>,     // They called themselves while an instruction ran
    with_objects: HashSet<u32>, // They got an object, or gave one that was there before
}
impl MadeFunctions {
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
            || self.repeated.contains(&function)
    }
    /// How often a function calls itself is for its input to say, so no formula of what it did holds for another one.
    /// One that does the same wherever it stands is a part of the program as it is, if it got only plain values: what it
    /// did with an object could not be followed.
    fn notes_repeated(&mut self, s: &State, is_interpreter: bool) {
        let Some((f, others)) = s.frames.split_last().filter(|_| crate::repairs::are_on()) else { return };
        let number = s.function(f).number;
        if f.given.iter().skip(1).any(|v| v.is_ref()) {
            self.with_objects.insert(number);
        }
        // #602
        if !is_interpreter && self.home_of(f.code).is_some() && others.iter().any(|other| other.code == f.code) {
            self.repeated.insert(number);
        }
    }
    fn home_of(&self, code: u32) -> Option<u32> {
        self.in_text.get(code as usize)?.home
    }
    /// Whether a function that does the same wherever it stands was found in the variable that has nothing else
    pub fn is_at_home(&self, s: &State, found: N, code: u32) -> bool {
        if found == NONE {
            return false;
        }
        let node = s.nodes.get(found);
        node.op == Op::Cell
            && s.what(s.v(node.args[0])) == Some(What::Scope)
            && self.home_of(code) == Some(node.cell.key())
    }
    /// What a function gave. A new object is only made by what runs in it, so the program can have it from there too.
    pub fn gave(&mut self, s: &State, gone: &Frame) {
        let v = if gone.acc == NONE { return } else { s.v(gone.acc) };
        if v.is_ref() && s.id_of(v).is_none_or(|id| id <= gone.newest) {
            self.with_objects.insert(s.function(gone).number);
        }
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
    /// The last function begins: is it one of these, or was it called by one? `is_interpreter`: it runs instructions.
    pub fn enter(&mut self, s: &mut State, is_interpreter: bool) {
        self.notes_repeated(s, is_interpreter);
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
        self.repeated = &self.repeated - &self.with_objects;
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
