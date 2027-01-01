//! The opcodes as a person wants to see them: operands are called a, b, c, the key is gone, and ways that only differ in
//! how they decode are one. The same as opcodeTable() in src/operands.js and opcodeRows() in src/vm-listing.js.

use super::listing::{value_text, Row};
use super::out::{Out, Record};
use crate::decompile::listing::{at_once, in_place, Parts};
use crate::decompile::name_order::in_order_of_name;
use crate::decompile::names::Names;
use crate::decompile::printer::Printer;
use crate::decompile::program::Program;
use crate::decompile::turns::Line;
use crate::explain::operands::Operands;
use crate::explain::{Explained, Opcode, Way};
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::instructions::fixed::id_of;
use crate::lifted::{Ends, Id, Key, Lifted, Made, Place, Step, Write};
use crate::value::{number_of_text, text_of_number, Val};
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

const EXAMPLES: usize = 3;
const MOST_TEXT: usize = 500; // Units of what a handler was made of

/// A way with letters for its operands
pub struct Shown {
    pub at: Id,
    pub conditions: Vec<(F, bool)>,
    pub assumes: Vec<(F, bool)>,
    /// Which operands lead to it, where others look the same
    pub chosen: Vec<(F, bool)>,
    pub effects: Vec<Write>,
    pub calls: Vec<F>,
    pub next: Option<F>,
    pub ends: Ends,
    pub count: usize,
    pub is_proven: bool,
    /// Steps that could not be checked
    pub open: usize,
    /// What its operands answered
    asked: Vec<(F, Vec<bool>)>,
}
pub struct Shape {
    pub opcode: Id,
    pub count: usize,
    pub is_explained: bool,
    /// What is called a, b, c
    pub letters: Vec<(F, Id)>,
    pub ways: Vec<Shown>,
}

