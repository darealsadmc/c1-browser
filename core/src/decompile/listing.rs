//! Address, opcode, operands and what it does, one row for each instruction. The same as listing(), joinedListing() and
//! atOnce() in src/decompile.js, and src/listing-names.js.

use super::blocks::block_to;
use super::names::{Is, Name, Names};
use super::open_parts::open_parts;
use super::printer::Printer;
use super::turns::{self, Line};
use crate::flow::letters::pushes;
use crate::flow::places::Places;
use crate::flow::pops::{length_of, word};
use crate::flow::Statement;
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::instructions::beginning::Beginning;
use crate::instructions::block::{End, Go, Way, Written};
use crate::instructions::fixed::id_of;
use crate::instructions::{Node, NodeId, Spot};
use crate::lifted::{Id, Key, Lifted, Place};
use crate::value::Val;
use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap, HashSet};

/// What one way of an instruction does, as code
#[derive(Clone, Debug)]
pub struct Told {
    pub when: String,
    pub does: String,
    pub go: Option<String>,
    /// The block it goes on with, and the function that runs before
    pub to: Option<String>,
    pub call: Option<Spot>,
    /// A step went it.
    pub ran: bool,
    pub calls: Vec<String>,
    /// What its formulas leave open, see open_parts.rs
    pub open: Vec<String>,
}
#[derive(Clone, Debug)]
pub struct Row {
    pub id: NodeId,
    /// The same as a text
    pub name: String,
    pub pc: f64,
    pub opcode: Id,
    pub operands: Vec<(F, Option<Val>)>,
    pub count: usize,
    /// Where it went, if no formula explains it
    pub goes: Option<Vec<Go>>,
    pub ways: Vec<Told>,
}

fn is_identifier(text: &str) -> bool {
    let is_letter = |c: char| c.is_ascii_alphabetic() || c == '_' || c == '$';
    text.starts_with(is_letter) && text.chars().all(|c| is_letter(c) || c.is_ascii_digit())
}
fn is_in(start: &Beginning, place: &Place, object: u32) -> bool {
    start.initial.places.get(place).copied().and_then(id_of) == Some(object)
}
/// The property that held an object. The numbered ones are entries of a list, which say nothing.
fn property_of(all: &mut Formulas, v: u32, start: &Beginning) -> Option<String> {
    for place in &start.order {
        if !is_in(start, place, v) {
            continue;
        }
        let key = match place {
            Place::Entry(_, Key::Name(name)) => all.written(*name),
            Place::Named(name) => match all.written(*name).split_once('.') {
                Some((holder, key)) if !holder.is_empty() => key.to_owned(),
                _ => continue,
            },
            _ => continue,
        };
        if is_identifier(&key) {
            return Some(key);
        }
    }
    None
}
/// The variable that held it. `f7.<this>` is the object that the function was called on.
fn holder_of(all: &mut Formulas, v: u32, start: &Beginning, names: &Names) -> Option<String> {
    let variable = start.order.iter().find_map(|place| match place {
        Place::Variable(name) if is_in(start, place, v) => Some(*name),
        _ => None,
    })?;
    let f = all.make_as(Kind::VAR, &[Item::Value(Val::Text(variable))]);
    if let Some(name) = names.get(&f) {
        return Some(name.name.clone());
    }
    let name = all.written(variable);
    Some(if name.ends_with("<this>") { "this".into() } else { name })
}
/// The names of the program with more of them, for objects that stand only in the listing: the code leaves out what the
/// interpreter does for itself. An object is called like what held it when the program began, and one that nothing held
/// stays nameless.
pub fn with_objects(all: &mut Formulas, lifted: &Lifted, names: &Names, formulas: &[F], start: &Beginning) -> Names {
    let program = id_of(lifted.runs[start.run].memory);
    let mut out = names.clone();
    let mut taken: HashSet<String> = names.values().map(|n| n.name.clone()).collect();
    for f in formulas.iter().flat_map(|f| all.walk(*f)).collect::<Vec<_>>() {
        if !all.is(f, Kind::OBJECT) || out.contains_key(&f) {
            continue;
        }
        let Some(v) = start.value(all, lifted, f).and_then(id_of) else { continue };
        let (wish, is) = if Some(v) == program {
            (Some("code".to_owned()), Is::List)
        } else {
            (holder_of(all, v, start, names).or_else(|| property_of(all, v, start)), Is::Variable)
        };
        let Some(wish) = wish else { continue };
        let mut name = wish.clone();
        let mut n = 2;
        while !taken.insert(name.clone()) {
            name = format!("{wish}{n}");
            n += 1;
        }
        out.insert(f, Name { nth: out.len(), name, is, f, is_one: false });
    }
    out
}

