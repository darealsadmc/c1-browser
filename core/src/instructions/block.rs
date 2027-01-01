//! One instruction with its operands filled in: which ways it can go at its address, and what each of them does.

use super::caught::{renumbered, with_errors};
use super::fixed::Fixed;
use super::functions::Functions;
use super::written::WrittenOperands;
use super::{is_explained, place_of, Block, Instructions, Known, Node, NodeId, Spot, WayId};
use crate::explain::operands::Operands;
use crate::formula::always::{always_says, are_same, ask_place};
use crate::formula::kind::Kind;
use crate::formula::text::NoNames;
use crate::formula::{Formulas, Item, F};
use crate::lifted::Id;
use crate::loops::{is_looked_at, Ends, Tables, To};
use crate::value::{text_of_number, Val};
use std::collections::{HashMap, HashSet};

/// A call of an instruction that ran the interpreter again
#[derive(Clone, Debug)]
pub struct Called {
    /// The function of the program that ran, if it is always the same one
    pub name: Option<Id>,
    /// Whether that needs to know what it was called on
    pub needs_self: bool,
    /// It called the interpreter itself with an address, and no function that the program made.
    pub is_direct: bool,
    /// The built-in function that called it, `apply` or `call`, and which argument of that it was
    pub through: Option<(Id, usize)>,
}
/// Which functions of the program instructions make and call, by the address
#[derive(Default)]
pub struct Guests {
    /// The name of the code of a function -> its name in the program
    pub made: HashMap<u64, HashMap<Id, Id>>,
    /// The place of a call in its handler -> what ran there
    pub called: HashMap<u64, HashMap<Id, Called>>,
}
/// What is the same for all instructions of a program
pub struct About<'a> {
    pub operands: &'a Operands,
    /// The tops of stacks that are the same number each time an instruction runs
    pub fixed: &'a [F],
    pub functions: Option<&'a Functions>,
    /// Lists that hold nothing but addresses to go back to
    pub lists: &'a HashSet<F>,
    pub guests: &'a Guests,
    /// What of its memory was read when the program was through
    pub outputs: &'a [F],
}

/// Where an instruction goes on
#[derive(Clone, Debug, PartialEq)]
pub enum Go {
    Node(NodeId),
    /// What was worked out for the address is no number.
    Value(F),
}
#[derive(Clone, Debug)]
pub enum End {
    /// `is_left`: it gives nothing back, but something it left in its memory was read afterwards.
    Returns {
        f: F,
        is_left: bool,
    },
    /// `call`: the function that runs before
    Go {
        to: Go,
        call: Option<Spot>,
    },
    Stop {
        why: String,
        call: Option<Spot>,
    },
    /// To where the function was called from
    Back,
    Choice {
        test: F,
        yes: NodeId,
        no: Box<End>,
    },
}
#[derive(Clone, Debug)]
pub struct Write {
    pub to: F,
    pub f: F,
    pub since: usize,
    pub is_handler: bool,
    pub is_seen: bool,
    pub low: Option<f64>,
}
#[derive(Clone, Debug)]
pub struct Way {
    pub conditions: Vec<(F, bool)>,
    pub effects: Vec<Write>,
    pub end: End,
    pub way: WayId,
    pub calls: Vec<F>,
    /// The calls that take the end off a list
    pub cuts: HashSet<usize>,
    /// Those that write into a list that was read before, and the reads behind them
    pub moves: HashSet<usize>,
    /// Those that are no calls, but something else that failed
    pub tried: HashSet<usize>,
    /// The way through the code of the handler
    pub path: Id,
    pub is_seen: bool,
}
/// A check that the interpreter makes of itself, and that is left out. `is_sure`: nothing else can be asked there.
#[derive(Clone, Debug)]
pub struct LeftOut {
    pub f: F,
    pub answer: bool,
    pub pc: f64,
    pub is_sure: bool,
}
#[derive(Clone, Debug)]
pub struct Written {
    pub id: NodeId,
    pub pc: f64,
    pub ways: Vec<Way>,
    pub count: usize,
    pub left_out: Vec<LeftOut>,
    /// The opcode and where it went, if no formula explains it
    pub unexplained: Option<(Val, Vec<Go>)>,
}

