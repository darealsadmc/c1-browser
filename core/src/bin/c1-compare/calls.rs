//! c1-compare calls FILE: places that look like a dispatcher by what they do, as rows and as a text, for
//! test/core-calls.test.js. Each line names two files: `question`, for the whole way, and `steps`.
//!
//! c1-compare most-read FILE: what was read by number most, as a sentence, for test/most-read.test.js. The same files.
//!
//! c1-compare unwatched FILE: which functions ran without being watched, first after the search for a dispatcher and its
//! lift, and how often each. The same files.
//!
//! c1-compare same-handlers FILE: which handler of `old` is which one of `next`, for test/core-same-handlers.test.js.
//!
//! c1-compare step-programs FILE: in what the bytecodes for the reader that checks differ from those of test/core.js.
//! Each line names `code`, the bytecodes for a walk, and `tables`.

use crate::whole::{file_of, files_of};
use crate::{read_to, Told, DEEPEST};
use c1_core::formula::text::quoted;
use c1_core::formula::Formulas;
use c1_core::table::{programs, Bytes, Program};
use c1_core::value::{Texts, Val};
use c1_core::view::out::Out;
use c1_core::view::{call_sites, most_read, same_handlers};
use c1_core::walk::whole::Whole;
use c1_core::walk::{code, step_programs};

fn text(one: &str) -> String {
    quoted(&one.encode_utf16().collect::<Vec<_>>())
}
pub fn told_all(_: &mut Formulas, line: &str) -> Told<()> {
    let (question, steps) = files_of(&read_to(line, DEEPEST)?)?;
    let host = &steps.as_slice();
    let mut whole = Whole::of(&question, host).map_err(|why| why.to_string())?;
    let sites = whole.call_sites().map_err(|why| why.to_string())?;
    println!("{}", Out::List(vec![call_sites::told(sites), call_sites::text(sites).into()]).json());
    Ok(())
}
pub fn told_most_read(_: &mut Formulas, line: &str) -> Told<()> {
    let (question, steps) = files_of(&read_to(line, DEEPEST)?)?;
    let host = &steps.as_slice();
    let told = Whole::of(&question, host).and_then(|mut whole| most_read::told(&mut whole, None));
    println!("{}", text(&told.map_err(|why| why.to_string())?));
    Ok(())
}
pub fn told_unwatched(_: &mut Formulas, line: &str) -> Told<()> {
    let (question, steps) = files_of(&read_to(line, DEEPEST)?)?;
    let host = &steps.as_slice();
    let mut whole = Whole::of(&question, host).map_err(|why| why.to_string())?;
    whole.lift(1).map_err(|why| why.to_string())?;
    let all: Vec<String> =
        whole.unwatched().iter().map(|(about, count)| format!("[{},{count}]", text(about))).collect();
    println!("[{}]", all.join(","));
    Ok(())
}
pub fn told_handlers(_: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let (old, next) = (line.get("old").ok_or("no old one")?, line.get("next").ok_or("no next one")?);
    println!("{}", same_handlers::match_handlers(old, next).ok_or("these are no shapes")?.json());
    Ok(())
}
/// Each list of a program as a text, with its name
fn lists_of(one: &Program, texts: &mut Texts) -> Vec<(&'static str, String)> {
    let constant = |v: &Val| match v {
        Val::Text(n) => format!("text {}", quoted(texts.units(*n))),
        Val::Thing(_) => "another one".into(),
        v => format!("{v:?}"),
    };
    let constants: Vec<String> = one.constants.iter().map(constant).collect();
    let lists: Vec<_> = (0..one.does.len()).map(|at| one.list(at)).collect();
    let registers: Vec<String> = (0..one.slots as u32).map(|slot| one.register(slot)).collect();
    // The reader of Rust has no use for the other flags.
    let flags: Vec<u8> = one.flags.iter().map(|all| all & 31).collect();
    vec![
        ("does", format!("{:?}", one.does)),
        ("flags", format!("{flags:?}")),
        ("jumps", format!("{:?}", one.jumps)),
        ("next", format!("{:?}", one.next)),
        ("x", format!("{:?}", one.x)),
        ("y", format!("{:?}", one.y)),
        ("z", format!("{:?}", one.z)),
        ("parameters", format!("{:?}", one.parameters)),
        ("registers", registers.join(",")),
        ("lists", format!("{lists:?}")),
        ("constants", constants.join(",")),
    ]
}
pub fn told_programs(_: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let (bytes, tables) = (file_of(&line, "code")?, file_of(&line, "tables")?);
    let (mut own, mut other) = (Texts::new(), Texts::new());
    let code = code::read(&mut Bytes::new(&bytes), &mut own).map_err(|why| why.to_string())?;
    let mine = step_programs::programs(&code).map_err(|why| why.to_string())?;
    let theirs = programs(&mut Bytes::new(&tables), &mut other).map_err(|why| why.to_string())?;
    let mut differ = Vec::new();
    for (number, theirs) in &theirs {
        let Some(mine) = mine.get(number) else {
            differ.push(format!("{number} is missing"));
            continue;
        };
        for ((name, mine), (_, theirs)) in lists_of(mine, &mut own).into_iter().zip(lists_of(theirs, &mut other)) {
            if mine != theirs {
                differ.push(format!("{name} of {number}: {mine} and {theirs}"));
            }
        }
    }
    let differ: Vec<String> = differ.iter().map(|one| text(one)).collect();
    println!("[{},{},[{}]]", mine.len(), theirs.len(), differ.join(","));
    Ok(())
}
