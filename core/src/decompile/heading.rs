//! The first lines of a decompiled program. Its parameters have the recorded values as defaults, so that it can be run
//! as it stands. The same as src/program-heading.js, and as declared() and assumptions() in src/decompile.js.

use super::lines::Line;
use super::name_order::in_order_of_name;
use super::start::Given;
use crate::formula::text::{quoted, NoNames};
use crate::formula::Formulas;
use crate::lifted::{Beside, Id};
use crate::value::Val;
use std::collections::HashMap;

/// Places that one line names
const MOST_NAMED: usize = 10;
/// Units of the text of one of them
const MOST_LETTERS: usize = 60;
pub const ASSUMED: &str = "/* assumed */";

/// The line with the parameters, and what stands behind it. JavaScript uses a default for `undefined` as well, and that
/// is an input like any other.
pub fn heading_of(all: &mut Formulas, params: &[Given], between: Vec<Line>) -> Vec<Line> {
    let default_of = |given: &Given| given.value.filter(|v| !v.is_ref() && !v.is_other()); // No text says which symbol it was.
    let mut texts = Vec::new();
    for given in params {
        texts.push(match default_of(given) {
            Some(v) => {
                let constant = all.constant(v);
                format!("{} = {}", given.name, all.text(constant, &NoNames).unwrap_or_default())
            }
            None => given.name.clone(),
        });
    }
    let mut lines = vec![Line::of(format!("function vm({}) {{", texts.join(", ")))];
    lines.extend(between);
    if params.iter().filter_map(default_of).any(|v| !matches!(v, Val::Undefined)) {
        let names: Vec<&str> = params.iter().map(|given| given.name.as_str()).collect();
        let names = format!("[{}]", names.join(", "));
        let line = format!("  {names} = Object.assign({names}, arguments); // Also what is given as undefined");
        lines.push(Line::of(line));
    }
    lines
}

/// Whether a line has this word, and not only a longer one with it
fn has_word(line: &str, word: &str) -> bool {
    let is_part = |c: char| c.is_ascii_alphanumeric() || c == '_';
    line.match_indices(word)
        .any(|(at, _)| !line[..at].ends_with(is_part) && !line[at + word.len()..].starts_with(is_part))
}
/// The lines that define what these lines use of the interpreter. Whatever is looked up in it, also through an object
/// that inherits from it, ends the program, except for the names that it was seen not to have.
pub fn interpreter_in(all: &mut Formulas, lines: &[Line], beside: &Beside) -> Vec<Line> {
    if !lines.iter().any(|line| has_word(&line.text, "INTERPRETER")) {
        return Vec::new();
    }
    let mut used = |lacks: &[Id]| {
        let mut names = Vec::new();
        for name in lacks {
            let text = all.written(*name);
            if text != "code" && lines.iter().any(|line| line.text.contains(&text)) {
                names.push(quoted(all.texts.units(*name)));
            }
        }
        names
    };
    let names = used(beside.lacks.as_deref().unwrap_or(&[]));
    // A function that the program makes is another thing than an object of a class.
    let mut of_objects = used(&beside.objects_lack);
    of_objects.retain(|name| !names.contains(name));
    let asks = |names: &[String]| format!("[{}].includes(name)", names.join(", "));
    let get = match (names.is_empty(), of_objects.is_empty()) {
        (true, true) => "inherited".to_owned(),
        (false, true) => format!("(_, name) => ({} ? undefined : inherited())", asks(&names)),
        (is_none, false) => {
            let both = if is_none { String::new() } else { format!("{} || ", asks(&names)) };
            let is_object = format!("(typeof of !== 'function' && {})", asks(&of_objects));
            format!("(_, name, of) => ({both}{is_object} ? undefined : inherited())")
        }
    };
    let traps = "has: inherited, ownKeys: inherited, getPrototypeOf: inherited";
    vec![
        Line::of("  const inherited = () => stopped('needs code of the interpreter');"),
        Line::of(format!("  const INTERPRETER = new Proxy({{}}, {{ get: {get}, {traps} }});")),
    ]
}

pub fn has_assumed(lines: &[Line]) -> bool {
    lines.iter().any(|line| line.text.contains(ASSUMED))
}
/// What a page wrote can hold what ends a line for JavaScript.
fn in_comment(text: &str) -> String {
    let units: Vec<u16> = text.encode_utf16().collect();
    let text = match units.get(..MOST_LETTERS) {
        Some(first) if units.len() > MOST_LETTERS => format!("{}...", String::from_utf16_lossy(first)),
        _ => text.to_owned(),
    };
    text.replace(['\n', '\r', '\u{2028}', '\u{2029}'], " ")
}
/// What the code takes for granted, at its top. `checks`: how many were left out. `same`: the places that hold a value
/// which was the same each time. Its mark goes when something is calculated with it, so they are named here.
pub fn assumptions(checks: usize, lines: &[Line], same: &[&str]) -> Vec<Line> {
    let mut out = Vec::new();
    if !same.is_empty() || has_assumed(lines) {
        let named: Vec<String> = same.iter().take(MOST_NAMED).map(|one| in_comment(one)).collect();
        let more = same.len().saturating_sub(MOST_NAMED);
        let more = if more > 0 { format!(" and {more} more") } else { String::new() };
        let named = if same.is_empty() { String::new() } else { format!(": {}{more}", named.join(", ")) };
        let why = "it was the same each time this ran, but nothing proves that it is a constant";
        out.push(Line::of(format!("  // assumed: {why}{named}")));
    }
    if checks > 0 {
        let many = if checks > 1 { "s" } else { "" };
        let text = format!("  // left out: {checks} check{many} of the interpreter that never went another way");
        out.push(Line { is_left_out: true, ..Line::of(text) });
    }
    out
}

/// The variables of a function, `v = 5` or `v`. `uses`: name -> the names that have to be there before it, as in
/// `m2 = { stack: m3 }`.
pub fn declared(mut starts: Vec<String>, uses: &HashMap<String, Vec<String>>) -> Option<Line> {
    if starts.is_empty() {
        return None;
    }
    starts.sort_by(|a, b| in_order_of_name(a, b));
    let name_of = |text: &str| text.split(' ').next().unwrap_or("").to_owned();
    let mut left: HashMap<String, String> = HashMap::new();
    let mut names = Vec::new();
    for text in starts {
        let name = name_of(&text);
        if left.insert(name.clone(), text).is_none() {
            names.push(name);
        }
    }
    let mut order = Vec::new();
    for name in names {
        // What it uses comes first. Each name stands there twice: before what it uses, and with its text behind that.
        let mut todo = vec![(name, None)];
        while let Some((name, text)) = todo.pop() {
            if let Some(text) = text {
                order.push(text);
            } else if let Some(text) = left.remove(&name) {
                let before: Vec<_> =
                    uses.get(&name).into_iter().flatten().rev().map(|one| (one.clone(), None)).collect();
                todo.push((name, Some(text)));
                todo.extend(before);
            }
        }
    }
    Some(Line::of(format!("  let {};", order.join(", "))))
}
