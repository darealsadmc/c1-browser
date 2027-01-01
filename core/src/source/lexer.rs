//! Cuts a text into words, numbers, texts and signs. Whether `/` divides or begins a regular expression, and whether
//! `}` ends a template, only the parser knows, so it asks for these two with `regexp` and `template`.

use super::letters::{begins_name, is_in_name};
use crate::value::number_of_text;
use std::collections::HashMap;

pub type Word = u32;
pub const NOWHERE: u32 = u32::MAX;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Wrong {
    pub at: u32,
    pub why: &'static str,
}
pub type Read<T> = Result<T, Wrong>;
pub fn wrong<T>(at: u32, why: &'static str) -> Read<T> {
    Err(Wrong { at, why })
}

/// Words that the parser asks for. They are the first ones of every text, so the number of a word says whether it is
/// one of them.
#[rustfmt::skip]
const KNOWN: [&str; 62] = [
    "", "break", "case", "catch", "class", "const", "continue", "debugger", "default", "delete", "do", "else", "enum",
    "export", "extends", "false", "finally", "for", "function", "if", "import", "in", "instanceof", "new", "null",
    "return", "super", "switch", "this", "throw", "true", "try", "typeof", "var", "void", "while", "with",
    // Reserved in strict code, or at some places only. `FREE` is the first.
    "implements", "interface", "let", "package", "private", "protected", "public", "static", "yield", "await",
    // Never reserved. `NAMED` is the first.
    "eval", "arguments", "async", "of", "get", "set", "from", "as", "using", "target", "meta", "constructor",
    "prototype", "__proto__", "accessor",
];
const FREE: Word = 37;
const NAMED: Word = 47;

pub struct Words {
    all: Vec<Vec<u16>>,
    by_text: HashMap<Vec<u16>, Word>,
}
impl Default for Words {
    fn default() -> Self {
        let mut words = Words { all: Vec::new(), by_text: HashMap::new() };
        for word in KNOWN {
            words.of(&word.encode_utf16().collect::<Vec<_>>());
        }
        words
    }
}
impl Words {
    pub fn of(&mut self, units: &[u16]) -> Word {
        if let Some(word) = self.by_text.get(units) {
            return *word;
        }
        let word = self.all.len() as Word;
        self.all.push(units.to_vec());
        self.by_text.insert(units.to_vec(), word);
        word
    }
    pub fn units(&self, word: Word) -> &[u16] {
        &self.all[word as usize]
    }
    pub fn text(&self, word: Word) -> String {
        String::from_utf16_lossy(self.units(word))
    }
    /// The word if it is one that the parser asks for, or an empty one
    pub fn known(word: Word) -> &'static str {
        KNOWN.get(word as usize).copied().unwrap_or("")
    }
    pub fn is_reserved(word: Word) -> bool {
        (1..FREE).contains(&word)
    }
    /// The same in strict code. `await` is asked for apart.
    pub fn is_reserved_when_strict(word: Word) -> bool {
        (1..NAMED).contains(&word) && Self::known(word) != "await"
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    End,
    Name,
    /// `#name`
    Private,
    Number,
    BigInt,
    Text,
    Sign,
}
#[derive(Clone, Copy, Debug)]
pub struct Token {
    pub kind: Kind,
    pub start: u32,
    pub end: u32,
    /// A sign, or a word that the parser asks for
    pub is: &'static str,
    /// The name, the text, or the digits of a BigInt
    pub word: Word,
    pub number: f64,
    /// A new line begins between the one before and this one.
    pub is_after_line: bool,
    /// A name that was written with `\u`
    pub is_escaped: bool,
    /// Where it has a number or a letter that strict code may not write: `017`, `'\1'`
    pub old: u32,
}
/// One piece of a template. `cooked` is nothing for an escape that is none.
pub struct Piece {
    pub cooked: Option<Word>,
    pub raw: Word,
    pub end: u32,
    pub is_last: bool,
}

