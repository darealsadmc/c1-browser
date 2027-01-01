//! c1-compare in-source FILE: what the text of the scripts says beside their bytecodes, for test/core-in-source.test.js.
//! Each line has `code`, the file with the bytecodes, and `sources`, [[number of the script or null, its text] …].

use crate::entry::{list, text};
use crate::lifts::of;
use crate::trial::units;
use crate::tried::part;
use crate::{read_to, Told, DEEPEST};
use c1_core::formula::text::quoted;
use c1_core::formula::Formulas;
use c1_core::ir::json::Json;
use c1_core::source::script::Script;
use c1_core::table::Bytes;
use c1_core::trial::Plain;
use c1_core::value::{Texts, Val};
use c1_core::walk::code::{self, Code, Kept};
use c1_core::walk::{literal_contents, long_texts, never_ran};

fn plain(texts: &mut Texts, v: Val) -> String {
    match v {
        Val::Text(n) => quoted(texts.units(n)),
        Val::Undefined => "\"undefined\"".into(),
        Val::Null => "null".into(),
        Val::Bool(is) => is.to_string(),
        Val::Number(x) => format!("[{}]", text(&Plain::Number(x).literal())),
        _ => "\"another value\"".into(),
    }
}
fn inner(code: &Code, texts: &mut Texts, n: u32) -> String {
    let one = &code.inners[n as usize];
    let mut entries = Vec::new();
    for entry in &one.entries {
        let v = match entry.kept {
            Kept::Plain(v) => plain(texts, v),
            Kept::Inner(n) => inner(code, texts, n),
        };
        let after = entry.after.map_or("0".into(), |after| plain(texts, after));
        entries.push(format!("[{},{v},{after}]", plain(texts, entry.key)));
    }
    format!("{{\"list\":{},\"has\":{}}}", one.is_list, list(entries))
}
pub fn told_all(_: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let tables = std::fs::read(part(&line, "code")?).map_err(|why| why.to_string())?;
    let mut texts = Texts::new();
    let mut code = code::read(&mut Bytes::new(&tables), &mut texts).map_err(|why| why.to_string())?;
    let sources: Vec<(Option<u32>, Vec<u16>)> = of(&line, "sources")
        .iter()
        .filter_map(|one| match one.list() {
            Some([number, text]) => Some((number.count().map(|n| n as u32), units(text)?)),
            _ => None,
        })
        .collect();
    let scripts: Vec<(Option<u32>, Option<Script>)> =
        sources.iter().map(|(number, text)| (*number, Script::of(text).ok())).collect();
    let never = never_ran::of_all(&code, &scripts);
    let all: Vec<&[u16]> = sources.iter().map(|(_, text)| &text[..]).collect();
    let (constants, in_source) = long_texts::of_all(&code, &mut texts, &all);
    let scripts: Vec<Option<Script>> = scripts.into_iter().map(|(_, script)| script).collect();
    // One without a number is the script that was run, and so the first.
    let first = code.functions.iter().map(|function| function.script).min();
    let script_of = |n: u32| sources.iter().position(|(number, _)| number.or(first) == Some(n));
    for function in &mut code.functions {
        function.literals.clear();
    }
    literal_contents::read(&mut code, &mut texts, &scripts, script_of);
    let mut literals = Vec::new();
    for function in &code.functions {
        let mut by_offset: Vec<_> = function.literals.iter().collect();
        by_offset.sort_unstable();
        for (offset, sizes) in by_offset {
            let all = sizes
                .iter()
                .map(|(size, own)| format!("[{size},{}]", own.map_or("null".into(), |n| inner(&code, &mut texts, n))));
            literals.push(format!("[{},{offset},{}]", function.number, list(all.collect::<Vec<_>>())));
        }
    }
    let sorted = |mut all: Vec<Vec<u16>>| {
        all.sort_unstable();
        list(all.iter().map(|one| quoted(one)))
    };
    println!(
        "{{\"literals\":{},\"constants\":{},\"inSource\":{},\"fields\":{},\"globals\":{},\"within\":{}}}",
        list(literals),
        sorted(constants),
        sorted(in_source),
        sorted(never.fields),
        sorted(never.globals),
        list(never.within.iter().map(u32::to_string)),
    );
    Ok(())
}
