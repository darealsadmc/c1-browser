//! What c1-compare reads of a lift: test/told-lifts.js writes one in each line.

use crate::{formula, name_of, read_to, told, value, Told, DEEPEST};
use c1_core::explain::{explain, Way};
use c1_core::formula::text::quoted;
use c1_core::formula::{Formulas, F};
use c1_core::ir::json::Json;
use c1_core::lifted::{
    Alias, Besides, Call, Caller, Copy, Ends, Entries, Held, Id, Key, Lifted, Marks, Origin, Place, Run, Seen, Step,
    Stretch, Things, Write,
};
use c1_core::value::{CutText, Val};
use std::collections::{HashMap, HashSet};

fn of<'a>(json: &'a Json, name: &str) -> &'a [Json] {
    json.get(name).and_then(Json::list).unwrap_or(&[])
}
fn need<'a>(json: &'a Json, name: &str) -> Told<&'a Json> {
    json.get(name).ok_or_else(|| format!("{name} is missing"))
}
pub fn number(json: &Json) -> Option<f64> {
    if let Json::Number(n) = json {
        Some(*n)
    } else {
        None
    }
}
fn word(all: &mut Formulas, json: &Json) -> Told<Id> {
    Ok(all.word(json.text().ok_or("this is no name")?))
}
pub fn thing(all: &mut Formulas, json: &Json) -> Told<Val> {
    let id = |name| json.get(name).and_then(Json::count).map(|n| n as u32);
    match (id("o"), id("c")) {
        (Some(id), _) => Ok(Val::Object(id)),
        (_, Some(id)) => Ok(Val::Cut(id)),
        _ => value(all, json),
    }
}
/// `5.3`, the entry 3 of the object 5, or the name of a variable
fn place(all: &mut Formulas, json: &Json, is_entry: bool) -> Told<Place> {
    let text = json.text().ok_or("this is no place")?;
    if let Some((id, name)) = text.split_once('.') {
        if let Ok(id) = id.parse() {
            let name = all.word(name);
            return Ok(Place::Entry(id, Key::named(all, name)));
        }
    }
    let name = all.word(text);
    Ok(if is_entry { Place::Named(name) } else { Place::Variable(name) })
}
/// The same where nothing else says whether it is a variable: `c12.x` is one, `global.x` is none
pub fn place_of(all: &mut Formulas, json: &Json) -> Told<Place> {
    place(all, json, is_global(json))
}
fn is_global(json: &Json) -> bool {
    json.text().is_some_and(|text| text.starts_with("global."))
}
fn pair(json: &Json) -> Told<(&Json, &Json)> {
    match json.list() {
        Some([a, b]) => Ok((a, b)),
        _ => Err("this is no pair".into()),
    }
}
fn stretch(all: &mut Formulas, json: &Json) -> Told<Stretch> {
    let maybe = |all: &mut Formulas, name| json.get(name).map(|f| formula(all, f)).transpose();
    let mut s = Stretch {
        at: word(all, need(json, "at")?)?,
        path: word(all, need(json, "path")?)?,
        conditions: Vec::new(),
        effects: Vec::new(),
        calls: Vec::new(),
        next: maybe(all, "next")?,
        ends: Ends::Open,
        here: maybe(all, "here")?,
        aliases: Vec::new(),
        reads: HashMap::new(),
        read_order: Vec::new(),
        began: HashMap::new(),
        aside: Vec::new(),
        known: HashMap::new(),
        from: json.get("from").and_then(number),
        to: json.get("to").and_then(number),
    };
    if let Some(name) = json.get("loop") {
        s.ends = Ends::Loop(word(all, name)?);
    } else if let Some(f) = maybe(all, "returns")? {
        s.ends = Ends::Returns(f);
    }
    for one in of(json, "asks") {
        let (f, answer) = pair(one)?;
        s.conditions.push((formula(all, f)?, matches!(answer, Json::Bool(true))));
    }
    for one in of(json, "effects") {
        let target = match of(one, "target") {
            [object, key] => Some((formula(all, object)?, formula(all, key)?)),
            _ => None,
        };
        let f = formula(all, need(one, "f")?)?;
        let v = thing(all, need(one, "v")?)?;
        let place = place(all, need(one, "place")?, target.is_some())?;
        let is_seen = match one.get("seen") {
            Some(Json::Bool(true)) => Seen::Yes,
            Some(_) => Seen::Perhaps,
            None => Seen::No,
        };
        s.effects.push(Write {
            place,
            target,
            f,
            v,
            low: one.get("low").and_then(number),
            since: one.get("since").and_then(Json::count).unwrap_or(0) as usize,
            is_handler: one.get("handler").is_some(),
            is_seen,
        });
    }
    for one in of(json, "calls") {
        let Some([f, v, rest @ ..]) = one.list() else { return Err("a call is no pair".into()) };
        let more = |name: &str| rest.first().and_then(|more| more.get(name));
        let marks = Marks { moves: more("moves").is_some(), is_tried: more("tried").is_some() };
        let key = more("key").map(|key| thing(all, key)).transpose()?;
        s.calls.push(Call { f: formula(all, f)?, v: thing(all, v)?, key, marks });
    }
    for one in of(json, "aliases") {
        let Some([f, rest @ ..]) = one.list() else { return Err("an alias is empty".into()) };
        let is = |n: usize| matches!(rest.get(n), Some(Json::Bool(true)));
        s.aliases.push(Alias { f: formula(all, f)?, answer: is(0), is_over: is(1), is_read: is(2) });
    }
    for one in of(json, "reads") {
        let (at, v) = pair(one)?;
        let at = place(all, at, is_global(at))?;
        if s.reads.insert(at, thing(all, v)?).is_none() {
            s.read_order.push(at);
        }
    }
    for one in of(json, "began") {
        let (at, v) = pair(one)?;
        s.began.insert(place(all, at, is_global(at))?, thing(all, v)?);
    }
    for one in of(json, "aside") {
        let (at, v) = pair(one)?;
        let is_scope = at.text().is_some_and(|text| text.starts_with('c'));
        s.aside.push((place(all, at, !is_scope)?, thing(all, v)?));
    }
    for one in of(json, "known") {
        let (f, v) = pair(one)?;
        s.known.insert(formula(all, f)?, thing(all, v)?);
    }
    Ok(s)
}
fn put_of(all: &mut Formulas, json: &Json) -> Told<(Id, Id, Option<Id>)> {
    let Some([place, handler, was]) = json.list() else { return Err("this puts nothing".into()) };
    let was = if matches!(was, Json::Null) { None } else { Some(word(all, was)?) };
    Ok((word(all, place)?, word(all, handler)?, was))
}
fn numbers(json: &Json, name: &str) -> HashSet<u32> {
    of(json, name).iter().filter_map(|id| Some(id.count()? as u32)).collect()
}
fn named_numbers(all: &mut Formulas, json: &Json, name: &str) -> Told<HashMap<u32, Id>> {
    let mut found = HashMap::new();
    for one in of(json, name) {
        let (id, text) = pair(one)?;
        found.insert(id.count().ok_or("this is no number of an object")? as u32, word(all, text)?);
    }
    Ok(found)
}
fn caller(all: &mut Formulas, json: &Json) -> Told<Caller> {
    let count = |name| Ok::<usize, String>(need(json, name)?.count().ok_or("this is no number of a caller")? as usize);
    let through = json.get("through").map(pair).transpose()?;
    Ok(Caller {
        run: count("run")?,
        step: count("step")?,
        stretch: count("stretch")?,
        call: count("call")?,
        callee: json.get("callee").map(|v| thing(all, v)).transpose()?,
        through: match through {
            Some((name, at)) => Some((word(all, name)?, at.count().ok_or("this is no argument")? as usize)),
            None => None,
        },
    })
}
fn copy(json: &Json) -> Told<Copy> {
    let object = need(json, "object")?.count().ok_or("a program has no number")? as u32;
    let one = |json: &Json| match json.get("n").and_then(Json::text) {
        Some(text) => text.parse().ok(),
        None => number(json),
    };
    let numbers: Option<Vec<f64>> = of(json, "numbers").iter().map(one).collect();
    Ok(Copy { object, numbers: numbers.ok_or("a program has something else than numbers")?.into() })
}
/// `[value, isSaid]`, or null for what is not known
fn held(all: &mut Formulas, json: &Json) -> Told<Option<Held>> {
    if matches!(json, Json::Null) {
        return Ok(None);
    }
    let (v, is_said) = pair(json)?;
    Ok(Some(Held { v: thing(all, v)?, is_said: matches!(is_said, Json::Bool(true)) }))
}
fn lists(all: &mut Formulas, run: &Json) -> Told<HashMap<u32, Entries>> {
    let mut found = HashMap::new();
    for one in of(run, "lists") {
        let Some([id, is_passed, Json::List(entries)]) = one.list() else { return Err("this is no list".into()) };
        let entries = entries.iter().map(|one| held(all, one)).collect::<Told<_>>()?;
        let id = id.count().ok_or("a list has no number")? as u32;
        found.insert(id, Entries { entries, is_passed: matches!(is_passed, Json::Bool(true)) });
    }
    Ok(found)
}
fn variables(all: &mut Formulas, run: &Json) -> Told<HashMap<Id, Held>> {
    let mut found = HashMap::new();
    for one in of(run, "variables") {
        let (name, one) = pair(one)?;
        if let Some(one) = held(all, one)? {
            found.insert(word(all, name)?, one);
        }
    }
    Ok(found)
}
fn set_up(all: &mut Formulas, run: &Json) -> Told<Vec<(Place, Held)>> {
    let mut found = Vec::new();
    for one in of(run, "setUp") {
        let (at, one) = pair(one)?;
        let is_scope = at.text().is_some_and(|text| text.starts_with('c'));
        found.push((place(all, at, !is_scope)?, held(all, one)?.ok_or("nothing was put there")?));
    }
    Ok(found)
}
fn besides(all: &mut Formulas, json: &Json) -> Told<Besides> {
    let words = |all: &mut Formulas, name| of(json, name).iter().map(|one| word(all, one)).collect::<Told<Vec<Id>>>();
    let mut views = HashMap::new();
    for one in of(json, "views") {
        let (id, _) = pair(one)?;
        let others = one.list().and_then(|one| one[1].list()).unwrap_or(&[]);
        let others = others.iter().filter_map(|id| Some(id.count()? as u32)).collect();
        views.insert(id.count().ok_or("a view has no number")? as u32, others);
    }
    Ok(Besides {
        evaluated: words(all, "evaluated")?.into_iter().collect(),
        views,
        only_added: words(all, "onlyAdded")?,
        is_own_picked: json.get("ownPicked").is_some(),
        rewritten_by: words(all, "rewrittenBy")?,
        unfollowed: words(all, "unfollowed")?,
        lacks: words(all, "lacks")?,
    })
}
pub fn lifted(all: &mut Formulas, json: &Json) -> Told<Lifted> {
    let mut one = Lifted {
        runs: Vec::new(),
        steps: Vec::new(),
        programs: of(json, "programs").iter().map(copy).collect::<Told<_>>()?,
        code: numbers(json, "code"),
        arrays: numbers(json, "arrays"),
        plain: numbers(json, "plain"),
        copied: numbers(json, "copied"),
        handlers: numbers(json, "handlers"),
        natives: named_numbers(all, json, "natives")?,
        listed: numbers(json, "listed"),
        cuts: Vec::new(),
        sites: named_numbers(all, json, "sites")?,
        names: named_numbers(all, json, "names")?,
        spoken: named_numbers(all, json, "spoken")?,
        globals: named_numbers(all, json, "globals")?,
        variables: HashMap::new(),
        origins: HashMap::new(),
        start: all.word("start"),
        is_pausing: matches!(json.get("pausing"), Some(Json::Bool(true))),
        besides: besides(all, json)?,
    };
    for cut in of(json, "cuts") {
        let count = |name| need(cut, name)?.count().ok_or_else(|| format!("{name} is no number"));
        one.cuts.push(CutText {
            id: count("id")?,
            length: count("length")?,
            beginning: word(all, need(cut, "text")?)?,
        });
    }
    for one_of in of(json, "originals") {
        let (name, called) = pair(one_of)?;
        one.variables.insert(word(all, name)?, word(all, called)?);
    }
    for (name, origin) in [("own", Origin::Own), ("workedOut", Origin::WorkedOut)] {
        for at in of(json, name) {
            one.origins.insert(place(all, at, is_global(at))?, origin);
        }
    }
    for run in of(json, "runs") {
        let mut things = Things::default();
        for thing_of in of(run, "things") {
            let (name, v) = pair(thing_of)?;
            things.set(word(all, name)?, thing(all, v)?);
        }
        one.runs.push(Run {
            memory: thing(all, need(run, "memory")?)?,
            program: run.get("program").and_then(Json::count).map(|n| n as u32),
            pc: run.get("pc").map(|name| word(all, name)).transpose()?,
            things,
            time: (
                run.get("from").and_then(number).unwrap_or(f64::NEG_INFINITY),
                run.get("until").and_then(number).unwrap_or(f64::INFINITY),
            ),
            outputs: of(run, "outputs").iter().map(|f| formula(all, f)).collect::<Told<_>>()?,
            unsaid: of(run, "unsaid").iter().map(|name| word(all, name)).collect::<Told<HashSet<_>>>()?,
            constants: of(run, "constants").iter().map(|name| word(all, name)).collect::<Told<HashSet<_>>>()?,
            said: of(run, "said").iter().map(|at| place(all, at, is_global(at))).collect::<Told<_>>()?,
            named: of(run, "named").iter().map(|at| place(all, at, is_global(at))).collect::<Told<_>>()?,
            ahead: of(run, "ahead").iter().map(|name| word(all, name)).collect::<Told<_>>()?,
            entry: number(need(run, "entry")?).ok_or("a run begins nowhere")?,
            caller: run.get("caller").map(|json| caller(all, json)).transpose()?,
            values: run
                .get("values")
                .and_then(Json::list)
                .map(|values| values.iter().map(|v| thing(all, v)).collect::<Told<_>>())
                .transpose()?,
            newest: run.get("newest").and_then(Json::count).map(|n| n as u32),
            before: run.get("before").and_then(Json::count).map(|n| n as u32),
            lists: lists(all, run)?,
            variables: variables(all, run)?,
            set_up: set_up(all, run)?,
            addressed: numbers(run, "addressed"),
            is_changed: run.get("changed").is_some(),
            home: run.get("home").map(|at| place(all, at, true)).transpose()?,
            scopes: of(run, "scopes")
                .iter()
                .map(|one| {
                    let (name, scope) = pair(one)?;
                    Ok((word(all, name)?, word(all, scope)?))
                })
                .collect::<Told<_>>()?,
        });
    }
    for step in of(json, "steps") {
        one.steps.push(Step {
            kind: word(all, need(step, "kind")?)?,
            opcode: thing(all, need(step, "opcode")?)?,
            read: of(json, "read").get(one.steps.len()).map(|v| thing(all, v)).transpose()?,
            pc: number(need(step, "pc")?).ok_or("a step is nowhere")?,
            next: step.get("next").and_then(number),
            run: need(step, "run")?.count().ok_or("a step has no run")? as usize,
            at: step.get("at").and_then(number).unwrap_or(0.0),
            from: match of(step, "from") {
                [place, handler] => Some((word(all, place)?, word(all, handler)?)),
                _ => None,
            },
            puts: of(step, "puts").iter().map(|put| put_of(all, put)).collect::<Told<_>>()?,
            stretches: of(step, "stretches").iter().map(|s| stretch(all, s)).collect::<Told<_>>()?,
        });
    }
    Ok(one)
}

