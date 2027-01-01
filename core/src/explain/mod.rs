//! What each opcode of a lifted VM does: one formula for each way through its handler, kept only if it predicts every
//! step that went that way. The same as explain() in src/explain.js.

pub mod memory;
pub mod operands;
mod pauses;
pub(crate) mod settle;
pub(crate) mod unused;

use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::lifted::{Ends, Form, Id, Lifted, Marks, Place, Write};
use crate::value::Val;
pub use memory::Memory;
use operands::Operands;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

/// What a stretch did, once for all that did the same
#[derive(Clone, Debug)]
pub struct Shape {
    pub opcode: Id,
    pub at: Id,
    pub path: Id,
    pub conditions: Vec<(F, bool)>,
    pub effects: Vec<Write>,
    pub calls: Vec<F>,
    pub marks: Vec<Marks>,
    pub next: Option<F>,
    pub ends: Ends,
    pub here: Option<F>,
    pub count: usize,
}
impl Shape {
    fn returns(&self) -> Option<F> {
        if let Ends::Returns(f) = self.ends {
            Some(f)
        } else {
            None
        }
    }
}
/// One way through a handler, or through a round of a loop in it
#[derive(Clone, Debug)]
pub struct Way {
    /// Its number in `Explained::shapes`, or nothing if none predicts it
    pub shape: Option<usize>,
    pub path: Id,
    pub conditions: Vec<(F, bool)>,
    /// Those of them that ask whether two operands name one place
    pub split: Vec<(F, bool)>,
    /// What was the same each time, so that nobody saw what happens otherwise
    pub assumes: Vec<(F, bool)>,
    pub ending: Ends,
    pub effects: Vec<Write>,
    pub calls: Vec<F>,
    pub marks: Vec<Marks>,
    pub next: Option<F>,
    pub ends: Ends,
    pub here: Option<F>,
    pub count: usize,
    pub is_proven: bool,
    /// How many steps held something that cannot be predicted, such as what the browser answered
    pub open: usize,
}
impl Way {
    /// Whether formulas say all that it does
    pub fn is_explained(&self, all: &Formulas) -> bool {
        self.is_proven && !is_any_open(all, &self.effects, &self.calls, self.next, self.ends)
    }
}
pub struct Opcode {
    pub opcode: Id,
    pub count: usize,
    pub is_explained: bool,
    /// The beginning of a stretch, and its ways
    pub blocks: Vec<(Id, Vec<Way>)>,
}
pub struct Explained {
    pub shapes: Vec<Shape>,
    pub opcodes: Vec<Opcode>,
    pub operands: Operands,
    pub state: State,
    /// How many steps the formulas explain
    pub steps_explained: usize,
}

/// Variables of the interpreter that a stretch reads before it writes them
#[derive(Default)]
pub struct State {
    /// Those that last from one instruction to the next. What the script reads after a run lasts as well.
    pub lasting: HashSet<Id>,
    /// For each opcode those that only carry something into a loop of its handler
    pub local: HashMap<Id, HashSet<Id>>,
}
impl State {
    /// Whether a variable outlives a stretch of an opcode. All others are scratch paper.
    pub fn has(&self, opcode: Id, name: Id) -> bool {
        self.lasting.contains(&name) || self.local.get(&opcode).is_some_and(|names| names.contains(&name))
    }
    fn keeps(&self, opcode: Id, e: &Write) -> bool {
        e.target.is_some() || variable_of(e.place).is_some_and(|name| self.has(opcode, name))
    }
    /// `starts`: for each opcode what its stretches at the beginning wrote
    fn take(&mut self, names: &Names, s: &Shape, f: F, start: Id, starts: &HashMap<Id, Vec<HashSet<Id>>>) -> bool {
        let mut is_more = false;
        for name in &names[&f] {
            let is_inside = s.at != start
                && starts.get(&s.opcode).is_some_and(|all| all.iter().all(|places| places.contains(name)));
            let known = if is_inside { self.local.entry(s.opcode).or_default() } else { &mut self.lasting };
            is_more |= known.insert(*name);
        }
        is_more
    }
    fn of(all: &Formulas, shapes: &[Shape], lifted: &Lifted) -> Self {
        let mut state = Self::default();
        state.lasting.extend(lifted.runs.iter().flat_map(|run| &run.outputs).flat_map(|f| variables_in(all, *f)));
        let mut starts: HashMap<Id, Vec<HashSet<Id>>> = HashMap::new();
        let mut names = Names::new();
        for s in shapes {
            if s.at == lifted.start {
                let written = s.effects.iter().filter_map(|e| variable_of(e.place)).collect();
                starts.entry(s.opcode).or_default().push(written);
            }
            for f in formulas_of(s) {
                names.entry(f).or_insert_with(|| variables_in(all, f));
            }
        }
        for s in shapes {
            let asked = s.conditions.iter().map(|(f, _)| *f);
            let entries = s.effects.iter().filter_map(|e| e.target.map(|(object, key)| [e.f, object, key])).flatten();
            for f in asked.chain(entries).chain(s.calls.iter().copied()).chain(s.next).chain(s.returns()) {
                state.take(&names, s, f, lifted.start, &starts);
            }
        }
        let mut is_more = true;
        while is_more {
            is_more = false;
            for s in shapes {
                for e in s.effects.iter().filter(|e| e.target.is_none()) {
                    if state.keeps(s.opcode, e) {
                        is_more |= state.take(&names, s, e.f, lifted.start, &starts);
                    }
                }
            }
        }
        state
    }
}
/// The variables in each formula
type Names = HashMap<F, Vec<Id>>;

