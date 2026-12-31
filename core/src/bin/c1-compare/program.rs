//! c1-compare program FILE: the whole code of a program from its lift, for test/core-program.test.js. Every line is a
//! lift, what the walk could have seen before its first instruction, and the functions of the script.

use crate::frame_start::Before;
use crate::nodes::{list, sorted, value};
use crate::written::rows;
use crate::{lifts, read_to, told, Json, Told, DEEPEST};
use c1_core::decompile::program::{decompile, Program, Script, Source};
use c1_core::explain::explain;
use c1_core::flow::frames::Address;
use c1_core::formula::text::quoted;
use c1_core::formula::Formulas;
use c1_core::lifted::Id;
use c1_core::value::text_of_number;
use std::collections::HashMap;

fn quote(text: &str) -> String {
    quoted(&text.encode_utf16().collect::<Vec<_>>())
}
fn texts(all: &[String]) -> String {
    list(all.iter().map(|text| quote(text)))
}
fn numbers(all: &[f64]) -> String {
    list(all.iter().map(|n| text_of_number(*n)))
}
/// `[place, text]`: the text only if the function does the same wherever it stands, and 0 if there is none
fn scripts(line: &Json) -> HashMap<String, Json> {
    let mut found = HashMap::new();
    for one in line.get("functions").and_then(Json::list).unwrap_or(&[]) {
        if let Some([place, text]) = one.list() {
            found.insert(place.text().unwrap_or("").to_owned(), text.clone());
        }
    }
    found
}

pub fn told_all(all: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let lifted = lifts::lifted(all, &line)?;
    let others = line.get("others").and_then(Json::list).unwrap_or(&[]);
    let others = others.iter().map(|json| lifts::lifted(all, json)).collect::<Told<Vec<_>>>()?;
    let mut before = Before::read(all, &line)?;
    let scripts = scripts(&line);
    let mut function = |all: &mut Formulas, place: Id| match scripts.get(&all.written(place)) {
        Some(Json::Text(text)) => Script::Closed(String::from_utf16_lossy(&text.units())),
        Some(Json::Number(_)) | None => Script::Missing,
        Some(_) => Script::Open,
    };
    let mut explained = explain(all, &lifted);
    let mut source = Source { before: &mut before, function: &mut function };
    let program = decompile(all, &lifted, &mut explained, (0, &others), &mut source);
    let mut lines = Vec::new();
    for line in &program.lines {
        let pc = line.pc.map_or("null".into(), text_of_number);
        lines.push(format!("[{},{pc},{},{}]", quote(&line.text), numbers(&line.made_of), line.is_left_out));
    }
    let mut params = Vec::new();
    for given in &program.params {
        let f = given.f.map_or("null".into(), |f| told(all, f));
        params.push(format!("[{},{},{f}]", quote(&given.name), value(all, given.value)));
    }
    let mut names = Vec::new();
    for (f, name) in &program.names {
        names.push(format!("[{},{}]", told(all, *f), quote(&name.name)));
    }
    let keys: Vec<String> = program.keys.iter().map(|f| told(all, *f)).collect();
    let mut addresses = Vec::new();
    for address in &program.addresses {
        addresses.push(match *address {
            Address::Variable(name) => quote(&all.written(name)),
            Address::Entry(object, key) => format!("[{object},{}]", told(all, key)),
        });
    }
    let found = program.algorithms.iter().map(|one| {
        let pc = one.pc.map_or("null".into(), text_of_number);
        format!("[{},{},{pc}]", quote(&one.name), quote(one.sure.text()))
    });
    let missing: Vec<String> = program.missing.iter().map(|id| all.written(*id)).collect();
    let left_out = program.left_out.iter().map(|(check, places)| format!("[{},{}]", quote(check), numbers(places)));
    let Program { assumed, rests, functions, is_interpreter, .. } = &program;
    println!(
        "{{\"lines\":{},\"params\":{},\"names\":{},\"keys\":{},\"addresses\":{},\"algorithms\":{},\"missing\":{},\
         \"leftOut\":{},\"assumed\":{},\"rests\":{},\"functions\":{functions},\"isInterpreter\":{is_interpreter},\
         \"listing\":{}}}",
        list(lines),
        list(params),
        sorted(names),
        sorted(keys),
        list(addresses),
        list(found),
        texts(&missing),
        list(left_out),
        texts(assumed),
        texts(rests),
        rows(all, lifted.start, &program.listing),
    );
    Ok(())
}
