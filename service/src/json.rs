//! JSON as agents and tools send it. Numbers stay as they were written, so an id or a large number comes back unchanged.

use std::fmt::{self, Write};

/// Deeper than any message, and not so deep that reading it runs out of stack
const MOST_DEEP: usize = 200;

#[derive(Clone, Debug, PartialEq)]
pub enum Json {
    Null,
    Bool(bool),
    Number(String),
    Text(String),
    List(Vec<Json>),
    /// In the order in which they came
    Object(Vec<(String, Json)>),
}
impl Json {
    pub fn read(text: &str) -> Result<Json, String> {
        let mut reader = Reader { all: text, at: 0 };
        let value = reader.value(0)?;
        reader.space();
        if reader.at < text.len() {
            return Err(reader.wrong("the end"));
        }
        Ok(value)
    }
    pub fn text(text: impl Into<String>) -> Json {
        Json::Text(text.into())
    }
    pub fn number(number: impl fmt::Display) -> Json {
        Json::Number(number.to_string())
    }
    pub fn object<const N: usize>(fields: [(&str, Json); N]) -> Json {
        Json::Object(fields.into_iter().map(|(name, value)| (name.to_string(), value)).collect())
    }
    /// The last field of this name, as in JavaScript
    pub fn get(&self, name: &str) -> Option<&Json> {
        match self {
            Json::Object(fields) => fields.iter().rev().find(|(one, _)| one == name).map(|(_, value)| value),
            _ => None,
        }
    }
    pub fn set(&mut self, name: &str, value: Json) {
        if let Json::Object(fields) = self {
            fields.retain(|(one, _)| one != name);
            fields.push((name.to_string(), value));
        }
    }
    pub fn as_text(&self) -> Option<&str> {
        match self {
            Json::Text(text) => Some(text),
            _ => None,
        }
    }
    pub fn as_list(&self) -> Option<&[Json]> {
        match self {
            Json::List(all) => Some(all),
            _ => None,
        }
    }
    pub fn as_number<T: std::str::FromStr>(&self) -> Option<T> {
        match self {
            Json::Number(text) => text.parse().ok(),
            _ => None,
        }
    }
    /// What lies behind these names, one in the other
    pub fn at(&self, names: &[&str]) -> Option<&Json> {
        names.iter().try_fold(self, |value, name| value.get(name))
    }
    pub fn text_at(&self, names: &[&str]) -> Option<&str> {
        self.at(names)?.as_text()
    }
}

impl fmt::Display for Json {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Json::Null => f.write_str("null"),
            Json::Bool(is) => write!(f, "{is}"),
            Json::Number(text) => f.write_str(text),
            Json::Text(text) => quoted(f, text),
            Json::List(all) => {
                f.write_char('[')?;
                for (i, one) in all.iter().enumerate() {
                    f.write_str(if i > 0 { "," } else { "" })?;
                    one.fmt(f)?;
                }
                f.write_char(']')
            }
            Json::Object(fields) => {
                f.write_char('{')?;
                for (i, (name, value)) in fields.iter().enumerate() {
                    f.write_str(if i > 0 { "," } else { "" })?;
                    quoted(f, name)?;
                    f.write_char(':')?;
                    value.fmt(f)?;
                }
                f.write_char('}')
            }
        }
    }
}
fn quoted(f: &mut fmt::Formatter, text: &str) -> fmt::Result {
    f.write_char('"')?;
    for c in text.chars() {
        match c {
            '"' => f.write_str("\\\"")?,
            '\\' => f.write_str("\\\\")?,
            '\n' => f.write_str("\\n")?,
            // Some clients end a line at the last two.
            '\0'..='\x1f' | '\u{2028}' | '\u{2029}' => write!(f, "\\u{:04x}", c as u32)?,
            _ => f.write_char(c)?,
        }
    }
    f.write_char('"')
}

