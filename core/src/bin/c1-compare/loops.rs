//! c1-compare loops FILE: instructions with loops of their own, one in each line, for test/unroll-runs.test.js

use crate::{formula, list, name_of, read_to, told, value, Told, DEEPEST};
use c1_core::formula::text::quoted;
use c1_core::formula::{Formulas, F};
use c1_core::ir::json::Json;
use c1_core::loops::{unroll, Asked, Call, Done, Effect, Ends, Id, Instruction, Known, Marks, Tables, To, Unrolled, Way};
use c1_core::value::{text_of_number, Val};
use c1_core::walk::place::Table;
use std::collections::{HashMap, HashSet};

/// What the tables of the recording said: pairs of what is never the same object, arrays, and what only the interpreter
/// has
struct Recorded {
    apart: HashSet<(F, F)>,
    arrays: HashSet<F>,
    kept: HashSet<F>,
}
impl Tables for Recorded {
    fn is_apart(&mut self, _: &mut Formulas, a: F, b: F) -> bool {
        self.apart.contains(&(a, b)) || self.apart.contains(&(b, a))
    }
    fn is_array(&mut self, _: &mut Formulas, f: F) -> bool {
        self.arrays.contains(&f)
    }
    fn is_kept(&mut self, _: &mut Formulas, f: F) -> bool {
        self.kept.contains(&f)
    }
}

fn of<'a>(json: &'a Json, name: &str) -> &'a [Json] {
    json.get(name).and_then(Json::list).unwrap_or(&[])
}
fn number(json: Option<&Json>) -> Told<f64> {
    if let Some(Json::Number(n)) = json {
        Ok(*n)
    } else {
        Err("a number is missing".into())
    }
}
fn way(all: &mut Formulas, json: &Json) -> Told<Way> {
    let mut one = Way {
        conditions: Vec::new(),
        effects: Vec::new(),
        calls: Vec::new(),
        next: json.get("next").map(|f| formula(all, f)).transpose()?,
        ends: Ends::Open,
        here: json.get("here").map(|f| formula(all, f)).transpose()?,
        is_proven: json.get("unproven").is_none(),
    };
    for asked in of(json, "asks") {
        let Some([f, Json::Bool(answer), Json::Bool(is_place)]) = asked.list() else {
            return Err("a question has no answer".into());
        };
        one.conditions.push(Asked { f: formula(all, f)?, answer: *answer, is_place: *is_place });
    }
    for e in of(json, "effects") {
        let to = match (e.get("name").and_then(Json::text), of(e, "target")) {
            (Some(name), _) => To::Variable(all.word(name)),
            (_, [object, key]) => To::Entry(formula(all, object)?, formula(all, key)?),
            _ => return Err("an effect writes nowhere".into()),
        };
        let (f, since) =
            (formula(all, e.get("f").ok_or("an effect writes nothing")?)?, number(e.get("since"))? as usize);
        one.effects.push(Effect { to, f, since, is_handler: false, low: None, is_seen: false });
    }
    let [moves, tried] = ["moves", "tried"].map(|name| of(json, name).iter().map(Json::count).collect::<Vec<_>>());
    for (n, f) in of(json, "calls").iter().enumerate() {
        let [moves, is_tried] = [&moves, &tried].map(|all| all.contains(&Some(n as _)));
        one.calls.push(Call { f: formula(all, f)?, place: None, marks: Marks { moves, is_tried } });
    }
    if let Some(name) = json.get("loop").and_then(Json::text) {
        one.ends = Ends::Loop(all.word(name));
    } else if let Some(f) = json.get("returns") {
        one.ends = Ends::Returns(formula(all, f)?);
    }
    Ok(one)
}
fn ways(all: &mut Formulas, json: &Json, name: &str) -> Told<Vec<Way>> {
    of(json, name).iter().map(|one| way(all, one)).collect()
}
fn told_way(all: &mut Formulas, one: &Unrolled, ways: &[Way]) -> String {
    let asks: Vec<String> = one
        .conditions
        .iter()
        .map(|asked| format!("[{},{},{}]", told(all, asked.f), asked.answer, asked.is_place))
        .collect();
    let mut effects = Vec::new();
    for e in &one.effects {
        let to = match e.to {
            To::Entry(object, key) => format!("\"target\":{}", list(all, &[object, key])),
            To::Variable(name) => format!("\"name\":{}", quoted(&name_of(all, name))),
        };
        let seen = if e.is_seen { ",\"seen\":true" } else { "" };
        effects.push(format!("{{{to},\"f\":{},\"since\":{}{seen}}}", told(all, e.f), e.since));
    }
    let calls: Vec<F> = one.calls.iter().map(|call| call.f).collect();
    let first = ways.iter().position(|way| std::ptr::eq(way, one.first)).unwrap_or(usize::MAX);
    let mut out = format!("{{\"first\":{first},\"asks\":[{}],\"effects\":[{}]", asks.join(","), effects.join(","));
    out += &format!(",\"calls\":{}", list(all, &calls));
    out += &one.next.map_or(String::new(), |f| format!(",\"next\":{}", told(all, f)));
    out += &match one.ends {
        Ends::Loop(id) => format!(",\"loop\":{}", quoted(&name_of(all, id))),
        Ends::Returns(f) => format!(",\"returns\":{}", told(all, f)),
        Ends::Open => String::new(),
    };
    out + "}"
}
fn told_known(all: &mut Formulas, (id, known): &(Id, Known)) -> String {
    let mut pairs: Vec<String> = known.variables.iter().map(|(place, f)| list(all, &[*place, *f])).collect();
    pairs.sort();
    let here = known.here.map_or("null".to_owned(), text_of_number);
    format!("[{},{here},[{}]]", quoted(&name_of(all, *id)), pairs.join(","))
}