/// Which call a formula stands for the result of
fn result_of(all: &Formulas, f: F) -> Option<usize> {
    match all.item(f, 0) {
        Some(Item::Value(Val::Number(n))) if all.is(f, Kind::RESULT) => Some(n as usize),
        _ => None,
    }
}
/// How often each result is used, by its number
struct Uses(Vec<u64>);
impl Uses {
    fn count(&mut self, all: &Formulas, f: F, by: u64) {
        // What something is made of was there before it, so each comes after all that use it.
        let mut left = BTreeMap::from([(f, by)]);
        while let Some((f, by)) = left.pop_last() {
            if let Some(uses) = result_of(all, f).and_then(|n| self.0.get_mut(n)) {
                *uses = uses.saturating_add(by);
            }
            for part in all.parts(f) {
                let times = left.entry(part).or_default();
                *times = times.saturating_add(by);
            }
        }
    }
}
/// `[7, 8]` for a list that gets its entries one after the other
fn entries_of(all: &mut Formulas, fills: &[&Line]) -> Option<F> {
    let length = word(all, "length");
    let entries: Vec<F> = fills.iter().filter(|e| all.part(e.to, 1) != Some(length)).map(|e| e.f).collect();
    let count = entries.len();
    let is_at = |n: usize| all.part(fills[n].to, 1).and_then(|key| all.as_number(key)) == Some(n as f64);
    let is_whole = fills[count..].iter().all(|e| all.as_number(e.f) == Some(count as f64));
    if !is_whole || fills.len() > count + 1 || !(0..count).all(is_at) {
        return None;
    }
    if entries.is_empty() {
        let array = all.word("array");
        return Some(all.make_as(Kind::FRESH, &[Item::Value(Val::Text(array))]));
    }
    Some(all.make_as(Kind::LIST, &entries.into_iter().map(Item::Formula).collect::<Vec<_>>()))
}
/// How a line says what the calls of an instruction gave. What only one place uses stands there, and a new list with all
/// that is put into it is `[7, [8]]`. The others have a name, `result0`.
pub(crate) struct Results {
    /// What stands where the result of a call is used, by the number of the call
    placed: Vec<Option<F>>,
    pub calls: Vec<String>,
    /// Without what stands somewhere else
    pub effects: Vec<Line>,
}
impl Results {
    /// Another formula of the same instruction, with what stands in it
    pub fn inside(&self, all: &mut Formulas, f: F) -> F {
        inside(all, &self.placed, f)
    }
}
/// What an instruction does on one way
pub(crate) struct Parts<'a> {
    pub calls: &'a [F],
    pub effects: Vec<Line>,
    /// Conditions, where nothing can be put in
    pub asked: &'a [F],
    /// What it gives, and where it goes on
    pub end: &'a [F],
}
fn inside(all: &mut Formulas, placed: &[Option<F>], f: F) -> F {
    all.change(f, |all, g| match result_of(all, g).and_then(|n| *placed.get(n)?) {
        Some(literal) => inside(all, placed, literal),
        None => g,
    })
}
pub(crate) fn in_place(all: &mut Formulas, w: Parts, printer: &Printer) -> Results {
    let effects = w.effects;
    let mut fills: Vec<Vec<usize>> = vec![Vec::new(); w.calls.len()];
    let mut uses = Uses(vec![0; w.calls.len()]);
    for (n, e) in effects.iter().enumerate() {
        uses.count(all, e.f, 1);
        for part in all.parts(e.to) {
            if result_of(all, part).is_none() {
                uses.count(all, part, 1);
            }
        }
        let holder = all.cell(e.to).and_then(|(list, _)| result_of(all, list));
        if let Some(fills) = holder.and_then(|holder| fills.get_mut(holder)) {
            fills.push(n);
        }
    }
    w.calls.iter().chain(w.end).for_each(|f| uses.count(all, *f, 1));
    w.asked.iter().for_each(|f| uses.count(all, *f, 2)); // With its name
    let is_fresh = |all: &Formulas, n: usize| all.is(w.calls[n], Kind::FRESH);
    let mut literals = Vec::new();
    for (n, f) in w.calls.iter().enumerate() {
        let is_list = is_fresh(all, n) && all.name(*f, 0).as_deref() == Some("array");
        let filled: Vec<&Line> = fills[n].iter().map(|e| &effects[*e]).collect();
        let list = if is_list { entries_of(all, &filled) } else { None };
        literals.push(if is_fresh(all, n) { list } else { Some(*f) });
    }
    let is_inside_itself = |all: &Formulas, n: usize| {
        let parts_of = |n: usize| literals.get(n).copied().flatten().map_or(Vec::new(), |f| all.within(f));
        let (mut seen, mut left) = (HashSet::new(), vec![n]);
        while let Some(one) = left.pop() {
            left.extend(parts_of(one).into_iter().filter_map(|f| result_of(all, f)).filter(|k| seen.insert(*k)));
        }
        seen.contains(&n)
    };
    let mut placed = Vec::new();
    for n in 0..w.calls.len() {
        let is_left = uses.0[n] != 1 || !is_fresh(all, n) && !fills[n].is_empty() || is_inside_itself(all, n);
        placed.push(literals[n].filter(|_| !is_left));
    }
    let mut calls = Vec::new();
    for (n, f) in w.calls.iter().enumerate().filter(|(n, _)| placed[*n].is_none()) {
        let f = inside(all, &placed, *f);
        let text = printer.show(all, f);
        let is_named = uses.0[n] > 0 || !fills[n].is_empty();
        calls.push(if is_named { format!("result{n} = {text}") } else { text });
    }
    let gone: HashSet<usize> =
        (0..fills.len()).filter(|n| placed[*n].is_some()).flat_map(|n| fills[n].clone()).collect();
    let mut left = Vec::new();
    for (_, e) in effects.iter().enumerate().filter(|(n, _)| !gone.contains(n)) {
        // The place itself is no result, only what it is made of can be one.
        let to = if result_of(all, e.to).is_some() { e.to } else { inside(all, &placed, e.to) };
        left.push(Line::new(to, inside(all, &placed, e.f)));
    }
    Results { placed, calls, effects: left }
}

