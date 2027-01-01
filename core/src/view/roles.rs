//! What each value of an interpreter is: its position in the program, the program, registers, a stack, variables, output
//! and so on. Told by how the instructions reach it, which their formulas say, and never by a name. Every role has the
//! count it rests on. A choice of a person stands above all counts, and the rest is worked out around it.
//! src/vm-roles.js.

use super::moments::Moments;
use crate::explain::operands::{Holder, Operands};
use crate::explain::Opcode;
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::instructions::{pointers_of, steps_from};
use crate::lifted::{is_it, Id, Place, Run, Write};
use crate::value::Val;
use std::collections::{HashMap, HashSet};

pub const ROLES: [&str; 12] = [
    "position",
    "program",
    "stack",
    "registers",
    "variables",
    "memory",
    "output",
    "pointer",
    "counter",
    "key",
    "handlers",
    "unknown",
];
const FEW: usize = 8; // Uses. Fewer make nothing sure
const STRONG: f64 = 0.95;
const LIKELY: f64 = 0.6;

/// A value of the interpreter
pub struct Role {
    pub role: &'static str,
    /// What a person names it by: `#17` for the object with that number, `s0.4` for a variable
    pub slot: String,
    pub name: String,
    pub sure: &'static str,
    pub why: String,
    pub uses: usize,
    /// Nothing for a variable
    pub list: Option<List>,
}
pub struct List {
    /// Run -> the list in that run, or the text that a program is
    pub objects: Vec<(usize, Val)>,
    /// How often a field with a name was used
    pub fields: usize,
    /// Those that find it
    pub formulas: Vec<F>,
}
impl List {
    pub fn in_run(&self, run: usize) -> Option<Val> {
        self.objects.iter().find(|(of, _)| *of == run).map(|(_, v)| *v)
    }
    pub fn object(&self, run: usize) -> Option<u32> {
        if let Some(Val::Object(id)) = self.in_run(run) {
            Some(id)
        } else {
            None
        }
    }
}
struct Found {
    role: &'static str,
    part: f64,
    why: String,
}

/// How a cell of a list was picked
#[derive(Clone, Copy, PartialEq)]
enum How {
    /// By a name
    Field,
    Fixed,
    /// An operand says which one.
    Named,
    End,
    Pointer,
    Computed,
}
#[derive(Default)]
struct Uses {
    read: [usize; 6],
    written: [usize; 6],
    reads: usize,
    writes: usize,
    calculated: usize,
    used: usize,
    shrinks: usize,
    grows: usize,
    fields: usize,
    opcodes: HashSet<Id>,
    pointers: HashSet<F>,
    objects: Vec<(usize, Val)>,
    formulas: Vec<F>,
}
impl Uses {
    fn of(&self, ways: &[How]) -> usize {
        ways.iter().map(|how| self.read[*how as usize] + self.written[*how as usize]).sum()
    }
    fn all(&self) -> usize {
        self.reads + self.writes
    }
    fn join(&mut self, other: Uses) {
        for (mine, more) in [(&mut self.read, other.read), (&mut self.written, other.written)] {
            mine.iter_mut().zip(more).for_each(|(n, more)| *n += more);
        }
        self.reads += other.reads;
        self.writes += other.writes;
        self.calculated += other.calculated;
        self.used += other.used;
        self.shrinks += other.shrinks;
        self.grows += other.grows;
        self.fields += other.fields;
        self.opcodes.extend(other.opcodes);
        self.pointers.extend(other.pointers);
        self.formulas.extend(other.formulas);
    }
}
#[derive(Default)]
struct Variable {
    reads: usize,
    writes: usize,
    /// What was written, and how often
    formulas: Vec<(F, usize)>,
}

/// A map that keeps the order in which its keys came
struct Ordered<K, V> {
    all: Vec<(K, V)>,
    at: HashMap<K, usize>,
}
impl<K: Copy + Eq + std::hash::Hash, V> Ordered<K, V> {
    fn new() -> Self {
        Ordered { all: Vec::new(), at: HashMap::new() }
    }
    fn of(&mut self, key: K, make: impl FnOnce() -> V) -> &mut V {
        let at = *self.at.entry(key).or_insert_with(|| {
            self.all.push((key, make()));
            self.all.len() - 1
        });
        &mut self.all[at].1
    }
}

