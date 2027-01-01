//! What the lift calls the objects, scopes and places of an interpreter, and which of its programs an address belongs
//! to: `Names`, `placeName` and `unitOf` of src/lift.js.

use super::code::Code;
use super::counted::counted_from;
use super::node::{Op, N, NONE};
use super::place::{Holder, Key, Set, Table};
use super::state::State;
use super::words::{What, Word, Words};
use crate::value::{Sign, Val};
use std::collections::HashMap;

/// A function by its number, and a place in it
pub type Site = (u32, u32);

struct Use {
    of: Holder,
    is_scope: bool,
    site: Site,
    first: u64,
    last: u64,
    runs: Vec<i64>,
    ahead: Vec<i64>,
    /// Uses in functions that are written with the values of their variables: which function, and when last
    later: Vec<(u32, u64)>,
}
struct End {
    name: Word,
    last: Vec<(i64, u64)>,
}
/// Gives scopes and objects names that stay the same when an interpreter runs again with new ones: two that are first
/// used at the same place of the code, the second after the last use of the first, share a name.
#[derive(Default)]
pub struct Names {
    uses: Vec<Use>,
    by_holder: Table<Holder, usize>,
    names: Table<Holder, Word>,
    given: HashMap<(Site, usize), Word>, // Every name that was ever given
    elsewhere: usize,                    // Such names of another recording, of places that are not in this one
    time: u64,
}
/// The names that were given at places of the code, for another recording of the same VM: the number of a function, the
/// bytecode in it, which of the objects that were met there, and its name
pub type GivenNames = Vec<((u32, u32, usize), String)>;
fn add<T: PartialEq>(all: &mut Vec<T>, one: T) {
    if !all.contains(&one) {
        all.push(one);
    }
}
fn latest<K: PartialEq>(all: &mut Vec<(K, u64)>, key: K, time: u64) {
    match all.iter_mut().find(|(other, _)| *other == key) {
        Some(known) => known.1 = time,
        None => all.push((key, time)),
    }
}
impl Names {
    /// For a recording in which everything is called as in another one
    pub fn like(given: &GivenNames, code: &Code, words: &mut Words) -> Self {
        let mut names = Names::default();
        for ((function, offset, nth), name) in given {
            match code.numbered.get(function) {
                Some(n) => _ = names.given.insert(((*n, *offset), *nth), words.of(name)),
                None => names.elsewhere += 1,
            }
        }
        names
    }
    pub fn given(&self, s: &State) -> GivenNames {
        let told = |((site, nth), name): (&(Site, usize), &Word)| {
            ((s.code.functions[site.0 as usize].number, site.1, *nth), s.words.text(*name).to_string())
        };
        self.given.iter().map(told).collect()
    }
    /// It is met at `site`, by an instruction of `run` or on the way to it. `within`: a function that is written with
    /// the values of its variables does not need their scope any more.
    pub fn see(&mut self, s: &State, v: Val, site: Site, run: i64, is_inside: bool, within: Option<u32>) {
        let Some(of) = s.id_of(v) else { return };
        self.time += 1;
        let time = self.time;
        let at = *self.by_holder.entry(of).or_insert(self.uses.len());
        if at == self.uses.len() {
            let is_scope = s.what(v) == Some(What::Scope);
            let (runs, ahead, later) = Default::default();
            self.uses.push(Use { of, is_scope, site, first: time, last: time, runs, ahead, later });
        }
        let one = &mut self.uses[at];
        match within {
            None => one.last = time,
            Some(function) => latest(&mut one.later, function, time),
        }
        add(if is_inside { &mut one.runs } else { &mut one.ahead }, run);
    }
    pub fn is_new(&self, s: &State, v: Val) -> bool {
        s.id_of(v).is_some_and(|id| !self.by_holder.contains_key(&id))
    }
    /// The runs whose instructions use it
    pub fn runs_of(&self, id: Holder) -> &[i64] {
        self.by_holder.get(&id).map_or(&[], |at| &self.uses[*at].runs)
    }
    /// `is_apart`: whether the function with this number has the values of its variables
    pub fn settle(&mut self, s: &mut State, is_apart: impl Fn(u32) -> bool) {
        // An interpreter that starts itself again has two of everything at the same time; they may share a name as long
        // as no run uses both.
        let mut ends: HashMap<Site, Vec<End>> = HashMap::new();
        for one in &mut self.uses {
            let later = one.later.iter().filter(|(function, _)| !is_apart(*function)).map(|(_, time)| *time);
            one.last = later.fold(one.last, u64::max);
            // What was made ready before another run began does not belong to that one.
            let runs = if one.runs.is_empty() { &one.ahead } else { &one.runs };
            let those = ends.entry(one.site).or_default();
            let is_over = |end: &End| !end.last.iter().any(|(run, time)| runs.contains(run) && *time >= one.first);
            let at = those.iter().position(is_over).unwrap_or(those.len());
            if at == those.len() {
                let count = self.given.len() + self.elsewhere;
                let letter = if one.is_scope { 's' } else { 'o' };
                let name = *self.given.entry((one.site, at)).or_insert_with(|| s.words.of(&format!("{letter}{count}")));
                those.push(End { name, last: Vec::new() });
            }
            for run in runs {
                latest(&mut those[at].last, *run, one.last);
            }
            self.names.insert(one.of, those[at].name);
        }
    }
    pub fn of(&self, s: &mut State, v: Val) -> Word {
        if let Some(name) = s.id_of(v).and_then(|id| self.names.get(&id)) {
            return *name;
        }
        let name = match s.object(v) {
            Some(o) => format!("{}:{}", s.words.text(o.what_word), s.words.text(o.about)),
            None => "text:".into(),
        };
        s.words.of(&name)
    }
}