/// Puts operands into the formulas of one instruction
struct Fill<'a> {
    node: &'a Node,
    is_start: bool,
    about: &'a About<'a>,
    live: &'a mut WrittenOperands,
    blocks: &'a [Block],
    byte: &'a dyn Fn(f64) -> Option<Val>,
    known: HashMap<F, F>,
}
impl Fill<'_> {
    fn fill(&mut self, all: &mut Formulas, f: F) -> F {
        let filled = self.put(all, f);
        all.fold(filled)
    }
    /// The same behind an instruction that always goes to one address: what an interpreter does with the number of the
    /// next one before that begins, `uses[c[p]]++`, stands in the program.
    fn fill_ahead(&mut self, all: &mut Formulas, f: F, to: Option<f64>) -> F {
        let Some(to) = to else { return self.fill(all, f) };
        let byte = self.byte;
        let ahead = all.change(f, |all, g| {
            let v = all.offset(g).filter(|_| all.is(g, Kind::NEXT)).and_then(|n| byte(to + n));
            if let Some(Val::Number(n)) = v {
                all.number(n)
            } else {
                g
            }
        });
        self.fill(all, ahead)
    }
    /// Replaces parts from the outside in: what is replaced is done.
    fn put(&mut self, all: &mut Formulas, f: F) -> F {
        let mut left = vec![(f, false)];
        while let Some((g, is_through)) = left.pop() {
            if self.known.contains_key(&g) {
                continue;
            }
            if is_through {
                let now = |item: &Item| match item {
                    Item::Formula(part) => Item::Formula(self.known.get(part).copied().unwrap_or(*part)),
                    item => *item,
                };
                let items: Vec<Item> = all.items(g).iter().map(now).collect();
                let made = all.make_as(all.kind(g), &items);
                self.known.insert(g, made);
            } else if let Some(made) = self.make(all, g) {
                self.known.insert(g, made);
            } else {
                left.push((g, true));
                left.extend(all.parts(g).map(|part| (part, false)));
            }
        }
        self.known[&f]
    }
    fn make(&mut self, all: &mut Formulas, g: F) -> Option<F> {
        let n = self.node;
        match all.kind(g) {
            Kind::PC => return all.offset(g).map(|by| all.number(n.pc + by)),
            Kind::OPCODE => return Some(all.constant(n.opcode)),
            // Where the interpreter reads on after a loop that reads nothing of the program
            Kind::HERE if !self.is_start && n.here.is_some() => {
                return n.here.zip(all.offset(g)).map(|(here, by)| all.number(here + by));
            }
            Kind::AT if !self.is_start && n.here.is_some() => {
                let v = n.here.zip(all.offset(g)).and_then(|(here, by)| (self.byte)(here + by));
                return if let Some(Val::Number(v)) = v { Some(all.number(v)) } else { None };
            }
            Kind::OBJECT | Kind::CLOSURE => {
                if let Some(guest) = self.guest(all, g) {
                    return Some(all.make_as(Kind::GUEST, &[Item::Value(Val::Text(guest))]));
                }
            }
            _ => {}
        }
        if self.about.operands.is(all, g) {
            if self.live.has(all, self.blocks, g, n.kind, n.pc) {
                return self.live.as_read(all, g, n.pc, self.byte);
            }
            let v = n.operand(g).flatten().filter(|v| !v.is_ref())?;
            return Some(all.constant(v));
        }
        let place = self.about.fixed.contains(&g).then(|| n.pointers.iter().find(|(p, _)| *p == g)).flatten()?;
        Some(all.constant(place.1.first().copied().flatten()?))
    }
    /// The function of the program that an object is, if this instruction makes it with nothing from outside
    fn guest(&self, all: &mut Formulas, g: F) -> Option<Id> {
        let made = self.about.guests.made.get(&self.node.pc.to_bits()).filter(|_| self.node.count > 0)?;
        if all.is(g, Kind::OBJECT) {
            return made.get(&name_in(all, g)?).copied();
        }
        let [Item::Formula(maker)] = *all.items(g) else { return None };
        // As the lift names objects
        let name = name_in(all, maker)?;
        let name = all.written(name).replacen("maker:", "function:", 1);
        made.get(&all.word(&name)).copied()
    }
}
fn name_in(all: &Formulas, f: F) -> Option<Id> {
    if let Some(Item::Value(Val::Text(name))) = all.item(f, 0) {
        Some(name)
    } else {
        None
    }
}

