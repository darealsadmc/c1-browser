//! Calls between JavaScript and WASM, from the recorder's WasmCall records. See "WASM" in docs/RECORDING.md.

use super::format::Id;
use super::reader::{Argument, Record, Value, Wrong};
use super::text::Text;
use crate::text;
use crate::value::text_of_number;
use std::sync::Arc;

const INTO: u64 = 1;
const CUT: u64 = 1; // In `Flags`: the call has more arguments or results than were kept.

/// A call can say where a text lies by two numbers, address and length. Nothing in WASM marks them: it is a guess.
#[derive(Clone, Debug)]
pub struct Memory {
    /// The number of the argument, from 1
    pub argument: u64,
    pub size: u32,
    pub text: Option<Text>,
    /// What is there when it is no text
    pub bytes: Arc<[u8]>,
}
#[derive(Clone, Debug)]
pub struct Call {
    pub is_into: bool,
    pub name: Text,
    pub module: String,
    pub function: u64,
    /// How often the function was called so far
    pub total: u64,
    pub count: u64,
    /// Nothing when only the number of calls was written
    pub args: Option<Vec<Text>>,
    pub threw: bool,
    pub value: Option<Text>,
    pub is_cut: bool,
    pub memory: Option<Memory>,
}

/// An f32 arrives as the double with the same value. What a person would have written is the shortest number that means
/// the same f32.
fn shortest(n: f64) -> f64 {
    let is_it = |short: &f64| f64::from(*short as f32) == n;
    let fits = |digits: usize| format!("{n:.digits$e}").parse().ok().filter(is_it);
    (0..8).find_map(fits).unwrap_or(n)
}
/// A number as text. An i64 has the n of a BigInt, which is what it is in JavaScript; other kinds only have a name.
pub fn number_of(Argument { value, kind }: &Argument) -> Text {
    let kind = match kind {
        Some(Value::Text(kind)) => kind.clone(),
        _ => Text::from("undefined"),
    };
    let n = match value {
        Value::Whole(n) => *n as f64,
        Value::Double(n) => *n,
        _ => f64::NAN,
    };
    let written = |n: f64| if n == 0.0 && n.is_sign_negative() { "-0".into() } else { text_of_number(n) };
    match (kind.as_str(), value) {
        (Some("i64"), Value::Whole(n)) => Text::from(format!("{}n", *n as i64)),
        (Some("f32"), _) if n.is_finite() => Text::from(written(shortest(n))),
        (Some("i32" | "f32" | "f64"), _) => Text::from(written(n)),
        (Some("other"), _) => Text::from("not a number"),
        _ => kind,
    }
}
fn memory_of(r: &Record) -> Result<Option<Memory>, Wrong> {
    let Some(bytes) = r.bytes(Id::Memory)?.filter(|bytes| !bytes.is_empty()) else { return Ok(None) };
    let offset = r.whole(Id::Offset)?.ok_or(Wrong(Id::Offset))?;
    let size = usize::try_from(offset).ok().and_then(|at| r.arguments.get(at.checked_add(1)?));
    let size = match size.ok_or(Wrong(Id::Argument))?.value {
        Value::Whole(n) => n as u32,
        // To the 32 bits that are left
        Value::Double(n) if n.is_finite() => n.trunc().rem_euclid(4_294_967_296.0) as u32,
        _ => 0,
    };
    // The last letter can be cut off when there was more.
    let text = match std::str::from_utf8(bytes) {
        Ok(text) => Some(text),
        Err(e) if e.error_len().is_none() && size as usize > bytes.len() => {
            std::str::from_utf8(&bytes[..e.valid_up_to()]).ok()
        }
        Err(_) => None,
    };
    let text = text.map(|text| text.strip_prefix('\u{feff}').unwrap_or(text));
    let text = text.filter(|text| !text.contains(|c: char| c.is_control() && !"\t\n\r".contains(c))).map(Text::from);
    Ok(Some(Memory { argument: offset + 1, size, text, bytes: bytes.clone() }))
}
fn word(r: &Record, id: Id) -> Result<Text, Wrong> {
    Ok(r.bytes(id)?.map(|bytes| Text::utf8(bytes)).unwrap_or_default())
}
pub fn read_call(r: &Record) -> Result<Call, Wrong> {
    let needed = |id: Id| r.whole(id)?.ok_or(Wrong(id));
    let is_into = r.whole(Id::Type)? == Some(INTO);
    let (from, name, function) = (word(r, Id::Api)?, word(r, Id::Name)?, r.whole(Id::Function)?.unwrap_or(0));
    let name = if name.is_empty() { text!["function ", function] } else { name };
    let total = r.whole(Id::Total)?.unwrap_or(0);
    let mut call = Call {
        is_into,
        name: if is_into { name } else { text![from, ".", name] },
        module: format!("{:08x}", needed(Id::Module)?),
        function,
        total,
        count: total,
        args: None,
        threw: false,
        value: None,
        is_cut: false,
        memory: None,
    };
    let memory = memory_of(r)?;
    // Without a stack it only says how often the function was called so far.
    if r.stack.is_none() {
        return Ok(call);
    }
    let mut values: Vec<Text> = r.arguments.iter().map(number_of).collect();
    let end = r.whole(Id::End)?.map_or(values.len(), |end| values.len().min(end as usize));
    let results = values.split_off(end);
    call.count = r.whole(Id::Count)?.unwrap_or(1);
    call.args = Some(values);
    call.threw = r.number(Id::Result)? == Some(0.0);
    call.is_cut = r.whole(Id::Flags)?.unwrap_or(0) & CUT > 0;
    call.memory = memory;
    if !call.threw && !results.is_empty() {
        let parts = results.iter().enumerate().map(|(i, one)| text![if i > 0 { ", " } else { "" }, one]);
        call.value = Some(parts.reduce(|all, one| text![all, one]).unwrap_or_default());
    }
    Ok(call)
}
