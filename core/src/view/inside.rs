//! What a VM and the program of one of its runs are made of, for whoever holds them against known answers: the
//! instructions that ran, the listing as code, and the values that the program began with. bench/benchmark and
//! bench/language do that.
//!
//! A value is written as it is where JSON has a word for it. Others are `{"u":0}` for undefined, `{"n":"NaN"}` for a
//! number, `{"b":"12"}` for a BigInt, `{"o":5,"what":"Array","about":"9"}` for object 5 with its kind, and the length
//! of a list, the kind of the numbers of a typed one or the name of a function, `{"c":5,"length":9000,"about":"ab"}`
//! for text 5 of which the recording only has the beginning, and `{"x":0}` for what is not known. An object that the
//! program made as a `Map` or its like has that in `collection`.

use super::opcodes::told_opcode;
use super::out::{Out, Record};
use crate::decompile::program::Program;
use crate::explain::{Explained, Way};
use crate::formula::{Formulas, Item, F};
use crate::lifted::{Ends, Id, Key, Lifted, Place};
use crate::value::{text_of_number, CutText, Val};
use std::collections::HashMap;

fn value(all: &mut Formulas, v: Val) -> Out {
    let text = |name: &'static str, text: String| Record::default().with(name, text).into();
    let number = |name: &'static str, n: u32| Record::default().with(name, f64::from(n)).into();
    match v {
        Val::Null => Out::Null,
        Val::Bool(is) => is.into(),
        Val::Number(n) if n == 0.0 && n.is_sign_negative() => text("n", "-0".into()),
        Val::Number(n) if !n.is_finite() => text("n", text_of_number(n)),
        Val::Number(n) => n.into(),
        Val::Text(text) => all.texts.units(text).to_vec().into(),
        Val::BigInt(n) => text("b", all.texts.big_of(n).text()),
        Val::Object(id) => number("o", id),
        Val::Cut(id) => number("c", id),
        Val::Undefined => number("u", 0),
        Val::Other | Val::Thing(_) => number("x", 0),
    }
}
fn formula(all: &mut Formulas, f: F) -> Out {
    let mut out: Vec<Out> = vec![all.kind(f).name().into()];
    for item in all.items(f).to_vec() {
        out.push(match item {
            Item::Formula(part) => formula(all, part),
            Item::Value(v) => value(all, v),
            Item::BigInt(digits) => Record::default().with("b", all.written(digits)).into(),
        });
    }
    Out::List(out)
}
fn place_units(all: &mut Formulas, place: Place) -> Vec<u16> {
    let (id, key) = match place {
        Place::Variable(name) | Place::Named(name) => return all.texts.units(name).to_vec(),
        Place::Entry(id, key) => (id, key),
    };
    let mut units: Vec<u16> = format!("{id}.").encode_utf16().collect();
    match key {
        Key::Index(n) => units.extend(n.to_string().encode_utf16()),
        Key::Name(name) => units.extend(all.texts.units(name)),
    }
    units
}

/// The same with what the recording says of an object
fn held(all: &mut Formulas, lifted: &Lifted, v: Val) -> Out {
    match v {
        Val::Object(id) => {
            let of = Record::default().with("o", f64::from(id));
            let Some(kind) = lifted.kinds.get(&id) else { return of.into() };
            let mut text = |text: Id| all.texts.units(text).to_vec();
            let collection = lifted.collections.get(&id).map(|kind| text(*kind));
            of.with("what", text(kind.what)).with("about", text(kind.about)).with_some("collection", collection).into()
        }
        Val::Cut(id) => {
            let Ok(n) = lifted.cuts.binary_search_by_key(&u64::from(id), |one| one.id) else { return value(all, v) };
            let CutText { length, beginning, .. } = lifted.cuts[n];
            let of = Record::default().with("c", f64::from(id)).with("length", length as f64);
            of.with("about", all.texts.units(beginning).to_vec()).into()
        }
        _ => value(all, v),
    }
}