/// What a write changes. Behind the end of a list it makes the list longer.
fn changes(all: &mut Formulas, to: F) -> Vec<F> {
    let Some((list, at)) = all.cell(to) else { return vec![to] };
    let length = length_of(all, list);
    let by = all.part(at, 1).and_then(|by| all.as_number(by));
    let is_behind = all.is(at, Kind::ADD) && all.part(at, 0) == Some(length) && by.is_some_and(|by| by >= 0.0);
    if at == length || is_behind {
        vec![to, length]
    } else {
        vec![to]
    }
}
fn is_in_order(all: &mut Formulas, lines: &[Statement]) -> bool {
    let mut changed: HashSet<F> = HashSet::new();
    for s in lines {
        let place = all.cell(s.to).map_or(Vec::new(), |(list, key)| vec![list, key]);
        if place.into_iter().chain([s.f]).any(|f| all.within(f).iter().any(|g| changed.contains(g))) {
            return false;
        }
        changed.extend(changes(all, s.to));
    }
    true
}
/// What an instruction writes, as statements. Its formulas speak of what was there before it, so where one of them reads
/// what an earlier one has changed, all are written at once: `[r1, r2] = [r2, r1];`.
pub(crate) fn at_once(all: &mut Formulas, effects: &[Line], printer: &Printer) -> String {
    let lines: Vec<Statement> = effects.iter().map(|line| turns::statement(line, 0, f64::NAN)).collect();
    let short = pushes(&mut Places::new(all, HashSet::new(), HashSet::new(), Box::new(|_, _, _| false)), &lines);
    if is_in_order(all, &short) {
        return short.iter().map(|s| printer.statement(all, s)).collect::<Vec<_>>().join(" ");
    }
    let mut shown =
        |of: fn(&Line) -> F| effects.iter().map(|e| printer.show(all, of(e))).collect::<Vec<_>>().join(", ");
    format!("[{}] = [{}];", shown(|e| e.to), shown(|e| e.f))
}