struct Reader<'a> {
    all: &'a str,
    at: usize,
}
impl Reader<'_> {
    fn rest(&self) -> &str {
        &self.all[self.at..]
    }
    fn next(&self) -> Option<u8> {
        self.all.as_bytes().get(self.at).copied()
    }
    fn wrong(&self, expected: &str) -> String {
        format!("No JSON: {expected} was expected at byte {}", self.at)
    }
    fn space(&mut self) {
        while matches!(self.next(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.at += 1;
        }
    }
    fn is(&mut self, byte: u8) -> bool {
        self.space();
        let is = self.next() == Some(byte);
        self.at += usize::from(is);
        is
    }
    fn value(&mut self, deep: usize) -> Result<Json, String> {
        if deep > MOST_DEEP {
            return Err(format!("No JSON that is read here: more than {MOST_DEEP} lists in each other"));
        }
        self.space();
        match self.next() {
            Some(b'"') => self.text().map(Json::Text),
            Some(b'[') => {
                self.at += 1;
                let mut all = Vec::new();
                while !self.is(b']') {
                    if !all.is_empty() && !self.is(b',') {
                        return Err(self.wrong(", or ]"));
                    }
                    all.push(self.value(deep + 1)?);
                }
                Ok(Json::List(all))
            }
            Some(b'{') => {
                self.at += 1;
                let mut fields = Vec::new();
                while !self.is(b'}') {
                    if !fields.is_empty() && !self.is(b',') {
                        return Err(self.wrong(", or }"));
                    }
                    self.space();
                    let name = self.text()?;
                    if !self.is(b':') {
                        return Err(self.wrong(":"));
                    }
                    fields.push((name, self.value(deep + 1)?));
                }
                Ok(Json::Object(fields))
            }
            _ => self.word(),
        }
    }
    fn word(&mut self) -> Result<Json, String> {
        for (word, value) in [("null", Json::Null), ("true", Json::Bool(true)), ("false", Json::Bool(false))] {
            if self.rest().starts_with(word) {
                self.at += word.len();
                return Ok(value);
            }
        }
        let length = number_length(self.rest().as_bytes()).ok_or_else(|| self.wrong("a value"))?;
        let number = self.rest()[..length].to_string();
        self.at += length;
        Ok(Json::Number(number))
    }
    fn text(&mut self) -> Result<String, String> {
        if self.next() != Some(b'"') {
            return Err(self.wrong("\""));
        }
        self.at += 1;
        let mut text = String::new();
        loop {
            let plain = self.rest().find(|c: char| c == '"' || c == '\\' || c < ' ').ok_or_else(|| self.wrong("\""))?;
            text.push_str(&self.rest()[..plain]);
            self.at += plain;
            match self.next() {
                Some(b'"') => {
                    self.at += 1;
                    return Ok(text);
                }
                Some(b'\\') => {
                    self.at += 1;
                    text.push(self.escaped()?);
                }
                _ => return Err(self.wrong("no control character")),
            }
        }
    }
    fn escaped(&mut self) -> Result<char, String> {
        let kind = self.next().ok_or_else(|| self.wrong("a letter"))?;
        let plain = match kind {
            b'"' | b'\\' | b'/' => kind as char,
            b'b' => '\x08',
            b'f' => '\x0c',
            b'n' => '\n',
            b'r' => '\r',
            b't' => '\t',
            b'u' => {
                self.at += 1;
                return self.unit_pair();
            }
            _ => return Err(self.wrong("an escape")),
        };
        self.at += 1;
        Ok(plain)
    }
    /// Half of a pair alone is no character. JavaScript keeps it, here it becomes the sign for what can not be read.
    fn unit_pair(&mut self) -> Result<char, String> {
        let first = self.unit()?;
        if (0xd800..0xdc00).contains(&first) && self.rest().starts_with("\\u") {
            let back = self.at;
            self.at += 2;
            let second = self.unit()?;
            if (0xdc00..0xe000).contains(&second) {
                let both = 0x10000 + ((first - 0xd800) << 10) + (second - 0xdc00);
                return Ok(char::from_u32(both).unwrap_or('\u{fffd}'));
            }
            self.at = back;
        }
        Ok(char::from_u32(first).unwrap_or('\u{fffd}'))
    }
    fn unit(&mut self) -> Result<u32, String> {
        let digits = self.all.as_bytes().get(self.at..self.at + 4).filter(|all| all.iter().all(u8::is_ascii_hexdigit));
        let digits = digits.ok_or_else(|| self.wrong("four digits"))?;
        let unit = digits.iter().fold(0, |sum, one| sum * 16 + (*one as char).to_digit(16).unwrap_or(0));
        self.at += 4;
        Ok(unit)
    }
}
/// `-1.5e+3`, and not `01`, `1.` or `+1`
fn number_length(all: &[u8]) -> Option<usize> {
    let digits = |from: usize| all[from.min(all.len())..].iter().take_while(|b| b.is_ascii_digit()).count();
    let start = usize::from(all.first() == Some(&b'-'));
    let whole = digits(start);
    if whole == 0 || (whole > 1 && all[start] == b'0') {
        return None;
    }
    let mut at = start + whole;
    if all.get(at) == Some(&b'.') {
        let part = digits(at + 1);
        at += (part > 0).then_some(part + 1)?;
    }
    if matches!(all.get(at), Some(b'e' | b'E')) {
        let sign = usize::from(matches!(all.get(at + 1), Some(b'+' | b'-')));
        let part = digits(at + 1 + sign);
        at += (part > 0).then_some(part + 1 + sign)?;
    }
    Some(at)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_is_read_is_written_the_same() {
        for text in [
            "null",
            "[true,false]",
            r#"{"id":12345678901234567890,"b":[1.50,-0,1e+3],"a":"x\"\\\n\u0001"}"#,
            "{}",
            "[]",
            r#""ä 🦀""#,
        ] {
            assert_eq!(Json::read(text).unwrap().to_string(), text);
        }
        assert_eq!(Json::read(r#" { "a" : [ 1 , 2 ] } "#).unwrap().to_string(), r#"{"a":[1,2]}"#);
        assert_eq!(Json::read(r#""\ud83e\udd80\/\u00e4""#).unwrap(), Json::text("🦀/ä"));
        assert_eq!(Json::read(r#""\ud83ex""#).unwrap(), Json::text("\u{fffd}x"));
        assert_eq!(Json::text("a\u{2028}b").to_string(), r#""a\u2028b""#);
    }
    #[test]
    fn what_is_no_json_is_refused() {
        for text in [
            "",
            "{",
            "[1,]",
            "[,1]",
            "{\"a\"}",
            "{a:1}",
            "01",
            "1.",
            "+1",
            "1e",
            "-",
            "tru",
            "\"a",
            "\"\n\"",
            "\"\\x\"",
            "\"\\u12\"",
            "1 2",
            "{\"a\":1,}",
            "NaN",
        ] {
            assert!(Json::read(text).is_err(), "{text}");
        }
        assert!(Json::read(&"[".repeat(1_000_000)).is_err());
    }
    #[test]
    fn a_field_is_found_and_set() {
        let mut one = Json::read(r#"{"a":1,"b":2,"a":3}"#).unwrap();
        assert_eq!(one.get("a"), Some(&Json::number(3)));
        one.set("a", Json::Null);
        assert_eq!(one.to_string(), r#"{"b":2,"a":null}"#);
        assert_eq!(Json::Null.get("a"), None);
    }
}
