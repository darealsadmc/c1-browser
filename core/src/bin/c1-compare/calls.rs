//! Places that look like a dispatcher by what they do, for test/core-calls.test.js. A line names three files: the
//! tables of test/core.js, the question of src/core.js, and the steps.

use crate::{read_to, Told, DEEPEST};
use c1_core::formula::text::quoted;
use c1_core::formula::Formulas;
use c1_core::value::text_of_number;
use c1_core::walk::call_sites::{CallSite, List, Position};
use std::fs;

fn text(one: &str) -> String {
    quoted(&one.encode_utf16().collect::<Vec<_>>())
}
fn position(Position { place, addresses, seen, wrong, again, rivals, .. }: &Position) -> String {
    format!("[{},{addresses},{seen},{wrong},{again},{rivals}]", text(place))
}
fn list(List { id, kind, tried, calls, addresses, first, last, unit, fits }: &List) -> String {
    let [first, last, unit] = [first, last, unit].map(|n| text_of_number(*n));
    format!("[{id},{},{tried},{calls},{addresses},{first},{last},{unit},{fits}]", text(kind))
}
fn told(CallSite { site, calls, targets, handlers, common, runs, known, position: at, program }: &CallSite) -> String {
    let names = |all: &Vec<(u32, String)>| {
        let all: Vec<String> = all.iter().map(|(id, name)| format!("[{id},{}]", text(name))).collect();
        format!("[{}]", all.join(","))
    };
    let or = |one: Option<String>| one.unwrap_or("null".into());
    let known = known.map(|one| or(one.map(text_of_number))).join(",");
    let more = [or(handlers.as_ref().map(names)), or(at.as_ref().map(position)), or(program.as_ref().map(list))];
    let (common, more) = (text_of_number(*common), more.join(","));
    format!("[{},{},{calls},{targets},{common},{runs},[{known}],{more}]", site.0, site.1)
}
pub fn told_all(_: &mut Formulas, line: &str) -> Told<()> {
    let json = read_to(line, DEEPEST)?;
    let file = |name: &str| {
        let path = json.get(name).and_then(|path| path.text()).ok_or(format!("no {name}"))?;
        fs::read(path).map_err(|why| format!("{path}: {why}"))
    };
    let found = c1_core::call_sites(&file("tables")?, &file("steps")?, &file("question")?);
    let all: Vec<String> = found.map_err(|why| format!("{why:?}"))?.iter().map(told).collect();
    println!("[{}]", all.join(","));
    Ok(())
}
