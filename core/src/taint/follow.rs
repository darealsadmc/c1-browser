//! `follow` of src/taint.js: a whole trace, and what the script handed to the outside with the sources of each piece.

use super::at::{Taint, MOST_OPEN};
use super::hand::Wanted;
use super::sets::{How, Set, Sets};
use crate::fault::Fault;
use crate::table::{long_texts, Bytes};
use crate::value::Texts;
use crate::walk::code;
use crate::walk::state::{LongTexts, Settings, Shared, State};
use crate::walk::Walk;
use std::fmt::Write;

fn quoted(text: &[u16]) -> String {
    crate::formula::text::quoted(text)
}
fn listed(all: impl IntoIterator<Item = String>) -> String {
    format!("[{}]", all.into_iter().collect::<Vec<_>>().join(","))
}
fn numbers(all: &[u64]) -> String {
    listed(all.iter().map(u64::to_string))
}
/// [[name, how], …]
fn sources(sets: &Sets, set: Set) -> String {
    listed(sets.of(set).map(|(name, how)| {
        let how = match how {
            How::Choice => "choice",
            How::Maybe => "maybe",
            How::Value => "value",
        };
        format!("[{},\"{how}\"]", quoted(sets.text(name)))
    }))
}

/// The question: the code and the long texts as src/core.js writes them, how many values may wait for their sources at
/// the same time or 0, the places among what is handed out whose steps are asked for, and the steps of the trace. The
/// answer is JSON.
pub fn follow(question: &[u8]) -> Result<String, Fault> {
    let bytes = &mut Bytes::new(question);
    let mut texts = Texts::new();
    let code = code::read(bytes, &mut texts)?;
    let constants = long_texts(bytes, &mut texts)?;
    let in_source = long_texts(bytes, &mut texts)?;
    let most = match bytes.number()? as usize {
        0 => MOST_OPEN,
        most => most,
    };
    let count = bytes.number()?;
    let mut asked = crate::walk::place::Set::default();
    for _ in 0..count {
        asked.insert(bytes.number()? as usize);
    }
    let wanted = if asked.is_empty() { Wanted::Nothing } else { Wanted::Some(asked) };
    let size = bytes.number()? as usize;
    let steps = bytes.take(size)?;
    let mut shared = Shared::default();
    let long = LongTexts::new(&constants, in_source, &shared, &mut texts);
    let settings = Settings::default();
    let mut state = State::new(&code, &settings, &mut shared, texts, long);
    let taint = Taint::new(&mut state, most, wanted);
    let mut walk = Walk::new(state, taint, &steps, steps.len());
    walk.run()?;
    let Walk { state: mut s, eyes: taint, .. } = walk;
    let sets = &taint.store.sets;
    let handed = taint.handed.iter().map(|one| {
        let pieces = one.pieces.iter().map(|piece| {
            let steps = piece.steps.as_ref().map_or(String::new(), |steps| format!(",\"steps\":{}", numbers(steps)));
            format!("{{\"text\":{},\"from\":{}{steps}}}", quoted(&piece.text), sources(sets, piece.from))
        });
        let path = listed(one.path.iter().map(|name| quoted(name)));
        let head = format!("\"step\":{},\"to\":{},\"argument\":{}", one.step, quoted(&one.to), one.argument);
        let is_bytes = if one.is_bytes { ",\"isBytes\":true" } else { "" };
        format!("{{{head},\"path\":{path},\"pieces\":{}{is_bytes}}}", listed(pieces))
    });
    let handed = listed(handed);
    let read = taint.read.iter().map(|(name, steps)| format!("[{},{}]", quoted(sets.text(name)), numbers(&steps.all)));
    let read = listed(read);
    let mut out = format!("{{\"handed\":{handed},\"read\":{read},\"calls\":{}", taint.calls);
    let _ = write!(out, ",\"steps\":{},\"stopped\":{},\"odd\":{}", s.steps, taint.stopped, s.odd);
    let unwatched: u64 = std::mem::take(&mut s.unwatched).values().map(|n| *n as u64).sum();
    let unhandled: u64 = s.unhandled.values().map(|n| *n as u64).sum();
    let _ = write!(out, ",\"unwatched\":{unwatched},\"unhandled\":{unhandled},\"refused\":{}}}", taint.refused);
    Ok(out)
}
