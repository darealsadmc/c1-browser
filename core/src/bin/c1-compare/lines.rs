//! c1-compare lines FILE: programs as lines of code, for test/core-lines.test.js. Every line is a program with the
//! names of its places and the parameters of its functions.

use crate::lifts::number;
use crate::nodes::list;
use crate::{formula, read_to, Json, Program, Told, DEEPEST};
use c1_core::decompile::lines::{lines_of, marked};
use c1_core::decompile::names::{Is, Name, Names};
use c1_core::formula::text::quoted;
use c1_core::formula::Formulas;
use c1_core::value::text_of_number;
use std::collections::HashMap;

fn named(all: &mut Formulas, line: &Json) -> Told<Names> {
    let mut names = HashMap::new();
    for one in line.get("names").and_then(Json::list).unwrap_or(&[]) {
        let Some([f, name, is, is_one]) = one.list() else { return Err("this is no name".into()) };
        let is = match is.text() {
            Some("own") => Is::Own,
            Some("list") => Is::List,
            _ => Is::Variable,
        };
        let (f, name) = (formula(all, f)?, name.text().ok_or("a name has no text")?.to_owned());
        names.insert(f, Name { nth: names.len(), name, is, f, is_one: matches!(is_one, Json::Bool(true)) });
    }
    Ok(names)
}

pub fn told_all(all: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let names = named(all, &line)?;
    let mut takes = HashMap::new();
    for one in line.get("functions").and_then(Json::list).unwrap_or(&[]) {
        let (Some(id), Some(places)) = (Program::id(all, one.get("id")), one.get("takes").and_then(Json::list)) else {
            continue;
        };
        takes.insert(id, places.iter().map(|f| formula(all, f)).collect::<Told<Vec<_>>>()?);
    }
    let shared = line.get("shared").and_then(Json::list).unwrap_or(&[]);
    let shared = shared.iter().filter_map(Json::text).map(|name| all.word(name)).collect();
    let program = Program::read(all, &line)?;
    let mut lines = lines_of(all, program.functions, &names, &takes, &shared);
    let list_of = |name: &str| line.get(name).and_then(Json::list).unwrap_or(&[]);
    let unseen = list_of("unseen").iter().filter_map(number).map(f64::to_bits).collect();
    let found: Vec<_> = list_of("found")
        .iter()
        .filter_map(|one| {
            let [name, sure, pc] = one.list()? else { return None };
            Some((name.text()?, sure.text()?, number(pc)))
        })
        .collect();
    marked(&mut lines, &found, &unseen);
    let told = lines.iter().map(|line| {
        let text = quoted(&line.text.encode_utf16().collect::<Vec<_>>());
        let pc = text_of_number(line.pc.unwrap_or(0.0));
        format!("[{text},{pc},{}]", list(line.made_of.iter().map(|pc| text_of_number(*pc))))
    });
    println!("{}", list(told));
    Ok(())
}
