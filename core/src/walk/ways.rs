//! What the code of a script would have written on ways that a trace did not take: src/other-ways.js. What only the
//! text of the script shows, functions that never ran, is given from outside as `Silent`.

use super::code::{Code, Function, Instruction, Operand, Slot, CONTEXT};
use super::place::{Key, Keys, Set, Table};
use crate::fault::Fault;
use crate::value::{Texts, Val};
use std::collections::HashMap;
use std::rc::Rc;

/// Of a branch or a `try` that no way leaves again
pub const NOWHERE: u32 = u32::MAX;
/// The accumulator, beside the registers
pub const ACC: Slot = u32::MAX;
const MOST_ROW: i64 = 1 << 20;

/// A bytecode: the place of its function in `Code`, and its offset
pub type Site = (u32, u32);

fn is_jump(name: &str) -> bool {
    matches!(name, "Jump" | "JumpConstant" | "JumpLoop")
}
fn is_end(name: &str) -> bool {
    matches!(name, "Return" | "Throw" | "ReThrow" | "Abort")
}
// What a bytecode puts into the accumulator is not what was there before.
fn forgets(name: &str) -> bool {
    const BEGINNINGS: [&str; 8] =
        ["Lda", "Create", "GetNamed", "GetIterator", "GetSuper", "Call", "Construct", "InvokeIntrinsic"];
    is_jump(name) || name == "PopContext" || BEGINNINGS.iter().any(|one| name.starts_with(one))
}
fn has_row(name: &str) -> bool {
    const CALLS: [&str; 7] = [
        "Property",
        "AnyReceiver",
        "UndefinedReceiver",
        "WithSpread",
        "Runtime",
        "JSRuntime",
        "RuntimeForPair",
    ];
    name.strip_prefix("Call").is_some_and(|rest| CALLS.contains(&rest))
        || name.starts_with("Construct")
        || matches!(name, "InvokeIntrinsic" | "SuspendGenerator")
}

/// How a function can go, worked out when somebody asks
#[derive(Default)]
struct About {
    tries: Option<Rc<HashMap<u32, Try>>>,
    lives: Option<Rc<Lives>>,
}
#[derive(Clone, Copy)]
pub struct Try {
    pub end: u32,
    pub returns: bool,
}
/// Where the ways of a branch have met again, and whether one of them leaves the function before
#[derive(Clone, Copy)]
pub struct Choice {
    pub end: u32,
    pub returns: bool,
}
// The registers of a function that are used, and for each bytecode a bit for each of them.
struct Lives {
    slots: Vec<Slot>,
    bits: Vec<u64>,
    width: usize,
}
struct Entry {
    offset: u32,
    before: usize,
}