fn is_length(all: &Formulas, f: F) -> bool {
    all.is(f, Kind::CELL) && all.part(f, 1).is_some_and(|key| is_name(all, key, "length"))
}
fn is_name(all: &Formulas, f: F, name: &str) -> bool {
    matches!(all.value(f), Some(Item::Value(Val::Text(text))) if all.is_word(text, name))
}
fn is_calculation(all: &Formulas, f: F) -> bool {
    all.within(f).into_iter().any(|g| all.kind(g).is_calculation() || all.is(g, Kind::CALL))
}
fn share(n: usize, all: usize) -> f64 {
    if all > 0 {
        n as f64 / all as f64
    } else {
        0.0
    }
}
fn times(n: usize, all: usize) -> String {
    format!("{n} of {all}")
}

struct Counting<'a> {
    all: &'a mut Formulas,
    operands: &'a Operands,
    pointers: Vec<F>,
    /// By the formula that finds them
    lists: Ordered<F, Uses>,
    variables: Ordered<Id, Variable>,
}
impl Counting<'_> {
    fn list(&mut self, f: F) -> &mut Uses {
        self.lists.of(f, || Uses { formulas: vec![f], ..Uses::default() })
    }
    // Counted from the length of the list, also as it is in the middle of an instruction:
    // `Math.max(a.length - 1, 0) + 1`
    fn is_from_end(&mut self, f: F, holder: F) -> bool {
        let base = steps_from(self.all, f).0;
        if self.all.is(base, Kind::CALL) && self.all.name(base, 0).as_deref() == Some("max") {
            let args: Vec<Item> = self.all.items(base).iter().skip(2).copied().collect();
            return args.into_iter().any(|arg| matches!(arg, Item::Formula(g) if self.is_from_end(g, holder)));
        }
        is_length(self.all, base) && self.all.part(base, 0) == Some(holder)
    }
    fn how_picked(&mut self, key: F, holder: F) -> How {
        if self.all.is(key, Kind::NUM) {
            let is_text = matches!(self.all.item(key, 0), Some(Item::Value(Val::Text(_))));
            return if is_text { How::Field } else { How::Fixed };
        }
        if self.operands.is(self.all, key) {
            let parts = self.all.within(key);
            let is_read = parts.into_iter().any(|g| self.all.is(g, Kind::OP) || self.all.is(g, Kind::AT));
            return if is_read { How::Named } else { How::Fixed };
        }
        let base = steps_from(self.all, key).0;
        if self.is_from_end(base, holder) {
            How::End
        } else if self.pointers.contains(&base) {
            How::Pointer
        } else {
            How::Computed
        }
    }
    /// What a formula reads. Something that stands in it twice counts twice.
    fn read(&mut self, f: F, count: usize, opcode: Id, in_calculation: bool) {
        let mut often: HashMap<F, usize> = HashMap::from([(f, 1)]);
        for g in self.all.within(f).into_iter().rev() {
            let n = often[&g];
            for part in self.all.parts(g) {
                let of = often.entry(part).or_default();
                *of = of.saturating_add(n);
            }
        }
        for g in self.all.walk(f) {
            let count = count.saturating_mul(often[&g]);
            if let (Kind::VAR, Some(Item::Value(Val::Text(name)))) = (self.all.kind(g), self.all.item(g, 0)) {
                self.variables.of(name, Variable::default).reads += count;
            }
            if !self.all.is(g, Kind::CELL) && !self.all.is(g, Kind::CHAR) {
                continue;
            }
            let (Some(holder), Some(key)) = (self.all.part(g, 0), self.all.part(g, 1)) else { continue };
            let how = self.how_picked(key, holder);
            let base = steps_from(self.all, key).0;
            let list = self.list(holder);
            list.opcodes.insert(opcode);
            if how == How::Field {
                list.fields += count;
                continue;
            }
            if how == How::Pointer {
                list.pointers.insert(base);
            }
            list.read[how as usize] += count;
            list.reads += count;
            if in_calculation {
                list.used += count;
            }
        }
    }
    fn write(&mut self, e: &Write, count: usize, opcode: Id) {
        let place = match (e.target, e.place) {
            (Some((object, key)), _) => self.all.make_as(Kind::CELL, &[Item::Formula(object), Item::Formula(key)]),
            (None, Place::Variable(name) | Place::Named(name)) => self.all.variable(name),
            (None, Place::Entry(..)) => return,
        };
        let is_up = self.all.is(e.f, Kind::ADD) && steps_from(self.all, e.f).0 == place;
        let is_calculated = is_calculation(self.all, e.f);
        if !is_up {
            self.read(e.f, count, opcode, is_calculated);
        }
        let Some((holder, key)) = e.target else {
            let (Place::Variable(name) | Place::Named(name)) = e.place else { return };
            let variable = self.variables.of(name, Variable::default);
            variable.writes += count;
            variable.formulas.push((e.f, count));
            return;
        };
        self.list(holder).opcodes.insert(opcode);
        self.read(key, count, opcode, false);
        self.read(holder, 0, opcode, false);
        let how = self.how_picked(key, holder);
        let is_length = is_length(self.all, place);
        let step = if is_up { self.all.part(e.f, 1).and_then(|by| self.all.as_number(by)).unwrap_or(0.0) } else { 0.0 };
        let base = steps_from(self.all, key).0;
        let list = self.list(holder);
        if is_length {
            *(if step > 0.0 { &mut list.grows } else { &mut list.shrinks }) += count;
            return;
        }
        if how == How::Field {
            list.fields += count;
            return;
        }
        if how == How::Pointer {
            list.pointers.insert(base);
        }
        list.written[how as usize] += count;
        list.writes += count;
        if is_calculated {
            list.calculated += count;
        }
    }
    fn count(&mut self, opcodes: &[Opcode]) {
        for o in opcodes {
            for way in o.blocks.iter().flat_map(|(_, ways)| ways) {
                let returns = if let crate::lifted::Ends::Returns(f) = way.ends { Some(f) } else { None };
                let asked = way.conditions.iter().map(|(f, _)| *f);
                for f in asked.chain(way.calls.iter().copied()).chain(way.next).chain(returns) {
                    self.read(f, way.count, o.opcode, true);
                }
                for e in &way.effects {
                    self.write(e, way.count, o.opcode);
                }
            }
        }
    }
    /// Which object each formula stands for in every run, seen where the run begins
    fn find_objects(&mut self, moments: &Moments) {
        let mut begins: Ordered<usize, usize> = Ordered::new();
        for (step, n) in moments.lifted.steps.iter().zip(&moments.numbers) {
            begins.of(step.run, || *n);
        }
        for (run, n) in begins.all {
            let at = moments.at(self.all, n);
            for (f, list) in &mut self.lists.all {
                if let Some(v @ (Val::Object(_) | Val::Cut(_) | Val::Text(_))) = moments.evaluate(self.all, *f, &at) {
                    list.objects.push((run, self.all.settled(v)));
                }
            }
        }
    }
}