/// All formulas of a way, in the order in which its row names what is open
pub fn formulas_in(w: &Way) -> Vec<F> {
    let returned = if let End::Returns { f, .. } = w.end { Some(f) } else { None };
    let effects = w.effects.iter().flat_map(|e| [e.f, e.to]);
    w.conditions.iter().map(|(f, _)| *f).chain(effects).chain(w.calls.iter().copied()).chain(returned).collect()
}
fn told(all: &mut Formulas, start: Id, w: &Way, names: &Names, printer: &Printer) -> Told {
    let mut when = Vec::new();
    for (f, answer) in &w.conditions {
        let f = if *answer { *f } else { all.make_as(Kind::NOT, &[Item::Formula(*f)]) };
        when.push(printer.show(all, f));
    }
    let effects = w.effects.iter().map(|e| Line::new(e.to, e.f)).collect();
    let asked: Vec<F> = w.conditions.iter().map(|(f, _)| *f).collect();
    let end: Vec<F> = if let End::Returns { f, .. } = w.end { vec![f] } else { Vec::new() };
    let results = in_place(all, Parts { calls: &w.calls, effects, asked: &asked, end: &end }, printer);
    let does = at_once(all, &results.effects, printer);
    let (mut to, mut call) = (None, None);
    let go = match &w.end {
        End::Returns { f, .. } => {
            let f = results.inside(all, *f);
            Some(format!("return {}", printer.show(all, f)))
        }
        End::Go { to: next, call: called } => {
            let id = block_to(all, start, next);
            let name = all.written(id);
            (to, call) = (Some(name.clone()), *called);
            Some(format!("-> {name}"))
        }
        End::Stop { why, call: called } => {
            call = *called;
            Some(why.clone())
        }
        End::Back | End::Choice { .. } => None,
    };
    let open = open_parts(all, &formulas_in(w), names);
    Told { when: when.join(" && "), does, go, to, call, ran: w.is_seen, calls: results.calls, open }
}
fn in_order(a: &Row, b: &Row) -> Ordering {
    let by_address = a.pc.partial_cmp(&b.pc).unwrap_or_else(|| a.pc.total_cmp(&b.pc));
    by_address.then_with(|| a.name.encode_utf16().cmp(b.name.encode_utf16()))
}
/// `start`: the beginning of the handlers. `names`: see `with_objects`
pub fn listing(
    all: &mut Formulas,
    start: Id,
    instructions: &[Written],
    found: &HashMap<NodeId, Node>,
    names: &Names,
) -> Vec<Row> {
    let printer = Printer::new(all, names);
    let mut rows = Vec::new();
    for b in instructions {
        let node = &found[&b.id];
        let name = block_to(all, start, &Go::Node(b.id));
        rows.push(Row {
            id: b.id,
            name: all.written(name),
            pc: b.pc,
            opcode: node.kind,
            operands: node.operands.clone(),
            count: node.count,
            goes: b.unexplained.as_ref().map(|(_, went)| went.clone()),
            ways: b.ways.iter().map(|w| told(all, start, w, names, &printer)).collect(),
        });
    }
    rows.sort_by(in_order);
    rows
}
/// The rows of all functions. The same instruction can belong to two of them.
pub fn joined(listings: Vec<Vec<Row>>) -> Vec<Row> {
    let mut rows: Vec<Row> = Vec::new();
    let mut places: HashMap<NodeId, usize> = HashMap::new();
    for row in listings.into_iter().flatten() {
        let place = *places.entry(row.id).or_insert(rows.len());
        let Some(known) = rows.get_mut(place) else {
            rows.push(row);
            continue;
        };
        let count = known.count + row.count;
        if known.count < row.count {
            *known = row;
        }
        known.count = count;
    }
    rows.sort_by(in_order);
    rows
}
