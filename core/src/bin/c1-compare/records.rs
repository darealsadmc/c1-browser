//! c1-compare records FILE: reads recordings, for test/core-recording.test.js. Every line has `files`, the parts of one
//! recording, and `piece`, how many bytes are read at a time. It gets one line: `records`, `problems` and `pieces`, the
//! sizes of what a session would be given at once, or `error`.

use super::{Told, DEEPEST};
use c1_core::formula::Formulas;
use c1_core::ir::json::read_to;
use c1_core::recording::batches::Batches;
use c1_core::recording::format::Id;
use c1_core::recording::reader::{Reader, Record, Value};
use c1_core::recording::text::Text;
use c1_core::value::text_of_number;
use std::fmt::Write;

pub fn told(_: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let files = line.get("files").and_then(|all| all.list()).ok_or("no files")?;
    let piece = line.get("piece").and_then(|n| n.count()).ok_or("no piece")?.max(1) as usize;
    let mut reader = Reader::default();
    let mut records = Vec::new();
    let (mut batches, mut pieces) = (Batches::default(), Vec::new());
    for (n, file) in files.iter().enumerate() {
        let bytes = std::fs::read(file.text().ok_or("no name of a file")?).map_err(|e| e.to_string())?;
        if n > 0 {
            reader.next_part();
        }
        for piece in bytes.chunks(piece) {
            batches.add(piece, |one| Ok::<_, String>(pieces.push(one.len().to_string())))?;
            match reader.feed(piece) {
                Ok(more) => records.extend(more.iter().map(written)),
                Err(why) => {
                    println!("{{\"error\":{}}}", Text::from(why).quoted());
                    return Ok(());
                }
            }
        }
        pieces.push(batches.end().len().to_string());
    }
    let problems: Vec<String> = reader.finish().into_iter().map(|one| Text::from(one).quoted()).collect();
    let (records, problems, pieces) = (records.join(","), problems.join(","), pieces.join(","));
    println!("{{\"records\":[{records}],\"problems\":[{problems}],\"pieces\":[{pieces}]}}");
    Ok(())
}
/// A value in a form in which nothing looks like something else
pub fn value(value: &Value) -> String {
    match value {
        Value::Whole(n) => n.to_string(),
        Value::Double(n) if !n.is_finite() || n.is_sign_negative() && *n == 0.0 => {
            format!("{{\"double\":\"{}\"}}", if *n == 0.0 { "-0".into() } else { text_of_number(*n) })
        }
        Value::Double(n) => text_of_number(*n),
        Value::Bytes(bytes) => {
            bytes.iter().fold("{\"bytes\":\"".to_string(), |mut out, byte| {
                _ = write!(out, "{byte:02x}");
                out
            }) + "\"}"
        }
        Value::Text(text) => text.quoted(),
        Value::Lost => "null".into(),
    }
}
fn written(r: &Record) -> String {
    let mut fields: Vec<(String, String)> = r.fields.iter().map(|(id, one)| (id.name(), value(one))).collect();
    if !r.arguments.is_empty() {
        let all: Vec<String> = r
            .arguments
            .iter()
            .map(|one| match &one.kind {
                Some(kind) => format!("[{},{}]", value(&one.value), value(kind)),
                None => format!("[{}]", value(&one.value)),
            })
            .collect();
        fields.push(("arguments".into(), format!("[{}]", all.join(","))));
    }
    if let Some(stack) = &r.stack {
        let all: Vec<String> = stack.iter().map(|at| format!("[{},{},{}]", at.script, at.line, at.column)).collect();
        fields.push((Id::Stack.name(), format!("[{}]", all.join(","))));
    }
    fields.sort();
    let fields: Vec<String> = fields.into_iter().map(|(name, value)| format!("\"{name}\":{value}")).collect();
    let time = text_of_number(r.time);
    let head = format!("\"{}\",{},{},{},{},{time}", r.kind.name(), r.process, r.stream, r.realm, r.sequence);
    format!("[{head},{{{}}}]", fields.join(","))
}