pub struct Ways<'a> {
    code: &'a Code,
    known: Vec<About>,
    between: HashMap<(u32, u32, u32), Rc<[Slot]>>,
    choices: HashMap<Site, Choice>,
}
impl<'a> Ways<'a> {
    pub fn new(code: &'a Code) -> Self {
        let known = code.functions.iter().map(|_| About::default()).collect();
        Ways { code, known, between: HashMap::new(), choices: HashMap::new() }
    }
    fn name(&self, i: &Instruction) -> &'a str {
        &self.code.names[i.name as usize].text
    }
    fn star(of: &Function, i: &Instruction, name: &str) -> Result<Option<Slot>, Fault> {
        match i.does {
            super::code::Does::PutShort(slot) => Ok(Some(slot)),
            _ if name == "Star" => of.register(i, 0).map(Some),
            _ => Ok(None),
        }
    }
    fn puts(&self, of: &Function, i: &Instruction) -> Result<Vec<Slot>, Fault> {
        let name = self.name(i);
        if let Some(slot) = Self::star(of, i, name)? {
            return Ok(vec![slot]);
        }
        match name {
            "Mov" => Ok(vec![of.register(i, 1)?]),
            "ForInStep" => Ok(vec![of.register(i, 0)?]),
            _ => Ok(of.outputs(i, &self.code.names[i.name as usize])?.collect()),
        }
    }
    fn reads(&self, of: &Function, i: &Instruction) -> Result<Vec<Slot>, Fault> {
        let name = self.name(i);
        if Self::star(of, i, name)?.is_some() {
            return Ok(Vec::new());
        }
        let is_plain = |slot: Slot| of.register_name(slot).0 != 2;
        if name == "Mov" {
            return Ok(vec![of.register(i, 0)?]);
        }
        let operands = of.operands(i);
        let mut reads = Vec::new();
        for (n, operand) in operands.iter().enumerate() {
            let Operand::Register(slot) = *operand else { continue };
            if !is_plain(slot) {
                continue;
            }
            let count = match operands.get(n + 1) {
                Some(Operand::Number(count)) if has_row(name) => (*count).clamp(1, MOST_ROW) as u32,
                _ => 1,
            };
            reads.extend(slot..slot + count);
        }
        if name != "ForInStep" {
            let out = of.outputs(i, &self.code.names[i.name as usize])?;
            reads.retain(|slot| !out.contains(slot));
        }
        Ok(reads)
    }

    // Where code can be entered by an exception: nothing goes there otherwise. V8 leaves out code that cannot run, so
    // what follows a jump and is no target of one is the beginning of a `catch` or `finally`.
    fn entries(&self, of: &Function) -> Vec<Entry> {
        let mut targets = std::collections::HashSet::new();
        for i in &of.all {
            let name = self.name(i);
            if name.starts_with("Jump") {
                targets.insert(of.goal(i));
            }
            if name.starts_with("Switch") {
                targets.extend((1..of.operands(i).len()).map(|n| of.number(i, n as u32)));
            }
        }
        let mut entries = Vec::new();
        for (n, pair) in of.all.windows(2).enumerate() {
            let last = self.name(&pair[0]);
            let is_left = is_jump(last) || is_end(last);
            if is_left && !targets.contains(&(pair[1].offset as i64)) {
                entries.push(Entry { offset: pair[1].offset, before: n });
            }
        }
        entries
    }
    /// Bytecode that begins a `try` -> where the ways with and without an exception have met again, or that they do not
    /// because the function ends. A `finally` hands the exception on, so nothing goes on behind it.
    pub fn tries(&mut self, code: u32) -> Result<Rc<HashMap<u32, Try>>, Fault> {
        if let Some(known) = &self.known[code as usize].tries {
            return Ok(known.clone());
        }
        let of = &self.code.functions[code as usize];
        let entries = self.entries(of);
        let mut left = entries.iter().peekable();
        let mut open = Vec::new();
        let mut tries = HashMap::new();
        for (at, i) in of.all.iter().enumerate() {
            if let Some(entry) = left.next_if(|entry| entry.offset == i.offset) {
                let before = &of.all[entry.before];
                let begin: Option<u32> = open.pop();
                let goes_on = matches!(self.name(before), "Jump" | "JumpConstant");
                let end = if goes_on {
                    of.goal(before).max(i.next as i64)
                } else {
                    left.peek().map_or(NOWHERE as i64, |next| next.offset as i64)
                };
                let mut behind = of.all[at..].iter().take_while(|x| (x.offset as i64) < end);
                // Both take the message of the exception away, but a `finally` keeps it, to hand the exception on.
                let ending = behind.find(|x| self.name(x) == "SetPendingMessage");
                let is_ended = match ending {
                    Some(x) => {
                        let next = of.at(x.next as i64).unwrap_or(*x);
                        Self::star(of, &next, self.name(&next))?.is_none()
                    }
                    None => false,
                };
                if let Some(begin) = begin.filter(|_| is_ended) {
                    let end = if goes_on { u32::try_from(end).unwrap_or(NOWHERE) } else { i.offset };
                    tries.insert(begin, Try { end, returns: !goes_on });
                }
            }
            if self.name(i) == "Mov" && of.register(i, 0)? == CONTEXT {
                open.push(i.offset);
            }
        }
        let tries = Rc::new(tries);
        self.known[code as usize].tries = Some(tries.clone());
        Ok(tries)
    }

    // Registers that are read again from each bytecode on before anything is written there.
    fn lives(&mut self, code: u32) -> Result<Rc<Lives>, Fault> {
        if let Some(known) = &self.known[code as usize].lives {
            return Ok(known.clone());
        }
        let of = &self.code.functions[code as usize];
        let list = &of.all;
        let mut puts = Vec::with_capacity(list.len());
        let mut reads = Vec::with_capacity(list.len());
        for i in list {
            puts.push(self.puts(of, i)?);
            reads.push(self.reads(of, i)?);
        }
        let mut slots: Vec<Slot> = puts.iter().chain(&reads).flatten().copied().collect();
        slots.sort_unstable();
        slots.dedup();
        let width = slots.len().div_ceil(64);
        let bit = |slot: &Slot| slots.binary_search(slot).unwrap_or(0);
        let row = |all: &[Slot]| {
            let mut bits = vec![0u64; width];
            all.iter().map(bit).for_each(|n| bits[n / 64] |= 1 << (n % 64));
            bits
        };
        let puts: Vec<Vec<u64>> = puts.iter().map(|all| row(all)).collect();
        let mut bits: Vec<u64> = reads.iter().flat_map(|all| row(all)).collect();
        let places: HashMap<i64, usize> = list.iter().enumerate().map(|(n, i)| (i.offset as i64, n)).collect();
        // An exception can go to every `catch` behind it.
        let entries: Vec<usize> = self.entries(of).iter().map(|entry| places[&(entry.offset as i64)]).collect();
        let mut nexts = Vec::with_capacity(list.len());
        for (n, i) in list.iter().enumerate() {
            let name = self.name(i);
            let mut next: Vec<usize> = entries.iter().copied().filter(|entry| *entry > n).collect();
            let mut go = |offset: i64| next.extend(places.get(&offset));
            if !is_end(name) && !is_jump(name) {
                go(i.next as i64);
            }
            if name.starts_with("Jump") {
                go(of.goal(i));
            }
            if name.starts_with("Switch") {
                let all = (1..of.operands(i).len()).map(|n| of.number(i, n as u32));
                all.filter(|to| *to > i.offset as i64).for_each(&mut go);
            }
            nexts.push(next);
        }
        let mut is_moving = true;
        while is_moving {
            is_moving = false;
            for n in (0..list.len()).rev() {
                for to in &nexts[n] {
                    for k in 0..width {
                        let more = bits[to * width + k] & !puts[n][k] & !bits[n * width + k];
                        bits[n * width + k] |= more;
                        is_moving |= more != 0;
                    }
                }
            }
        }
        let lives = Rc::new(Lives { slots, bits, width });
        self.known[code as usize].lives = Some(lives.clone());
        Ok(lives)
    }
    /// Registers that some way from `from` to `end` writes and that count behind it. ACC is what a calculation gave.
    pub fn written_between(&mut self, code: u32, from: u32, end: u32) -> Result<Rc<[Slot]>, Fault> {
        if let Some(known) = self.between.get(&(code, from, end)) {
            return Ok(known.clone());
        }
        let lives = self.lives(code)?;
        let of = &self.code.functions[code as usize];
        let at_end = of.all.binary_search_by_key(&end, |i| i.offset).ok();
        let mut found = Vec::new();
        let mut next = of.at(from as i64);
        while let Some(i) = next.filter(|i| i.offset < end) {
            for slot in self.puts(of, &i)? {
                let is_live = at_end.is_some_and(|n| {
                    lives
                        .slots
                        .binary_search(&slot)
                        .is_ok_and(|bit| lives.bits[n * lives.width + bit / 64] >> (bit % 64) & 1 != 0)
                });
                if is_live && !found.contains(&slot) {
                    found.push(slot);
                }
            }
            next = of.at(i.next as i64).filter(|after| after.offset > i.offset);
        }
        if at_end.is_some_and(|n| !forgets(self.name(&of.all[n]))) {
            found.push(ACC);
        }
        let found: Rc<[Slot]> = found.into();
        self.between.insert((code, from, end), found.clone());
        Ok(found)
    }
    /// Everything that a jump on the way leads over belongs to it. A way that ends in an exception gives no other
    /// value.
    pub fn choice(&mut self, code: u32, i: &Instruction) -> Choice {
        if let Some(known) = self.choices.get(&(code, i.offset)) {
            return *known;
        }
        let of = &self.code.functions[code as usize];
        let mut end = i.next as i64;
        let mut returns = false;
        // The jump to the default of a switch stands right behind it.
        if self.name(i).starts_with("Switch") {
            end = of.at(end).map_or(end, |next| next.next as i64);
        }
        let mut now = of.at(i.offset as i64);
        while let Some(i) = now.filter(|i| (i.offset as i64) < end) {
            let name = self.name(&i);
            returns |= name == "Return";
            if name.starts_with("Jump") && name != "JumpLoop" {
                end = end.max(of.goal(&i));
            }
            now = of.at(i.next as i64).filter(|after| after.offset > i.offset);
        }
        let choice = Choice { end: u32::try_from(end).unwrap_or(NOWHERE), returns };
        self.choices.insert((code, i.offset), choice);
        choice
    }
}

