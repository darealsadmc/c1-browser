//! c1-compare said FILE: what a program and its interpreter say before the first instruction runs, for
//! test/core-said.test.js. Every line is a lift, another one of the same function, and the places to ask for.

use crate::nodes::{list, sorted, value};
use crate::{formula, lifts, name_of, read_to, told, Json, Told, DEEPEST};
use c1_core::explain::explain;
use c1_core::flow::carried::Says;
use c1_core::formula::text::quoted;
use c1_core::formula::{Formulas, F};
use c1_core::instructions::beginning::Beginning;
use c1_core::instructions::guests::AllGuests;
use c1_core::instructions::instructions_of;
use c1_core::instructions::said::{Elsewhere, ProgramSays, Taken, Targets};
use c1_core::lifted::Id;
use c1_core::value::Val;
use std::collections::HashSet;

fn asked(all: &mut Formulas, line: &Json, name: &str) -> Told<Vec<F>> {
    line.get(name).and_then(Json::list).unwrap_or(&[]).iter().map(|f| formula(all, f)).collect()
}
fn quote(text: &str) -> String {
    quoted(&text.encode_utf16().collect::<Vec<u16>>())
}

pub fn told_all(all: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let lifted = lifts::lifted(all, &line)?;
    let other = line.get("other").map(|json| lifts::lifted(all, json)).transpose()?;
    let mut explained = explain(all, &lifted);
    let guests = AllGuests::new(all, &lifted);
    let made = instructions_of(all, &lifted, &mut explained, &guests.all[guests.of[0]].runs);
    let mut elsewhere = Vec::new();
    if let Some(other) = &other {
        let others = AllGuests::new(all, other);
        for (n, run) in other.runs.iter().enumerate() {
            if run.caller.is_none() && run.entry.to_bits() == lifted.runs[0].entry.to_bits() {
                elsewhere.push(Elsewhere { lifted: other, start: Beginning::of(all, other, &others.order, n) });
            }
        }
    }
    let targets = Targets::of(all, made.explained, &made.fixed);
    let mut taken = Taken::default();
    let mut always = Vec::new();
    for f in asked(all, &line, "asked")? {
        let known = made.fixed.always(all, f, (&targets, &elsewhere), &mut |_, _| None, &mut taken);
        let list = all.part(f, 0).is_some_and(|list| targets.is_changing(all, &made.fixed, list));
        let known = known.map_or("null".to_owned(), |known| told(all, known));
        always.push(format!("[{known},{list}]"));
    }
    let own: HashSet<F> = asked(all, &line, "isOwn")?.into_iter().collect();
    let ahead = made.fixed.read_ahead(all, &|_, f| own.contains(&f));
    let ahead: Vec<_> = ahead
        .into_iter()
        .map(|(name, v)| format!("[{},{}]", quoted(&name_of(all, name)), value(all, Some(v))))
        .collect();
    let mut says = ProgramSays::new(&made.fixed);
    let names: Vec<Id> = line
        .get("variables")
        .and_then(Json::list)
        .unwrap_or(&[])
        .iter()
        .filter_map(|name| Some(all.word(name.text()?)))
        .collect();
    let mut said = Vec::new();
    for name in names {
        let (variable, object) = (says.variable(all, name), says.object(all, name));
        said.push(format!("[{},{}]", value(all, variable), value(all, object)));
    }
    let program = lifted.runs[made.fixed.starts[0].run].memory;
    let mut read = Vec::new();
    for key in 0..60 {
        let entry = says.read(all, program, Val::Number(f64::from(key)));
        read.push(value(all, entry));
    }
    let assumed = taken.assumed.iter().map(|(check, is)| format!("[{},{}]", quote(check), quote(is)));
    println!(
        "{{\"always\":{},\"assumed\":{},\"rests\":{},\"ahead\":{},\"said\":{},\"read\":{}}}",
        list(always),
        list(assumed),
        list(taken.rests.iter().map(|check| quote(check))),
        sorted(ahead),
        list(said),
        list(read)
    );
    Ok(())
}
