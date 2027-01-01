//! c1-compare trees FILE: reads the scripts whose paths a file names, one in each line, and says for each a number made
//! from its whole tree, or where it is wrong. c1-compare tree FILE: writes the trees themselves.
//! c1-compare scopes and scope FILE: the same for the variables of the scripts.

use crate::entry::text;
use c1_core::formula::Formulas;
use c1_core::ir::json::{read_to, Json};
use c1_core::source::scopes::{Scopes, Stands};
use c1_core::source::tree::{is, Field, Id, Tree, What, NONE};
use c1_core::source::{lexer, parse, parse_as};
use c1_core::value::big::Big;
use std::fmt::Write;
use std::fs;

const FLAGS: [(u16, &str); 14] = [
    (is::COMPUTED, "computed"),
    (is::SHORTHAND, "shorthand"),
    (is::METHOD, "method"),
    (is::STATIC, "static"),
    (is::OPTIONAL, "optional"),
    (is::ASYNC, "async"),
    (is::GENERATOR, "generator"),
    (is::EXPRESSION, "expression"),
    (is::PREFIX, "prefix"),
    (is::DELEGATE, "delegate"),
    (is::AWAIT, "await"),
    (is::TAIL, "tail"),
    (is::DIRECTIVE, "directive"),
    (is::IN_BRACKETS, "brackets"),
];

