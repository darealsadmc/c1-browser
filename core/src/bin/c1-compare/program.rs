//! c1-compare program FILE: the whole code of a program from its lift, for test/core-program.test.js. Every line is a
//! lift, what the walk could have seen before its first instruction, and the functions of the script. `code`: the same
//! from the trace of the script on, for test/core-code.test.js.

use crate::lifts::of;
use crate::nodes::{list, sorted, value};
use crate::whole::files_of;
use crate::written::rows;
use crate::{lifts, read_to, told, Json, Told, DEEPEST};
use c1_core::decompile::of_script::{is_closed, text_of, Script};
use c1_core::decompile::program::{decompile, Program};
use c1_core::explain::explain;
use c1_core::flow::frames::Address;
use c1_core::formula::text::quoted;
use c1_core::formula::Formulas;
use c1_core::lifted::Id;
use c1_core::value::text_of_number;
use c1_core::walk::host::Host;
use c1_core::Decompiled;
use std::collections::HashMap;
use std::rc::Rc;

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
pub fn scripts(line: &Json) -> HashMap<String, Json> {
    let mut found = HashMap::new();
    for one in line.get("functions").and_then(Json::list).unwrap_or(&[]) {
        if let Some([place, text]) = one.list() {
            found.insert(place.text().unwrap_or("").to_owned(), text.clone());
        }
    }
    found
}
pub fn script_in(scripts: &HashMap<String, Json>, place: &str) -> Script {
    match scripts.get(place) {
        Some(Json::Text(text)) => Script::Closed(text.units()),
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
    let explained = explain(all, &lifted);
    let program = decompile(all, &lifted, &explained, (0, &others), &mut function);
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

/// The steps of a trace, and its scripts: the name of each, nothing for the only one of the V8 test program, and its text
pub struct Trace {
    steps: Vec<u8>,
    sources: Vec<(Option<String>, Rc<[u16]>)>,
}
impl Trace {
    pub fn of(line: &Json, steps: Vec<u8>) -> Self {
        let mut sources = Vec::new();
        for one in of(line, "sources") {
            if let Some([name, Json::Text(text)]) = one.list() {
                sources.push((name.text().map(str::to_owned), text.units().into()));
            }
        }
        Trace { steps, sources }
    }
}
impl Host for Trace {
    fn read(&self, at: usize, to: &mut [u8]) {
        to.copy_from_slice(&self.steps[at..at + to.len()]);
    }
    fn goes_on(&self, _: u32, _: usize, _: u64) -> bool {
        true
    }
    fn source(&self, script: &str) -> Option<Rc<[u16]>> {
        let mut known = self.sources.iter();
        known.find(|(name, _)| name.as_deref().is_none_or(|name| name == script)).map(|(_, text)| text.clone())
    }
}
/// The same from the trace on. Each line names the files with the question and the steps, and has the `sources`.
pub fn told_code(_: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let (question, steps) = files_of(&line)?;
    match c1_core::program(&question, &Trace::of(&line, steps)) {
        Err(fault) => println!("{{\"fault\":{}}}", quote(&fault.to_string())),
        Ok(None) => println!("null"),
        Ok(Some(Decompiled { mut all, lifted, program })) => println!("{}", written(&mut all, &program, lifted.start)),
    }
    Ok(())
}
/// Functions of a script, `[source, [start, end][]]` in each line: the text of each, and whether it is closed
pub fn told_functions(_: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let Some([Json::Text(source), Json::List(places)]) = line.list() else { return Err("a source and places".into()) };
    let source = source.units();
    let mut all = Vec::new();
    for place in places {
        let Some([start, end]) = place.list() else { return Err("a place has a beginning and an end".into()) };
        let at = |one: &Json| one.count().ok_or("a place is a number");
        let text = text_of(&source, at(start)? as usize, at(end)? as usize);
        all.push(text.map_or("null".into(), |text| format!("[{},{}]", quoted(&text), is_closed(&text))));
    }
    println!("{}", list(all));
    Ok(())
}