/// What the functions write that never ran: `neverRan` of src/other-ways.js, which needs the text of the script.
/// `inner`: the function that a constant makes, by the places of both in `Code`.
#[derive(Default)]
pub struct Silent {
    pub fields: Vec<Vec<u16>>,
    pub globals: Set<Key>,
    pub within: Set<u32>,
    pub inner: HashMap<(u32, u32), u32>,
}
/// A value as the key of a `Map`: there 1 and '1' are two
pub type Named = (u8, Key);
pub fn named(v: Val, keys: &mut Keys, texts: &mut Texts) -> Option<Named> {
    let kind = match v {
        Val::Text(_) => 0,
        Val::Number(_) => 1,
        Val::Undefined | Val::Null | Val::Bool(_) => 2,
        _ => return None,
    };
    Some((kind, keys.of(v, texts)?))
}
/// All places of the code that write a field by its name, or a variable that functions share. A writer without a site
/// never ran.
#[derive(Default)]
pub struct Writers {
    pub fields: Table<Named, Vec<Option<Site>>>,
    pub slots: Vec<Vec<Option<Site>>>,
    pub variables: Table<Site, u32>, // Its place in `slots`
    /// How many places write each variable of the page
    pub globals: Table<Key, u32>,
}
type Scopes = Rc<[Option<Site>]>;
// The scope that is the current one at each bytecode that asks for one, innermost first.
fn scopes_of(code: &Code, silent: &Silent) -> Result<HashMap<Site, Scopes>, Fault> {
    struct Visit {
        code: u32,
        at: usize,
        around: Scopes,
        now: Scopes,
        open: Vec<(Slot, Option<Site>)>,
        made: Option<Site>,
    }
    let begin = |code: u32, around: Scopes| Visit {
        code,
        at: 0,
        now: around.clone(),
        around,
        open: Vec::new(),
        made: None,
    };
    let mut scopes = HashMap::new();
    let mut seen = vec![false; code.functions.len()];
    let inner: std::collections::HashSet<u32> = silent.inner.values().copied().collect();
    let all = 0..code.functions.len() as u32;
    for root in all.clone().filter(|n| !inner.contains(n)).chain(all) {
        if std::mem::replace(&mut seen[root as usize], true) {
            continue;
        }
        let mut open = vec![begin(root, Vec::new().into())];
        while let Some(visit) = open.last_mut() {
            let of = &code.functions[visit.code as usize];
            let Some(i) = of.all.get(visit.at) else {
                open.pop();
                continue;
            };
            visit.at += 1;
            let name = code.names[i.name as usize].text.as_str();
            if name.strip_prefix("Create").is_some_and(|rest| rest.contains("Context")) {
                visit.made = Some((visit.code, i.offset));
            }
            if name == "PushContext" {
                visit.open.push((of.register(i, 0)?, visit.made));
            }
            if name == "PopContext" {
                let slot = of.register(i, 0)?;
                while visit.open.pop().is_some_and(|(other, _)| other != slot) {}
            }
            if name == "PushContext" || name == "PopContext" {
                let inner = visit.open.iter().rev().map(|(_, scope)| *scope);
                visit.now = inner.chain(visit.around.iter().copied()).collect();
            }
            if name.contains("ContextSlot") {
                scopes.insert((visit.code, i.offset), visit.now.clone());
            }
            if name == "CreateClosure" {
                let made = u32::try_from(of.number(i, 0)).ok().and_then(|n| silent.inner.get(&(visit.code, n)));
                if let Some(made) = made.filter(|made| !seen[**made as usize]) {
                    seen[*made as usize] = true;
                    let now = visit.now.clone();
                    open.push(begin(*made, now));
                }
            }
        }
    }
    Ok(scopes)
}
pub fn writers(code: &Code, silent: &Silent, keys: &mut Keys, texts: &mut Texts) -> Result<Writers, Fault> {
    let mut all = Writers::default();
    for name in &silent.fields {
        let key = (0, keys.of_units(name));
        all.fields.insert(key, vec![None]);
    }
    #[derive(PartialEq, Eq, Hash)]
    enum Variable {
        Global(Key),
        Slot(Site, i64),
    }
    let mut known: HashMap<Variable, u32> = HashMap::new();
    let scopes = scopes_of(code, silent)?;
    for (n, of) in code.functions.iter().enumerate() {
        let mut last: Option<&Instruction> = None;
        for i in &of.all {
            let name = code.names[i.name as usize].text.as_str();
            let site = (n as u32, i.offset);
            let before = last.replace(i);
            let field = if name == "SetNamedProperty" {
                Some(of.constant(i, 1))
            } else if name.starts_with("DeleteProperty") {
                let loads = |i: &&Instruction| code.names[i.name as usize].text == "LdaConstant";
                before.filter(loads).map(|before| of.constant(before, 0))
            } else {
                None
            };
            if let Some(key) = field.and_then(|v| named(v, keys, texts)) {
                all.fields.entry(key).or_default().push(Some(site));
            }
            let (variable, is_other) = if name.starts_with("StaGlobal") || name.starts_with("LdaGlobal") {
                let Some(key) = keys.of(of.constant(i, 0), texts) else { continue };
                if name == "StaGlobal" {
                    *all.globals.entry(key).or_default() += 1;
                }
                (Variable::Global(key), silent.globals.contains(&key))
            } else if name.contains("ContextSlot") && !name.contains("Lookup") {
                let Some(scopes) = scopes.get(&site) else { continue };
                let is_current = name.contains("Current");
                let level = if is_current { 0 } else { usize::try_from(of.number(i, 2)).unwrap_or(usize::MAX) };
                let Some(scope) = scopes.get(level).copied().flatten() else { continue };
                // Only one that is found from the current scope is known.
                if !is_current && of.register(i, 0)? != CONTEXT {
                    continue;
                }
                // V8 reads what nobody writes a second time with another bytecode.
                let is_other = name.starts_with("Lda")
                    && !name.contains("Immutable")
                    && silent.within.contains(&code.functions[scope.0 as usize].number);
                (Variable::Slot(scope, of.number(i, if is_current { 0 } else { 1 })), is_other)
            } else {
                continue;
            };
            let slot = *known.entry(variable).or_insert_with(|| {
                all.slots.push(Vec::new());
                all.slots.len() as u32 - 1
            });
            let writers = &mut all.slots[slot as usize];
            if is_other && !writers.contains(&None) {
                writers.push(None);
            }
            if name.starts_with("Sta") {
                writers.push(Some(site));
            }
            all.variables.insert(site, slot);
        }
    }
    Ok(all)
}
