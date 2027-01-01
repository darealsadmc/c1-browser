//! c1-compare settled FILE: what places always hold, and questions that always have the same answer, for
//! test/core-settled.test.js. Every line is a program with what is known about its places.

use crate::{formula, read_to, told, Item, Json, Program, Told, DEEPEST};
use c1_core::flow::places::Places;
use c1_core::flow::settled::{settle, used_otherwise};
use c1_core::formula::builtin::has_method;
use c1_core::formula::{Formulas, F};
use c1_core::value::Val;
use std::collections::{HashMap, HashSet};

fn list<'a>(line: &'a Json, name: &str) -> &'a [Json] {
    line.get(name).and_then(Json::list).unwrap_or(&[])
}
fn pairs(all: &mut Formulas, line: &Json, name: &str) -> Told<Vec<(F, F)>> {
    let pair = |one: &Json| {
        let [a, b] = one.list().unwrap_or(&[]) else { return Err("no pair".to_owned()) };
        Ok((formula(all, a)?, formula(all, b)?))
    };
    list(line, name).iter().map(pair).collect()
}

pub fn told_all(all: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    if let Some(asked) = line.get("methods").and_then(Json::list) {
        let is_there = |one: &Json| {
            let names: Vec<&str> = one.list().unwrap_or(&[]).iter().filter_map(Json::text).collect();
            has_method(names[0], names[1])
        };
        println!("{:?}", asked.iter().map(is_there).collect::<Vec<bool>>());
        return Ok(());
    }
    let mut program = Program::read(all, &line)?;
    let live = list(&line, "live").iter().map(|f| formula(all, f)).collect::<Told<Vec<F>>>()?;
    let knows: HashMap<F, F> = pairs(all, &line, "knows")?.into_iter().collect();
    let mut objects = HashMap::new();
    for (f, id) in pairs(all, &line, "objects")? {
        objects.insert(f, Val::Object(all.as_number(id).unwrap_or(0.0) as u32));
    }
    let used = used_otherwise(all, &program.functions, &mut |_, f| objects.get(&f).copied());
    let used = used.map_or("null".to_owned(), |ids| {
        let mut ids: Vec<u32> = ids.into_iter().collect();
        ids.sort_unstable();
        format!("{ids:?}")
    });
    let mut turns = Vec::new();
    let is_settled = settle(all, &mut program.functions, &live, &mut |_, _, f| {
        turns.push(f);
        knows.get(&f).copied()
    });
    let turns: Vec<String> = turns.into_iter().map(|f| told(all, f)).collect();
    let turns = turns.join(",");
    let settled = Program::told(all, &program.functions);
    let mut left = Vec::new();
    let mut is_found = Vec::new();
    for one in &mut program.functions {
        let mut places = Places::new(all, HashSet::new(), HashSet::new(), Box::new(|_, _, _| false));
        let mut is_text = |all: &mut Formulas, f: F| matches!(all.value(f), Some(Item::Value(Val::Text(_))));
        let mut leave = |_: &mut Formulas, f: F, pc: f64| left.push((f, pc));
        is_found.push(places.without_known_methods(&mut one.blocks, &mut is_text, &mut leave));
    }
    let left: Vec<_> = left.into_iter().map(|(f, pc)| format!("[{},{pc}]", told(all, f))).collect();
    let (left, asked) = (left.join(","), Program::told(all, &program.functions));
    println!(
        "{{\"used\":{used},\"isSettled\":{is_settled},\"turns\":[{turns}],\"settled\":{settled},\"found\":{is_found:?},\"left\":[{left}],\
         \"asked\":{asked}}}"
    );
    Ok(())
}
