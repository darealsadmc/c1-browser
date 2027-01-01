//! Lifts the VM of a trace. Each line names two files: the question of src/core.js and the steps of the trace. With
//! `tables` for a reader it is lifted from the call that runs its handlers. What comes out is written as
//! test/told-lifts.js writes the lift of the JavaScript.

use crate::{name_of, read_to, Told, DEEPEST};
use c1_core::formula::text::quoted;
use c1_core::formula::{Formulas, Item, F};
use c1_core::ir::json::Json;
use c1_core::lifted::{Ends, Held, Id, Key, Lifted, Origin, Place, Run, Seen, Step, Stretch};
use c1_core::value::{text_of_number, Val};
use c1_core::walk::whole::Whole;
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::fs;

thread_local! {
    // Sums of formulas, if those are asked for: written out, what many formulas share fills gigabytes for a long trace.
    static SUMS: RefCell<Option<HashMap<F, String>>> = const { RefCell::new(None) };
}
fn told(all: &mut Formulas, f: F) -> String {
    match SUMS.take() {
        None => crate::told(all, f),
        Some(mut sums) => {
            let sum = sum_of(all, &mut sums, f);
            SUMS.set(Some(sums));
            quoted(&sum.encode_utf16().collect::<Vec<_>>())
        }
    }
}
// Of its text with the sums of its parts in their place, as sumOf() of test/told-lifts.js has it
fn sum_of(all: &mut Formulas, sums: &mut HashMap<F, String>, f: F) -> String {
    if let Some(sum) = sums.get(&f) {
        return sum.clone();
    }
    let mut parts = vec![quoted(&name_of(all, all.kind(f).0))];
    for item in all.items(f).to_vec() {
        parts.push(match item {
            Item::Formula(part) => sum_of(all, sums, part),
            item => crate::part_of(all, item),
        });
    }
    let (mut a, mut b) = (0x811c_9dc5_u32, 0x9e37_79b9_u32);
    for unit in parts.join(",").encode_utf16() {
        a = (a ^ u32::from(unit)).wrapping_mul(16_777_619);
        b = (b ^ u32::from(unit)).wrapping_mul(1_540_483_477).rotate_left(13);
    }
    let sum = format!("#{a:x}.{b:x}");
    sums.insert(f, sum.clone());
    sum
}
pub fn word(all: &mut Formulas, name: Id) -> String {
    quoted(&name_of(all, name))
}
pub fn value(all: &mut Formulas, v: Val) -> String {
    match v {
        Val::Undefined => "{\"u\":0}".into(),
        Val::Other | Val::Thing(_) => "{\"x\":0}".into(),
        Val::Null => "null".into(),
        Val::Bool(is) => is.to_string(),
        Val::Number(n) if n == 0.0 && n.is_sign_negative() => "{\"n\":\"-0\"}".into(),
        Val::Number(n) if !n.is_finite() => format!("{{\"n\":\"{}\"}}", text_of_number(n)),
        Val::Number(n) => text_of_number(n),
        Val::Text(n) => word(all, n),
        Val::BigInt(n) => format!("{{\"b\":\"{}\"}}", all.texts.big_of(n).text()),
        Val::Object(n) => format!("{{\"o\":{n}}}"),
        Val::Cut(n) => format!("{{\"c\":{n}}}"),
    }
}
pub fn place(all: &mut Formulas, place: Place) -> String {
    let (id, key) = match place {
        Place::Variable(name) | Place::Named(name) => return word(all, name),
        Place::Entry(id, key) => (id, key),
    };
    let mut units: Vec<u16> = format!("{id}.").encode_utf16().collect();
    match key {
        Key::Index(n) => units.extend(n.to_string().encode_utf16()),
        Key::Name(name) => units.extend(name_of(all, name)),
    }
    quoted(&units)
}
pub fn list(all: impl IntoIterator<Item = String>) -> String {
    format!("[{}]", all.into_iter().collect::<Vec<_>>().join(","))
}
pub fn number(n: f64) -> String {
    if n.is_finite() {
        text_of_number(n)
    } else {
        "null".into()
    }
}
fn stretch(all: &mut Formulas, s: &Stretch) -> String {
    let mut out = format!("{{\"at\":{},\"path\":{}", word(all, s.at), word(all, s.path));
    let asks = list(s.conditions.iter().map(|(f, answer)| format!("[{},{answer}]", told(all, *f))));
    let mut effects = Vec::new();
    for w in s.effects() {
        let mut one = format!("{{\"place\":{}", place(all, w.place));
        if let Some((object, key)) = w.target {
            one += &format!(",\"target\":[{},{}]", told(all, object), told(all, key));
        }
        one += &format!(",\"f\":{},\"v\":{}", told(all, w.f), value(all, w.v));
        if let Some(low) = w.low {
            one += &format!(",\"low\":{}", number(low));
        }
        if w.since > 0 {
            one += &format!(",\"since\":{}", w.since);
        }
        if w.is_handler {
            one += ",\"handler\":1";
        }
        if w.is_unnamed {
            one += ",\"unnamed\":1";
        }
        one += match w.is_seen {
            Seen::No => "}",
            Seen::Yes => ",\"seen\":true}",
            Seen::Perhaps => ",\"seen\":\"perhaps\"}",
        };
        effects.push(one);
    }
    let mut calls = Vec::new();
    for call in s.calls() {
        let mut more = Vec::new();
        if let Some(key) = call.key {
            more.push(format!("\"key\":{}", value(all, key)));
        }
        if call.marks.moves {
            more.push("\"moves\":true".into());
        }
        if call.marks.is_tried {
            more.push("\"tried\":1".into());
        }
        if let Some(callee) = call.callee {
            more.push(format!("\"callee\":{}", value(all, callee)));
        }
        if !call.given.is_empty() {
            more.push(format!("\"given\":{}", list(call.given.iter().map(|id| id.to_string()))));
        }
        let more = if more.is_empty() { String::new() } else { format!(",{{{}}}", more.join(",")) };
        calls.push(format!("[{},{}{more}]", told(all, call.f), value(all, call.v)));
    }
    let aliases =
        list(s.aliases.iter().map(|a| format!("[{},{},{},{}]", told(all, a.f), a.answer, a.is_over, a.is_read)));
    let reads = list(s.reads.iter().map(|(at, v)| format!("[{},{}]", place(all, *at), value(all, *v))));
    let known = list(s.known.iter().map(|(f, v)| format!("[{},{}]", told(all, *f), value(all, *v))));
    let aside = list(s.aside.iter().map(|(at, v)| format!("[{},{}]", place(all, *at), value(all, *v))));
    out += &format!(",\"asks\":{asks},\"effects\":{},\"calls\":{}", list(effects), list(calls));
    out += &format!(",\"aliases\":{aliases},\"reads\":{reads},\"aside\":{aside},\"known\":{known}");
    for (name, f) in [("next", s.next), ("here", s.here)] {
        if let Some(f) = f {
            out += &format!(",\"{name}\":{}", told(all, f));
        }
    }
    match s.ends {
        Ends::Loop(name) => out += &format!(",\"loop\":{}", word(all, name)),
        Ends::Returns(f) => out += &format!(",\"returns\":{}", told(all, f)),
        Ends::Open => {}
    }
    if !s.began.is_empty() {
        let began = list(s.began.iter().map(|(at, v)| format!("[{},{}]", place(all, *at), value(all, *v))));
        out += &format!(",\"began\":{began}");
    }
    for (name, n) in [("from", s.from), ("to", s.to)] {
        if let Some(n) = n {
            out += &format!(",\"{name}\":{}", number(n));
        }
    }
    out + "}"
}
fn step(all: &mut Formulas, one: &Step) -> String {
    let mut out = format!("{{\"kind\":{},\"opcode\":{}", word(all, one.kind), value(all, one.opcode));
    out += &format!(",\"pc\":{},\"run\":{},\"at\":{}", number(one.pc), one.run, number(one.at));
    if let Some(next) = one.next {
        out += &format!(",\"next\":{}", number(next));
    }
    if let Some((slot, handler)) = one.from {
        out += &format!(",\"from\":[{},{}]", word(all, slot), word(all, handler));
    }
    if !one.puts.is_empty() {
        let puts = one.puts.iter().map(|(slot, handler, was)| {
            let was = was.map_or("null".into(), |was| word(all, was));
            format!("[{},{},{was}]", word(all, *slot), word(all, *handler))
        });
        out += &format!(",\"puts\":{}", list(puts));
    }
    let stretches = list(one.stretches.iter().map(|s| stretch(all, s)));
    out + &format!(",\"stretches\":{stretches}}}")
}
fn run(all: &mut Formulas, one: &Run) -> String {
    let words = |all: &mut Formulas, names: Vec<Id>| list(names.into_iter().map(|name| word(all, name)));
    let places = |all: &mut Formulas, places: &HashSet<Place>| list(places.iter().map(|at| place(all, *at)));
    let mut out = format!("{{\"from\":{},\"memory\":{}", number(one.time.0), value(all, one.memory));
    if one.time.1.is_finite() {
        out += &format!(",\"until\":{}", number(one.time.1));
    }
    if let Some(program) = one.program {
        out += &format!(",\"program\":{program}");
    }
    if let Some(pc) = one.pc {
        out += &format!(",\"pc\":{}", word(all, pc));
    }
    if let Some(table) = one.handlers {
        out += &format!(",\"table\":{}", value(all, table));
    }
    let things: Vec<(Id, Val)> =
        one.things.names.iter().filter_map(|name| Some((*name, one.things.get(*name)?))).collect();
    out += &format!(
        ",\"things\":{}",
        list(things.into_iter().map(|(name, v)| { format!("[{},{}]", word(all, name), value(all, v)) }))
    );
    out += &format!(",\"left\":{}", list(one.left.iter().map(|at| place(all, *at))));
    out += &format!(",\"outputs\":{}", list(one.outputs.iter().map(|f| told(all, *f))));
    out += &format!(",\"constants\":{}", words(all, one.constants.iter().copied().collect()));
    out += &format!(",\"unsaid\":{}", words(all, one.unsaid.iter().copied().collect()));
    out += &format!(",\"said\":{},\"named\":{}", places(all, &one.said), places(all, &one.named));
    out += &format!(",\"ahead\":{},\"entry\":{}", words(all, one.ahead.clone()), number(one.entry));
    out += &format!(",\"gave\":{},\"got\":{}", value(all, one.gave), value(all, one.got));
    if let Some(end) = one.end {
        out += &format!(",\"end\":{}", value(all, end));
    }
    if let Some(caller) = &one.caller {
        let step = caller.step.map_or("-1".into(), |step| step.to_string());
        let (run, stretch, call) = (caller.run, caller.stretch, caller.call);
        out += &format!(",\"caller\":{{\"run\":{run},\"step\":{step},\"stretch\":{stretch},\"call\":{call}");
        if let Some(callee) = caller.callee {
            out += &format!(",\"callee\":{}", value(all, callee));
        }
        if let Some((name, at)) = caller.through {
            out += &format!(",\"through\":[{},{at}]", word(all, name));
        }
        out += "}";
    }
    if let Some(values) = &one.values {
        out += &format!(",\"values\":{}", list(values.iter().map(|v| value(all, *v))));
    }
    for (name, id) in [("newest", one.newest), ("before", one.before)] {
        if let Some(id) = id {
            out += &format!(",\"{name}\":{id}");
        }
    }
    if !one.made.is_empty() {
        out += &format!(",\"madeBefore\":{}", list(one.made.iter().map(|id| id.to_string())));
    }
    let scopes = one.scopes.iter().map(|(name, scope)| format!("[{},{}]", word(all, *name), word(all, *scope)));
    out += &format!(",\"scopes\":{}", list(scopes));
    if let Some(home) = one.home {
        out += &format!(",\"home\":{}", place(all, home));
    }
    if !one.addressed.is_empty() {
        out += &format!(",\"addressed\":{}", list(one.addressed.iter().map(|n| n.to_string())));
    }
    let set_up: Vec<String> =
        one.set_up.iter().map(|(at, v)| format!("[{},{}]", place(all, *at), held(all, Some(v)))).collect();
    let variables: Vec<String> =
        one.variables.iter().map(|(name, v)| format!("[{},{}]", word(all, *name), held(all, Some(v)))).collect();
    let lists = one.lists.iter().map(|(id, of)| {
        let entries = list(of.entries.iter().map(|one| held(all, one.as_ref())));
        format!("[{id},{},{entries}]", of.is_passed)
    });
    out += &format!(",\"lists\":{}", list(lists));
    out + &format!(",\"variables\":{},\"setUp\":{}}}", list(variables), list(set_up))
}
fn held(all: &mut Formulas, one: Option<&Held>) -> String {
    one.map_or("null".into(), |one| format!("[{},{}]", value(all, one.v), one.is_said))
}
// What JavaScript puts into `beside`
fn beside(all: &mut Formulas, one: &Lifted) -> String {
    let words = |all: &mut Formulas, names: &[Id]| list(names.iter().map(|name| word(all, *name)));
    let of = &one.beside;
    let mut out = format!("{{\"onlyAdded\":{}", words(all, &of.only_added));
    out += &format!(",\"unfollowed\":{}", words(all, &of.unfollowed));
    out += &format!(",\"rewrittenBy\":{}", words(all, &of.rewritten_by));
    out += &format!(",\"strangers\":{}", list(of.strangers.iter().map(|id| id.to_string())));
    let evaluated: Vec<Id> = of.evaluated.iter().copied().collect();
    out += &format!(",\"evaluated\":{},\"isOwnPicked\":{}", words(all, &evaluated), of.is_own_picked);
    out += &format!(",\"lacks\":{}", of.lacks.as_ref().map_or("null".into(), |names| words(all, names)));
    let views = of.views.iter().map(|(id, others)| format!("[{id},{}]", list(others.iter().map(|id| id.to_string()))));
    out += &format!(",\"views\":{}", list(views));
    out += &format!(",\"counts\":[{},{},{}]", of.cut, of.total, of.read);
    let made = of.made.iter().map(|one| {
        let text = one.text.map_or("null".into(), |text| word(all, text));
        let (code, script, offset) = one.by;
        let (step, opcode, pc) = one.during;
        let (at, during) = (number(one.at), format!("{step},{},{}", word(all, opcode), number(pc)));
        let [opcode, is, name] = [value(all, one.opcode), word(all, one.code), word(all, one.name)];
        format!("[{opcode},{is},{text},{at},{code},{script},{offset},{during},{name}]")
    });
    out += &format!(",\"made\":{}", list(made));
    out + "}"
}
fn before(all: &mut Formulas, one: &Lifted) -> String {
    let names = |all: &[(&str, bool)]| list(all.iter().filter(|(_, is)| *is).map(|(name, _)| format!("\"{name}\"")));
    let mut places = Vec::new();
    let read = one
        .steps
        .iter()
        .flat_map(|step| &step.stretches)
        .flat_map(|stretch| stretch.reads.iter().map(|(place, _)| *place));
    let known: HashSet<Place> = read.chain(one.before.places.keys().copied()).collect();
    for at in &known {
        let is = [
            ("isOwn", one.before.is_own(*at)),
            ("isOfCode", one.before.is_of_code(*at)),
            ("isSaid", one.before.is_said(*at)),
            ("isChosen", one.before.is_chosen(*at)),
            ("isFixed", one.before.is_fixed(*at)),
        ];
        if is.iter().any(|(_, is)| *is) {
            places.push(format!("[{},{}]", place(all, *at), names(&is)));
        }
    }
    let objects = one.before.objects.iter().map(|(id, of)| {
        let is =
            [("made", of.is_made), ("map", of.is_empty_map), ("picked", of.is_picked), ("setUp", of.is_set_up_with)];
        format!("[{id},{},{}]", names(&is), of.passed as u8)
    });
    format!("{{\"places\":{},\"objects\":{}}}", list(places), list(objects))
}
pub fn written(all: &mut Formulas, one: &Lifted) -> String {
    let numbers = |set: &HashSet<u32>| list(set.iter().map(|n| n.to_string()));
    let named = |all: &mut Formulas, map: &HashMap<u32, Id>| {
        list(map.iter().map(|(id, name)| format!("[{id},{}]", word(all, *name))))
    };
    let mut out = format!("{{\"pausing\":{}", one.is_pausing);
    out += &format!(",\"runs\":{}", list(one.runs.iter().map(|one| run(all, one))));
    out += &format!(",\"steps\":{}", list(one.steps.iter().map(|one| step(all, one))));
    let kinds = one.kinds.iter().map(|(id, of)| format!("[{id},{},{}]", word(all, of.what), word(all, of.about)));
    out += &format!(",\"kinds\":{}", list(kinds));
    let collections = one.collections.iter().map(|(id, kind)| format!("[{id},{}]", word(all, *kind)));
    out += &format!(",\"collections\":{}", list(collections));
    out += &format!(",\"unseen\":{}", list(one.beside.unseen.iter().map(|v| value(all, *v))));
    let sets = [&one.code, &one.arrays, &one.plain, &one.copied, &one.handlers, &one.listed];
    for (name, set) in ["code", "arrays", "plain", "copied", "handlers", "listed"].iter().zip(sets) {
        out += &format!(",\"{name}\":{}", numbers(set));
    }
    let maps = [&one.sites, &one.names, &one.spoken, &one.globals];
    for (name, map) in ["sites", "names", "spoken", "globals"].iter().zip(maps) {
        out += &format!(",\"{name}\":{}", named(all, map));
    }
    for (name, map) in [("originals", &one.variables), ("makers", &one.makers)] {
        let pairs = map.iter().map(|(name, called)| format!("[{},{}]", word(all, *name), word(all, *called)));
        out += &format!(",\"{name}\":{}", list(pairs));
    }
    for (name, origin) in [("own", Origin::Own), ("workedOut", Origin::WorkedOut)] {
        let those = one.origins.iter().filter(|(_, of)| **of == origin);
        out += &format!(",\"{name}\":{}", list(those.map(|(at, _)| place(all, *at))));
    }
    let cuts = one
        .cuts
        .iter()
        .map(|cut| format!("{{\"id\":{},\"length\":{},\"text\":{}}}", cut.id, cut.length, word(all, cut.beginning)));
    out += &format!(",\"cuts\":{}", list(cuts));
    let copies = one.programs.iter().map(|copy| {
        let numbers = list(copy.numbers.iter().map(|n| value(all, Val::Number(*n))));
        format!("{{\"object\":{},\"numbers\":{numbers}}}", copy.object)
    });
    out += &format!(",\"programs\":{}", list(copies));
    let read = one.steps.iter().map(|step| step.read.map_or("null".into(), |v| value(all, v)));
    out += &format!(",\"read\":{}", list(read));
    out += &format!(",\"beside\":{}", beside(all, one));
    out += &format!(",\"before\":{}", before(all, one));
    let held = one.states.as_ref().map_or("null".into(), |held| crate::held::written(all, held));
    out + &format!(",\"held\":{held}}}")
}
fn file_of(line: &Json, name: &str) -> Told<Vec<u8>> {
    let path = line.get(name).and_then(|path| path.text()).ok_or_else(|| format!("{name} has no file"))?;
    fs::read(path.to_string()).map_err(|why| why.to_string())
}
/// The question of a lift and the steps of its trace, out of the files that a line names
pub fn files_of(line: &Json) -> Told<(Vec<u8>, Vec<u8>)> {
    Ok((file_of(line, "question")?, file_of(line, "steps")?))
}
pub fn told_all(_: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let (question, steps) = files_of(&line)?;
    SUMS.set(line.get("sums").map(|_| HashMap::new()));
    let host = &steps.as_slice();
    let found = match (line.get("tables"), line.get("whole")) {
        // The first place whose position and program are known, as the JavaScript takes it
        (Some(_), _) => c1_core::call_sites(&file_of(&line, "tables")?, &steps, &question).and_then(|places| {
            let lifts = places.iter().map(|place| c1_core::lift_at_call(&question, host, place));
            lifts.flat_map(Result::transpose).next().transpose()
        }),
        // The most used place, with one question for the whole way
        (_, Some(_)) => Whole::of(&question, host).and_then(|mut whole| {
            whole.at_position(line.get("position").and_then(Json::text).map(str::to_owned));
            whole.lift(1)
        }),
        _ => c1_core::lift(&question, host),
    };
    match found {
        Err(fault) => println!("{{\"fault\":{}}}", quoted(&fault.to_string().encode_utf16().collect::<Vec<_>>())),
        Ok(None) => println!("null"),
        Ok(Some((mut all, lifted))) => println!("{}", written(&mut all, &lifted)),
    }
    Ok(())
}
/// The text of the script with the interpreter, in a list, or why there is none
pub fn told_source(_: &mut Formulas, line: &str) -> Told<()> {
    let (question, steps) = files_of(&read_to(line, DEEPEST)?)?;
    let host = &steps.as_slice();
    let mut whole = Whole::of(&question, host).map_err(|why| why.to_string())?;
    let (_, lifted) = whole.lift(1).map_err(|why| why.to_string())?.ok_or("there is no VM")?;
    match whole.source(&lifted) {
        Ok(source) => println!("[{}]", quoted(&source)),
        Err(why) => println!("{}", quoted(&why.encode_utf16().collect::<Vec<_>>())),
    }
    Ok(())
}