pub fn unrolled(all: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let mut apart = HashSet::new();
    for pair in of(&line, "apart") {
        let Some([a, b]) = pair.list() else { return Err("what is apart is no pair".into()) };
        apart.insert((formula(all, a)?, formula(all, b)?));
    }
    let [arrays, kept] =
        ["arrays", "kept"].map(|name| of(&line, name).iter().map(|f| formula(all, f)).collect::<Told<_>>());
    let mut tables = Recorded { apart, arrays: arrays?, kept: kept? };
    let mut places = [Table::default(), Table::default()];
    for (n, name) in ["key", "operands"].into_iter().enumerate() {
        for pair in of(&line, name) {
            let Some([f, v]) = pair.list() else { return Err(format!("{name} is no pair")) };
            let (f, v) = (formula(all, f)?, value(all, v)?);
            places[n].insert(f, v);
        }
    }
    let mut bytes: HashMap<u64, Val> = HashMap::new();
    for pair in of(&line, "bytes") {
        let Some([at, v]) = pair.list() else { return Err("a byte is no pair".into()) };
        bytes.insert(number(Some(at))?.to_bits(), value(all, v)?);
    }
    let mut blocks = HashMap::new();
    for one in of(&line, "blocks") {
        let id = one.get("id").and_then(Json::text).map(|id| all.word(id)).ok_or("a loop has no name")?;
        blocks.insert(id, ways(all, one, "ways")?);
    }
    let own = ways(all, &line, "ways")?;
    // A step of a path: its loop, or nothing for the beginning, and the number of the way
    let mut paths = Vec::new();
    for path in of(&line, "paths") {
        let mut steps = Vec::new();
        for step in path.list().unwrap_or(&[]) {
            let Some([at, n]) = step.list() else { return Err("a step is no pair".into()) };
            let from = at.text().map_or(Some(&own), |id| blocks.get(&all.word(id)));
            let one = from.and_then(|ways| ways.get(n.count()? as usize));
            steps.push(one.ok_or("a step goes nowhere")?);
        }
        paths.push(steps);
    }
    let pc = number(line.get("pc"))?;
    let byte = |at: f64| bytes.get(&at.to_bits()).copied();
    let opcode = value(all, line.get("opcode").ok_or("no opcode")?)?;
    let lasting: HashSet<Id> = of(&line, "lasting").iter().filter_map(Json::text).map(|name| all.word(name)).collect();
    let [key, operands] = &places;
    let is_caught = line.get("caught").is_some();
    let n = Instruction { pc, opcode, byte: &byte, key, operands, ways: &own, is_caught, paths: &paths };
    let done = unroll(all, &n, &blocks, &lasting, &mut tables);
    let (made, known, is_whole, was_recorded) = match &done {
        None => {
            println!("null");
            return Ok(());
        }
        Some(Done::All { ways, was_recorded }) => (ways, &[][..], false, *was_recorded),
        Some(Done::Partly { ways, known, is_whole }) => (ways, &known[..], *is_whole, false),
    };
    let is_partly = matches!(done, Some(Done::Partly { .. }));
    let made: Vec<String> = made.iter().map(|one| told_way(all, one, &own)).collect();
    print!("{{\"ways\":[{}],\"recorded\":{was_recorded}", made.join(","));
    if is_partly {
        let known: Vec<String> = known.iter().map(|one| told_known(all, one)).collect();
        print!(",\"known\":[{}],\"whole\":{is_whole}", known.join(","));
    }
    println!("}}");
    Ok(())
}
