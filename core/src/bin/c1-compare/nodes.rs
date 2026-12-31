//! c1-compare instructions FILE: what each address of a program did, for test/core-instructions.test.js. Every line is a
//! lift with `asks`, the runs that are asked for.

use crate::{lifts, name_of, read_to, told, Told, DEEPEST};
use c1_core::explain::explain;
use c1_core::formula::kind::Kind;
use c1_core::formula::text::quoted;
use c1_core::formula::{Formulas, F};
use c1_core::instructions::{instructions_of, Instructions, Known, NodeId, Spot};
use c1_core::ir::json::Json;
use c1_core::loops::{Ends, Tables, To};
use c1_core::value::{text_of_number, Val};
use std::collections::HashMap;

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
pub fn told_all(all: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let lifted = lifts::lifted(all, &line)?;
    let asks: Vec<usize> =
        line.get("asks").and_then(Json::list).unwrap_or(&[]).iter().filter_map(|n| Some(n.count()? as usize)).collect();
    let mut explained = explain(all, &lifted);
    let mut made = instructions_of(all, &lifted, &mut explained, &asks);
    let answers = answers(all, &mut made, lifted.start);
    let nodes: Vec<_> = made.order.iter().map(|id| node(all, &made, *id, lifted.start)).collect();
    let mut found = Vec::new();
    for start in &made.fixed.starts {
        found.push(format!("[{},{},{}]", start.run, start.initial.places.len(), start.written.len()));
    }
    println!("{{{answers},\"nodes\":{},\"starts\":{}}}", list(nodes), list(found));
    Ok(())
}