fn variable_of(place: Place) -> Option<Id> {
    if let Place::Variable(name) = place {
        Some(name)
    } else {
        None
    }
}
fn name_in(all: &Formulas, f: F) -> Option<Id> {
    match all.item(f, 0) {
        Some(Item::Value(Val::Text(name))) => Some(name),
        _ => None,
    }
}
pub(crate) fn variables_in(all: &Formulas, f: F) -> Vec<Id> {
    all.walk(f).into_iter().filter(|g| all.is(*g, Kind::VAR)).filter_map(|g| name_in(all, g)).collect()
}
pub(crate) fn formulas_of(s: &Shape) -> Vec<F> {
    let written = s.effects.iter().flat_map(|e| [Some(e.f), e.target.map(|t| t.0), e.target.map(|t| t.1)]).flatten();
    let asked = s.conditions.iter().map(|(f, _)| *f);
    asked.chain(written).chain(s.calls.iter().copied()).chain(s.next).chain(s.returns()).collect()
}

/// Every shape a stretch had, once, and for each stretch which one it has
fn shapes_of(lifted: &Lifted) -> (Vec<Shape>, Vec<usize>) {
    type Written = (Option<(F, F)>, Option<Place>, F);
    type Look<'a> = (Id, Id, &'a [(F, bool)], Vec<Written>, Vec<F>, Option<F>, Option<F>, Ends);
    let mut shapes: Vec<Shape> = Vec::new();
    let mut known: HashMap<Look, usize> = HashMap::new();
    let mut of_form: HashMap<(Id, *const Form), usize> = HashMap::new();
    let mut of = Vec::new();
    for step in &lifted.steps {
        for s in &step.stretches {
            let form = (step.kind, Rc::as_ptr(&s.form));
            if let Some(n) = of_form.get(&form) {
                shapes[*n].count += 1;
                of.push(*n);
                continue;
            }
            let calls: Vec<F> = s.calls.iter().map(|call| call.f).collect();
            let effects = s.effects().map(|e| (e.target, e.target.is_none().then_some(e.place), e.f)).collect();
            let look = (step.kind, s.at, &s.conditions[..], effects, calls.clone(), s.next, s.here, s.ends);
            let n = *known.entry(look).or_insert_with(|| {
                shapes.push(Shape {
                    opcode: step.kind,
                    at: s.at,
                    path: s.path,
                    conditions: s.conditions.clone(),
                    effects: s.effects().collect(),
                    calls,
                    marks: s.calls.iter().map(|call| call.marks).collect(),
                    next: s.next,
                    ends: s.ends,
                    here: s.here,
                    count: 0,
                });
                shapes.len() - 1
            });
            of_form.insert(form, n);
            shapes[n].count += 1;
            of.push(n);
        }
    }
    (shapes, of)
}