impl Instructions<'_> {
    /// Fills the operands into the formulas of one instruction. Ways are left that can be gone at this address.
    pub fn block_of(&mut self, all: &mut Formulas, id: NodeId, about: &About) -> Option<Written> {
        let Self { nodes, ways: known, fixed: tables, live, kinds, bytes, text, start, .. } = self;
        let n = nodes.get(&id)?;
        let mut written =
            Written { id, pc: n.pc, ways: Vec::new(), count: n.count, left_out: Vec::new(), unexplained: None };
        if let Some(went) = &n.unexplained {
            let went = went.iter().map(|spot| Go::Node(NodeId { spot: *spot, at: *start })).collect();
            written.unexplained = Some((n.opcode, went));
            return Some(written);
        }
        let byte = |address: f64| super::byte_in(text.as_deref(), bytes, address);
        let blocks = &kinds.get(&n.kind)?.blocks;
        let is_start = id.at == *start;
        let mut fill = Fill { node: n, is_start, about, live, blocks, byte: &byte, known: HashMap::new() };
        // Where nothing ever threw, a call is just a call: an error there leaves the program, as in any function. But a
        // handler that caught one elsewhere and went on at a known place does so here as well.
        let threw = |all: &Formulas, w: &Known| w.way.conditions.iter().any(|asked| all.is(asked.f, Kind::THREW));
        let is_caught = n.seen.iter().any(|w| threw(all, &known[*w]));
        // What each question was answered by the ways: an instruction that reads a long text asks hundreds.
        let mut answers: HashMap<F, [bool; 2]> = HashMap::new();
        for asked in n.ways.iter().flat_map(|w| &known[*w].way.conditions) {
            let f = fill.fill(all, asked.f);
            answers.entry(f).or_default()[usize::from(asked.answer)] = true;
        }
        let mut found = HashMap::<Vec<(F, bool)>, usize>::new();
        for number in &n.ways {
            let whole = &known[*number];
            let w = &whole.way;
            let is_throwing = threw(all, whole);
            if !is_explained(all, w) {
                continue;
            }
            let to = w.next.map(|next| fill.fill(all, next)).and_then(|next| all.as_number(next));
            if is_throwing && !is_caught && to.is_none() {
                continue;
            }
            // Which place something is was settled before anything failed.
            let mut asked_there: Vec<_> = w.conditions.iter().collect();
            asked_there.sort_by_key(|asked| is_throwing && !asked.is_place);
            let mut conditions = Vec::new(); // The question, or what always is its answer
            for asked in &asked_there {
                let sides = all.part(asked.f, 0).zip(all.part(asked.f, 1));
                // Asked of both sides: as a value `7 === '7'` is false.
                let (f, said) = if let Some((a, b)) = sides.filter(|_| asked.is_place && all.is(asked.f, Kind::SAME)) {
                    let (a, b) = (fill.fill(all, a), fill.fill(all, b));
                    (ask_place(all, a, b), are_same(all, a, b))
                } else {
                    let f = fill.fill(all, asked.f);
                    (f, always_says(all, f))
                };
                let said = said.or_else(|| match all.value(f) {
                    Some(Item::Value(v)) => Some(all.texts.truth(v)),
                    _ => None,
                });
                conditions.push((f, said));
            }
            // An operand decides this one: it can never go this way here.
            if conditions.iter().zip(&asked_there).any(|((_, said), asked)| said.is_some_and(|v| v != asked.answer)) {
                continue;
            }
            let mut asks = Vec::new();
            for ((f, said), asked) in conditions.into_iter().zip(asked_there) {
                if said.is_some() {
                    continue;
                }
                // A check on tables that never change, which went the same way whenever it was made
                let is_split = || answers.get(&f).is_some_and(|said| said[usize::from(!asked.answer)]);
                let is_check = |all: &mut Formulas, tables: &Fixed| {
                    let is_sure = tables.is_table(all, f);
                    let is_own = is_sure
                        || if asked.is_place {
                            tables.asks_for_own_place(all, f)
                        } else {
                            tables.asks_for_place(all, asked.f, whole)
                        };
                    (is_own && !is_split()).then_some(is_sure)
                };
                if !all.is(f, Kind::THREW) {
                    if let Some(is_sure) = is_check(all, tables) {
                        written.left_out.push(LeftOut { f, answer: asked.answer, pc: n.pc, is_sure });
                        continue;
                    }
                }
                if !about.operands.is(all, asked.f) {
                    asks.push((f, asked.answer));
                }
            }
            let way = Way {
                conditions: asks,
                effects: effects_of(all, whole, &mut fill, tables, to),
                end: end_of(all, (n, *number), whole, &mut fill, *start),
                way: *number,
                calls: {
                    // What another function did at this address says nothing of one that never came here.
                    let ran = about.guests.called.get(&n.pc.to_bits()).filter(|_| n.count > 0);
                    let mut calls = Vec::new();
                    for call in &w.calls {
                        let f = fill.fill_ahead(all, call.f, to);
                        let guest = call.place.and_then(|place| ran?.get(&place));
                        calls.push(guest.map_or(f, |guest| call_of(all, f, guest)));
                    }
                    calls
                },
                cuts: (0..w.calls.len()).filter(|k| takes_end(all, w.calls[*k].f)).collect(),
                moves: (0..w.calls.len()).filter(|k| w.calls[*k].marks.moves).collect(),
                tried: (0..w.calls.len()).filter(|k| w.calls[*k].marks.is_tried).collect(),
                path: whole.path,
                is_seen: n.seen.contains(number),
            };
            let way = without_unused(all, way);
            // Ways that only differ in how they read the program are one.
            match found.get(&way.conditions).copied() {
                Some(at) if way.is_seen && !written.ways[at].is_seen => written.ways[at] = way,
                Some(_) => {}
                None => {
                    found.insert(way.conditions.clone(), written.ways.len());
                    written.ways.push(way);
                }
            }
        }
        written.ways = with_errors(all, written.ways);
        Some(written)
    }
}

