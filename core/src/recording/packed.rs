//! The packed numbers and answers of engine/answers.h: every answer a page got from the APIs that depend on the moment,
//! on chance or on the computer. docs/REPLAY.md describes the format.

use super::text::Text;
use std::collections::HashMap;
use std::sync::Arc;

/// Why something packed cannot be read
pub type Unreadable = &'static str;
const TOO_EARLY: Unreadable = "the packed numbers end too early and cannot be read";

pub struct Packed<'a>(&'a [u8]);
impl<'a> Packed<'a> {
    pub fn new(bytes: &'a [u8]) -> Self {
        Packed(bytes)
    }
    pub fn is_done(&self) -> bool {
        self.0.is_empty()
    }
    fn take(&mut self, size: f64) -> Result<&'a [u8], Unreadable> {
        if size > self.0.len() as f64 {
            return Err(TOO_EARLY);
        }
        let (taken, rest) = self.0.split_at(size as usize);
        self.0 = rest;
        Ok(taken)
    }
    fn byte(&mut self) -> Result<u8, Unreadable> {
        let (first, rest) = self.0.split_first().ok_or(TOO_EARLY)?;
        self.0 = rest;
        Ok(*first)
    }
    /// Seven bits in each byte, the lowest first
    pub fn number(&mut self) -> Result<f64, Unreadable> {
        let (mut value, mut unit) = (0.0, 1.0);
        for _ in 0..9 {
            let byte = self.byte()?;
            value += f64::from(byte & 127) * unit;
            if byte < 128 {
                return Ok(value);
            }
            unit *= 128.0;
        }
        Err("a packed number is too long and cannot be read")
    }
    fn text(&mut self) -> Result<&'a [u8], Unreadable> {
        let size = self.number()?;
        self.take(size)
    }
}

pub const LATIN1: u8 = 6;
pub const UTF16: u8 = 7;
pub const BYTES: u8 = 8;
/// A text of an answer, or nothing for an answer of another kind
#[derive(Clone, Debug)]
pub struct Said {
    pub kind: u8,
    pub text: Option<Arc<[u8]>>,
}
/// A row of calls with the same answer
pub struct Run {
    pub api: Arc<[u8]>,
    pub count: f64,
    pub place: Option<(u32, u32, u32)>,
    pub said: Said,
}
/// Reads the answers of one realm, record after record.
#[derive(Default)]
pub struct AnswerReader {
    names: HashMap<u64, Arc<[u8]>>,
    texts: HashMap<u64, Said>,
}
impl AnswerReader {
    /// A long text comes in a record of its own, before the first run that uses it.
    pub fn text(&mut self, number: u64, said: Said) {
        self.texts.insert(number, said);
    }
    pub fn read(&mut self, bytes: &[u8]) -> Result<Vec<Run>, Unreadable> {
        let (mut from, mut runs) = (Packed::new(bytes), Vec::new());
        while !from.is_done() {
            let head = from.number()? as u64;
            if head == 0 {
                let number = from.number()? as u64;
                self.names.insert(number, from.text()?.into());
                continue;
            }
            let (_, count) = (from.number()?, from.number()?);
            let place = match head & 1 {
                0 => None,
                _ => Some((from.number()? as u32, from.number()? as u32, from.number()? as u32)),
            };
            let said = self.answer(&mut from)?;
            // The record with its name was lost.
            let Some(api) = self.names.get(&(head / 4)) else { continue };
            runs.push(Run { api: api.clone(), count, place, said });
        }
        Ok(runs)
    }
    fn answer(&mut self, from: &mut Packed) -> Result<Said, Unreadable> {
        let kind = from.byte()?;
        match kind {
            4 => _ = from.take(8.0)?,
            5 => _ = from.number()?,
            10 => {
                let known = self.texts.get(&(from.number()? as u64));
                return Ok(known.cloned().unwrap_or(Said { kind: 13, text: None }));
            }
            14 => {
                from.byte()?;
                from.number()?;
                from.take(8.0)?;
            }
            6..=9 => {
                let number = from.number()? as u64;
                let said = Said { kind, text: Some(from.text()?.into()) };
                if number > 0 {
                    self.texts.insert(number, said.clone());
                }
                return Ok(said);
            }
            0..=14 => {}
            _ => return Err("unknown kind of answer"),
        }
        Ok(Said { kind, text: None })
    }
}
/// What a text answer means. Bytes stay bytes.
pub fn meant(kind: u8, bytes: &Arc<[u8]>) -> super::reader::Value {
    use super::reader::Value;
    match kind {
        LATIN1 => Value::Text(Text::latin1(bytes)),
        BYTES => Value::Bytes(bytes.clone()),
        _ => Value::Text(Text::utf16(bytes)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_cut_off_or_too_long_is_an_error() {
        let whole = [0, 1, 1, b'a', 5, 0, 2, 9, 8, 7, 6, 3, 2, b'x', b'y', 5, 2, 1, 1, 2, 3, 10, 3];
        let read = |bytes: &[u8]| AnswerReader::default().read(bytes).map(|runs| runs.len());
        assert_eq!(read(&whole), Ok(2));
        for end in 1..whole.len() {
            assert!(read(&whole[..end]).is_err() || [4, 15].contains(&end), "{end}");
        }
        assert!(read(&[0, 1, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f]).is_err());
        assert!(read(&[0xff; 20]).is_err());
        assert!(read(&[4, 0, 1, 15]).is_err());
    }
}
