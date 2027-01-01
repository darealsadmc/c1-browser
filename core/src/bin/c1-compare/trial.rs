//! c1-compare trial FILE: what a trial puts into a script and which inputs it chooses, for test/core-trial.test.js.
//! Every line is a list that begins with what is asked:
//!   ["entry", text, [start, end], given, [start, end], heads, head]   the script with room for another input
//!   ["memory", code]                                                  whether it makes something as large as a value
//!   ["inputs", [[path, value]], [[path, length]], code, largest, most, [paths]]   all changes, and what stands there
//! A value is the name of its kind and its text.

use super::Told;
use c1_core::formula::text::quoted;
use c1_core::formula::Formulas;
use c1_core::ir::json::{read, Json};
use c1_core::trial::inputs::{changes_for, compared_in, value_at, Changes, Input, List, Path, To};
use c1_core::trial::source::{takes_memory, with_entry, Entry, Span};
use c1_core::trial::Plain;
use c1_core::value::big::Big;
use c1_core::value::number_of_text;
use std::rc::Rc;

pub fn units(json: &Json) -> Option<Vec<u16>> {
    match json {
        Json::Text(text) => Some(text.units()),
        _ => None,
    }
}
fn path_of(json: &Json) -> Option<Path> {
    json.list()?.iter().map(|name| Some(units(name)?.into())).collect()
}
fn number_of(json: &Json) -> Option<f64> {
    Some(number_of_text(json.text()?))
}
fn value_of(json: &Json) -> Option<Plain> {
    let [kind, text] = json.list()? else { return None };
    Some(match kind.text()? {
        "undefined" => Plain::Undefined,
        "object" => Plain::Null,
        "boolean" => Plain::Bool(text.text()? == "true"),
        "number" => Plain::Number(number_of(text)?),
        "bigint" => {
            let text = text.text()?;
            let big = Big::of_literal(text.trim_start_matches('-'))?;
            Plain::BigInt(Rc::new(if text.starts_with('-') { big.negated() } else { big }))
        }
        _ => Plain::Text(units(text)?.into()),
    })
}
fn span_of(json: &Json) -> Option<Span> {
    let [start, end] = json.list()? else { return None };
    Some((start.count()? as u32, end.count()? as u32))
}

fn entry(asked: &[Json]) -> Option<String> {
    let [text, frame, given, interpreter, heads, head] = asked else { return None };
    let entry = Entry {
        frame: span_of(frame)?,
        given: given.count()? as usize,
        interpreter: span_of(interpreter)?,
        heads: heads.list()?.iter().map(|head| Some(head.count()? as u32)).collect::<Option<_>>()?,
        head: head.count().map(|head| head as u32),
    };
    Some(match with_entry(&units(text)?, &entry) {
        Ok((source, bare)) => format!("[{},{}]", quoted(&source), quoted(&bare)),
        Err(why) => format!("\"{why}\""),
    })
}
fn said(v: &Plain) -> String {
    format!("{} {}", v.type_name(), v.literal())
}
fn inputs(asked: &[Json]) -> Option<String> {
    let [inputs, lists, code, largest, most, paths] = asked else { return None };
    let pair = |json: &Json| json.list().and_then(|pair| Some((path_of(pair.first()?)?, pair.get(1)?.clone())));
    let inputs: Vec<Input> = inputs
        .list()?
        .iter()
        .map(|one| pair(one).and_then(|(path, value)| Some(Input { path, value: value_of(&value)? })))
        .collect::<Option<_>>()?;
    let lists: Vec<List> = lists
        .list()?
        .iter()
        .map(|one| pair(one).and_then(|(path, length)| Some(List { path, length: length.count()? as f64 })))
        .collect::<Option<_>>()?;
    let compared = compared_in(&units(code)?);
    let all = changes_for(&inputs, &lists, &compared, number_of(largest)?, most.count()? as usize);
    let paths: Vec<Path> = paths.list()?.iter().map(path_of).collect::<Option<_>>()?;
    let show = |path: &Path| path.iter().map(|name| quoted(name)).collect::<Vec<_>>().join(".");
    let one = |changes: &Changes| {
        let does = changes.iter().map(|change| match &change.to {
            To::Value(v) => format!("{} = {}", show(&change.path), said(v)),
            To::Length(length) => format!("{} long {length}", show(&change.path)),
        });
        let there = inputs.iter().map(|one| said(&value_at(&one.path, &one.value, changes)));
        let others = paths.iter().map(|path| said(&value_at(path, &Plain::Undefined, changes)));
        format!("{} | {}", does.collect::<Vec<_>>().join("; "), there.chain(others).collect::<Vec<_>>().join("; "))
    };
    let compared = compared.iter().map(said).collect::<Vec<_>>().join("; ");
    let all: Vec<String> = [compared].into_iter().chain(all.iter().map(one)).collect();
    Some(quoted(&all.join("\n").encode_utf16().collect::<Vec<_>>()))
}

pub fn told_all(_: &mut Formulas, line: &str) -> Told<()> {
    let line = read(line)?;
    let (kind, asked) = line.list().and_then(|all| all.split_first()).ok_or("a line asks nothing")?;
    let told = match (kind.text(), asked) {
        (Some("entry"), asked) => entry(asked),
        (Some("memory"), [code]) => units(code).map(|code| takes_memory(&code).to_string()),
        (Some("inputs"), asked) => inputs(asked),
        _ => None,
    };
    println!("{}", told.ok_or("a line asks something else")?);
    Ok(())
}