fn effects_of(all: &mut Formulas, known: &Known, fill: &mut Fill, tables: &mut Fixed, next: Option<f64>) -> Vec<Write> {
    let (w, about) = (&known.way, fill.about);
    let mut effects: Vec<Write> = Vec::new();
    for e in &w.effects {
        if about.operands.is_key_at(e.to) || about.fixed.contains(&place_of(all, e.to)) {
            continue;
        }
        let object = if let To::Entry(object, _) = e.to { Some(object) } else { None };
        if about.functions.is_some() && object.is_some_and(|object| about.lists.contains(&object)) {
            continue;
        }
        let to = match e.to {
            To::Entry(object, key) => {
                let (object, key) = (fill.fill_ahead(all, object, next), fill.fill_ahead(all, key, next));
                place_of(all, To::Entry(object, key))
            }
            To::Variable(_) => place_of(all, e.to),
        };
        let f = fill.fill_ahead(all, e.f, next);
        // Two operands that name the same place here: what was written last stays.
        if let Some(earlier) = effects.iter().rposition(|o| o.to == to) {
            let was = &effects[earlier];
            let calls = w.calls.get(was.since..e.since).unwrap_or(&[]);
            let is_seen = was.is_seen || object.is_some_and(|object| is_looked_at(all, object, calls, tables));
            if !is_seen {
                effects.remove(earlier);
            }
        }
        // `list[2] = list[2]` makes a short list longer.
        let is_length = |all: &Formulas| {
            let name = all.part(to, 1).and_then(|key| name_in(all, key));
            name.is_some_and(|name| all.is_word(name, "length"))
        };
        let is_nothing = to == f && object.is_none_or(|object| is_length(all) || tables.is_kept(all, object));
        if e.low.is_some_and(|low| low != 0.0) || !is_nothing {
            let (since, is_handler, is_seen, low) = (e.since, e.is_handler, e.is_seen, e.low);
            effects.push(Write { to, f, since, is_handler, is_seen, low });
        }
    }
    effects
}