fn asked(all: &mut Formulas, conditions: &[(F, bool)]) -> String {
    let each: Vec<String> = conditions.iter().map(|(f, answer)| format!("[{},{answer}]", told(all, *f))).collect();
    format!("[{}]", each.join(","))
}
fn named(all: &mut Formulas, names: impl Iterator<Item = Id>) -> String {
    let mut names: Vec<String> = names.map(|name| quoted(&name_of(all, name))).collect();
    names.sort();
    format!("[{}]", names.join(","))
}
fn told_way(all: &mut Formulas, w: &Way) -> String {
    let end = |all: &mut Formulas, ends| match ends {
        Ends::Loop(id) => quoted(&name_of(all, id)),
        Ends::Returns(f) => format!("[{}]", told(all, f)),
        Ends::Open => "null".into(),
    };
    let ending = if matches!(w.ending, Ends::Returns(_)) { "true".into() } else { end(all, w.ending) };
    let effects: Vec<String> = w
        .effects
        .iter()
        .map(|e| match (e.target, e.place) {
            (Some((object, key)), _) => format!("[[{},{}],{}]", told(all, object), told(all, key), told(all, e.f)),
            (_, Place::Variable(name)) => format!("[{},{}]", quoted(&name_of(all, name)), told(all, e.f)),
            _ => "\"nowhere\"".into(),
        })
        .collect();
    let calls: Vec<String> = w.calls.iter().map(|f| told(all, *f)).collect();
    let maybe = |all: &mut Formulas, f: Option<F>| f.map_or("null".to_owned(), |f| told(all, f));
    format!(
        "[{},{},{},{},{},{ending},[{}],[{}],{},{},{},{},{},{}]",
        w.shape.map_or("null".to_owned(), |n| n.to_string()),
        quoted(&name_of(all, w.path)),
        asked(all, &w.conditions),
        asked(all, &w.split),
        asked(all, &w.assumes),
        effects.join(","),
        calls.join(","),
        maybe(all, w.next),
        end(all, w.ends),
        maybe(all, w.here),
        w.count,
        w.is_proven,
        w.open
    )
}
pub fn explained(all: &mut Formulas, line: &str) -> Told<()> {
    let lifted = lifted(all, &read_to(line, DEEPEST)?)?;
    let one = explain(all, &lifted);
    let mut opcodes = Vec::new();
    for o in &one.opcodes {
        let mut blocks = Vec::new();
        for (at, ways) in &o.blocks {
            let ways: Vec<String> = ways.iter().map(|w| told_way(all, w)).collect();
            blocks.push(format!("[{},[{}]]", quoted(&name_of(all, *at)), ways.join(",")));
        }
        let name = quoted(&name_of(all, o.opcode));
        opcodes.push(format!("[{name},{},{},[{}]]", o.count, o.is_explained, blocks.join(",")));
    }
    let mut keys: Vec<String> = Vec::new();
    for key in &one.operands.keys {
        keys.push(match *key {
            c1_core::explain::operands::Holder::Variable(name) => quoted(&name_of(all, name)),
            c1_core::explain::operands::Holder::Entry(object, key) => {
                format!("[{},{}]", told(all, object), told(all, key))
            }
        });
    }
    keys.sort();
    let constants = named(all, one.operands.constants.iter().copied());
    let lasting = named(all, one.state.lasting.iter().copied());
    println!(
        "{{\"opcodes\":[{}],\"keys\":[{}],\"constants\":{constants},\"entries\":{},\"lasting\":{lasting}}}",
        opcodes.join(","),
        keys.join(","),
        one.operands.has_entries
    );
    Ok(())
}