/// Longer ones first
#[rustfmt::skip]
const SIGNS: [&str; 58] = [
    ">>>=", "...", "===", "!==", "**=", "<<=", ">>=", ">>>", "&&=", "||=", "??=", "=>", "==", "!=", "<=", ">=", "&&",
    "||", "??", "?.", "++", "--", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "<<", ">>", "**", "{", "}", "(",
    ")", "[", "]", ";", ",", "<", ">", "+", "-", "*", "/", "%", "&", "|", "^", "!", "~", "?", ":", "=", ".", "@",
];

pub struct Lexer<'a> {
    pub text: &'a [u16],
    pub at: usize,
    pub is_module: bool,
    pub words: Words,
}
fn is_line_end(c: u16) -> bool {
    matches!(c, 10 | 13 | 0x2028 | 0x2029)
}
fn is_space(c: u16) -> bool {
    matches!(c, 9 | 11 | 12 | 32 | 0xa0 | 0x1680 | 0x2000..=0x200a | 0x202f | 0x205f | 0x3000 | 0xfeff)
}
fn digit(c: u16) -> u32 {
    char::from_u32(u32::from(c)).and_then(|c| c.to_digit(36)).unwrap_or(99)
}
const fn letter(c: char) -> u16 {
    c as u16
}

impl<'a> Lexer<'a> {
    pub fn new(text: &'a [u16], is_module: bool) -> Self {
        let mut lexer = Lexer { text, at: 0, is_module, words: Words::default() };
        if lexer.is("#!") {
            lexer.to_line_end();
        }
        lexer
    }
    pub fn unit(&self, at: usize) -> u16 {
        self.text.get(at).copied().unwrap_or(0)
    }
    fn is_end(&self) -> bool {
        self.at >= self.text.len()
    }
    fn is(&self, sign: &str) -> bool {
        sign.bytes().enumerate().all(|(n, c)| self.text.get(self.at + n) == Some(&u16::from(c)))
    }
    /// The letter there and how many units it takes
    fn letter(&self, at: usize) -> (u32, usize) {
        let c = self.unit(at);
        let next = self.unit(at + 1);
        if (0xd800..0xdc00).contains(&c) && (0xdc00..0xe000).contains(&next) {
            return (0x10000 + (u32::from(c - 0xd800) << 10) + u32::from(next - 0xdc00), 2);
        }
        (u32::from(c), 1)
    }
    fn to_line_end(&mut self) {
        while !self.is_end() && !is_line_end(self.unit(self.at)) {
            self.at += 1;
        }
    }
    /// Steps over white space and comments. Whether a line ended in them.
    pub fn skip(&mut self) -> Read<bool> {
        let mut is_after_line = self.at == 0;
        while !self.is_end() {
            let c = self.unit(self.at);
            if is_line_end(c) {
                is_after_line = true;
                self.at += 1;
            } else if is_space(c) {
                self.at += 1;
            } else if self.is("//") {
                self.to_line_end();
            } else if self.is("/*") {
                let from = self.at;
                self.at += 2;
                while !self.is("*/") {
                    if self.is_end() {
                        return wrong(from as u32, "a comment has no end");
                    }
                    is_after_line |= is_line_end(self.unit(self.at));
                    self.at += 1;
                }
                self.at += 2;
            } else if !self.is_module && (self.is("<!--") || (is_after_line && self.is("-->"))) {
                self.to_line_end();
            } else {
                break;
            }
        }
        Ok(is_after_line)
    }
    pub fn next(&mut self) -> Read<Token> {
        let is_after_line = self.skip()?;
        let start = self.at as u32;
        let mut token = Token {
            kind: Kind::End,
            start,
            end: start,
            is: "",
            word: 0,
            number: 0.0,
            is_after_line,
            is_escaped: false,
            old: NOWHERE,
        };
        if self.is_end() {
            return Ok(token);
        }
        let c = self.unit(self.at);
        match char::from_u32(u32::from(c)).unwrap_or(' ') {
            '0'..='9' => self.number(&mut token)?,
            '.' if digit(self.unit(self.at + 1)) < 10 => self.number(&mut token)?,
            '"' | '\'' => self.string(&mut token, c)?,
            '#' => {
                self.at += 1;
                self.name(&mut token)?;
                token.kind = Kind::Private;
                token.is = "";
            }
            '\\' => self.name(&mut token)?,
            '`' => {
                self.at += 1;
                (token.kind, token.is) = (Kind::Sign, "`");
            }
            _ if begins_name(self.letter(self.at).0) => self.name(&mut token)?,
            _ => {
                let Some(sign) = SIGNS.into_iter().find(|sign| self.is(sign)) else {
                    return wrong(start, "a letter that belongs to nothing");
                };
                // `a?.5:1` is no optional access.
                let sign = if sign == "?." && digit(self.unit(self.at + 2)) < 10 { "?" } else { sign };
                self.at += sign.len();
                (token.kind, token.is) = (Kind::Sign, sign);
            }
        }
        token.end = self.at as u32;
        Ok(token)
    }
    fn name(&mut self, token: &mut Token) -> Read<()> {
        let from = self.at;
        let mut is_first = true;
        let mut units: Option<Vec<u16>> = None; // Only of one with an escape
        loop {
            let (c, size) = self.letter(self.at);
            let is_escape = c == u32::from(b'\\');
            let at = self.at;
            let c = if is_escape {
                self.at += 1;
                if self.unit(self.at) != letter('u') {
                    return wrong(at as u32, "only \\u can stand in a name");
                }
                self.at += 1;
                self.code_point().ok_or(Wrong { at: at as u32, why: "no letter has this number" })?
            } else {
                c
            };
            let fits = if is_first { begins_name(c) } else { is_in_name(c) };
            if !fits && is_escape {
                return wrong(at as u32, "this letter can not stand in a name");
            }
            if !fits || (!is_escape && at >= self.text.len()) {
                break;
            }
            if is_escape {
                let units = units.get_or_insert_with(|| self.text[from..at].to_vec());
                units.extend_from_slice(char::from_u32(c).unwrap_or('?').encode_utf16(&mut [0; 2]));
            } else {
                self.at += size;
                if let Some(units) = &mut units {
                    units.extend_from_slice(&self.text[at..self.at]);
                }
            }
            is_first = false;
        }
        if is_first {
            return wrong(from as u32, "a name was expected");
        }
        token.is_escaped = units.is_some();
        token.kind = Kind::Name;
        token.word = match units {
            Some(units) => self.words.of(&units),
            None => self.words.of(&self.text[from..self.at]),
        };
        token.is = Words::known(token.word);
        Ok(())
    }
    /// Behind `\u`: four digits, or as many as there are in braces
    fn code_point(&mut self) -> Option<u32> {
        if self.unit(self.at) != letter('{') {
            return self.hex(4);
        }
        self.at += 1;
        let mut c = 0;
        let from = self.at;
        while digit(self.unit(self.at)) < 16 {
            c = c * 16 + digit(self.unit(self.at));
            if c > 0x10ffff {
                return None;
            }
            self.at += 1;
        }
        let is_whole = self.at > from && self.unit(self.at) == letter('}');
        self.at += usize::from(is_whole);
        is_whole.then_some(c)
    }
    fn hex(&mut self, count: usize) -> Option<u32> {
        let mut c = 0;
        for _ in 0..count {
            let one = digit(self.unit(self.at));
            if one > 15 {
                return None;
            }
            c = c * 16 + one;
            self.at += 1;
        }
        Some(c)
    }

