//! c1-compare program FILE: the whole code of a program from its lift, for test/core-program.test.js. Every line is a
//! lift, what the walk could have seen before its first instruction, and the functions of the script. `code`: the same
//! from the trace of the script on, for test/core-code.test.js.

use crate::nodes::{list, sorted, value};
use crate::written::rows;
use crate::{lifts, read_to, told, Json, Told, DEEPEST};
use c1_core::decompile::program::{decompile, Program, Script};
use c1_core::explain::explain;
use c1_core::flow::frames::Address;
use c1_core::formula::text::quoted;
use c1_core::formula::Formulas;
use c1_core::lifted::Id;
use c1_core::value::text_of_number;
use c1_core::walk::host::Host;
use c1_core::Decompiled;
use std::collections::HashMap;
use std::fs;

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
fn script_in(scripts: &HashMap<String, Json>, place: &str) -> Script {
    match scripts.get(place) {
        Some(Json::Text(text)) => Script::Closed(String::from_utf16_lossy(&text.units())),
        Some(Json::Number(_)) | None => Script::Missing,
        Some(_) => Script::Open,
    }
}

pub fn told_all(all: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let lifted = lifts::lifted(all, &line)?;
    let others = line.get("others").and_then(Json::list).unwrap_or(&[]);
    let others = others.iter().map(|json| lifts::lifted(all, json)).collect::<Told<Vec<_>>>()?;
    let scripts = scripts(&line);
    let mut function = |all: &mut Formulas, place: Id| script_in(&scripts, &all.written(place));
    let mut explained = explain(all, &lifted);
    let program = decompile(all, &lifted, &mut explained, (0, &others), &mut function);
    println!("{}", written(all, &program, lifted.start));
    Ok(())
}
fn written(all: &mut Formulas, program: &Program, start: Id) -> String {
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
    let Program { assumed, rests, functions, is_interpreter, .. } = program;
    format!(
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
        rows(all, start, &program.listing),
    )
}

/// The steps of a trace, and the functions of its script
struct Trace {
    steps: Vec<u8>,
    scripts: HashMap<String, Json>,
}
impl Host for Trace {
    fn read(&self, at: usize, to: &mut [u8]) {
        to.copy_from_slice(&self.steps[at..at + to.len()]);
    }
    fn goes_on(&self, _: u32, _: usize, _: u64) -> bool {
        true
    }
    fn script(&self, place: &str) -> Script {
        script_in(&self.scripts, place)
    }
}
/// The same from the trace on. Each line names the files with the question and the steps.
pub fn told_code(_: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let read = |name: &str| {
        let path = line.get(name).and_then(Json::text).ok_or_else(|| format!("{name} has no file"))?;
        fs::read(path.to_string()).map_err(|why| why.to_string())
    };
    let (question, host) = (read("question")?, Trace { steps: read("steps")?, scripts: scripts(&line) });
    match c1_core::program(&question, &host) {
        Err(fault) => println!("{{\"fault\":{}}}", quote(&fault.to_string())),
        Ok(None) => println!("null"),
        Ok(Some(Decompiled { mut all, lifted, program })) => println!("{}", written(&mut all, &program, lifted.start)),
    }
    Ok(())
}
