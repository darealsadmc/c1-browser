//! Texts as JavaScript has them. They are kept as UTF-8, and half a surrogate pair in three bytes as UTF-8 would write
//! it, so that nothing a page wrote is changed.

use crate::value::{is_space, text_of_number};
use std::fmt::{self, Write};
use std::sync::Arc;

#[derive(Clone, Default, PartialEq, Eq, Hash)]
pub struct Text(Arc<[u8]>);

impl Text {
    pub fn latin1(bytes: &[u8]) -> Text {
        if bytes.is_ascii() {
            return Text(bytes.into());
        }
        let text: String = bytes.iter().map(|byte| *byte as char).collect();
        Text(text.as_bytes().into())
    }
    /// A last byte alone is left out.
    pub fn utf16(bytes: &[u8]) -> Text {
        let units = bytes.chunks_exact(2).map(|two| u16::from_le_bytes([two[0], two[1]]));
        let mut out = Vec::with_capacity(bytes.len());
        for letter in char::decode_utf16(units) {
            match letter {
                Ok(c) => out.extend_from_slice(c.encode_utf8(&mut [0; 4]).as_bytes()),
                Err(half) => put_half(&mut out, half.unpaired_surrogate()),
            }
        }
        Text(out.into())
    }
    /// What is no UTF-8 becomes the sign for that.
    pub fn utf8(bytes: &[u8]) -> Text {
        Text(String::from_utf8_lossy(bytes).as_bytes().into())
    }
    /// Out of parts that were put together with [`Part::put`]
    pub fn wtf8(bytes: &[u8]) -> Text {
        Text(bytes.into())
    }
    pub fn bytes(&self) -> &[u8] {
        &self.0
    }
    /// Nothing if it holds half a pair
    pub fn as_str(&self) -> Option<&str> {
        std::str::from_utf8(&self.0).ok()
    }
    pub fn is(&self, text: &str) -> bool {
        *self.0 == *text.as_bytes()
    }
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
    /// How many letters JavaScript counts
    pub fn length(&self) -> usize {
        self.0.iter().map(|byte| usize::from(byte & 0xc0 != 0x80) + usize::from(*byte >= 0xf0)).sum()
    }
    /// `text.slice(0, count)`
    pub fn first(&self, count: usize) -> Text {
        if self.0.len() <= count {
            return self.clone();
        }
        let (mut at, mut left) = (0, count);
        while at < self.0.len() && left > 0 {
            let size = size_of_letter(self.0[at]);
            if size == 4 && left == 1 {
                let letter = self.0[at..at + 4]
                    .iter()
                    .skip(1)
                    .fold(u32::from(self.0[at] & 7), |all, byte| all << 6 | u32::from(byte & 63));
                let mut out = self.0[..at].to_vec();
                put_half(&mut out, 0xd800 + ((letter - 0x10000) >> 10) as u16);
                return Text(out.into());
            }
            left -= if size == 4 { 2 } else { 1 };
            at += size;
        }
        if at >= self.0.len() {
            self.clone()
        } else {
            Text(self.0[..at].into())
        }
    }
    /// The last `count` of these, as `slice(-count)`
    pub fn last(&self, count: usize) -> Text {
        let front = self.first(self.length().saturating_sub(count));
        // A pair that is cut through stands in both parts, each time as one half.
        let is_cut = front.length() > 0 && !self.0.starts_with(&front.0);
        let whole = if is_cut { front.0.len() - 3 } else { front.0.len() };
        if !is_cut {
            return Text(self.0[whole..].into());
        }
        let letter = std::str::from_utf8(&self.0[whole..whole + 4]).ok().and_then(|text| text.chars().next());
        let mut out = Vec::new();
        put_half(&mut out, letter.map_or(0xdc00, |c| c.encode_utf16(&mut [0; 2])[1]));
        out.extend_from_slice(&self.0[whole + 4..]);
        Text(out.into())
    }
    /// Before and behind the first of this sign of ASCII
    pub fn cut(&self, sign: u8) -> Option<(Text, Text)> {
        let at = self.0.iter().position(|byte| *byte == sign)?;
        Some((Text(self.0[..at].into()), Text(self.0[at + 1..].into())))
    }
    pub fn split(&self, sign: u8) -> impl Iterator<Item = Text> + '_ {
        self.0.split(move |byte| *byte == sign).map(|part| Text(part.into()))
    }
    /// What stands behind this beginning
    pub fn behind(&self, beginning: &str) -> Option<Text> {
        self.0.strip_prefix(beginning.as_bytes()).map(|rest| Text(rest.into()))
    }
    pub fn trim(&self) -> Text {
        let mut rest = &self.0[..];
        let space = |part: &[u8]| std::str::from_utf8(part).is_ok_and(|one| one.chars().all(is_space));
        while let Some(size) = rest.first().map(|first| size_of_letter(*first)).filter(|size| space(&rest[..*size])) {
            rest = &rest[size..];
        }
        while let Some(at) = rest.iter().rposition(|byte| byte & 0xc0 != 0x80).filter(|at| space(&rest[*at..])) {
            rest = &rest[..at];
        }
        if rest.len() == self.0.len() {
            self.clone()
        } else {
            Text(rest.into())
        }
    }
    /// Only for bytes that were put together out of parts of texts, cut between letters
    pub(super) fn whole(bytes: Vec<u8>) -> Text {
        Text(bytes.into())
    }
    /// `text.slice(1)`
    pub fn without_first(&self) -> Text {
        let size = self.0.first().map_or(0, |first| size_of_letter(*first));
        if size < 4 {
            return Text(self.0[size..].into());
        }
        let units = String::from_utf8_lossy(&self.0).into_owned();
        let units: Vec<u8> = units.encode_utf16().skip(1).flat_map(u16::to_le_bytes).collect();
        Text::utf16(&units)
    }
    pub fn lower(&self) -> Text {
        let mut out = Vec::with_capacity(self.0.len());
        for part in self.0.utf8_chunks() {
            out.extend_from_slice(part.valid().to_lowercase().as_bytes());
            out.extend_from_slice(part.invalid());
        }
        Text(out.into())
    }
    /// As `JSON.stringify` writes it
    pub fn quote_to(&self, out: &mut String) {
        out.push('"');
        let mut rest = &self.0[..];
        while !rest.is_empty() {
            let (good, half) = match std::str::from_utf8(rest) {
                Ok(text) => (text, None),
                Err(e) => {
                    let (good, bad) = rest.split_at(e.valid_up_to());
                    (std::str::from_utf8(good).unwrap_or_default(), bad.get(..3))
                }
            };
            for c in good.chars() {
                match c {
                    '"' => out.push_str("\\\""),
                    '\\' => out.push_str("\\\\"),
                    '\n' => out.push_str("\\n"),
                    '\r' => out.push_str("\\r"),
                    '\t' => out.push_str("\\t"),
                    '\x08' => out.push_str("\\b"),
                    '\x0c' => out.push_str("\\f"),
                    '\0'..='\x1f' => _ = write!(out, "\\u{:04x}", c as u32),
                    _ => out.push(c),
                }
            }
            if let Some(half) = half {
                let unit = u32::from(half[0] & 15) << 12 | u32::from(half[1] & 63) << 6 | u32::from(half[2] & 63);
                _ = write!(out, "\\u{unit:04x}");
            }
            rest = &rest[(good.len() + half.map_or(0, <[u8]>::len)).max(1)..];
        }
        out.push('"');
    }
    pub fn quoted(&self) -> String {
        let mut out = String::with_capacity(self.0.len() + 2);
        self.quote_to(&mut out);
        out
    }
}
fn size_of_letter(first: u8) -> usize {
    match first {
        0..=0x7f => 1,
        0x80..=0xdf => 2,
        0xe0..=0xef => 3,
        _ => 4,
    }
}
fn put_half(out: &mut Vec<u8>, unit: u16) {
    out.extend([0xe0 | (unit >> 12) as u8, 0x80 | (unit >> 6 & 63) as u8, 0x80 | (unit & 63) as u8]);
}

