//! What c1-compare reads of a lift: test/told-lifts.js writes one in each line.

use crate::{formula, name_of, read_to, told, value, Told, DEEPEST};
use c1_core::before::{Before, Object, Passed, Put};
use c1_core::explain::{explain, Way};
use c1_core::formula::text::quoted;
use c1_core::formula::{Formulas, F};
use c1_core::ir::json::Json;
use c1_core::lifted::{
    each_once, Alias, Beside, Called, Caller, Copy, Ends, Entries, Form, Gave, Held, Id, Key, Kind, Lifted, Made,
    Marks, Origin, Picker, Place, Run, Seen, Sorted, Step, Stretch, Things, Write,
};
use c1_core::value::{CutText, Val};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

pub fn of<'a>(json: &'a Json, name: &str) -> &'a [Json] {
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
pub fn place(all: &mut Formulas, json: &Json, is_entry: bool) -> Told<Place> {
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
pub fn is_global(json: &Json) -> bool {
    json.text().is_some_and(|text| text.starts_with("global."))
}
pub fn pair(json: &Json) -> Told<(&Json, &Json)> {
    match json.list() {
        Some([a, b]) => Ok((a, b)),
        _ => Err("this is no pair".into()),
    }
}
fn stretch(all: &mut Formulas, json: &Json) -> Told<Stretch> {
    let maybe = |all: &mut Formulas, name| json.get(name).map(|f| formula(all, f)).transpose();
    let mut form = Form {
        at: word(all, need(json, "at")?)?,
        path: word(all, need(json, "path")?)?,
        conditions: Vec::new(),
        effects: Vec::new(),
        calls: Vec::new(),
        next: maybe(all, "next")?,
        ends: Ends::Open,
        here: maybe(all, "here")?,
        aliases: Vec::new(),
    };
    let (mut written, mut gave, mut known) = (Vec::new(), Vec::new(), Vec::new());
    if let Some(name) = json.get("loop") {
        form.ends = Ends::Loop(word(all, name)?);
    } else if let Some(f) = maybe(all, "returns")? {
        form.ends = Ends::Returns(f);
    }
    for one in of(json, "asks") {
        let (f, answer) = pair(one)?;
        form.conditions.push((formula(all, f)?, matches!(answer, Json::Bool(true))));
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
        let write = Write {
            place,
            target,
            f,
            v,
            low: one.get("low").and_then(number),
            since: one.get("since").and_then(Json::count).unwrap_or(0) as usize,
            is_handler: one.get("handler").is_some(),
            is_unnamed: one.get("unnamed").is_some(),
            is_seen,
        };
        let (effect, own) = write.apart();
        form.effects.push(effect);
        written.push(own);
    }
    for one in of(json, "calls") {
        let Some([f, v, rest @ ..]) = one.list() else { return Err("a call is no pair".into()) };
        let more = |name: &str| rest.first().and_then(|more| more.get(name));
        let marks = Marks { moves: more("moves").is_some(), is_tried: more("tried").is_some() };
        let key = more("key").map(|key| thing(all, key)).transpose()?;
        let callee = more("callee").map(|callee| thing(all, callee)).transpose()?;
        let given = more("given").and_then(Json::list).unwrap_or(&[]).iter();
        let given = given.filter_map(Json::count).map(|id| id as u64).collect();
        form.calls.push(Called { f: formula(all, f)?, marks });
        gave.push(Gave { v: thing(all, v)?, callee, given, key });
    }
    for one in of(json, "aliases") {
        let Some([f, rest @ ..]) = one.list() else { return Err("an alias is empty".into()) };
        let is = |n: usize| matches!(rest.get(n), Some(Json::Bool(true)));
        form.aliases.push(Alias { f: formula(all, f)?, answer: is(0), is_over: is(1), is_read: is(2) });
    }
    for one in of(json, "known") {
        let (f, v) = pair(one)?;
        known.push((formula(all, f)?, thing(all, v)?));
    }
    let mut places = |name: &str| -> Told<Vec<(Place, Val)>> {
        let all_of = of(json, name).iter().map(|one| {
            let (at, v) = pair(one)?;
            Ok((place(all, at, is_global(at))?, thing(all, v)?))
        });
        all_of.collect()
    };
    Ok(Stretch {
        form: Rc::new(form),
        written: written.into(),
        gave: gave.into(),
        reads: each_once(places("reads")?),
        began: Sorted::new(places("began")?),
        aside: places("aside")?.into(),
        known: Sorted::new(known),
        from: json.get("from").and_then(number),
        to: json.get("to").and_then(number),
    })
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
        step: count("step").ok(),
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
        found.push((place(all, at, true)?, held(all, one)?.ok_or("nothing was put there")?));
    }
    Ok(found)
}
fn beside(all: &mut Formulas, json: &Json) -> Told<Beside> {
    let mut one = Beside {
        cut: json.get("cut").and_then(Json::count).unwrap_or(0) as usize,
        total: json.get("total").and_then(Json::count).unwrap_or(0) as u64,
        unseen: of(json, "unseen").iter().map(|v| thing(all, v)).collect::<Told<_>>()?,
        ..Beside::default()
    };
    let Some(json) = json.get("beside") else { return Ok(one) };
    let mut words = |name| of(json, name).iter().map(|one| word(all, one)).collect::<Told<Vec<Id>>>();
    one.evaluated = words("evaluated")?.into_iter().collect();
    (one.only_added, one.unfollowed) = (words("onlyAdded")?, words("unfollowed")?);
    one.rewritten_by = words("rewrittenBy")?;
    one.lacks = json.get("lacks").and_then(Json::list).map(|_| words("lacks")).transpose()?;
    one.is_own_picked = matches!(json.get("isOwnPicked"), Some(Json::Bool(true)));
    for made_of in of(json, "made") {
        let Some([opcode, code, text, at, function, script, offset, step, during, pc, name]) = made_of.list() else {
            return Err("a handler that was made has eleven parts".into());
        };
        let count = |json: &Json| json.count().ok_or("this is no number");
        let number = |json: &Json| if let Json::Number(n) = json { Ok(*n) } else { Err("this is no number") };
        one.made.push(Made {
            opcode: thing(all, opcode)?,
            code: word(all, code)?,
            text: text.text().map(|_| word(all, text)).transpose()?,
            at: number(at)?,
            name: word(all, name)?,
            by: (count(function)? as u32, count(script)? as u32, count(offset)? as u32),
            during: (count(step)? as usize, word(all, during)?, number(pc)?),
        });
    }
    for view in of(json, "views") {
        let (id, others) = pair(view)?;
        let others = others.list().unwrap_or(&[]).iter().filter_map(|id| Some(id.count()? as u32)).collect();
        one.views.insert(id.count().ok_or("a view has no number")? as u32, others);
    }
    Ok(one)
}
// `[place, names of what is so]` and `[number of an object, names, whether it was passed]`, as beforeOf() of
// test/told-before.js writes them
fn before(all: &mut Formulas, json: &Json) -> Told<Before> {
    let Some(json) = json.get("before") else { return Ok(Before::default()) };
    let mut one = Before { is_decided: matches!(json.get("decided"), Some(Json::Bool(true))), ..Before::default() };
    let has = |names: &Json, name: &str| {
        names
            .list()
            .is_some_and(|names| names.iter().any(|one| one.text().is_some_and(|text| text.to_string() == name)))
    };
    for of_place in of(json, "places") {
        let (at, is) = pair(of_place)?;
        let put = Put {
            is_own: has(is, "isOwn"),
            is_of_code: has(is, "isOfCode"),
            is_said: has(is, "isSaid"),
            is_chosen: has(is, "isChosen"),
            is_fixed: has(is, "isFixed"),
            is_written: has(is, "isWritten"),
        };
        one.places.insert(place(all, at, is_global(at))?, put);
    }
    for of_object in of(json, "objects") {
        let Some([id, is, passed]) = of_object.list() else { return Err("an object has three parts".into()) };
        let object = Object {
            is_made: has(is, "made"),
            is_literal: has(is, "literal"),
            is_lost: has(is, "lost"),
            is_empty_map: has(is, "map"),
            is_picked: has(is, "picked"),
            passed: [Passed::No, Passed::Now, Passed::Early][passed.count().unwrap_or(0).min(2) as usize],
            is_set_up_with: has(is, "setUp"),
        };
        one.objects.insert(id.count().ok_or("an object has no number")? as u32, object);
    }
    Ok(one)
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
        listed: numbers(json, "listed"),
        cuts: Vec::new(),
        kinds: HashMap::new(),
        collections: named_numbers(all, json, "collections")?,
        sites: named_numbers(all, json, "sites")?,
        names: named_numbers(all, json, "names")?,
        spoken: named_numbers(all, json, "spoken")?,
        globals: named_numbers(all, json, "globals")?,
        variables: HashMap::new(),
        makers: HashMap::new(),
        ends: HashMap::new(),
        origins: HashMap::new(),
        start: all.word("start"),
        is_pausing: matches!(json.get("pausing"), Some(Json::Bool(true))),
        beside: beside(all, json)?,
        before: before(all, json)?,
        states: None,
        picker: Picker {
            code: json.get("picker").and_then(Json::count).unwrap_or(0) as u32,
            count: json.get("count").and_then(Json::count).unwrap_or(0) as u64,
            ..Picker::default()
        },
        heads: Vec::new(),
    };
    for kind in of(json, "kinds") {
        let Some([id, what, about]) = kind.list() else { return Err("a kind has three parts".into()) };
        let id = id.count().ok_or("this is no number of an object")? as u32;
        one.kinds.insert(id, Kind { what: word(all, what)?, about: word(all, about)? });
    }
    for cut in of(json, "cuts") {
        let count = |name| need(cut, name)?.count().ok_or_else(|| format!("{name} is no number"));
        one.cuts.push(CutText {
            id: count("id")?,
            length: count("length")?,
            beginning: word(all, need(cut, "text")?)?,
        });
    }
    one.cuts.sort_by_key(|cut| cut.id);
    for (name, map) in [("originals", &mut one.variables), ("makers", &mut one.makers)] {
        for one_of in of(json, name) {
            let (name, called) = pair(one_of)?;
            map.insert(word(all, name)?, word(all, called)?);
        }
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
            position: None,
            handlers: run.get("table").map(|v| thing(all, v)).transpose()?,
            memory: thing(all, need(run, "memory")?)?,
            program: run.get("program").and_then(Json::count).map(|n| n as u32),
            pc: run.get("pc").map(|name| word(all, name)).transpose()?,
            things,
            time: (
                run.get("from").and_then(number).unwrap_or(f64::NEG_INFINITY),
                run.get("until").and_then(number).unwrap_or(f64::INFINITY),
            ),
            call: run.get("frame").and_then(Json::count).unwrap_or(0),
            left: of(run, "left").iter().map(|at| place(all, at, is_global(at))).collect::<Told<_>>()?,
            outputs: of(run, "outputs").iter().map(|f| formula(all, f)).collect::<Told<_>>()?,
            unsaid: of(run, "unsaid").iter().map(|name| word(all, name)).collect::<Told<HashSet<_>>>()?,
            constants: of(run, "constants").iter().map(|name| word(all, name)).collect::<Told<HashSet<_>>>()?,
            said: of(run, "said").iter().map(|at| place(all, at, is_global(at))).collect::<Told<_>>()?,
            named: of(run, "named").iter().map(|at| place(all, at, is_global(at))).collect::<Told<_>>()?,
            ahead: of(run, "ahead").iter().map(|name| word(all, name)).collect::<Told<_>>()?,
            entry: number(need(run, "entry")?).ok_or("a run begins nowhere")?,
            gave: run.get("gave").map_or(Ok(Val::Undefined), |v| thing(all, v))?,
            got: run.get("got").map_or(Ok(Val::Undefined), |v| thing(all, v))?,
            end: run.get("end").map(|v| thing(all, v)).transpose()?,
            caller: run.get("caller").map(|json| caller(all, json)).transpose()?,
            values: run
                .get("values")
                .and_then(Json::list)
                .map(|values| values.iter().map(|v| thing(all, v)).collect::<Told<_>>())
                .transpose()?,
            newest: run.get("newest").and_then(Json::count).map(|n| n as u32),
            made: of(run, "madeBefore").iter().filter_map(|id| Some(id.count()? as u32)).collect(),
            before: run.get("before").and_then(Json::count).map(|n| n as u32),
            lists: lists(all, run)?,
            variables: variables(all, run)?,
            set_up: set_up(all, run)?,
            addressed: numbers(run, "addressed"),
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