pub fn explain(all: &mut Formulas, lifted: &Lifted) -> Explained {
    let (mut shapes, of) = shapes_of(lifted);
    let state = State::of(all, &shapes, lifted);
    for shape in &mut shapes {
        let opcode = shape.opcode;
        shape.effects.retain(|e| state.keeps(opcode, e));
    }
    let mut opcodes: Vec<Opcode> = Vec::new();
    for way in settle::settle(all, lifted, &shapes, &of, &state) {
        let n = opcodes.iter().position(|o| o.opcode == way.opcode).unwrap_or_else(|| {
            opcodes.push(Opcode { opcode: way.opcode, count: 0, is_explained: true, blocks: Vec::new() });
            opcodes.len() - 1
        });
        let op = &mut opcodes[n];
        let at = op.blocks.iter().position(|(at, _)| *at == way.at).unwrap_or_else(|| {
            op.blocks.push((way.at, Vec::new()));
            op.blocks.len() - 1
        });
        let one = told(all, &shapes, &way);
        let is_whole = one.is_proven && one.open == 0 && !one.shape.is_some_and(|n| is_open(all, &shapes[n]));
        op.is_explained &= is_whole;
        op.blocks[at].1.push(one);
    }
    let numbers: HashMap<Id, usize> = opcodes.iter().enumerate().map(|(n, o)| (o.opcode, n)).collect();
    for step in &lifted.steps {
        opcodes[numbers[&step.kind]].count += 1;
    }
    let steps_explained = opcodes.iter().filter(|o| o.is_explained).map(|o| o.count).sum();
    if lifted.is_pausing {
        pauses::drop_pauses(all, &mut opcodes, lifted);
    }
    for (_, ways) in opcodes.iter_mut().flat_map(|o| &mut o.blocks) {
        tell_filled(all, ways);
    }
    drop_guards(&mut opcodes);
    let operands = Operands::new(all, &opcodes, &state.lasting, lifted);
    spell_next(all, &mut opcodes, &operands);
    Explained { shapes, opcodes, operands, state, steps_explained }
}

/// A way with the shape that predicts most of its steps
fn told(all: &mut Formulas, shapes: &[Shape], way: &settle::Way) -> Way {
    let best = way.candidates.iter().min_by_key(|(n, open)| (*open, std::cmp::Reverse(shapes[*n].count)));
    let shape = best.map(|(n, _)| &shapes[*n]);
    let mut one = Way {
        shape: best.map(|(n, _)| *n),
        path: way.path,
        conditions: Vec::new(),
        split: way.split.clone(),
        assumes: assumptions(all, way, shape),
        ending: way.ending,
        effects: Vec::new(),
        calls: Vec::new(),
        marks: Vec::new(),
        next: None,
        ends: Ends::Open,
        here: None,
        count: way.count,
        is_proven: best.is_some(),
        open: best.map_or(way.count, |(_, open)| *open),
    };
    if let Some(shape) = shape {
        one.conditions.clone_from(&shape.conditions);
        one.effects = shape.effects.iter().filter(|e| !leaves(all, e)).copied().collect();
        one.calls.clone_from(&shape.calls);
        one.marks.clone_from(&shape.marks);
        (one.next, one.ends, one.here) = (shape.next, shape.ends, shape.here);
    }
    one.conditions.extend(&way.split);
    one
}
fn is_length(all: &Formulas, key: F) -> bool {
    all.is(key, Kind::NUM) && name_in(all, key).is_some_and(|name| all.is_word(name, "length"))
}
/// What it was before: push and pop in one handler leave the length alone, unless the list was too short for that. An
/// entry that is written with itself is no such thing: `list[2] = list[2]` makes a short list longer.
fn leaves(all: &Formulas, e: &Write) -> bool {
    if e.low.is_some_and(|low| low != 0.0) {
        return false;
    }
    match (e.target, e.place) {
        (Some((object, key)), _) => {
            is_length(all, key)
                && all.is(e.f, Kind::CELL)
                && all.part(e.f, 0) == Some(object)
                && all.part(e.f, 1) == Some(key)
        }
        (None, Place::Variable(name)) => all.is(e.f, Kind::VAR) && name_in(all, e.f) == Some(name),
        _ => false,
    }
}
/// Whether a formula leaves out where a value came from, so that it cannot be written as code.
fn is_open(all: &Formulas, s: &Shape) -> bool {
    is_any_open(all, &s.effects, &s.calls, s.next, s.ends)
}
fn is_any_open(all: &Formulas, effects: &[Write], calls: &[F], next: Option<F>, ends: Ends) -> bool {
    let written = effects.iter().flat_map(|e| [Some(e.f), e.target.map(|t| t.0), e.target.map(|t| t.1)]).flatten();
    let returns = if let Ends::Returns(f) = ends { Some(f) } else { None };
    let mut formulas = written.chain(calls.iter().copied()).chain(next).chain(returns);
    formulas.any(|f| {
        all.within(f).into_iter().any(|g| {
            let is_unknown = || name_in(all, g).is_some_and(|what| all.is_word(what, "unknown"));
            all.is(g, Kind::GIVEN) || (all.is(g, Kind::FRESH) && is_unknown())
        })
    })
}
/// Whether operands named the same place was the same in all steps of the way, so nobody saw what happens otherwise.
fn assumptions(all: &mut Formulas, way: &settle::Way, shape: Option<&Shape>) -> Vec<(F, bool)> {
    let mut keys = HashSet::new();
    for f in shape.map(formulas_of).unwrap_or_default() {
        keys.extend(all.within(f).into_iter().filter(|g| all.is(*g, Kind::CELL)).filter_map(|g| all.part(g, 1)));
    }
    let mut out = Vec::new();
    for alias in way.aliases.iter().filter(|alias| alias.was_yes != alias.was_no) {
        let (Some(a), Some(b)) = (all.part(alias.f, 0), all.part(alias.f, 1)) else { continue };
        if alias.is_over || alias.was_yes || (alias.is_read && keys.contains(&a)) {
            // 7 and the text '7' name one place. So "not the same" is only taken for true if they are not even alike.
            let kind = if alias.was_yes { Kind::SAME } else { Kind::EQUAL };
            out.push((all.make_as(kind, &[Item::Formula(a), Item::Formula(b)]), alias.was_yes));
        }
    }
    out
}