/// A word with its letters as numbers where they are not plain, so that both sides write the same
fn plain(units: &[u16], out: &mut String) {
    for unit in units {
        match unit {
            33..=126 => out.push(*unit as u8 as char),
            _ => _ = write!(out, "\\{unit:x}"),
        }
    }
}
fn says(tree: &Tree, id: Id, out: &mut String) {
    let word = |word: lexer::Word| tree.words.units(word);
    let node = tree.node(id);
    match node.what {
        What::Nothing => {}
        What::Name(name) => plain(word(name), out),
        What::Sign(sign) => out.push_str(&sign.replace(' ', "\\20")),
        What::Number(n) => _ = write!(out, "n{:016x}", n.to_bits()),
        What::Text(text) => {
            out.push('t');
            plain(word(text), out);
        }
        What::BigInt(digits) => {
            out.push('b');
            let digits = String::from_utf16_lossy(word(digits));
            out.push_str(&Big::of_literal(&digits).map_or(digits, |big| big.text()));
        }
        What::Bool(is) => _ = write!(out, "{is}"),
        What::Null => out.push_str("null"),
        What::RegExp { pattern, flags } => {
            out.push('/');
            plain(word(pattern), out);
            out.push('/');
            plain(word(flags), out);
        }
        What::Template { cooked, raw } => {
            plain(word(raw), out);
            out.push(' ');
            match cooked {
                Some(cooked) => plain(word(cooked), out),
                None => out.push_str("none"),
            }
        }
    }
}
fn written(tree: &Tree) -> String {
    let mut out = String::new();
    let mut left = vec![(tree.root, "", 0)];
    while let Some((id, field, n)) = left.pop() {
        let node = tree.node(id);
        _ = write!(out, "{field}{n} {} {} {} ", node.kind.name(), node.start, node.end);
        says(tree, id, &mut out);
        for (flag, name) in FLAGS {
            if tree.has(id, flag) {
                out.push(' ');
                out.push_str(name);
            }
        }
        _ = writeln!(out, " {}", tree.all(id, Field::elements).count());
        let mut parts: Vec<(u32, &str, usize, Id)> = Vec::new();
        for (field, part) in tree.parts(id) {
            let n = parts.iter().rev().find(|one| one.1 == field.name()).map_or(0, |one| one.2 + 1);
            let start = if *part == NONE { 0 } else { tree.node(*part).start };
            parts.push((start, field.name(), n, *part));
        }
        parts.retain(|one| one.3 != NONE && !(tree.has(id, is::SHORTHAND) && one.1 == "key"));
        parts.sort_by_key(|one| (one.0, one.1, one.2));
        left.extend(parts.into_iter().rev().map(|(_, field, n, part)| (part, field, n)));
    }
    out
}
fn number(text: &str) -> u32 {
    text.bytes().fold(0x811c_9dc5, |n, c| (n ^ u32::from(c)).wrapping_mul(0x0100_0193))
}
fn read(path: &str) -> Result<Vec<u16>, String> {
    let bytes = fs::read(path).map_err(|e| format!("{path}: {e}"))?;
    Ok(String::from_utf8_lossy(&bytes).encode_utf16().collect())
}
/// A line is a path, or `["classic", text]`, or `["module", text]` for one that has to be read as such.
fn tree_of(line: &str) -> Result<Result<Tree, lexer::Wrong>, String> {
    if !line.starts_with('[') {
        return Ok(parse(&read(line)?));
    }
    let line = read_to(line, 2)?;
    let Some([kind, Json::Text(text)]) = line.list() else { return Err("no text".into()) };
    Ok(match kind.text() {
        Some("module") => parse_as(&text.units(), true),
        Some("classic") => parse_as(&text.units(), false),
        _ => parse(&text.units()),
    })
}
pub fn told_all(_: &mut Formulas, line: &str) -> Result<(), String> {
    match tree_of(line)? {
        Ok(tree) => println!("\"{:08x}\"", number(&written(&tree))),
        Err(wrong) => println!("{}", text(&format!("wrong {} {}", wrong.at, wrong.why))),
    }
    Ok(())
}
pub fn told_one(_: &mut Formulas, line: &str) -> Result<(), String> {
    match tree_of(line)? {
        Ok(tree) => print!("{}", written(&tree)),
        Err(wrong) => println!("wrong {} {}", wrong.at, wrong.why),
    }
    Ok(())
}
fn starts(tree: &Tree, ids: &[Id]) -> String {
    ids.iter().map(|id| format!("{},", tree.node(*id).start)).collect()
}
/// What stands where, and what is known of each variable
fn scopes(tree: &Tree) -> String {
    let scopes = Scopes::of(tree);
    let mut out = String::new();
    let start = |id: Id| if id == NONE { -1 } else { i64::from(tree.node(id).start) };
    for (n, id) in scopes.variables.iter().enumerate() {
        let one = scopes.variable(*id);
        plain(tree.words.units(one.name), &mut out);
        _ = write!(out, " {n} {} {} {}", one.made.name(), start(one.at), start(one.init));
        for ids in [&one.declared, &one.refs, &one.writes] {
            _ = write!(out, " {}", starts(tree, ids));
        }
        out.push_str(if one.is_caught { " caught\n" } else { "\n" });
    }
    for id in tree.walk(tree.root) {
        let at = tree.node(id).start;
        match scopes.stands(id) {
            Stands::Not => {}
            Stands::Outside => _ = writeln!(out, "{at} outside"),
            Stands::For(variable) => {
                _ = writeln!(out, "{at} {}", scopes.variables.iter().position(|one| *one == variable).unwrap_or(9999));
            }
        }
    }
    let mut assigned: Vec<String> = scopes.assigned.iter().map(|name| tree.words.text(*name)).collect();
    assigned.sort();
    for name in assigned {
        plain(&name.encode_utf16().collect::<Vec<_>>(), &mut out);
        out.push(' ');
    }
    let (variables, names) = tree.get(tree.root, Field::body).map(|one| scopes.used_by(tree, one)).unwrap_or_default();
    let used: Vec<Id> = variables.iter().map(|one| scopes.variable(*one).declared[0]).collect();
    _ = writeln!(out, "{} {} {}", scopes.is_open, starts(tree, &used), names.len());
    out
}
pub fn told_scopes(_: &mut Formulas, line: &str) -> Result<(), String> {
    println!("\"{:08x}\"", tree_of(line)?.map_or(0, |tree| number(&scopes(&tree))));
    Ok(())
}
pub fn told_scopes_of_one(_: &mut Formulas, line: &str) -> Result<(), String> {
    print!("{}", tree_of(line)?.map_or_else(|wrong| wrong.why.to_owned(), |tree| scopes(&tree)));
    Ok(())
}