fn sureness(part: f64, uses: usize) -> &'static str {
    if part >= STRONG && uses >= FEW {
        "strong"
    } else if part >= LIKELY {
        "likely"
    } else {
        "unsure"
    }
}
fn is_own(runs: &[Run], list: &Uses) -> bool {
    list.objects.iter().all(|(run, v)| {
        let run = &runs[*run];
        is_it(*v, run.memory) || run.handlers.is_some_and(|table| is_it(*v, table))
    })
}
/// The role of a list, tried in this order
fn role_of_list(list: &Uses, runs: &[Run], has_stack: bool) -> Option<Found> {
    if !list.objects.is_empty() && is_own(runs, list) {
        return None; // Added by themselves
    }
    let (all, writes, reads) = (list.all(), list.writes, list.reads);
    let at_top = list.of(&[How::End, How::Pointer]);
    let has_end = |ways: &[usize; 6]| ways[How::End as usize] > 0;
    let is_both_ways = !list.pointers.is_empty()
        || (list.shrinks > 0 && list.grows > 0)
        || (has_end(&list.read) && has_end(&list.written));
    if is_both_ways && share(at_top, all) >= 0.5 {
        let why = format!("reached at its moving end in {} uses", times(at_top, all));
        return Some(Found { role: "stack", part: share(at_top, all), why });
    }
    let added = list.written[How::End as usize];
    if writes > 0 && share(added, writes) >= LIKELY && list.shrinks == 0 && reads == 0 {
        let why = format!("only gets longer: {} writes at its end, never read by an instruction", times(added, writes));
        return Some(Found { role: "output", part: share(added, writes), why });
    }
    let named = list.of(&[How::Named, How::Fixed]);
    if writes > 0 && share(named, all) >= 0.5 {
        let calculated = share(list.calculated, writes) + share(list.used, reads);
        let (which, made) = (times(named, all), times(list.calculated, writes));
        let why = format!("an operand says which one in {which} uses; {made} writes are calculated");
        // Beside a stack, what is only moved to and from it are the variables of the program.
        let role = if has_stack && calculated < 0.5 { "variables" } else { "registers" };
        return Some(Found { role, part: share(named, all), why });
    }
    if writes > 0 {
        let computed = list.of(&[How::Computed]);
        let why = format!("the program works out which cell in {} uses", times(computed, all));
        return Some(Found { role: "memory", part: share(computed, all), why });
    }
    let opcodes = list.opcodes.len();
    let why = format!("read {reads} times by {opcodes} opcodes, never written: a table");
    Some(Found { role: "unknown", part: 0.0, why })
}
fn role_of_variable(all: &mut Formulas, name: Id, v: &Variable, of: &Known, has_registers: bool) -> Found {
    let own = all.variable(name);
    let writes = v.writes;
    let found = |role, part, why| Found { role, part, why };
    if of.operands.keys.contains(&Holder::Variable(name)) {
        return found("key", 1.0, format!("only used to decode operands, changed in {writes} steps"));
    }
    if of.pointers.contains(&own) {
        return found("pointer", 1.0, format!("goes up and down and picks cells, changed in {writes} steps"));
    }
    if writes == 0 {
        return found("unknown", 0.0, format!("read in {} steps, never written", v.reads));
    }
    let is_added = |f: F| all.is(f, Kind::ADD) && all.part(f, 0) == Some(own);
    let by = |f: F| all.part(f, 1).and_then(|by| all.as_number(by)).filter(|_| is_added(f)).map_or(0.0, sign);
    let steps: Vec<f64> = v.formulas.iter().map(|(f, _)| by(*f)).collect();
    if steps[0] != 0.0 && steps.iter().all(|step| *step == steps[0]) {
        let goes = if steps[0] > 0.0 { "goes up" } else { "goes down" };
        return found("counter", 1.0, format!("only {goes} by a fixed number, in {writes} steps"));
    }
    let added: usize = v.formulas.iter().filter(|(f, _)| is_added(*f)).map(|(_, count)| count).sum();
    if added > 0 && v.reads <= added && share(added, writes) >= LIKELY {
        let why = format!("only gets longer, in {} writes, and nothing else reads it", times(added, writes));
        return found("output", share(added, writes), why);
    }
    let calculated: usize = v.formulas.iter().filter(|(f, _)| is_calculation(all, *f)).map(|(_, count)| count).sum();
    if calculated > 0 && !has_registers {
        let why = format!("a variable of its own; {} writes are calculated", times(calculated, writes));
        return found("registers", share(calculated, writes), why);
    }
    found("variables", LIKELY, format!("a variable of the interpreter that lasts, written in {writes} steps"))
}
fn sign(n: f64) -> f64 {
    if n > 0.0 {
        1.0
    } else if n < 0.0 {
        -1.0
    } else {
        0.0
    }
}
/// What is known of all variables together
struct Known<'a> {
    operands: &'a Operands,
    pointers: Vec<F>,
}