/// Gives the operands of an opcode their letters, in the order in which it uses them
struct Letters<'a> {
    operands: &'a Operands,
    letters: Vec<(F, Id)>,
}
impl Letters<'_> {
    fn letter(&mut self, all: &mut Formulas, f: F) -> F {
        let known = self.letters.iter().find(|(one, _)| *one == f).map(|(_, letter)| *letter);
        let letter = known.unwrap_or_else(|| {
            let letter = char::from(b'a' + (self.letters.len() % 26) as u8);
            self.letters.push((f, all.word(&letter.to_string())));
            self.letters[self.letters.len() - 1].1
        });
        all.make_as(Kind::OPERAND, &[Item::Value(Val::Text(letter))])
    }
    /// The same formula with letters for the largest parts that are operands
    fn named(&mut self, all: &mut Formulas, f: F) -> F {
        let mut now: HashMap<F, F> = HashMap::new();
        for g in self.operands.within(all, f) {
            let letter = if all.is(g, Kind::PC) { g } else { self.letter(all, g) };
            now.insert(g, letter);
        }
        // What stands around them. What is in an operand stays out of it.
        let (mut around, mut open) = (HashSet::new(), vec![f]);
        while let Some(g) = open.pop() {
            if !self.operands.is(all, g) && around.insert(g) {
                open.extend(all.parts(g));
            }
        }
        let mut around: Vec<F> = around.into_iter().collect();
        around.sort_unstable(); // What it is made of was there before it
        for g in around {
            let made = self.around(all, g, &now);
            now.insert(g, made);
        }
        now.get(&f).copied().unwrap_or(f)
    }
    fn around(&self, all: &mut Formulas, f: F, now: &HashMap<F, F>) -> F {
        let items: Vec<Item> = all.items(f).to_vec();
        let changed = items.into_iter().map(|item| match item {
            Item::Formula(part) => Item::Formula(now.get(&part).copied().unwrap_or(part)),
            value => value,
        });
        let changed: Vec<Item> = changed.collect();
        all.make_as(all.kind(f), &changed)
    }
    /// The same where the whole is an operand itself: its parts have letters.
    fn inside(&mut self, all: &mut Formulas, f: F) -> F {
        let parts: Vec<F> = all.parts(f).collect();
        let now: HashMap<F, F> = parts.into_iter().map(|part| (part, self.named(all, part))).collect();
        self.around(all, f, &now)
    }
    fn way(&mut self, all: &mut Formulas, at: Id, w: &Way) -> Shown {
        let operands = self.operands;
        let mut asked = Vec::new();
        for (f, answer) in &w.conditions {
            if operands.is(all, *f) {
                add_answer(&mut asked, *f, *answer);
            }
        }
        let told: Vec<_> = w.conditions.iter().filter(|(f, _)| !operands.is(all, *f)).copied().collect();
        let conditions = told.into_iter().map(|(f, answer)| (self.named(all, f), answer)).collect();
        let mut effects = Vec::new();
        for e in w.effects.iter().filter(|e| !operands.is_key(e)) {
            let target = e.target.map(|(object, key)| (self.named(all, object), self.named(all, key)));
            effects.push(Write { target, f: self.named(all, e.f), ..*e });
        }
        let calls = w.calls.iter().map(|f| self.named(all, *f)).collect();
        let ends = if let Ends::Returns(f) = w.ends { Ends::Returns(self.named(all, f)) } else { w.ends };
        let assumes = w.assumes.iter().map(|(f, answer)| (self.named(all, *f), *answer)).collect();
        let next = w.next.map(|f| self.named(all, f));
        let (is_proven, open, count, chosen) = (w.is_proven, w.open, w.count, Vec::new());
        Shown { at, conditions, assumes, chosen, effects, calls, next, ends, count, is_proven, open, asked }
    }
}
fn add_answer(asked: &mut Vec<(F, Vec<bool>)>, f: F, answer: bool) {
    match asked.iter_mut().find(|(one, _)| *one == f) {
        Some((_, answers)) if answers.contains(&answer) => {}
        Some((_, answers)) => answers.push(answer),
        None => asked.push((f, vec![answer])),
    }
}
/// What is the same in ways that do the same
#[derive(PartialEq, Eq, Hash)]
struct Look {
    at: Id,
    conditions: Vec<(F, bool)>,
    assumes: Vec<(F, bool)>,
    is_proven: bool,
    effects: Vec<(Option<(F, F)>, Option<Place>, F)>,
    calls: Vec<F>,
    next: Option<F>,
    ends: Ends,
}
fn look_of(w: &Shown) -> Look {
    let effects = w.effects.iter().map(|e| (e.target, e.target.is_none().then_some(e.place), e.f)).collect();
    let (conditions, assumes, calls) = (w.conditions.clone(), w.assumes.clone(), w.calls.clone());
    Look { at: w.at, conditions, assumes, is_proven: w.is_proven, effects, calls, next: w.next, ends: w.ends }
}
/// What an operand decides between ways that look the same otherwise, such as "add or multiply"
fn chosen_by(ways: &[Shown], n: usize) -> Vec<(F, bool)> {
    let w = &ways[n];
    let is_other = |(k, other): &(usize, &Shown)| *k != n && other.at == w.at && other.conditions == w.conditions;
    let others: Vec<&Shown> = ways.iter().enumerate().filter(is_other).map(|(_, other)| other).collect();
    let parts = |f: F, answer: bool| {
        others.iter().any(|other| {
            let known = other.asked.iter().find(|(one, _)| *one == f);
            known.is_none_or(|(_, answers)| answers.len() == 1 && answers[0] != answer)
        })
    };
    let sure = w.asked.iter().filter(|(_, answers)| answers.len() == 1).map(|(f, answers)| (*f, answers[0]));
    sure.filter(|(f, answer)| parts(*f, *answer)).collect()
}
fn shape_of(all: &mut Formulas, o: &Opcode, operands: &Operands) -> Shape {
    let mut letters = Letters { operands, letters: Vec::new() };
    let mut ways: Vec<Shown> = Vec::new();
    let mut known: HashMap<Look, usize> = HashMap::new();
    for (at, w) in o.blocks.iter().flat_map(|(at, ways)| ways.iter().map(move |w| (*at, w))) {
        let shown = letters.way(all, at, w);
        let Some(one) = known.get(&look_of(&shown)).map(|n| &mut ways[*n]) else {
            known.insert(look_of(&shown), ways.len());
            ways.push(shown);
            continue;
        };
        one.count += shown.count;
        one.open += shown.open;
        for (f, answers) in shown.asked {
            answers.into_iter().for_each(|answer| add_answer(&mut one.asked, f, answer));
        }
    }
    for n in 0..ways.len() {
        let chosen = chosen_by(&ways, n);
        ways[n].chosen = chosen.into_iter().map(|(f, answer)| (letters.inside(all, f), answer)).collect();
    }
    Shape { opcode: o.opcode, count: o.count, is_explained: o.is_explained, letters: letters.letters, ways }
}
/// 9 is an opcode, `9'1` the same number after its handler was replaced. Those that are no numbers stand behind them.
fn by_opcode(a: &str, b: &str) -> Ordering {
    let number = |text: &str| number_of_text(text.split('\'').next().unwrap_or(text));
    let (x, y) = (number(a), number(b));
    let order = if x.is_nan() || y.is_nan() { x.is_nan().cmp(&y.is_nan()) } else { x.total_cmp(&y) };
    order.then_with(|| in_order_of_name(a, b))
}
pub fn table(all: &mut Formulas, explained: &Explained) -> Vec<Shape> {
    let mut found: Vec<(String, Shape)> = Vec::new();
    for o in &explained.opcodes {
        let shape = shape_of(all, o, &explained.operands);
        found.push((all.written(o.opcode), shape));
    }
    found.sort_by(|(a, _), (b, _)| by_opcode(a, b));
    found.into_iter().map(|(_, shape)| shape).collect()
}