    /// Digits with `_` between them, added to `out`
    fn digits(&mut self, base: u32, out: &mut String, may_part: bool) -> Read<()> {
        let mut was_digit = false;
        loop {
            let c = self.unit(self.at);
            if c == letter('_') {
                if !may_part || !was_digit || digit(self.unit(self.at + 1)) >= base {
                    return wrong(self.at as u32, "`_` can only stand between two digits");
                }
                was_digit = false;
            } else if digit(c) < base {
                out.push(c as u8 as char);
                was_digit = true;
            } else {
                return Ok(());
            }
            self.at += 1;
        }
    }
    fn number(&mut self, token: &mut Token) -> Read<()> {
        let from = self.at;
        let mut text = String::new();
        let first = self.unit(self.at);
        let second = u8::try_from(self.unit(self.at + 1)).unwrap_or(0).to_ascii_lowercase();
        token.kind = Kind::Number;
        let base = match second {
            _ if first != letter('0') => 10,
            b'x' => 16,
            b'o' => 8,
            b'b' => 2,
            _ => 10,
        };
        if base != 10 {
            self.at += 2;
            text.push('0');
            text.push(second as char);
            self.digits(base, &mut text, true)?;
            if text.len() < 3 {
                return wrong(from as u32, "a number has no digits");
            }
        } else {
            // `017` is 15, and `019` is 19. Neither can have a `_`, also not right behind the 0.
            let is_old = first == letter('0') && (second.is_ascii_digit() || second == b'_');
            self.digits(10, &mut text, !is_old)?;
            if is_old {
                token.old = from as u32;
                if text.bytes().all(|c| c < b'8') {
                    text.insert_str(1, "o");
                }
            }
        }
        let is_whole = base != 10 || token.old != NOWHERE;
        if token.old == NOWHERE && !text.is_empty() && self.unit(self.at) == letter('n') {
            self.at += 1;
            token.kind = Kind::BigInt;
            token.word = self.words.of(&text.encode_utf16().collect::<Vec<_>>());
            return self.is_over(from);
        }
        let may_go_on = !is_whole || (token.old != NOWHERE && !text.starts_with("0o"));
        if may_go_on && self.unit(self.at) == letter('.') {
            text.push('.');
            self.at += 1;
            if self.unit(self.at) == letter('_') {
                return wrong(self.at as u32, "`_` can only stand between two digits");
            }
            self.digits(10, &mut text, true)?;
        }
        if may_go_on && matches!(self.unit(self.at), 0x45 | 0x65) {
            text.push('e');
            self.at += 1;
            if matches!(self.unit(self.at), 0x2b | 0x2d) {
                text.push(self.unit(self.at) as u8 as char);
                self.at += 1;
            }
            let count = text.len();
            self.digits(10, &mut text, true)?;
            if text.len() == count {
                return wrong(from as u32, "a number has no digits behind its `e`");
            }
        }
        token.number = number_of_text(&text);
        self.is_over(from)
    }
    fn is_over(&self, from: usize) -> Read<()> {
        let c = self.letter(self.at).0;
        if self.at < self.text.len() && (is_in_name(c) || c == u32::from(b'\\')) {
            return wrong(from as u32, "a name begins right behind a number");
        }
        Ok(())
    }