/// The roles found so far, with what a person chose
struct Told<'a> {
    choices: &'a HashMap<String, String>,
    out: Vec<Role>,
}
impl Told<'_> {
    fn add(&mut self, slot: String, found: Option<Found>, uses: usize, list: Option<List>) {
        let chosen = self.choices.get(&slot).and_then(|role| ROLES.iter().find(|one| *one == role)).copied();
        let none = || Found { role: "unknown", part: 0.0, why: "no rule fits how it is used".into() };
        let Found { role, part, why } = found.unwrap_or_else(none);
        let sure = match (chosen, role) {
            (Some(_), _) => "chosen",
            (None, "unknown") => "unsure",
            _ => sureness(part, uses),
        };
        let why = match chosen {
            Some(chosen) if chosen != role => format!("chosen by a person; worked out was {role}: {why}"),
            _ => why,
        };
        self.out.push(Role { role: chosen.unwrap_or(role), slot, name: String::new(), sure, why, uses, list });
    }
}
fn slot_of(v: Val) -> String {
    match v {
        Val::Object(id) | Val::Cut(id) => format!("#{id}"),
        _ => "text".into(),
    }
}

/// All of them, what matters most first. `choices`: slot -> role
pub fn roles_of(all: &mut Formulas, moments: &Moments, choices: &HashMap<String, String>) -> Vec<Role> {
    let (lifted, explained) = (&moments.lifted, &moments.explained);
    let runs = &lifted.runs;
    let pointers = pointers_of(all, explained);
    let (lists, variables) = (Ordered::new(), Ordered::new());
    let mut counting = Counting { all, operands: &explained.operands, pointers, lists, variables };
    counting.count(&explained.opcodes);
    counting.find_objects(moments);
    let Counting { lists, variables, pointers, .. } = counting;
    // Two formulas can find the same object.
    let found: Vec<Vec<(usize, Val)>> = lists.all.iter().map(|(_, list)| list.objects.clone()).collect();
    let mut merged: Vec<(String, Uses)> = Vec::new();
    let mut held_by: Vec<Option<usize>> = Vec::new(); // For each list which one of `merged` begins with it
    for (_, list) in lists.all {
        let slot = list.objects.first().map(|(_, v)| slot_of(*v));
        let Some(slot) = slot.filter(|_| !list.objects.iter().any(|(_, v)| moments.is_code(all, *v))) else {
            held_by.push(None);
            continue;
        };
        match merged.iter_mut().find(|(other, _)| *other == slot) {
            Some((_, known)) => {
                held_by.push(None);
                known.join(list);
            }
            None => {
                held_by.push(Some(merged.len()));
                merged.push((slot, list));
            }
        }
    }
    let mut told = Told { choices, out: Vec::new() };
    let steps = moments.held().states.len();
    // What the dispatcher itself reads
    let owned: [(&str, &dyn Fn(&Run) -> Option<Val>, &str); 2] = [
        ("program", &|run| Some(run.memory), "the dispatcher reads every opcode here"),
        ("handlers", &|run| run.handlers, "the dispatcher takes the function for each opcode from here"),
    ];
    for (role, of, why) in owned {
        let is_there = |v: &Val| v.is_ref() || all.texts.truth(*v);
        let objects = runs.iter().enumerate().filter_map(|(n, run)| Some((n, of(run).filter(is_there)?)));
        let objects: Vec<(usize, Val)> = objects.collect();
        let Some((_, first)) = objects.first() else { continue };
        let is_one = |one: &&Vec<(usize, Val)>| {
            one.iter().any(|(run, v)| objects.iter().any(|(of, own)| of == run && is_it(*own, *v)))
        };
        let list = found.iter().position(|one| is_one(&one)).and_then(|at| held_by[at]);
        let formulas = list.map(|at| merged[at].1.formulas.clone()).unwrap_or_default();
        let slot = slot_of(*first);
        let found = Found { role, part: 1.0, why: why.into() };
        told.add(slot, Some(found), steps, Some(List { objects, fields: 0, formulas }));
    }
    let is_stack = |list: &Uses| role_of_list(list, runs, false).is_some_and(|found| found.role == "stack");
    let has_stack = choices.values().any(|role| role == "stack") || merged.iter().any(|(_, list)| is_stack(list));
    for (slot, list) in merged {
        if is_own(runs, &list) || list.all() == 0 {
            continue;
        }
        let (found, uses) = (role_of_list(&list, runs, has_stack), list.all());
        let Uses { objects, fields, formulas, .. } = list;
        told.add(slot, found, uses, Some(List { objects, fields, formulas }));
    }
    let position = runs.iter().find_map(|run| run.pc);
    let (slot, part, why) = match position {
        Some(name) => (all.written(name), 1.0, "the address of every opcode the dispatcher picked was read from it"),
        None => ("position".into(), LIKELY, "not kept in one place, only seen at the dispatcher"),
    };
    let has_registers = told.out.iter().any(|one| one.role == "registers");
    told.add(slot, Some(Found { role: "position", part, why: why.into() }), steps, None);
    let about = Known { operands: &explained.operands, pointers };
    for (name, v) in &variables.all {
        let is_shown = Some(*name) != position && explained.state.lasting.contains(name);
        if !is_shown || holds_object(all, *name, moments) {
            continue;
        }
        let found = role_of_variable(all, *name, v, &about, has_registers);
        told.add(all.written(*name), Some(found), v.reads + v.writes, None);
    }
    let mut out = told.out;
    let place = |role: &Role| ROLES.iter().position(|one| *one == role.role);
    out.sort_by(|a, b| place(a).cmp(&place(b)).then(b.uses.cmp(&a.uses)));
    let mut counts: HashMap<&str, usize> = HashMap::new();
    for one in &mut out {
        let n = counts.entry(one.role).or_default();
        *n += 1;
        let slot = all.word(&one.slot);
        let given = lifted.variables.get(&slot).map(|name| all.written(*name));
        let given = given.filter(|name| one.list.is_none() && name.encode_utf16().count() > 1);
        let wish = if one.list.is_none() && one.role == "variables" { "variable" } else { one.role };
        one.name = given.unwrap_or_else(|| if *n > 1 { format!("{wish}{n}") } else { wish.into() });
    }
    out
}
/// A variable whose value is a list has no role, the list has it. One that holds a function is part of the interpreter.
fn holds_object(all: &mut Formulas, name: Id, moments: &Moments) -> bool {
    let place = if all.written(name).starts_with("global.") { Place::Named(name) } else { Place::Variable(name) };
    let states = &moments.held().states;
    (0..moments.lifted.runs.len()).any(|run| {
        let key = moments.key_of(all, place, run);
        let Some(id) = moments.id(key) else { return false };
        let first = states.history(id).next().and_then(|write| write.v).or_else(|| states.beginning(id));
        matches!(first, Some(Val::Object(_)))
    })
}
