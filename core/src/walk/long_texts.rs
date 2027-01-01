//! Whole texts for those that a trace holds only the beginning of, as in src/long-texts.js. V8's steps have the first
//! 1,024 letters of a text and its real length, but a text that is written in the script is in the constants of its
//! function or in the source.

use super::code::Code;
use crate::value::{Texts, Val};
use std::collections::HashSet;

const LONG: usize = 1024;
const LINE: u16 = b'\n' as u16;
const RETURN: u16 = b'\r' as u16;
const BACKSLASH: u16 = b'\\' as u16;
const TICK: u16 = b'`' as u16;

/// The long constants of a recording, and what else the source of its scripts may have
pub fn of_all(code: &Code, texts: &mut Texts, sources: &[&[u16]]) -> (Vec<Vec<u16>>, Vec<Vec<u16>>) {
    let mut known = HashSet::new();
    let mut constants = Vec::new();
    for v in code.functions.iter().flat_map(|function| &function.constants) {
        let Val::Text(n) = *v else { continue };
        if texts.length(n) > LONG && known.insert(texts.units(n).to_vec()) {
            constants.push(texts.units(n).to_vec());
        }
    }
    let mut in_source = Vec::new();
    for source in sources.iter().filter(|source| source.len() > LONG) {
        for quote in [b'"', b'\'', b'`'] {
            for text in literals(source, quote.into()) {
                if text.len() > LONG && known.insert(text.clone()) {
                    in_source.push(text);
                }
            }
        }
    }
    (constants, in_source)
}
/// Whatever is long and stands between two quotes. It can be code between two texts as well, which does no harm: only
/// what begins as the trace says and is as long is taken. To read all scripts of a large page would take longer.
fn literals(source: &[u16], quote: u16) -> Vec<Vec<u16>> {
    let is_template = quote == TICK;
    let (mut found, mut from, mut at) = (Vec::new(), 0, 0);
    while at < source.len() {
        let is_part = is_template && source[at..].starts_with(&[b'$'.into(), b'{'.into()]);
        if source[at] == BACKSLASH {
            at += 2;
            continue;
        }
        if source[at] != quote && !is_part {
            at += 1;
            continue;
        }
        if at > from + LONG {
            found.extend(cooked(&source[from..at], is_template));
        }
        let end = at;
        at += if is_part { 2 } else { 1 };
        from = end + 1;
        if is_part {
            let close = source[end..].iter().position(|unit| *unit == u16::from(b'}'));
            from = close.map_or(source.len(), |close| end + close + 1);
        }
    }
    found
}
fn is_line_end(unit: u16) -> bool {
    matches!(unit, LINE | RETURN | 0x2028 | 0x2029)
}
/// The text that a literal stands for. Nothing if this can be none
fn cooked(raw: &[u16], is_template: bool) -> Option<Vec<u16>> {
    let mut out = Vec::with_capacity(raw.len());
    let mut at = 0;
    while at < raw.len() {
        let unit = raw[at];
        at += 1;
        if matches!(unit, LINE | RETURN) {
            if !is_template {
                return None;
            }
            at += usize::from(unit == RETURN && raw.get(at) == Some(&LINE));
            out.push(LINE);
            continue;
        }
        if unit != BACKSLASH || at == raw.len() {
            out.push(unit);
            continue;
        }
        let unit = raw[at];
        at += 1;
        let digit = |at: usize, base: u32| raw.get(at).and_then(|unit| char::from(u8::try_from(*unit).ok()?).to_digit(base));
        let hex = |from: usize, count: usize| (from..from + count).try_fold(0, |sum, at| Some(sum * 16 + digit(at, 16)?));
        let escaped = char::from_u32(unit.into()).unwrap_or_default();
        let point = match escaped {
            'x' => hex(at, 2).map(|point| (point, 2)),
            'u' if raw.get(at) == Some(&b'{'.into()) => {
                let count = (at + 1..).take_while(|at| digit(*at, 16).is_some()).count();
                let is_closed = (1..=9).contains(&count) && raw.get(at + 1 + count) == Some(&b'}'.into());
                hex(at + 1, count).filter(|_| is_closed).map(|point| (point, count + 2))
            }
            'u' => hex(at, 4).map(|point| (point, 4)),
            '0'..='7' => {
                let most = if escaped <= '3' { 3 } else { 2 };
                let count = (at - 1..at - 1 + most).take_while(|at| digit(*at, 8).is_some()).count();
                let point = (at - 1..at - 1 + count).fold(0, |sum, at| sum * 8 + digit(at, 8).unwrap_or_default());
                Some((point, count - 1))
            }
            _ => None,
        };
        if let Some((point, count)) = point {
            at += count;
            match u16::try_from(point) {
                Ok(unit) => out.push(unit),
                Err(_) => out.extend_from_slice(char::from_u32(point)?.encode_utf16(&mut [0; 2])),
            }
            continue;
        }
        match escaped {
            'n' => out.push(LINE),
            'r' => out.push(RETURN),
            't' => out.push(9),
            'b' => out.push(8),
            'v' => out.push(11),
            'f' => out.push(12),
            _ if is_line_end(unit) => at += usize::from(unit == RETURN && raw.get(at) == Some(&LINE)),
            _ => out.push(unit),
        }
    }
    Some(out)
}
