//! JSON as RFC 8259 has it, for files that can come from anywhere: how deep is asked before anything grows.

use std::collections::HashSet;
use std::fmt;

/// Up to this many names of an object are compared one by one
const FEW: usize = 16;
/// How deep lists and objects may lie in one another
const DEEPEST: usize = 64;

/// A text as JavaScript has them: half a surrogate pair is allowed, and kept in three bytes as UTF-8 would write it.
#[derive(Clone, PartialEq, Eq, Hash)]
pub struct Text(Vec<u8>);
impl Text {
    pub fn as_str(&self) -> Option<&str> {
        std::str::from_utf8(&self.0).ok()
    }
    /// Its letters as JavaScript counts them
    pub fn units(&self) -> Vec<u16> {
        self.letters()
            .flat_map(|letter| match char::from_u32(letter) {
                Some(c) => c.encode_utf16(&mut [0; 2]).to_vec(),
                None => vec![letter as u16], // Half a pair
            })
            .collect()
    }
    fn letters(&self) -> impl Iterator<Item = u32> + '_ {
        let mut at = 0;
        std::iter::from_fn(move || {
            let first = self.0.get(at)?;
            // UTF-8, and half a pair written as if it were a letter
            let length = [1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 3, 4][usize::from(first >> 4)];
            let bits = u32::from(first & (0xff >> if length == 1 { 0 } else { length + 1 }));
            let more = self.0[at + 1..].iter().take(length - 1);
            at += length;
            Some(more.fold(bits, |all, byte| all << 6 | u32::from(byte & 63)))
        })
    }
    /// As a text of JavaScript, in letters that every file can hold
    pub fn quoted(&self) -> String {
        let mut out = String::from("\"");
        for letter in self.letters() {
            match char::from_u32(letter) {
                Some(c @ ('"' | '\\')) => out.extend(['\\', c]),
                Some(c @ ' '..='~') => out.push(c),
                Some(c) => c.encode_utf16(&mut [0; 2]).iter().for_each(|unit| out.push_str(&format!("\\u{unit:04x}"))),
                None => out.push_str(&format!("\\u{letter:04x}")),
            }
        }
        out.push('"');
        out
    }
    fn put(&mut self, unit: u32) {
        // The second half of a pair that has its first half already
        if (0xdc00..0xe000).contains(&unit) && self.0.len() >= 3 {
            let at = self.0.len() - 3;
            let [a, b, c] = [self.0[at], self.0[at + 1], self.0[at + 2]].map(u32::from);
            let before = (a & 15) << 12 | (b & 63) << 6 | c & 63;
            if a >> 4 == 14 && (0xd800..0xdc00).contains(&before) {
                self.0.truncate(at);
                return self.put(0x10000 + ((before - 0xd800) << 10) + (unit - 0xdc00));
            }
        }
        match char::from_u32(unit) {
            Some(c) => self.0.extend_from_slice(c.encode_utf8(&mut [0; 4]).as_bytes()),
            None => self.0.extend([224 | (unit >> 12) as u8, 128 | (unit >> 6 & 63) as u8, 128 | (unit & 63) as u8]),
        }
    }
}
impl fmt::Debug for Text {
    fn fmt(&self, to: &mut fmt::Formatter) -> fmt::Result {
        write!(to, "{:?}", String::from_utf8_lossy(&self.0))
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum Json {
    Null,
    Bool(bool),
    Number(f64),
    Text(Text),
    List(Vec<Json>),
    /// In the order of the file. No name is there twice.
    Object(Vec<(String, Json)>),
}
impl Json {
    pub fn get(&self, name: &str) -> Option<&Json> {
        match self {
            Json::Object(fields) => fields.iter().find(|(key, _)| key == name).map(|(_, value)| value),
            _ => None,
        }
    }
    pub fn text(&self) -> Option<&str> {
        match self {
            Json::Text(text) => text.as_str(),
            _ => None,
        }
    }
    pub fn list(&self) -> Option<&[Json]> {
        match self {
            Json::List(all) => Some(all),
            _ => None,
        }
    }
    pub fn fields(&self) -> &[(String, Json)] {
        match self {
            Json::Object(fields) => fields,
            _ => &[],
        }
    }
    /// A whole number that is not negative
    pub fn count(&self) -> Option<u64> {
        match self {
            Json::Number(n) if *n >= 0.0 && n.fract() == 0.0 && *n < 9e15 => Some(*n as u64),
            _ => None,
        }
    }
}

struct Reader<'a> {
    deepest: usize,
    bytes: &'a [u8],
    at: usize,
    left_out: &'a [&'a str],
}
type Read<T> = Result<T, String>;