// ---- As lines
/// A way leaves out where a value came from, or nothing predicts its steps.
pub(super) fn is_open(all: &Formulas, w: &Shown) -> bool {
    let written = w.effects.iter().flat_map(|e| [Some(e.f), e.target.map(|t| t.0), e.target.map(|t| t.1)]).flatten();
    let returned = if let Ends::Returns(f) = w.ends { Some(f) } else { None };
    let mut formulas = written.chain(w.calls.iter().copied()).chain(w.next).chain(returned);
    !w.is_proven
        || formulas.any(|f| {
            all.within(f).into_iter().any(|g| {
                let what = if let Some(Item::Value(Val::Text(what))) = all.item(g, 0) { Some(what) } else { None };
                all.is(g, Kind::GIVEN)
                    || all.is(g, Kind::FRESH) && what.is_some_and(|what| all.is_word(what, "unknown"))
            })
        })
}
fn asked_text(all: &mut Formulas, printer: &Printer, asked: &[(F, bool)]) -> String {
    let mut texts = Vec::new();
    for (f, answer) in asked {
        let f = if *answer { *f } else { all.make_as(Kind::NOT, &[Item::Formula(*f)]) };
        texts.push(printer.show(all, f));
    }
    texts.join(" && ")
}
/// What a way does: `r[b] = 1; -> pc+3`
fn effect_text(all: &mut Formulas, w: &Shown, asked: &[(F, bool)], printer: &Printer) -> Vec<String> {
    let mut effects = Vec::new();
    for e in &w.effects {
        let to = match (e.target, e.place) {
            (Some((object, key)), _) => all.make_as(Kind::CELL, &[Item::Formula(object), Item::Formula(key)]),
            (None, Place::Variable(name) | Place::Named(name)) => {
                all.make_as(Kind::VAR, &[Item::Value(Val::Text(name))])
            }
            (None, Place::Entry(..)) => continue,
        };
        effects.push(Line::new(to, e.f));
    }
    let returned = if let Ends::Returns(f) = w.ends { Some(f) } else { None };
    let asked: Vec<F> = asked.iter().map(|(f, _)| *f).collect();
    let end: Vec<F> = returned.into_iter().chain(w.next).collect();
    let results = in_place(all, Parts { calls: &w.calls, effects, asked: &asked, end: &end }, printer);
    let mut parts: Vec<String> = results.calls.iter().map(|call| format!("{call};")).collect();
    parts.push(at_once(all, &results.effects, printer));
    let go = returned.map(|f| ("return", f)).or(w.next.map(|f| ("->", f)));
    if let Some((word, f)) = go {
        let f = results.inside(all, f);
        parts.push(format!("{word} {}", printer.show(all, f)));
    }
    if matches!(w.ends, Ends::Loop(_)) {
        parts.push("goes on in a loop of the handler".into());
    }
    parts.retain(|part| !part.is_empty());
    parts
}
/// One way through a handler as a line: `4x when r[a] < 9: r[b] = 1; -> pc+3`
fn way_text(all: &mut Formulas, w: &Shown, start: Id, printer: &Printer) -> String {
    if is_open(all, w) {
        return format!("{}x not explained", w.count);
    }
    let asked = [&w.chosen[..], &w.conditions].concat();
    let when = asked_text(all, printer, &asked);
    let mut head = format!("{}x", w.count);
    head.push_str(if w.at == start { "" } else { " in a loop," });
    if !when.is_empty() {
        head.push_str(&format!(" when {when}:"));
    }
    let asked = [asked, w.assumes.clone()].concat();
    let mut parts = effect_text(all, w, &asked, printer);
    parts.insert(0, head);
    if !w.assumes.is_empty() {
        parts.push(format!("(only seen with {})", asked_text(all, printer, &w.assumes)));
    }
    if w.open > 0 {
        parts.push(format!("({} steps could not be checked)", w.open));
    }
    parts.join(" ")
}
/// The same without how often and when
fn does_text(all: &mut Formulas, w: &Shown, start: Id, printer: &Printer) -> String {
    if is_open(all, w) {
        return "not explained".into();
    }
    let mut parts = effect_text(all, w, &[], printer);
    if w.at != start {
        parts.insert(0, "in a loop,".into());
    }
    if parts.is_empty() {
        return format!("{}x", w.count);
    }
    parts.join(" ")
}

