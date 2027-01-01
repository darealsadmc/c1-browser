//! What the text of a script says of its functions, for test/core-in-text.test.js. A line names the file with the
//! question: the bytecodes and the scripts as src/core.js writes them.

use crate::{read_to, Told, DEEPEST};
use c1_core::formula::text::quoted;
use c1_core::formula::Formulas;
use c1_core::table::Bytes;
use c1_core::walk::code;
use c1_core::walk::in_text::{self, InText, Known, Use};
use std::fs;

fn told(InText { known, is_closed, .. }: &InText) -> String {
    let text = |one: &str| quoted(&one.encode_utf16().collect::<Vec<_>>());
    let taken = |Use { name, level, slot, is_written, is_fixed }: &Use| {
        format!("[{},{level},{slot},{is_written},{is_fixed}]", text(name))
    };
    let known = known.as_ref().map_or("null".into(), |Known { takes, is_at_once, is_whole, text }| {
        let takes: Vec<String> = takes.iter().map(taken).collect();
        format!("[[{}],{is_at_once},{is_whole},{}]", takes.join(","), quoted(text))
    });
    format!("[{is_closed},{known}]")
}
pub fn told_all(_: &mut Formulas, line: &str) -> Told<()> {
    let json = read_to(line, DEEPEST)?;
    let path = json.text().ok_or("no file")?;
    let question = fs::read(path).map_err(|why| format!("{path}: {why}"))?;
    let mut bytes = Bytes::new(&question);
    let code = code::read(&mut bytes, &mut Default::default());
    let code = code.map_err(|why| format!("{why:?}"))?;
    let all = in_text::read(&mut bytes, &code).map_err(|why| format!("{why:?}"))?;
    println!("[{}]", all.iter().map(told).collect::<Vec<_>>().join(","));
    Ok(())
}