/// `[address, opcode, run]` of each step. An opcode whose handler was replaced is `9'1`, and the number that the program
/// has stands behind it.
fn steps(all: &mut Formulas, lifted: &Lifted) -> Out {
    let (mut out, mut names) = (Vec::new(), HashMap::new());
    for step in &lifted.steps {
        let own = value(all, step.opcode);
        let kind = names.entry(step.kind).or_insert_with(|| told_opcode(all, &[lifted], step.kind)).clone();
        let is_it = matches!((&kind, step.opcode), (Out::Number(_), Val::Number(_)));
        let mut one = vec![step.pc.into(), kind, step.run.into()];
        if !is_it {
            one.push(own);
        }
        out.push(Out::List(one));
    }
    Out::List(out)
}
pub fn told(all: &mut Formulas, lifted: &Lifted, explained: &Explained, program: &Program) -> Out {
    let mut listing = Vec::new();
    for row in &program.listing {
        let ways = row.ways.iter().map(|way| {
            let calls = Out::list(way.calls.iter().map(|call| &call[..]));
            let does = Record::default().with("when", &way.when[..]).with("calls", calls).with("does", &way.does[..]);
            does.with_some("go", way.go.as_deref()).with("ran", way.ran)
        });
        let about = Record::default().with("id", &row.name[..]).with("pc", row.pc);
        let about = about.with("opcode", told_opcode(all, &[lifted], row.opcode));
        listing.push(about.with("explained", row.goes.is_none()).with("ways", Out::list(ways)));
    }
    let mut params = Vec::new();
    for one in &program.params {
        let v = held(all, lifted, one.value.unwrap_or(Val::Other));
        let f = one.f.map(|f| formula(all, f));
        params.push(Record::default().with("name", &one.name[..]).with_some("f", f).with("value", v));
    }
    let (mut variables, mut cells) = (Vec::new(), Vec::new());
    for place in &program.start.order {
        let Some(v) = program.start.initial.places.get(place) else { continue };
        let one = vec![place_units(all, *place).into(), held(all, lifted, *v)];
        if matches!(place, Place::Variable(_)) { &mut variables } else { &mut cells }.push(Out::List(one));
    }
    let memory: Vec<Out> = lifted.runs.iter().map(|run| held(all, lifted, run.memory)).collect();
    let mut globals: Vec<_> = lifted.globals.iter().collect();
    globals.sort_unstable();
    let globals = globals
        .into_iter()
        .map(|(id, name)| Out::List(vec![f64::from(*id).into(), all.texts.units(*name).to_vec().into()]));
    let globals = Out::list(globals.collect::<Vec<_>>());
    let is_known = explained.opcodes.iter().filter(|o| o.is_explained).count();
    Record::default()
        .with("stepsExplained", explained.steps_explained)
        .with("opcodes", explained.opcodes.len())
        .with("explained", is_known)
        .with("steps", steps(all, lifted))
        .with("memory", Out::List(memory))
        .with("listing", Out::list(listing))
        .with("params", Out::list(params))
        .with("variables", Out::List(variables))
        .with("cells", Out::List(cells))
        .with("globals", globals)
        .into()
}

fn way(all: &mut Formulas, w: &Way) -> Record {
    let conditions: Vec<Out> =
        w.conditions.iter().map(|(f, answer)| Out::List(vec![formula(all, *f), (*answer).into()])).collect();
    let mut effects = Vec::new();
    for e in &w.effects {
        let target = e.target.map(|(object, key)| Out::List(vec![formula(all, object), formula(all, key)]));
        effects.push(Out::List(vec![target.into(), formula(all, e.f)]));
    }
    let calls: Vec<Out> = w.calls.iter().map(|f| formula(all, *f)).collect();
    let ends: Out = match w.ends {
        Ends::Returns(f) => Record::default().with("returns", formula(all, f)).into(),
        Ends::Loop(name) => all.written(name).into(),
        Ends::Open => Out::Null,
    };
    Record::default()
        .with("proven", w.is_proven)
        .with("conditions", Out::List(conditions))
        .with("effects", Out::List(effects))
        .with("calls", Out::List(calls))
        .with("next", w.next.map(|f| formula(all, f)))
        .with("ends", ends)
}
/// What each opcode does as formulas, `["+", ["var", "r1"], ["num", 2]]`: `[opcode, [[beginning, ways]]]`
pub fn formulas(all: &mut Formulas, lifted: &Lifted, explained: &Explained) -> Out {
    let mut opcodes = Vec::new();
    for o in &explained.opcodes {
        let mut blocks = Vec::new();
        for (at, ways) in &o.blocks {
            let ways: Vec<Record> = ways.iter().map(|w| way(all, w)).collect();
            blocks.push(Out::List(vec![all.written(*at).into(), Out::list(ways)]));
        }
        opcodes.push(Out::List(vec![told_opcode(all, &[lifted], o.opcode), Out::List(blocks)]));
    }
    Out::List(opcodes)
}