// ---- What steps without a formula read and wrote, as it was
/// What a place in memory is called: `r[3]` for the entry of a list that has a name
struct Places<'a> {
    lifted: &'a Lifted,
    holders: HashMap<u32, String>,
    variables: HashMap<Id, String>,
}
impl<'a> Places<'a> {
    fn new(all: &mut Formulas, lifted: &'a Lifted, program: &Program) -> Self {
        let (mut holders, mut variables) = (HashMap::new(), HashMap::new());
        let names: &Names = &program.names;
        let mut names: Vec<_> = names.values().collect();
        names.sort_by_key(|name| name.nth);
        for name in names {
            let Some(Item::Value(Val::Text(own))) = all.item(name.f, 0) else { continue };
            let held = match all.kind(name.f) {
                Kind::OBJECT => program.start.value(all, lifted, name.f),
                Kind::VAR => {
                    variables.insert(own, name.name.clone());
                    program.start.initial.places.get(&Place::Variable(own)).copied()
                }
                _ => None,
            };
            holders.extend(held.and_then(id_of).map(|id| (id, name.name.clone())));
        }
        let memory = lifted.runs[program.start.run].memory;
        holders.extend(id_of(memory).map(|id| (id, "program".to_owned())));
        Self { lifted, holders, variables }
    }
    fn name(&self, all: &mut Formulas, place: Place) -> String {
        match place {
            Place::Entry(id, key) => {
                let holder = self.holders.get(&id).cloned().unwrap_or_else(|| format!("#{id}"));
                let key = match key {
                    Key::Index(n) => n.to_string(),
                    Key::Name(name) => all.written(name),
                };
                format!("{holder}[{key}]")
            }
            Place::Variable(name) | Place::Named(name) => {
                self.variables.get(&name).cloned().unwrap_or_else(|| all.written(name))
            }
        }
    }
    /// Not what belongs to every step: the handler that was picked, lists by themselves, scratch paper of the
    /// interpreter.
    fn pairs(&self, all: &mut Formulas, explained: &Explained, list: &[(Place, Val)]) -> String {
        let is_code = |v: Val| id_of(v).is_some_and(|id| self.lifted.code.contains(&id));
        let mut texts = Vec::new();
        for (place, v) in list.iter().filter(|(_, v)| !is_code(*v)) {
            let matters = match place {
                Place::Entry(..) => true,
                Place::Variable(name) | Place::Named(name) => explained.state.lasting.contains(name) && !v.is_ref(),
            };
            if matters {
                texts.push(format!("{} = {}", self.name(all, *place), value_text(all, self.lifted, Some(*v))));
            }
        }
        if texts.is_empty() {
            return "nothing".into();
        }
        texts.join(", ")
    }
    fn example(&self, all: &mut Formulas, explained: &Explained, step: &Step) -> String {
        let reads = step.stretches.iter().flat_map(|s| s.reads.iter().copied());
        let read = self.pairs(all, explained, &reads.collect::<Vec<_>>());
        let wrote = step.stretches.iter().flat_map(|s| s.effects().map(|e| (e.place, e.v)));
        let wrote = self.pairs(all, explained, &wrote.collect::<Vec<_>>());
        let next = step.next.map_or("the end".into(), text_of_number);
        format!("at {}: read {read}; wrote {wrote}; -> {next}", text_of_number(step.pc))
    }
}