/// The name of a variable of the interpreter
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum PlaceName {
    /// The function by its number, and the register
    Register(u32, u32),
    Variable(Word, Key),
    /// Interpreters that keep everything in one list have their program counter there too.
    Entry(Word, Key),
}
impl PlaceName {
    /// The place that formulas call `f3.r4`, `s4.10` or `o2[5]`
    pub fn of_text(s: &mut State, text: &str) -> Option<Self> {
        if let Some((holder, key)) = text.strip_suffix(']').and_then(|text| text.split_once('[')) {
            return Some(PlaceName::Entry(s.words.of(holder), s.keys.named(key)));
        }
        let (holder, key) = text.split_once('.')?;
        let function = holder.strip_prefix('f').and_then(|number| number.parse().ok());
        if let Some((number, n)) = function.and_then(|number| Some((number, *s.code.numbered.get(&number)?))) {
            if let Some(slot) = s.code.functions[n as usize].slot_of(key) {
                return Some(PlaceName::Register(number, slot));
            }
        }
        Some(PlaceName::Variable(s.words.of(holder), s.keys.named(key)))
    }
}
/// Whether this is something in memory that has a name: an entry of a list or a field of an object
pub fn is_kept(s: &State, object: Val, key: Val) -> bool {
    object.is_ref() && s.what(object) != Some(What::Scope) && (is_index(key) || matches!(key, Val::Text(_)))
}
pub fn is_index(v: Val) -> bool {
    matches!(v, Val::Number(x) if x.fract() == 0.0 && x >= 0.0)
}
pub fn place_name(s: &mut State, names: &Names, n: N) -> Option<PlaceName> {
    let node = *s.nodes.get(n);
    if node.op == Op::Reg {
        return Some(PlaceName::Register(s.code.functions[node.p as usize].number, node.q));
    }
    if node.op != Op::Cell {
        return None;
    }
    name_of_entry(s, names, s.v(node.args[0]), s.v(node.args[1]))
}
/// The same for the place `object[key]`
pub fn name_of_entry(s: &mut State, names: &Names, object: Val, key: Val) -> Option<PlaceName> {
    if s.what(object) == Some(What::Scope) {
        let name = names.of(s, object);
        return s.key(key).map(|key| PlaceName::Variable(name, key));
    }
    if !is_kept(s, object, key) {
        return None;
    }
    let name = names.of(s, object);
    s.key(key).map(|key| PlaceName::Entry(name, key))
}