pub fn read(text: &str) -> Read<Json> {
    read_to(text, DEEPEST)
}
/// Where lists lie `deepest` in one another. Each needs a part of the stack, see `crate::deep`.
pub fn read_to(text: &str, deepest: usize) -> Read<Json> {
    read_without(text, deepest, &[])
}
/// The same without these fields of the outermost object. Of them only the brackets and quotes are looked at.
pub fn read_without(text: &str, deepest: usize, left_out: &[&str]) -> Read<Json> {
    let mut reader = Reader { deepest, bytes: text.as_bytes(), at: 0, left_out };
    let value = reader.value(0)?;
    reader.space();
    if reader.at < reader.bytes.len() {
        return reader.wrong("something stands behind the end");
    }
    Ok(value)
}

impl Reader<'_> {
    fn wrong<T>(&self, what: &str) -> Read<T> {
        Err(format!("no JSON at byte {}: {what}", self.at))
    }
    fn next(&self) -> u8 {
        self.bytes.get(self.at).copied().unwrap_or(0)
    }
    fn space(&mut self) {
        while matches!(self.next(), b' ' | b'\t' | b'\n' | b'\r') {
            self.at += 1;
        }
    }
    fn takes(&mut self, word: &str) -> bool {
        let is_there = self.bytes[self.at..].starts_with(word.as_bytes());
        if is_there {
            self.at += word.len();
        }
        is_there
    }
    fn value(&mut self, depth: usize) -> Read<Json> {
        if depth > self.deepest {
            return self.wrong("it lies too deep");
        }
        self.space();
        match self.next() {
            b'{' => self.object(depth),
            b'[' => self.list(depth),
            b'"' => Ok(Json::Text(self.text()?)),
            b'-' | b'0'..=b'9' => self.number(),
            _ if self.takes("null") => Ok(Json::Null),
            _ if self.takes("true") => Ok(Json::Bool(true)),
            _ if self.takes("false") => Ok(Json::Bool(false)),
            _ => self.wrong("a value is missing"),
        }
    }
    /// Whether another one follows, behind the first
    fn goes_on(&mut self, end: u8) -> Read<bool> {
        self.space();
        let next = self.next();
        if next != b',' && next != end {
            return self.wrong("a comma or an end is missing");
        }
        self.at += 1;
        Ok(next == b',')
    }
    fn is_empty(&mut self, end: u8) -> bool {
        self.at += 1;
        self.space();
        let is_empty = self.next() == end;
        self.at += usize::from(is_empty);
        is_empty
    }
    fn list(&mut self, depth: usize) -> Read<Json> {
        let mut all = Vec::new();
        if !self.is_empty(b']') {
            loop {
                all.push(self.value(depth + 1)?);
                if !self.goes_on(b']')? {
                    break;
                }
            }
        }
        Ok(Json::List(all))
    }
    fn object(&mut self, depth: usize) -> Read<Json> {
        let mut fields: Vec<(String, Json)> = Vec::new();
        let mut names = HashSet::new(); // Only for many, because one of a few is found sooner without
        if !self.is_empty(b'}') {
            loop {
                self.space();
                if self.next() != b'"' {
                    return self.wrong("a name is missing");
                }
                let name = self.text()?;
                let Some(name) = name.as_str().map(str::to_owned) else {
                    return self.wrong("a name is no text");
                };
                if fields.len() == FEW && names.is_empty() {
                    names = fields.iter().map(|(name, _)| name.clone()).collect();
                }
                let is_new = match names.is_empty() {
                    true => fields.iter().all(|(one, _)| *one != name),
                    false => names.insert(name.clone()),
                };
                if !is_new {
                    return self.wrong("a name is there twice");
                }
                self.space();
                if !self.takes(":") {
                    return self.wrong("a colon is missing");
                }
                if depth == 0 && self.left_out.contains(&name.as_str()) {
                    self.skip()?;
                } else {
                    fields.push((name, self.value(depth + 1)?));
                }
                if !self.goes_on(b'}')? {
                    break;
                }
            }
        }
        Ok(Json::Object(fields))
    }
    /// To the end of a value, whatever is in it
    fn skip(&mut self) -> Read<()> {
        let mut open = 0usize;
        while let Some(byte) = self.bytes.get(self.at) {
            match byte {
                b'"' => {
                    self.at += 1;
                    while !matches!(self.next(), b'"' | 0) {
                        self.at += if self.next() == b'\\' { 2 } else { 1 };
                    }
                }
                b'[' | b'{' => open += 1,
                b',' | b']' | b'}' if open == 0 => return Ok(()),
                b']' | b'}' => open -= 1,
                _ => {}
            }
            self.at += 1;
        }
        self.at = self.bytes.len();
        self.wrong("a value does not end")
    }
    fn number(&mut self) -> Read<Json> {
        let from = self.at;
        let digits = |reader: &mut Self| {
            let from = reader.at;
            while reader.next().is_ascii_digit() {
                reader.at += 1;
            }
            reader.at - from
        };
        self.takes("-");
        let first = self.next();
        let whole = digits(self);
        let mut is_right = whole == 1 || whole > 1 && first != b'0';
        if self.takes(".") {
            is_right &= digits(self) > 0;
        }
        if self.takes("e") || self.takes("E") {
            let _ = self.takes("+") || self.takes("-");
            is_right &= digits(self) > 0;
        }
        let text = std::str::from_utf8(&self.bytes[from..self.at]).unwrap_or("");
        match text.parse::<f64>() {
            Ok(n) if is_right && n.is_finite() => Ok(Json::Number(n)),
            _ => self.wrong("this is no number"),
        }
    }
    fn text(&mut self) -> Read<Text> {
        self.at += 1;
        let mut out = Text(Vec::new());
        loop {
            match self.next() {
                b'"' => {
                    self.at += 1;
                    return Ok(out);
                }
                b'\\' => {
                    self.at += 1;
                    let unit = self.escaped()?;
                    out.put(unit);
                }
                0..=31 => return self.wrong("a text does not end, or has a control character"),
                _ => {
                    let rest = &self.bytes[self.at..];
                    let end = rest.iter().position(|byte| matches!(byte, b'"' | b'\\' | 0..=31)).unwrap_or(rest.len());
                    out.0.extend_from_slice(&rest[..end]); // The file is UTF-8 already
                    self.at += end;
                }
            }
        }
    }
    fn escaped(&mut self) -> Read<u32> {
        let mark = self.next();
        self.at += 1;
        Ok(match mark {
            b'"' | b'\\' | b'/' => u32::from(mark),
            b'b' => 8,
            b'f' => 12,
            b'n' => 10,
            b'r' => 13,
            b't' => 9,
            b'u' => {
                let four = self.bytes.get(self.at..self.at + 4).unwrap_or(b"");
                let digits: Option<Vec<u32>> = four.iter().map(|byte| char::from(*byte).to_digit(16)).collect();
                let Some([a, b, c, d]) = digits.as_deref() else { return self.wrong("\\u needs four digits") };
                let unit = a << 12 | b << 8 | c << 4 | d;
                self.at += 4;
                unit
            }
            _ => return self.wrong("nothing is written like this behind \\"),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fields_that_nobody_wants_are_left_out() {
        let without = |text: &str| read_without(text, 9, &["why"]);
        for why in ["1", "null", r#""a\"}],""#, r#"[1,{"b":"]}\\"},[]]"#, "{}", r#" {"why":[2]} "#] {
            let of = |why: &str| format!(r#"{{"a":{{"why":1}},{why}"c":[3]}}"#);
            let one = without(&of(&format!(r#""why":{why},"#))).unwrap();
            assert_eq!(one, read(&of("")).unwrap(), "{why}");
            assert_eq!(without(&format!(r#"{{"why":{why}}}"#)).unwrap(), Json::Object(Vec::new()));
        }
        for text in [r#"{"why":"#, r#"{"why":[1}"#, r#"{"why":"a\"#, r#"{"why":"a"#, r#"{"why":[[1]"#, r#"{"why":1]"#] {
            assert!(without(text).is_err(), "{text}");
        }
    }
    #[test]
    fn a_name_twice_is_refused_among_few_and_many() {
        for count in [1, 15, 16, 17, 40] {
            let names = |last: usize| {
                let all: Vec<String> = (0..count).chain([last]).map(|n| format!(r#""n{n}":{n}"#)).collect();
                read(&format!("{{{}}}", all.join(",")))
            };
            assert_eq!(names(count).unwrap().fields().len(), count + 1);
            for twice in [0, count - 1] {
                assert!(names(twice).is_err(), "{twice} of {count}");
            }
        }
    }
    #[test]
    fn what_is_json_is_read() {
        let one = read(r#" {"a": [1, -0.5e2, true, null], "b": {"c": "x\n\u00e9é"}} "#).unwrap();
        assert_eq!(one.get("a").unwrap().list().unwrap()[1], Json::Number(-50.0));
        assert_eq!(one.get("b").unwrap().get("c").unwrap().text(), Some("x\néé"));
        assert_eq!(read(r#""\ud83d\ude00""#).unwrap().text(), Some("😀"));
        assert_eq!(read(r#""\ud83d""#).unwrap().text(), None);
        assert_ne!(read(r#""\ud83d""#), read(r#""\ud83e""#));
        for text in [r#""a\"\\\u000a\u00e9\u20ac\ud83d\ude00""#, r#""\ud83dx\ude00""#] {
            let Json::Text(one) = read(text).unwrap() else { panic!() };
            assert_eq!(one.quoted(), text);
        }
    }
    #[test]
    fn what_is_none_is_refused() {
        let deep = "[".repeat(100_000);
        let numbers = ["01", "1.", ".5", "+1", "1e999", "1 2", "[1 2]", "[1,]"];
        let texts = ["\"a", r#""\x""#, r#""\u12""#, r#""\u+123""#, "\"\t\""];
        let others = ["", "{", "nul", r#"{"a":1,}"#, r#"{"a":1,"a":2}"#, "{a:1}", &deep];
        for text in numbers.into_iter().chain(texts).chain(others) {
            assert!(read(text).is_err(), "{}", &text[..text.len().min(20)]);
        }
    }
}