/// When and by what the handler of an opcode was made while the VM ran
fn makings_of(all: &mut Formulas, lifted: &Lifted) -> HashMap<Id, Vec<String>> {
    let mut out: HashMap<Id, Vec<String>> = HashMap::new();
    for made in &lifted.beside.made {
        let is_it = |step: &&Step| step.at >= made.at && crate::lifted::is_it(step.opcode, made.opcode);
        let Some(next) = lifted.steps.iter().find(is_it) else { continue };
        let text = making_text(all, made);
        out.entry(next.kind).or_default().push(text);
    }
    out
}
fn making_text(all: &mut Formulas, made: &Made) -> String {
    let (_, opcode, pc) = made.during;
    let name = all.written(made.name);
    let by = if name.is_empty() { "a function" } else { &name };
    let text = made.text.map_or(String::new(), |text| {
        let units = all.texts.units(text);
        format!(": {}", String::from_utf16_lossy(&units[..units.len().min(MOST_TEXT)]))
    });
    let (at, pc) = (text_of_number(made.at), text_of_number(pc));
    format!("at V8 step {at}, during opcode {} at {pc}, by {by} in script {}{text}", all.written(opcode), made.by.1)
}

/// An opcode as JSON: the number itself, if it is one and not a version of it
pub fn told_opcode(all: &mut Formulas, lifts: &[&Lifted], opcode: Id) -> Out {
    let name = all.written(opcode);
    let first = lifts.iter().find_map(|lifted| lifted.steps.iter().find(|step| step.kind == opcode));
    match first.map(|step| step.opcode) {
        Some(Val::Number(n)) if text_of_number(n) == name => n.into(),
        _ => name.into(),
    }
}
/// The rows of the opcodes, or of one of them with all its versions. `rows`: those of the program
pub fn rows(
    all: &mut Formulas,
    lifted: &Lifted,
    explained: &Explained,
    program: &Program,
    rows: &[Row],
    asked: Option<&str>,
) -> Out {
    let printer = Printer::new(all, &program.names);
    let places = Places::new(all, lifted, program);
    let makings = makings_of(all, lifted);
    let mut open: HashMap<Id, Vec<String>> = HashMap::new();
    for (row, text) in rows.iter().flat_map(|row| row.open.iter().map(move |text| (row, text))) {
        let known = open.entry(row.opcode).or_default();
        if !known.contains(text) {
            known.push(text.clone());
        }
    }
    let mut out = Vec::new();
    for o in table(all, explained) {
        let name = all.written(o.opcode);
        let plain = name.rsplit_once('\'').filter(|(_, n)| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
        if asked.is_some_and(|asked| asked != name && plain.map_or(&name[..], |(plain, _)| plain) != asked) {
            continue;
        }
        let open = open.remove(&o.opcode).unwrap_or_default();
        let (mut ways, mut does) = (Vec::new(), Vec::new());
        for w in &o.ways {
            ways.push(way_text(all, w, lifted.start, &printer));
            does.push(does_text(all, w, lifted.start, &printer));
        }
        let (mut seen, made) = (None, makings.get(&o.opcode));
        if !o.is_explained {
            let steps = lifted.steps.iter().filter(|step| step.kind == o.opcode).take(EXAMPLES);
            seen = Some(Out::list(steps.map(|step| places.example(all, explained, step)).collect::<Vec<_>>()));
        }
        let is_read = o.is_explained && open.is_empty();
        let row = Record::default()
            .with("opcode", told_opcode(all, &[lifted], o.opcode))
            .with("count", o.count)
            .with("explained", o.is_explained)
            .with("open", Out::list(open))
            .with("isRead", is_read)
            .with("operands", o.letters.len())
            .with("ways", Out::list(ways))
            .with("does", does.join(" | "))
            .with_some("seen", seen)
            .with_some("made", made.map(|all| Out::list(all.iter().map(|one| &one[..]))));
        out.push(row);
    }
    Out::list(out)
}
