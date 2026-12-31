//! c1-compare instructions FILE: what each address of a program did, for test/core-instructions.test.js. Every line is a
//! lift with `asks`, the runs that are asked for.

use crate::{lifts, name_of, read_to, told, Told, DEEPEST};
use c1_core::explain::explain;
use c1_core::formula::kind::Kind;
use c1_core::formula::text::{quoted, NoNames};
use c1_core::formula::{Formulas, Item, F};
use c1_core::instructions::block::{About, Called, End, Go, Guests, Way, Written};
use c1_core::instructions::functions::address_lists;
use c1_core::instructions::scopes::name_scopes;
use c1_core::instructions::{instructions_of, Instructions, Known, Node, NodeId, Spot, WayId};
use c1_core::ir::json::Json;
use c1_core::lifted::Lifted;
use c1_core::loops::{Ends, Tables, To};
use c1_core::value::{text_of_number, Val};
use std::collections::{HashMap, HashSet};

/// A value as test/told-lifts.js writes it
fn value(all: &mut Formulas, v: Option<Val>) -> String {
    match v {
        None => "\"?\"".into(),
        Some(Val::Other) => "{\"x\":0}".into(),
        Some(Val::Object(id)) => format!("{{\"o\":{id}}}"),
        Some(Val::Cut(id)) => format!("{{\"c\":{id}}}"),
        Some(v) => {
            let f = all.constant(v);
            let text = told(all, f);
            text.trim_start_matches("[\"num\",").trim_end_matches(']').to_owned()
        }
    }
}
fn list(all: impl IntoIterator<Item = String>) -> String {
    format!("[{}]", all.into_iter().collect::<Vec<_>>().join(","))
}
fn sorted(all: impl IntoIterator<Item = String>) -> String {
    let mut all: Vec<String> = all.into_iter().collect();
    all.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    list(all)
}
fn spot(spot: Spot) -> String {
    let pc = text_of_number(f64::from_bits(spot.pc));
    if spot.version == 0 {
        pc
    } else {
        format!("{pc}'{}", spot.version)
    }
}
fn ends(all: &mut Formulas, ends: Ends) -> String {
    match ends {
        Ends::Loop(at) => quoted(&name_of(all, at)),
        Ends::Returns(f) => format!("[{}]", told(all, f)),
        Ends::Open => "null".into(),
    }
}
fn way(all: &mut Formulas, w: &Known) -> String {
    let maybe = |all: &mut Formulas, f: Option<F>| f.map_or("null".to_owned(), |f| told(all, f));
    let asked: Vec<_> =
        w.way.conditions.iter().map(|c| format!("[{},{},{}]", told(all, c.f), c.answer, c.is_place)).collect();
    let split: Vec<_> = w.split.iter().map(|(f, answer)| format!("[{},{answer}]", told(all, *f))).collect();
    let mut effects = Vec::new();
    for e in &w.way.effects {
        let to = match e.to {
            To::Entry(object, key) => format!("[{},{}]", told(all, object), told(all, key)),
            To::Variable(name) => quoted(&name_of(all, name)),
        };
        let low = e.low.map_or("null".into(), text_of_number);
        effects.push(format!("[{to},{},{},{},{low},{}]", told(all, e.f), e.since, e.is_handler, e.is_seen));
    }
    let mut calls = Vec::new();
    for call in &w.way.calls {
        let place = call.place.map_or("null".into(), |place| quoted(&name_of(all, place)));
        calls.push(format!("[{},{place}]", told(all, call.f)));
    }
    let parts = [
        quoted(&name_of(all, w.path)),
        list(asked),
        list(split),
        list(effects),
        list(calls),
        maybe(all, w.way.next),
        ends(all, w.way.ends),
        maybe(all, w.way.here),
        w.way.is_proven.to_string(),
        w.was_recorded.to_string(),
    ];
    list(parts)
}
fn node(all: &mut Formulas, made: &Instructions, id: NodeId, start: u32) -> String {
    let n = &made.nodes[&id];
    let at =
        if id.at == start { String::new() } else { format!("@{}", String::from_utf16_lossy(&name_of(all, id.at))) };
    let held = |all: &mut Formulas, held: &HashMap<F, Option<Val>>| {
        let each: Vec<_> = held.iter().map(|(f, v)| format!("[{},{}]", told(all, *f), value(all, *v))).collect();
        sorted(each)
    };
    let names = |all: &mut Formulas, names: &[u32]| {
        let names: Vec<_> = names.iter().map(|name| quoted(&name_of(all, *name))).collect();
        sorted(names)
    };
    let next =
        n.ways.iter().map(|w| n.next.get(w).map_or("null".into(), |ids| list(ids.iter().map(|id| quoted_spot(*id)))));
    let mut pointers = Vec::new();
    for (f, values) in &n.pointers {
        let values: Vec<_> = values.iter().map(|v| value(all, *v)).collect();
        pointers.push(format!("[{},{}]", told(all, *f), list(values)));
    }
    let mut handlers = Vec::new();
    for (place, handler) in n.handlers.iter().flatten() {
        let handler = handler.map_or("\"?\"".into(), |handler| quoted(&name_of(all, handler)));
        handlers.push(format!("[{},{handler}]", quoted(&name_of(all, *place))));
    }
    let mut bytes = Vec::new();
    for (address, v) in &n.bytes {
        bytes.push(format!("[{address},{}]", value(all, Some(*v))));
    }
    let ways: Vec<_> = n.ways.iter().map(|w| way(all, &made.ways[*w])).collect();
    let seen = n.ways.iter().map(|w| n.seen.contains(w).to_string());
    let gone = n.unexplained.as_ref().map(|went| list(went.iter().map(|id| quoted_spot(*id))));
    let parts = [
        format!("\"{}{at}\"", spot(id.spot)),
        quoted(&name_of(all, n.kind)),
        n.count.to_string(),
        list(ways),
        list(seen),
        list(next),
        n.here.map_or("null".into(), text_of_number),
        held(all, &n.operands),
        if made.is_text() { "null".into() } else { sorted(bytes) },
        sorted(pointers),
        held(all, &n.holds),
        held(all, &n.key),
        names(all, &n.leads),
        names(all, &n.several),
        sorted(handlers),
        gone.unwrap_or("null".into()),
    ];
    list(parts)
}
fn quoted_spot(id: Spot) -> String {
    format!("\"{}\"", spot(id))
}
/// What `fixed` and `live` answer about the formulas of all ways. The decompiler asks them later.
fn answers(all: &mut Formulas, made: &mut Instructions, start: u32) -> String {
    let mut formulas: HashMap<String, F> = HashMap::new();
    let mut places = Vec::new();
    for id in made.order.clone() {
        for n in made.nodes[&id].ways.clone() {
            let known = made.ways[n].clone();
            let w = &known.way;
            let mut those: Vec<F> = w.conditions.iter().map(|asked| asked.f).collect();
            those.extend(w.calls.iter().map(|call| call.f).chain(w.next));
            those.extend(if let Ends::Returns(f) = w.ends { Some(f) } else { None });
            for e in &w.effects {
                those.push(e.f);
                those.extend(if let To::Entry(object, key) = e.to { vec![object, key] } else { Vec::new() });
            }
            let within: Vec<F> = those.into_iter().flat_map(|f| all.within(f)).collect();
            for g in within {
                formulas.insert(told(all, g), g);
            }
            let asked: Vec<_> =
                w.conditions.iter().map(|asked| made.fixed.asks_for_place(all, asked.f, &known).to_string()).collect();
            places.push(list(asked));
        }
    }
    let mut formulas: Vec<(String, F)> = formulas.into_iter().collect();
    formulas.sort_by(|(a, _), (b, _)| a.encode_utf16().cmp(b.encode_utf16()));
    let (mut each, mut set) = (Vec::new(), Vec::new());
    for (text, f) in &formulas {
        let (f, fixed) = (*f, &mut made.fixed);
        let is_set = fixed.is_set(all, f);
        if is_set && set.len() < 12 {
            set.push(f);
        }
        let is =
            [is_set, fixed.is_kept(all, f), fixed.is_array(all, f), fixed.was_listed(all, f), fixed.is_table(all, f)];
        let is_asking = matches!(
            all.kind(f),
            Kind::LESS | Kind::MORE | Kind::AT_MOST | Kind::AT_LEAST | Kind::EQUAL | Kind::SAME | Kind::NOT
        );
        let own = if is_asking { fixed.asks_for_own_place(all, f).to_string() } else { "null".into() };
        each.push(format!("[{text},{},{own}]", is.map(|is| is.to_string()).join(",")));
    }
    let mut apart = Vec::new();
    for a in &set {
        apart.push(list(set.iter().map(|b| made.fixed.is_apart(all, *a, *b).to_string()).collect::<Vec<_>>()));
    }
    let mut read = Vec::new();
    for id in made.order.clone().into_iter().filter(|id| id.at == start) {
        let (pc, operands) = (made.nodes[&id].pc, made.nodes[&id].operands.keys().copied().collect::<Vec<_>>());
        for f in operands {
            if made.is_live(all, f, id) {
                let now = made.live.as_read(all, f, pc, &|at| made.byte_at(at));
                let now = now.map_or("null".into(), |now| told(all, now));
                read.push(format!("[\"{}\",{},{now}]", spot(id.spot), told(all, f)));
            }
        }
    }
    let bytes: Vec<_> = (0..60).map(|at| value(all, made.byte_at(f64::from(at)))).collect();
    let (each, apart, places) = (list(each), list(apart), list(places));
    format!("\"all\":{each},\"apart\":{apart},\"places\":{places},\"bytes\":{},\"read\":{}", list(bytes), sorted(read))
}
fn end_told(all: &mut Formulas, start: u32, end: &End) -> String {
    let id = |all: &mut Formulas, id: &NodeId| {
        let at =
            if id.at == start { String::new() } else { format!("@{}", String::from_utf16_lossy(&name_of(all, id.at))) };
        format!("\"{}{at}\"", id.spot)
    };
    let called = |call: &Option<Spot>| call.map_or("null".into(), quoted_spot);
    let words = |text: &str| quoted(&text.encode_utf16().collect::<Vec<_>>());
    match end {
        End::Returns { f, is_left } => format!("{{\"returns\":{},\"isLeft\":{is_left}}}", told(all, *f)),
        End::Go { to: Go::Node(to), call } => format!("{{\"go\":{},\"call\":{}}}", id(all, to), called(call)),
        End::Go { to: Go::Value(f), call } => {
            let v = all.part(*f, 0).map_or_else(|| all.value(*f), |_| None);
            let text = if let Some(Item::Value(v)) = v { all.texts.text_of(v) } else { 0 };
            format!("{{\"go\":{},\"call\":{}}}", quoted(&name_of(all, text)), called(call))
        }
        End::Stop { why, call } => format!("{{\"stop\":{},\"call\":{}}}", words(why), called(call)),
        End::Back => "{\"back\":true}".into(),
        End::Choice { test, yes, no } => {
            let (test, yes, no) = (told(all, *test), id(all, yes), end_told(all, start, no));
            format!("{{\"test\":{test},\"yes\":{yes},\"no\":{no}}}")
        }
    }
}
fn guests(all: &mut Formulas, line: &Json) -> Told<Guests> {
    let mut found = Guests::default();
    for one in line.get("guests").and_then(Json::list).unwrap_or(&[]) {
        let Some([Json::Number(pc), made, called]) = one.list() else { return Err("a guest is nowhere".into()) };
        let word = |all: &mut Formulas, json: Option<&Json>| json.and_then(Json::text).map(|text| all.word(text));
        for pair in made.list().unwrap_or(&[]).iter().filter_map(Json::list) {
            if let (Some(code), Some(name)) = (word(all, pair.first()), word(all, pair.get(1))) {
                found.made.entry(pc.to_bits()).or_default().insert(code, name);
            }
        }
        for pair in called.list().unwrap_or(&[]).iter().filter_map(Json::list) {
            let (Some(place), Some(what)) = (word(all, pair.first()), pair.get(1)) else { continue };
            let is = |name| matches!(what.get(name), Some(Json::Bool(true)));
            let through = what.get("through").and_then(Json::list);
            let through = through.and_then(|t| Some((word(all, t.first())?, t.get(1)?.count()? as usize)));
            let name = word(all, what.get("name"));
            let one = Called { name, needs_self: is("self"), is_direct: is("isDirect"), through };
            found.called.entry(pc.to_bits()).or_default().insert(place, one);
        }
    }
    Ok(found)
}
fn ways_of(all: &mut Formulas, start: u32, numbers: &[WayId], ways_there: &[Way]) -> String {
    let mut ways = Vec::new();
    for w in ways_there {
        let asked: Vec<_> = w.conditions.iter().map(|(f, answer)| format!("[{},{answer}]", told(all, *f))).collect();
        let mut effects = Vec::new();
        for e in &w.effects {
            let low = e.low.filter(|low| *low != 0.0).map_or("null".into(), text_of_number);
            let (to, f) = (told(all, e.to), told(all, e.f));
            effects.push(format!("[{to},{f},{},{},{},{low}]", e.since, e.is_handler, e.is_seen));
        }
        let calls: Vec<_> = w.calls.iter().map(|f| told(all, *f)).collect();
        let mut cuts: Vec<usize> = w.cuts.iter().copied().collect();
        cuts.sort_unstable();
        let number = numbers.iter().position(|n| *n == w.way).map_or("-1".into(), |n| n.to_string());
        ways.push(list([
            list(asked),
            list(effects),
            end_told(all, start, &w.end),
            number,
            list(calls),
            list(cuts.iter().map(usize::to_string)),
            w.is_seen.to_string(),
        ]));
    }
    list(ways)
}
/// What block_of() makes of all instructions, and the functions of the program
fn blocks(all: &mut Formulas, made: &mut Instructions, given: (&Lifted, &HashSet<F>, &Guests)) -> String {
    let (lifted, address_lists, guests) = given;
    let operands = &made.explained.operands;
    let is_same = |n: &Node, p: F| n.pointers.iter().any(|(f, v)| *f == p && v.len() == 1 && v[0].is_some());
    let fixed: Vec<F> = made.pointers.iter().copied().filter(|p| made.nodes.values().all(|n| is_same(n, *p))).collect();
    let functions = made.functions(all, &lifted.steps, operands);
    let nowhere = HashSet::new();
    let lists = if functions.is_some() { address_lists } else { &nowhere };
    let outputs = &lifted.runs[made.fixed.starts[0].run].outputs;
    let about = About { operands, fixed: &fixed, functions: functions.as_ref(), lists, guests, outputs };
    let (mut each, mut written) = (Vec::new(), Vec::new());
    for id in made.order.clone() {
        let Some(b) = made.block_of(all, id, &about) else { continue };
        let numbers = made.nodes[&id].ways.clone();
        let ways = ways_of(all, lifted.start, &numbers, &b.ways);
        let mut left = Vec::new();
        for one in &b.left_out {
            let text = all.text(one.f, &NoNames).unwrap_or_default();
            let text = if one.answer { text } else { format!("!({text})") };
            let text = quoted(&text.encode_utf16().collect::<Vec<_>>());
            left.push(format!("[{text},{},{}]", text_of_number(one.pc), one.is_sure));
        }
        let unexplained = b.unexplained.as_ref().map(|(opcode, went)| {
            format!("[{},{}]", value(all, Some(*opcode)), list(went.iter().map(|id| quoted_spot(*id))))
        });
        let node = end_told(all, lifted.start, &End::Go { to: Go::Node(id), call: None });
        let id = node.trim_start_matches("{\"go\":").trim_end_matches(",\"call\":null}").to_owned();
        each.push(list([id, b.count.to_string(), ways, list(left), unexplained.unwrap_or("null".into())]));
        written.push(b);
    }
    let told_functions = functions.as_ref().map(|functions| {
        let node = |all: &mut Formulas, id: &NodeId| {
            let text = end_told(all, lifted.start, &End::Go { to: Go::Node(*id), call: None });
            text.trim_start_matches("{\"go\":").trim_end_matches(",\"call\":null}").to_owned()
        };
        let mut calls = Vec::new();
        for (id, call) in &functions.calls {
            let to = call.to.map_or("null".into(), quoted_spot);
            calls.push(format!("[{},{to},{}]", node(all, id), call.back.map_or("null".into(), text_of_number)));
        }
        let returns: Vec<_> = functions.returns.iter().map(|id| node(all, id)).collect();
        let from: Vec<_> = functions.from.iter().map(|f| told(all, *f)).collect();
        list([sorted(calls), sorted(returns), sorted(from)])
    });
    let lists: Vec<_> = lists.iter().map(|f| told(all, *f)).collect();
    let told_functions = told_functions.unwrap_or("null".into());
    let scopes = scopes(all, made, &mut written, lifted.start);
    let (each, lists) = (list(each), sorted(lists));
    format!("\"blocks\":{each},\"functions\":{told_functions},\"lists\":{lists},\"scopes\":{scopes}")
}
/// The names of the scopes that there are copies of, and what else can reach those
fn scopes(all: &mut Formulas, made: &mut Instructions, written: &mut [Written], start: u32) -> String {
    let Some(reached) = name_scopes(all, written, &mut made.fixed) else { return "null".into() };
    let effects = written.iter().flat_map(|b| &b.ways).flat_map(|w| &w.effects);
    let mut parts = Vec::new();
    for f in effects.flat_map(|e| [e.to, e.f]).flat_map(|f| all.walk(f)) {
        if !parts.contains(&f) {
            parts.push(f);
        }
    }
    let mut out = Vec::new();
    for f in parts {
        if reached.is_out(all, &made.fixed, f) {
            out.push(told(all, f));
        }
    }
    let mut registers = Vec::new();
    for (name, (number, level)) in made.fixed.registers() {
        let number = number.map_or("null".into(), text_of_number);
        registers.push(format!("[{},{number},{level}]", quoted(&name_of(all, *name))));
    }
    let named: Vec<_> = written.iter().map(|b| ways_of(all, start, &made.nodes[&b.id].ways, &b.ways)).collect();
    format!("[{},{},{},{}]", reached.is_sure(), sorted(out), sorted(registers), list(named))
}
pub fn told_all(all: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let lifted = lifts::lifted(all, &line)?;
    let asks: Vec<usize> =
        line.get("asks").and_then(Json::list).unwrap_or(&[]).iter().filter_map(|n| Some(n.count()? as usize)).collect();
    let mut explained = explain(all, &lifted);
    let guests = guests(all, &line)?;
    let address_lists = address_lists(all, &explained);
    let mut made = instructions_of(all, &lifted, &mut explained, &asks);
    let answers = answers(all, &mut made, lifted.start);
    let nodes: Vec<_> = made.order.iter().map(|id| node(all, &made, *id, lifted.start)).collect();
    let mut found = Vec::new();
    for start in &made.fixed.starts {
        found.push(format!("[{},{},{}]", start.run, start.initial.places.len(), start.written.len()));
    }
    let blocks = blocks(all, &mut made, (&lifted, &address_lists, &guests));
    println!("{{{answers},\"nodes\":{},\"starts\":{},{blocks}}}", list(nodes), list(found));
    Ok(())
}