/// Whether a call takes the end off a list: `list.splice(list.length - n, n)`. The formulas of its instruction speak of
/// the list as it was before.
fn takes_end(all: &mut Formulas, f: F) -> bool {
    let is_splice = all.is(f, Kind::CALL) && name_in(all, f).is_some_and(|name| all.is_word(name, "splice"));
    let (list, start, count) = (all.part(f, 1), all.part(f, 2), all.part(f, 3));
    let (Some(list), Some(start)) = (list.filter(|_| is_splice), start) else { return false };
    if all.items(f).len() > 4 {
        return false;
    }
    let is_all = |all: &mut Formulas, from: f64| count.is_none_or(|count| count == all.number(-from));
    match all.kind(start) {
        Kind::NUM => return all.as_number(start).is_some_and(|from| from < 0.0 && is_all(all, from)),
        Kind::NEG => return count.is_some() && all.part(start, 0) == count,
        _ => {}
    }
    let length = all.word("length");
    let length = all.constant(Val::Text(length));
    let length = place_of(all, To::Entry(list, length));
    let by = all.part(start, 1);
    if all.part(start, 0) != Some(length) {
        return false;
    }
    match all.kind(start) {
        Kind::SUBTRACT => count.is_none() || by == count,
        Kind::ADD => by.and_then(|by| all.as_number(by)).is_some_and(|by| by < 0.0 && is_all(all, by)),
        _ => false,
    }
}
/// A call that ran the interpreter again
fn call_of(all: &mut Formulas, f: F, guest: &Called) -> F {
    let mut items = all.items(f).to_vec();
    // `f.call(self, x)`, `[x].map(f)`: it speaks of the function already, also as `new Promise(f)` or `bound(x)`.
    if let Some((name, at)) = guest.through {
        let is_by_name = matches!(items.first(), Some(Item::Value(Val::Text(own))) if *own == name);
        if !is_by_name {
            return f;
        }
        // `run.apply(null, [9, list])`: it speaks of the interpreter, and the program only has what begins at 9.
        if let (Some(own), Some(item)) = (guest.name.filter(|_| guest.is_direct), items.get_mut(at.saturating_add(1))) {
            *item = Item::Formula(all.make_as(Kind::GUEST, &[Item::Value(Val::Text(own))]));
        }
        if at == 1 && all.is_word(name, "apply") {
            items.remove(1); // `Reflect.apply(f, self, list)` is `f.apply(self, list)`.
        }
        return all.make_as(Kind::CALL, &items);
    }
    let is_call = all.is(f, Kind::CALL);
    let by = match guest.name.filter(|_| is_call || guest.is_direct) {
        Some(name) => Item::Formula(all.make_as(Kind::GUEST, &[Item::Value(Val::Text(name))])),
        None if is_call => return f,
        None => items[0],
    };
    let nothing = Item::Formula(all.constant(Val::Undefined));
    let on = items.get(1).copied().filter(|_| guest.needs_self).unwrap_or(nothing);
    let rest = items.get(2..).unwrap_or(&[]).to_vec();
    all.make_as(Kind::INVOKE, &[vec![by, on], rest].concat())
}

/// All results of calls in there, by their number
fn results(all: &Formulas, f: F) -> HashSet<usize> {
    all.within(f).into_iter().filter_map(|g| result_in(all, g)).collect()
}
fn result_in(all: &Formulas, f: F) -> Option<usize> {
    match all.item(f, 0) {
        Some(Item::Value(Val::Number(n))) if all.is(f, Kind::RESULT) => Some(n as usize),
        _ => None,
    }
}
/// Without the objects that an instruction makes and nobody uses, such as a function in a check of the interpreter. They
/// are nothing that it does.
fn without_unused(all: &mut Formulas, mut way: Way) -> Way {
    let is_making = |all: &Formulas, f: F| matches!(all.kind(f), Kind::FRESH | Kind::CLOSURE);
    if !way.calls.iter().any(|f| is_making(all, *f)) {
        return way;
    }
    let mut formulas: Vec<F> = way.conditions.iter().map(|(f, _)| *f).collect();
    formulas.extend(way.effects.iter().flat_map(|e| [e.to, e.f]));
    formulas.extend(formulas_in(&way.end));
    formulas.extend(way.calls.iter().filter(|f| !is_making(all, **f)));
    let mut used: HashSet<usize> = formulas.into_iter().flat_map(|f| results(all, f)).collect();
    // A function holds what was made before it.
    for (n, f) in way.calls.iter().enumerate().rev() {
        if used.contains(&n) && all.is(*f, Kind::CLOSURE) {
            used.extend(results(all, *f));
        }
    }
    let is_left: Vec<bool> =
        way.calls.iter().enumerate().map(|(n, f)| !is_making(all, *f) || used.contains(&n)).collect();
    let number_of = |n: usize| is_left.iter().take(n).filter(|is| **is).count();
    let mut left = is_left.iter();
    way.calls.retain(|_| left.next().copied().unwrap_or(true));
    renumbered(all, way, number_of, None)
}
fn formulas_in(mut end: &End) -> Vec<F> {
    let mut all = Vec::new();
    while let End::Choice { test, no, .. } = end {
        all.push(*test);
        end = no;
    }
    if let End::Returns { f, .. } = end {
        all.push(*f);
    }
    all
}