    fn string(&mut self, token: &mut Token, quote: u16) -> Read<()> {
        let from = self.at;
        self.at += 1;
        let mut units = Vec::new();
        loop {
            let c = self.unit(self.at);
            if self.is_end() || matches!(c, 10 | 13) {
                return wrong(from as u32, "a text has no end");
            }
            self.at += 1;
            if c == quote {
                break;
            }
            if c != letter('\\') {
                units.push(c);
                continue;
            }
            let at = self.at as u32 - 1;
            match self.escape(&mut units, false) {
                Some(true) => token.old = token.old.min(at),
                Some(false) => {}
                None => return wrong(at, "an escape that is none"),
            }
        }
        token.kind = Kind::Text;
        token.word = self.words.of(&units);
        Ok(())
    }
    /// What stands behind a backslash. Nothing if it is no escape, and whether strict code may not write it.
    fn escape(&mut self, units: &mut Vec<u16>, is_template: bool) -> Option<bool> {
        let c = self.unit(self.at);
        if self.is_end() {
            return None;
        }
        self.at += 1;
        let (next, mut is_old) = (self.unit(self.at), false);
        let one = match char::from_u32(u32::from(c)).unwrap_or(' ') {
            'n' => 10,
            'r' => 13,
            't' => 9,
            'b' => 8,
            'v' => 11,
            'f' => 12,
            '\r' if next == 10 => {
                self.at += 1;
                return Some(false);
            }
            '\r' | '\n' | '\u{2028}' | '\u{2029}' => return Some(false),
            'x' => self.hex(2)? as u16,
            'u' => {
                let c = self.code_point()?;
                match char::from_u32(c) {
                    Some(c) => units.extend_from_slice(c.encode_utf16(&mut [0; 2])),
                    None => units.push(c as u16), // Half of a pair
                }
                return Some(false);
            }
            '0' if digit(next) > 9 => 0,
            '0'..='9' if is_template => return None,
            '0'..='7' => {
                is_old = true;
                let mut n = digit(c);
                // Three digits at most, and not beyond 255
                for _ in 0..2 {
                    let one = digit(self.unit(self.at));
                    if one > 7 || n * 8 + one > 255 {
                        break;
                    }
                    n = n * 8 + one;
                    self.at += 1;
                }
                n as u16
            }
            '8' | '9' => {
                is_old = true;
                c
            }
            _ => c,
        };
        units.push(one);
        Some(is_old)
    }
    /// A piece of a template, from behind "`" or `}` to the next `${` or "`"
    pub fn template(&mut self, from: u32) -> Read<Piece> {
        self.at = from as usize;
        let (mut cooked, mut raw) = (Some(Vec::new()), Vec::new());
        loop {
            let c = self.unit(self.at);
            if self.is_end() {
                return wrong(from, "a template has no end");
            }
            let end = self.at as u32;
            let is_last = c == letter('`');
            if is_last || self.is("${") {
                self.at += if is_last { 1 } else { 2 };
                let raw = self.words.of(&raw);
                let cooked = cooked.map(|units| self.words.of(&units));
                return Ok(Piece { cooked, raw, end, is_last });
            }
            self.at += 1;
            // Every end of a line is `\n` in a template.
            let is_pair = c == 13 && self.unit(self.at) == 10;
            if c == letter('\\') {
                let begun = self.at - 1;
                let is_fine = match &mut cooked {
                    Some(units) => self.escape(units, true).is_some(),
                    None => self.escape(&mut Vec::new(), true).is_some(),
                };
                if !is_fine {
                    cooked = None;
                }
                let mut n = begun;
                while n < self.at {
                    let c = self.unit(n);
                    n += 1 + usize::from(c == 13 && self.unit(n + 1) == 10);
                    raw.push(if c == 13 { 10 } else { c });
                }
                continue;
            }
            self.at += usize::from(is_pair);
            let c = if c == 13 { 10 } else { c };
            raw.push(c);
            if let Some(units) = &mut cooked {
                units.push(c);
            }
        }
    }
    /// The regular expression that begins there: its pattern and its flags
    pub fn regexp(&mut self, from: u32) -> Read<(Word, Word)> {
        self.at = from as usize + 1;
        let (begun, mut is_in_class) = (self.at, false);
        loop {
            let c = self.unit(self.at);
            if self.is_end() || is_line_end(c) {
                return wrong(from, "a regular expression has no end");
            }
            match char::from_u32(u32::from(c)).unwrap_or(' ') {
                '\\' => {
                    self.at += 1;
                    if self.is_end() || is_line_end(self.unit(self.at)) {
                        return wrong(from, "a regular expression has no end");
                    }
                }
                '[' => is_in_class = true,
                ']' => is_in_class = false,
                '/' if !is_in_class => break,
                _ => {}
            }
            self.at += 1;
        }
        let pattern = self.words.of(&self.text[begun..self.at]);
        self.at += 1;
        let begun = self.at;
        while !self.is_end() && is_in_name(self.letter(self.at).0) {
            self.at += self.letter(self.at).1;
        }
        let flags = &self.text[begun..self.at];
        let is_flag = |(n, c): (usize, &u16)| {
            let is_known = u8::try_from(*c).is_ok_and(|c| b"dgimsuvy".contains(&c));
            is_known && !flags[..n].contains(c)
        };
        let has = |c: char| flags.contains(&letter(c));
        if self.unit(self.at) == letter('\\') || !flags.iter().enumerate().all(is_flag) || (has('u') && has('v')) {
            return wrong(begun as u32, "a flag of a regular expression that is none");
        }
        let flags = self.words.of(flags);
        Ok((pattern, flags))
    }
}