/// Which list or text a program lies in
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Program {
    Object(Holder),
    Text(Key),
    /// Several lists from one place, or one that is read from its end
    Pieces(u32),
    Nothing,
}
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum From {
    List(Holder),
    End(Program, u64),
}
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Unit {
    pub program: Program,
    pub address: N,
}
/// Where pieces of a program come from
#[derive(Default)]
pub struct Pieces {
    of: HashMap<From, u32>,
}
impl Pieces {
    fn at(&mut self, from: From) -> Program {
        let next = self.of.len() as u32;
        Program::Pieces(*self.of.entry(from).or_insert(next))
    }
    /// The program that this read belongs to, and the node of the address in it. A program can lie in pieces, such as
    /// `page(p >> 6)[p & 63]`: then the address is `p`, not the place in the piece.
    pub fn unit_of(&mut self, s: &mut State, n: N) -> Unit {
        let [object, key] = s.nodes.get(n).args;
        self.unit_at(s, object, key)
    }
    /// The same for the place `object[key]`
    pub fn unit_at(&mut self, s: &mut State, object: N, key: N) -> Unit {
        let v = s.v(object);
        let program = match (s.id_of(v), v) {
            (Some(id), _) => Program::Object(id),
            (None, Val::Text(_)) => s.key(v).map_or(Program::Nothing, Program::Text),
            _ => Program::Nothing,
        };
        let whole = Unit { program, address: key };
        let node = *s.nodes.get(key);
        let is_rest = matches!(node.op, Op::Two(Sign::And | Sign::Remainder))
            && s.is_const(node.args[1])
            && matches!(s.v(node.args[0]), Val::Number(_));
        if !is_rest {
            return self.backwards(s, whole);
        }
        let address = node.args[0];
        let of = *s.nodes.get(object);
        let (from, picks) = match (of.op, s.nodes.call(object)) {
            (Op::Call, Some(call)) => (if call.is_pure { call.callee } else { NONE }, call.args.clone()),
            (Op::Cell, _) => (of.args[0], vec![of.args[1]]),
            _ => return whole,
        };
        let Some(id) = Some(from).filter(|n| *n != NONE).and_then(|n| s.id_of(s.v(n))) else { return whole };
        let base = counted_from(&s.nodes, address, false).node;
        if !comes_from(s, &picks, [address, base]) {
            return whole;
        }
        Unit { program: self.at(From::List(id)), address }
    }
    // One that is read from its end, `C[C.length - 1 - p]`: its addresses go down, and `p` goes up. Then `p` is the
    // address, and the program is another one than the same list read forwards.
    fn backwards(&mut self, s: &mut State, whole: Unit) -> Unit {
        match from_end(s, whole.address, whole.program) {
            Some((end, from)) if !s.is_const(from) && is_index(s.v(from)) => {
                Unit { program: self.at(From::End(whole.program, end.to_bits())), address: from }
            }
            _ => whole,
        }
    }
}
// Whether one of these was made of one of the two nodes, or of what lies in the same place
fn comes_from(s: &State, all: &[N], whats: [N; 2]) -> bool {
    let is_same = |n: N, what: N| {
        let (a, b) = (s.nodes.get(n), s.nodes.get(what));
        n == what
            || (a.op == Op::Cell && b.op == Op::Cell && a.cell.is_some() && a.cell == b.cell)
            || (a.op == Op::Reg && b.op == Op::Reg && (a.p, a.q) == (b.p, b.q))
    };
    let (mut seen, mut left) = (Set::<N>::default(), all.to_vec());
    while let Some(n) = left.pop() {
        if n == NONE || !seen.insert(n) {
            continue;
        }
        if whats.iter().any(|what| is_same(n, *what)) {
            return true;
        }
        left.extend(s.nodes.args(n));
    }
    false
}
// (end, from) if a node is `end - from`, also as `length + (-1 - from)`, which is what at(-1 - from) reads
fn from_end(s: &mut State, mut n: N, program: Program) -> Option<(f64, N)> {
    let number = |v: Val| if let Val::Number(x) = v { Some(x) } else { None };
    let mut more = 0.0;
    loop {
        let node = *s.nodes.get(n);
        let [a, b] = node.args;
        match node.op {
            Op::Two(Sign::Subtract) if is_end(s, a, program) => return Some((number(s.v(a))? + more, b)),
            Op::Two(Sign::Add) => {
                let (end, inner) = if is_end(s, a, program) { (a, b) } else { (b, a) };
                if end == b && !is_end(s, b, program) {
                    return None;
                }
                more += number(s.v(end))?;
                n = inner;
            }
            _ => return None,
        }
    }
}
fn is_end(s: &mut State, n: N, program: Program) -> bool {
    let (mut seen, mut left) = (Set::<N>::default(), vec![n]);
    while let Some(n) = left.pop() {
        let node = *s.nodes.get(n);
        let is_known = node.op == Op::Const || is_length_of(s, n, program) || !seen.insert(n);
        if is_known {
            continue;
        }
        if !matches!(node.op, Op::Two(Sign::Add | Sign::Subtract)) {
            return false;
        }
        left.extend(node.args);
    }
    true
}
pub(super) fn is_length_of(s: &mut State, n: N, program: Program) -> bool {
    let node = *s.nodes.get(n);
    if node.op != Op::Cell || !s.is_length(s.v(node.args[1])) {
        return false;
    }
    let v = s.v(node.args[0]);
    match program {
        Program::Object(id) => s.id_of(v) == Some(id),
        Program::Text(key) => matches!(v, Val::Text(_)) && s.key(v) == Some(key),
        _ => false,
    }
}