impl From<&str> for Text {
    fn from(text: &str) -> Text {
        Text(text.as_bytes().into())
    }
}
impl From<String> for Text {
    fn from(text: String) -> Text {
        Text(text.into_bytes().into())
    }
}
impl fmt::Debug for Text {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        f.write_str(&self.quoted())
    }
}

/// What a text is put together from, see `text!`
pub trait Part {
    fn put(&self, out: &mut Vec<u8>);
}
impl Part for Text {
    fn put(&self, out: &mut Vec<u8>) {
        let (first, second) = (out.len().checked_sub(3).map(|at| &out[at..]), self.0.get(..3));
        // Two halves that meet are one letter from then on.
        if let (Some([0xed, a @ 0xa0..=0xaf, b]), Some([0xed, c @ 0xb0..=0xbf, d])) = (first, second) {
            let bits = |high: &u8, low: &u8| u32::from(high & 15) << 6 | u32::from(low & 63);
            let letter = 0x10000 + (bits(a, b) << 10) + bits(c, d);
            out.truncate(out.len() - 3);
            out.extend_from_slice(char::from_u32(letter).unwrap_or('\u{fffd}').encode_utf8(&mut [0; 4]).as_bytes());
            out.extend_from_slice(&self.0[3..]);
        } else {
            out.extend_from_slice(&self.0);
        }
    }
}
impl Part for str {
    fn put(&self, out: &mut Vec<u8>) {
        out.extend_from_slice(self.as_bytes());
    }
}
impl Part for String {
    fn put(&self, out: &mut Vec<u8>) {
        self.as_str().put(out);
    }
}
impl Part for u64 {
    fn put(&self, out: &mut Vec<u8>) {
        self.to_string().put(out);
    }
}
impl Part for f64 {
    fn put(&self, out: &mut Vec<u8>) {
        text_of_number(*self).put(out);
    }
}
impl<T: Part + ?Sized> Part for &T {
    fn put(&self, out: &mut Vec<u8>) {
        (**self).put(out);
    }
}
pub fn joined(parts: &[&dyn Part]) -> Text {
    let mut out = Vec::new();
    for part in parts {
        part.put(&mut out);
    }
    Text(out.into())
}
/// One text out of several parts, as a template of JavaScript makes it
#[macro_export]
macro_rules! text {
    ($($part:expr),+ $(,)?) => { $crate::recording::text::joined(&[$(&$part),+]) };
}