fn end_of(all: &mut Formulas, (n, number): (&Node, WayId), known: &Known, fill: &mut Fill, start: Id) -> End {
    let (w, about) = (&known.way, fill.about);
    match w.ends {
        Ends::Returns(f) => {
            let f = fill.fill(all, f);
            let is_nothing = matches!(all.value(f), Some(Item::Value(Val::Undefined)));
            return match about.outputs {
                [one] if is_nothing => End::Returns { f: *one, is_left: true },
                [_, ..] if is_nothing => {
                    let each: Vec<Item> = about.outputs.iter().map(|f| Item::Formula(*f)).collect();
                    End::Returns { f: all.make_as(Kind::LIST, &each), is_left: true }
                }
                _ => End::Returns { f, is_left: false },
            };
        }
        Ends::Loop(at) => return End::Go { to: Go::Node(NodeId { at, ..n.id }), call: None },
        Ends::Open => {}
    }
    let Some(next) = w.next else { return End::Stop { why: "the recording ends here".into(), call: None } };
    let node = |spot: Spot| NodeId { spot, at: start };
    let address = |pc: f64| node(Spot { pc: (pc + 0.0).to_bits(), version: 0 });
    if let Some(call) = about.functions.and_then(|functions| functions.calls.get(&n.id)) {
        return match call.back {
            Some(back) => End::Go { to: Go::Node(address(back)), call: call.to },
            None => {
                let to = call.to.map_or("undefined".into(), |spot| spot.to_string());
                End::Stop { why: format!("the function at {to} never came back"), call: call.to }
            }
        };
    }
    if about.functions.is_some_and(|functions| functions.returns.contains(&n.id)) && !about.operands.is(all, next) {
        return End::Back;
    }
    let to = fill.fill(all, next);
    let went = n.next.get(&number).map_or(&[][..], |went| went);
    if all.is(to, Kind::NUM) {
        // A program can hold an address as a text, and it is the same one there.
        let text = all.name(to, 0);
        let is_there = |spot: &&Spot| {
            let pc = f64::from_bits(spot.pc);
            all.as_number(to) == Some(pc) || text.as_deref() == Some(&text_of_number(pc))
        };
        let known = went.iter().find(is_there).copied().map(node).or_else(|| all.as_number(to).map(address));
        return End::Go { to: known.map_or(Go::Value(to), Go::Node), call: None };
    }
    if went.is_empty() {
        let to = all.text(to, &NoNames).unwrap_or_default();
        return End::Stop { why: format!("never ran: goes to {to}"), call: None };
    }
    // To a place chosen by a value. That it was always one of these is no reason why another input goes there as well.
    let pcs: Vec<String> = went.iter().map(|spot| text_of_number(f64::from_bits(spot.pc))).collect();
    let why = format!("never went to another place than {} from {}", pcs.join(", "), text_of_number(n.pc));
    went.iter().fold(End::Stop { why, call: None }, |no, spot| {
        let pc = all.number(f64::from_bits(spot.pc));
        let test = all.make_as(Kind::SAME, &[Item::Formula(to), Item::Formula(pc)]);
        End::Choice { test, yes: node(*spot), no: Box::new(no) }
    })
}
