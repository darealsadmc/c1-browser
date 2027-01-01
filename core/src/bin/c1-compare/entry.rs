//! c1-compare entry FILE: where another input can go into a script, for test/core-entry.test.js. Each line names the
//! question of a lift and the steps of its trace, see whole.rs, and has what the decompiler made of the lift:
//!   params     [name, value, whether it is known, its place or null]
//!   cells      [place, value], what the program found when it began
//!   names      [number, name] of each object of its script
//!   keys       places or null
//!   addresses  places
//!   picked     whether what lies in a list that an input found counts as picked by it

use crate::lifts::{of, pair, place, thing};
use crate::{read_to, whole, Told, DEEPEST};
use c1_core::formula::text::quoted;
use c1_core::formula::Formulas;
use c1_core::ir::json::Json;
use c1_core::lifted::Lifted;
use c1_core::trial::entry::{entry_of, place_text, Called, Param, Taken, Unchanged, Why};
use c1_core::trial::inputs::Path;
use c1_core::trial::Plain;
use c1_core::value::text_of_number;
use c1_core::walk::search::once_more;

pub fn text(text: &str) -> String {
    quoted(&text.encode_utf16().collect::<Vec<_>>())
}
pub fn list(all: impl IntoIterator<Item = String>) -> String {
    format!("[{}]", all.into_iter().collect::<Vec<_>>().join(","))
}
fn path(path: &Path) -> String {
    list(path.iter().map(|part| quoted(part)))
}
fn plain(v: &Plain) -> String {
    format!("[{},{}]", text(v.type_name()), quoted(&v.text()))
}
fn called(one: Called) -> String {
    format!("[{},{}]", one.number, one.nth)
}
pub fn unchanged(all: &[Unchanged]) -> String {
    list(all.iter().map(|one| format!("[{},{},{}]", text(&one.name), text(&one.why), one.is_input)))
}
pub fn taken(all: &mut Formulas, json: &Json) -> Told<Taken> {
    let mut taken = Taken::default();
    let maybe = |all: &mut Formulas, json: &Json| match json {
        Json::Null => Ok(None),
        json => place(all, json, false).map(Some),
    };
    for one in of(json, "params") {
        let Some([name, value, is_known, at]) = one.list() else { return Err("a parameter has four parts".into()) };
        taken.params.push(Param {
            name: name.text().ok_or("a parameter has no name")?.to_string(),
            value: thing(all, value)?,
            is_known: matches!(is_known, Json::Bool(true)),
            place: maybe(all, at)?,
        });
    }
    for one in of(json, "cells") {
        let (at, value) = pair(one)?;
        taken.cells.push((place(all, at, true)?, thing(all, value)?));
    }
    for one in of(json, "names") {
        let (id, name) = pair(one)?;
        let id = id.count().ok_or("an object has no number")? as u32;
        taken.names.insert(id, name.text().ok_or("an object has no name")?.to_string());
    }
    for one in of(json, "keys") {
        taken.keys.push(maybe(all, one)?);
    }
    for one in of(json, "addresses") {
        taken.addresses.push(place(all, one, false)?);
    }
    Ok(taken)
}
pub fn told_all(_: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let (question, steps) = whole::files_of(&line)?;
    let host = steps.as_slice();
    let fault = |fault: c1_core::fault::Fault| format!("{{\"fault\":{}}}", text(&fault.to_string()));
    let (mut all, lifted) = match c1_core::lift(&question, &host) {
        Err(why) => return Ok(println!("{}", fault(why))),
        Ok(None) => return Ok(println!("null")),
        Ok(Some(found)) => found,
    };
    let taken = taken(&mut all, &line)?;
    let is_picked = matches!(line.get("picked"), Some(Json::Bool(true)));
    let again = match once_more(&question, lifted.picker.code) {
        Err(why) => return Ok(println!("{}", fault(why))),
        Ok(again) => again,
    };
    let said = match entry_of(&mut all, &lifted, again, &host, &taken, is_picked) {
        Err(why) => fault(why),
        Ok(Err(Why { why, detail, is_picked, unchanged: names })) => {
            let detail = detail.map_or("null".into(), |detail| text(&detail));
            format!(
                "{{\"why\":{},\"detail\":{detail},\"picked\":{is_picked},\"unchanged\":{}}}",
                text(why),
                unchanged(&names)
            )
        }
        Ok(Ok(one)) => {
            let inputs = one.inputs.iter().map(|i| {
                let cells = list(i.cells.iter().map(|(id, key)| format!("[{id},{}]", text(key))));
                let params = list(i.params.iter().map(|name| text(name)));
                format!("[{},{},{},{params},{cells}]", path(&i.path), text(&place_text(&i.path)), plain(&i.value))
            });
            let objects = one.objects.iter().map(|o| {
                format!("[{},{},{},{},{}]", path(&o.path), o.id, o.is_list, text_of_number(o.length), o.is_held)
            });
            let mut of_program: Vec<String> = one.of_program.iter().map(path).collect();
            of_program.sort();
            format!(
                "{{\"frame\":{},\"inner\":{},\"given\":{},\"inputs\":{},\"objects\":{},\"ofProgram\":{},\"unchanged\":{},\"others\":{}}}",
                called(one.frame),
                called(one.inner),
                one.given.len(),
                list(inputs),
                list(objects),
                list(of_program),
                unchanged(&one.unchanged),
                list(one.others.iter().map(path)),
            )
        }
    };
    println!("[{},{said}]", which(&lifted));
    Ok(())
}
/// Which lift it is: whoever compares two has to know that they are of the same place.
pub fn which(lifted: &Lifted) -> String {
    let run = lifted.runs.first().map_or(0.0, |run| run.time.0);
    format!("[{},{},{}]", lifted.picker.code, lifted.picker.count, text_of_number(run))
}
