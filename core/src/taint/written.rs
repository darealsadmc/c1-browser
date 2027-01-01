//! What JSON.stringify() wrote, in the units of JavaScript: a name or a text in it can hold half a character, which no
//! `String` can.

/// Lists in lists that are read. Whoever has more is not split.
const DEEPEST: usize = 10_000;

pub enum Written {
    Null,
    Bool(bool),
    Number(f64),
    Text(Vec<u16>),
    List(Vec<Written>),
    /// Each name once, where it stood first, with what came last
    Object(Vec<(Vec<u16>, Written)>),
}

/// Nothing for what is no JSON
pub fn read(text: &[u16]) -> Option<Written> {
    let mut from = Reader { text, at: 0 };
    let is = from.value(0)?;
    from.space();
    (from.at == text.len()).then_some(is)
}

struct Reader<'a> {
    text: &'a [u16],
    at: usize,
}
impl Reader<'_> {
    fn peek(&self) -> Option<u8> {
        self.text.get(self.at).and_then(|unit| u8::try_from(*unit).ok())
    }
    fn space(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\n' | b'\r')) {
            self.at += 1;
        }
    }
    fn is_next(&mut self, sign: u8) -> bool {
        self.space();
        let is_it = self.peek() == Some(sign);
        self.at += usize::from(is_it);
        is_it
    }
    fn word(&mut self, word: &str, is: Written) -> Option<Written> {
        for sign in word.bytes() {
            (self.peek()? == sign).then_some(())?;
            self.at += 1;
        }
        Some(is)
    }
    fn value(&mut self, depth: usize) -> Option<Written> {
        if depth > DEEPEST {
            return None;
        }
        self.space();
        match self.peek()? {
            b'n' => self.word("null", Written::Null),
            b't' => self.word("true", Written::Bool(true)),
            b'f' => self.word("false", Written::Bool(false)),
            b'"' => Some(Written::Text(self.quoted()?)),
            b'[' => self.list(depth),
            b'{' => self.object(depth),
            _ => self.number(),
        }
    }
    fn list(&mut self, depth: usize) -> Option<Written> {
        self.at += 1;
        let mut all = Vec::new();
        if self.is_next(b']') {
            return Some(Written::List(all));
        }
        loop {
            all.push(self.value(depth + 1)?);
            if self.is_next(b']') {
                return Some(Written::List(all));
            }
            self.is_next(b',').then_some(())?;
        }
    }
    fn object(&mut self, depth: usize) -> Option<Written> {
        self.at += 1;
        let mut all: Vec<(Vec<u16>, Written)> = Vec::new();
        let mut places: std::collections::HashMap<Vec<u16>, usize> = Default::default();
        if self.is_next(b'}') {
            return Some(Written::Object(all));
        }
        loop {
            self.space();
            let name = self.quoted()?;
            self.is_next(b':').then_some(())?;
            let is = self.value(depth + 1)?;
            match places.get(&name) {
                Some(at) => all[*at].1 = is,
                None => {
                    places.insert(name.clone(), all.len());
                    all.push((name, is));
                }
            }
            if self.is_next(b'}') {
                return Some(Written::Object(all));
            }
            self.is_next(b',').then_some(())?;
        }
    }
    fn quoted(&mut self) -> Option<Vec<u16>> {
        (self.peek()? == b'"').then_some(())?;
        self.at += 1;
        let mut out = Vec::new();
        loop {
            let unit = *self.text.get(self.at)?;
            self.at += 1;
            match unit {
                0x22 => return Some(out),
                0x5c => out.push(self.escape()?),
                0..=0x1f => return None,
                _ => out.push(unit),
            }
        }
    }
    fn escape(&mut self) -> Option<u16> {
        let sign = self.peek()?;
        self.at += 1;
        Some(match sign {
            b'"' | b'\\' | b'/' => sign.into(),
            b'b' => 8,
            b'f' => 12,
            b'n' => 10,
            b'r' => 13,
            b't' => 9,
            b'u' => {
                let mut unit = 0;
                for _ in 0..4 {
                    unit = unit << 4 | char::from(self.peek()?).to_digit(16)? as u16;
                    self.at += 1;
                }
                unit
            }
            _ => return None,
        })
    }
    fn number(&mut self) -> Option<Written> {
        let start = self.at;
        while matches!(self.peek(), Some(b'0'..=b'9' | b'-' | b'+' | b'.' | b'e' | b'E')) {
            self.at += 1;
        }
        let text = String::from_utf16(&self.text[start..self.at]).ok()?;
        text.parse().ok().map(Written::Number)
    }
}