/// `r[a] = r[b].pop()` goes two ways, and only the one for an empty list says what it is for. Any other that takes
/// something off the same list is for one with entries: without that it would be taken for both.
fn tell_filled(all: &Formulas, ways: &mut [Way]) {
    let asked = ways.iter().flat_map(|w| w.conditions.clone());
    let lengths: Vec<F> = asked
        .filter(|(f, answer)| {
            !answer && all.is(*f, Kind::CELL) && all.part(*f, 1).is_some_and(|key| is_length(all, key))
        })
        .map(|(f, _)| f)
        .collect();
    for length in lengths {
        let is_shorter = |e: &Write| {
            let is_it = e
                .target
                .is_some_and(|(object, key)| all.part(length, 0) == Some(object) && all.part(length, 1) == Some(key));
            let by = all.part(e.f, 1).and_then(|by| all.as_number(by));
            is_it && all.is(e.f, Kind::ADD) && all.part(e.f, 0) == Some(length) && by.is_some_and(|by| by < 0.0)
        };
        for w in ways.iter_mut() {
            if w.effects.iter().any(is_shorter) && !w.conditions.iter().any(|(f, _)| *f == length) {
                w.conditions.push((length, true));
            }
        }
    }
}

/// "Go on while running" is asked in every step and belongs to the loop around the handlers, not to them.
fn drop_guards(opcodes: &mut [Opcode]) {
    let ways = || opcodes.iter().flat_map(|o| &o.blocks).flat_map(|(_, ways)| ways);
    let lasting: Vec<&Way> = ways().filter(|w| w.next.is_some() && w.is_proven).collect();
    if lasting.len() < 2 {
        return;
    }
    let mut guards: HashSet<(F, bool)> = lasting[0].conditions.iter().copied().collect();
    guards.retain(|c| lasting.iter().all(|w| w.conditions.contains(c)));
    // The end of a loop that every instruction reads its opcode in tells that way from the next round.
    guards.retain(|(f, answer)| !ways().any(|w| w.conditions.contains(&(*f, !answer))));
    for w in opcodes.iter_mut().flat_map(|o| &mut o.blocks).flat_map(|(_, ways)| ways) {
        w.conditions.retain(|c| !guards.contains(c));
    }
}

/// "Where it goes next" has a name of its own only for the key. Everywhere else the formula for it says more.
fn spell_next(all: &mut Formulas, opcodes: &mut [Opcode], operands: &Operands) {
    for (_, ways) in opcodes.iter_mut().flat_map(|o| &mut o.blocks) {
        // What an instruction asks about the place it goes to is said by the program, unless another way ends there:
        // then an address in the memory of the VM decides it, such as the one that the first function would go back to.
        let last: HashSet<F> =
            ways.iter().filter(|w| w.next.is_none()).flat_map(|w| w.conditions.iter().map(|(f, _)| *f)).collect();
        for w in ways.iter_mut() {
            let Some(next) = w.next else { continue };
            let mut spell = |f: F| all.change(f, |all, g| if all.is(g, Kind::TO) { next } else { g });
            let conditions: Vec<(F, F, bool)> = w.conditions.iter().map(|(f, a)| (*f, spell(*f), *a)).collect();
            for e in w.effects.iter_mut().filter(|e| !operands.is_key(e)) {
                e.target = e.target.map(|(object, key)| (spell(object), spell(key)));
                e.f = spell(e.f);
            }
            let is_operand = |all: &Formulas, f, spelled| operands.is(all, f) && !last.contains(&spelled);
            w.conditions = conditions
                .into_iter()
                .map(|(f, spelled, answer)| (if is_operand(all, f, spelled) { f } else { spelled }, answer))
                .collect();
        }
    }
}