#[cfg(test)]
mod tests {
    use super::*;

    fn of(units: &[u16]) -> Text {
        Text::utf16(&units.iter().flat_map(|unit| unit.to_le_bytes()).collect::<Vec<_>>())
    }
    #[test]
    fn letters_are_counted_and_cut_as_in_javascript() {
        let crab = Text::from("a🦀ä");
        assert_eq!(crab.length(), 4);
        assert_eq!(crab.first(2), of(&[0x61, 0xd83e]));
        assert_eq!(crab.first(3), Text::from("a🦀"));
        assert_eq!((crab.first(0), crab.first(9)), (Text::default(), crab.clone()));
        assert_eq!((crab.last(2), crab.last(3)), (of(&[0xdd80, 0xe4]), Text::from("🦀ä")));
        assert_eq!((crab.last(0), crab.last(4), crab.last(9)), (Text::default(), crab.clone(), crab.clone()));
        assert_eq!(Text::latin1(&[0x61, 0xe4]), Text::from("aä"));
        assert_eq!(of(&[0xdc00, 0x4e2d]).length(), 2);
        assert_eq!(Text::utf16(&[0x61, 0, 0x62]), Text::from("a"));
    }
    #[test]
    fn half_a_pair_is_kept_and_two_halves_are_one_letter() {
        assert_eq!(of(&[0x22, 0xd83e, 0x0a, 0x1f]).quoted(), r#""\"\ud83e\n\u001f""#);
        assert_eq!(text![of(&[0xd83e]), of(&[0xdd80, 0x21])], Text::from("🦀!"));
        assert_eq!(text!["a", of(&[0xdd80]), 7u64, 0.5].quoted(), r#""a\udd8070.5""#);
        assert_eq!(text![of(&[0x41, 0xd83e]), "Ä"].lower(), text![of(&[0x61, 0xd83e]), "ä"]);
    }
}
