//! A formula as text that reads like JavaScript.

use super::accessor::{GETS, SETS};
use super::builtin::{is_of_math, is_of_texts};
use super::kind::Kind;
use super::{Formulas, Item, F};
use crate::value::{text_of_number, Val};

/// What things are called. Nothing means that they have no name of their own.
pub trait Names {
    fn variable(&self, _name: &str) -> Option<String> {
        None
    }
    fn object(&self, _name: &str) -> Option<String> {
        None
    }
    fn operand(&self, _n: f64) -> Option<String> {
        None
    }
    fn address(&self, _n: f64) -> Option<String> {
        None
    }
    fn cell(&self, _all: &Formulas, _f: F) -> Option<String> {
        None
    }
    /// Of a list, found by this formula
    fn list(&self, _holder: F) -> Option<String> {
        None
    }
}
pub struct NoNames;
impl Names for NoNames {}

/// Levels that are written. A formula of a real program has some dozens.
const DEEPEST: u32 = 2000;
/// Parts that are written. What is used twice is written twice, so a small formula can become an endless text.
const MOST: u64 = 1 << 22;

/// What the interpreter made with its own constructors and functions inherits its code, which no program holds.
/// `INTERPRETER` is defined in the first lines of the program, see decompile/heading.rs.
const MADE: [(&str, &str); 4] = [
    ("array", "[]"),
    ("object", "{}"),
    ("instance", "{ __proto__: INTERPRETER }"),
    ("function", "Object.setPrototypeOf(function () { INTERPRETER.code; }, INTERPRETER)"),
];
const RANK: [(&str, u8); 25] = [
    ("&&", 4),
    ("||", 3),
    ("**", 13),
    ("*", 12),
    ("/", 12),
    ("%", 12),
    ("+", 11),
    ("-", 11),
    ("<<", 10),
    (">>", 10),
    (">>>", 10),
    ("<", 9),
    (">", 9),
    ("<=", 9),
    (">=", 9),
    ("in", 9),
    ("instanceof", 9),
    ("==", 8),
    ("!==", 8),
    ("!=", 8),
    ("===", 8),
    ("&", 7),
    ("^", 6),
    ("|", 5),
    ("", 0),
];
/// `const { a, ...rest } = from` gives a new object without some of the names. These are not read, or a getter would
/// run for nothing.
const REST: &str = "((o, ...left) => Object.fromEntries(Reflect.ownKeys(o).filter((k) => !left.includes(k) && \
    {}.propertyIsEnumerable.call(o, k)).map((k) => [k, o[k]])))";
const NAMES: &str = "((o) => { const names = []; for (const k in o) names.push(k); return names; })";

/// A text in quotes as JSON has it
pub fn quoted(units: &[u16]) -> String {
    let mut out = String::from("\"");
    for letter in char::decode_utf16(units.iter().copied()) {
        match letter {
            Ok(c @ ('"' | '\\')) => out.extend(['\\', c]),
            Ok('\n') => out.push_str("\\n"),
            Ok('\r') => out.push_str("\\r"),
            Ok('\t') => out.push_str("\\t"),
            Ok('\u{8}') => out.push_str("\\b"),
            Ok('\u{c}') => out.push_str("\\f"),
            Ok(c) if c < ' ' => out.push_str(&format!("\\u{:04x}", u32::from(c))),
            Ok(c) => out.push(c),
            Err(half) => out.push_str(&format!("\\u{:04x}", half.unpaired_surrogate())),
        }
    }
    out.push('"');
    out
}
/// A whole number in hexadecimal, as `toString(16)` of V8 gives it
fn hexadecimal(n: f64) -> String {
    let bits = n.to_bits();
    let moved = (bits >> 52 & 2047) as i32 - 1075;
    let digits = bits & ((1 << 52) - 1) | 1 << 52;
    if moved <= 0 {
        return format!("{:x}", digits >> -moved);
    }
    format!("{:x}{}", digits << (moved % 4), "0".repeat((moved / 4) as usize))
}
/// Constants of hashes are known by their unsigned number: 0x811c9dc5 and not -2128831035.
pub(crate) fn wide_negative(n: f64) -> Option<String> {
    let is_wide = n.fract() == 0.0 && (-2147483648.0..-99999.0).contains(&n);
    is_wide.then(|| format!("0x{:x} | 0", n as i64 as u32))
}
pub(crate) fn number_text(n: f64) -> String {
    if n == 0.0 && n.is_sign_negative() {
        "-0".into()
    } else if n.fract() == 0.0 && n > 99999.0 {
        format!("0x{}", hexadecimal(n))
    } else {
        text_of_number(n)
    }
}
fn is_name(text: &str) -> bool {
    let is_letter = |c: char| c.is_ascii_alphabetic() || c == '_' || c == '$';
    text.starts_with(is_letter) && text.chars().all(|c| is_letter(c) || c.is_ascii_digit())
}

struct Writer<'a, T> {
    all: &'a mut Formulas,
    names: &'a T,
}
impl Formulas {
    /// Nothing when it is too large to be read by anybody
    pub fn text(&mut self, f: F, names: &impl Names) -> Option<String> {
        self.text_in(f, names, 0)
    }
    /// The same where something stands around it. `outer`: how strongly that binds, 20 for what a point follows
    pub fn text_in(&mut self, f: F, names: &impl Names, outer: u8) -> Option<String> {
        let is_small = self.depth(f) <= DEEPEST && self.size(f) <= MOST;
        is_small.then(|| Writer { all: self, names }.text(f, outer))
    }
    /// Whether a constant says that it was only the same each time
    pub fn has_note(&mut self, f: F) -> bool {
        self.name(f, 1).is_some_and(|note| !note.is_empty())
    }
}
fn wrapped(text: String, rank: u8, outer: u8) -> String {
    if rank < outer {
        format!("({text})")
    } else {
        text
    }
}
impl<T: Names> Writer<'_, T> {
    fn item(&mut self, item: Option<Item>) -> String {
        match item {
            Some(Item::Formula(f)) => self.text(f, 0),
            Some(Item::Value(Val::Number(n))) => text_of_number(n),
            Some(Item::Value(v)) => {
                let text = self.all.texts.text_of(v);
                self.all.written(text)
            }
            Some(Item::BigInt(digits)) => self.all.written(digits),
            None => "undefined".into(),
        }
    }
    fn part(&mut self, f: F, n: usize, rank: u8) -> String {
        self.all.part(f, n).map_or_else(|| "undefined".into(), |part| self.text(part, rank))
    }
    /// All parts from the one with this number on, with commas between them
    fn list(&mut self, f: F, from: usize) -> String {
        let items: Vec<Item> = self.all.items(f).iter().skip(from).copied().collect();
        items.into_iter().map(|item| self.item(Some(item))).collect::<Vec<_>>().join(", ")
    }
    fn is_undefined(&mut self, f: F) -> bool {
        matches!(self.all.value(f), Some(Item::Value(Val::Undefined)))
    }
    fn constant(&mut self, f: F, outer: u8) -> String {
        let note = self.all.name(f, 1).filter(|note| !note.is_empty());
        let note = note.map_or(String::new(), |note| format!(" /* {note} */"));
        let text = match self.all.item(f, 0) {
            Some(Item::BigInt(digits)) => format!("{}n", self.all.written(digits)),
            Some(Item::Value(Val::Text(n))) => quoted(self.all.texts.units(n)),
            Some(Item::Value(Val::Number(n))) => match wide_negative(n) {
                Some(text) if outer == 0 => text,
                // `150.toFixed(2)` is no JavaScript: the point belongs to the number.
                _ => {
                    let text = number_text(n);
                    if text.starts_with('-') && outer > 11 || outer >= 20 {
                        format!("({text})")
                    } else {
                        text
                    }
                }
            },
            item => self.item(item),
        };
        text + &note
    }
    fn text(&mut self, f: F, outer: u8) -> String {
        let kind = self.all.kind(f);
        let number = if let Some(Item::Value(Val::Number(n))) = self.all.item(f, 0) { n } else { f64::NAN };
        let more = if number == 0.0 { String::new() } else { format!("+{}", text_of_number(number)) };
        let plus = |name: &str| format!("{name}{more}");
        match kind.name() {
            "num" => self.constant(f, outer),
            "op" => self.names.operand(number).unwrap_or_else(|| format!("op{}", text_of_number(number))),
            "pc" => self.names.address(number).unwrap_or_else(|| {
                if number < 0.0 {
                    format!("pc{}", text_of_number(number))
                } else {
                    plus("pc")
                }
            }),
            "here" => plus("here"),
            "next" | "result" | "at" => format!("{}{}", kind.name(), text_of_number(number)),
            "opcode" | "to" => kind.name().to_owned(),
            "var" | "object" => {
                let name = self.item(self.all.item(f, 0));
                let own = if kind == Kind::VAR { self.names.variable(&name) } else { self.names.object(&name) };
                own.unwrap_or(name)
            }
            "operand" | "global" | "guest" => self.item(self.all.item(f, 0)),
            "threw" => "it threw".into(),
            "given" => format!("<{}>", self.item(self.all.item(f, 0))),
            "fresh" => {
                let what = self.item(self.all.item(f, 0));
                MADE.iter().find(|(name, _)| *name == what).map_or("<a new object>", |(_, text)| text).to_owned()
            }
            "list" => format!("[{}]", self.list(f, 0)),
            "spread" => format!("...{}", self.part(f, 0, 0)),
            "copy" => format!("({{ ...{} }})", self.part(f, 0, 0)),
            "names" => format!("{NAMES}({})", self.part(f, 0, 0)),
            "rest" => {
                // The name that a number is in an object
                let mut all = vec![self.part(f, 0, 0)];
                for part in self.all.parts(f).skip(1).collect::<Vec<_>>() {
                    all.push(match self.all.as_number(part) {
                        Some(n) => quoted(&text_of_number(n).encode_utf16().collect::<Vec<_>>()),
                        None => self.text(part, 0),
                    });
                }
                format!("{REST}({})", all.join(", "))
            }
            "regexp" => {
                let [source, flags] = [0, 1].map(|n| {
                    let item = self.all.part(f, n).and_then(|part| self.all.item(part, 0));
                    self.item(item)
                });
                format!("/{source}/{flags}")
            }
            "iterator" => format!("{}[Symbol.iterator]()", self.part(f, 0, 20)),
            "invoke" => self.invoke(f),
            "closure" => format!("{}({})", self.part(f, 0, 20), self.list(f, 1)),
            "new" => format!("new {}({})", self.part(f, 0, 20), self.list(f, 1)),
            "char" => format!("{}.charCodeAt({})", self.part(f, 0, 20), self.part(f, 1, 0)),
            "cell" => self.cell(f),
            "call" => self.call(f, outer),
            "number" if self.all.part(f, 0).is_some_and(|part| self.all.is_surely_number(part)) => {
                self.part(f, 0, outer)
            }
            "neg" | "not" | "!" | "bool" | "number" | "typeof" => {
                let sign = match kind.name() {
                    "neg" => "-",
                    "not" => "~",
                    "!" => "!",
                    "bool" => "!!",
                    "number" => "+",
                    _ => "typeof ",
                };
                wrapped(format!("{sign}{}", self.part(f, 0, 15)), 14, outer)
            }
            "text" => format!("`${{{}}}`", self.part(f, 0, 0)),
            "f32" => format!("Math.fround({})", self.part(f, 0, 0)),
            // An arrow, so that what is asked about runs once
            "isObject" => format!("((v) => Object(v) === v)({})", self.part(f, 0, 0)),
            "clamped" => format!("Uint8ClampedArray.of({})[0]", self.part(f, 0, 0)),
            "imul" => format!("Math.imul({}, {})", self.part(f, 0, 0), self.part(f, 1, 0)),
            "pick" => {
                let mut out = String::new();
                for n in (1..self.all.items(f).len()).step_by(2) {
                    let [key, name, gives] = [(0, 9), (n, 9), (n + 1, 2)].map(|(n, rank)| self.part(f, n, rank));
                    out += &format!("{key} === {name} ? {gives} : ");
                }
                wrapped(out + "stopped(\"never read this entry of a list in the code\")", 2, outer)
            }
            "?" => {
                let [test, yes, no] = [(0, 3), (1, 2), (2, 2)].map(|(n, rank)| self.part(f, n, rank));
                wrapped(format!("{test} ? {yes} : {no}"), 2, outer)
            }
            _ => {
                let name = self.all.written(kind.0);
                self.between(f, &name, outer)
            }
        }
    }
    fn between(&mut self, f: F, kind: &str, outer: u8) -> String {
        let Some((_, rank)) = RANK.iter().find(|(sign, _)| *sign == kind && !kind.is_empty()) else {
            let parts: Vec<F> = self.all.parts(f).collect();
            let parts: Vec<String> = parts.into_iter().map(|part| self.text(part, 0)).collect();
            return format!("{kind}({})", parts.join(", "));
        };
        let rank = *rank;
        let (Some(a), Some(b)) = (self.all.part(f, 0), self.all.part(f, 1)) else { return kind.to_owned() };
        // a + -1 reads as a - 1, but not if a can be a text.
        if let ("+", Some(n), true) = (kind, self.all.as_number(b), self.all.is_whole(a)) {
            if n < 0.0 && !self.all.has_note(b) {
                return wrapped(format!("{} - {}", self.text(a, 11), number_text(-n)), 11, outer);
            }
        }
        // The only one that goes from right to left, and it takes no sign on its left.
        if kind == "**" {
            return wrapped(format!("{} ** {}", self.text(a, 15), self.text(b, rank)), rank, outer);
        }
        let is_bitwise = matches!(kind, "|" | "^" | "&" | "<<" | ">>" | ">>>");
        let mut side = |part: F, rank: u8| {
            let is_wide = is_bitwise && self.all.as_number(part).and_then(wide_negative).is_some();
            if is_wide {
                format!("({})", self.text(part, 0))
            } else {
                self.text(part, rank)
            }
        };
        let (a, b) = (side(a, rank), side(b, rank + 1));
        wrapped(format!("{a} {kind} {b}"), rank, outer)
    }
    fn cell(&mut self, f: F) -> String {
        if let Some((kind, key)) = self.all.part(f, 1).and_then(|key| self.all.accessor_of(key)) {
            let (object, key) = (self.part(f, 0, 0), self.text(key, 0));
            return format!("Object.getOwnPropertyDescriptor({object}, {key}).{kind}");
        }
        if let Some(name) = self.names.cell(self.all, f) {
            return name;
        }
        let named = self.all.part(f, 0).and_then(|holder| self.names.list(holder));
        let object = named.unwrap_or_else(|| self.part(f, 0, 20));
        match self.all.part(f, 1).and_then(|key| self.all.value(key)) {
            Some(Item::Value(Val::Text(n))) if is_name(&self.all.written(n)) => {
                format!("{object}.{}", self.all.written(n))
            }
            _ => format!("{object}[{}]", self.part(f, 1, 0)),
        }
    }
    fn invoke(&mut self, f: F) -> String {
        let (Some(callee), Some(this)) = (self.all.part(f, 0), self.all.part(f, 1)) else { return "?()".into() };
        let args = self.list(f, 2);
        let is_method = self.all.is(callee, Kind::CELL) && self.all.part(callee, 0) == Some(this);
        let name = self.text(callee, 20);
        if is_method || self.is_undefined(this) {
            return format!("{name}({args})");
        }
        let this = self.text(this, 0);
        format!("{name}.call({this}{}{args})", if self.all.items(f).len() > 2 { ", " } else { "" })
    }
    fn call(&mut self, f: F, outer: u8) -> String {
        let name = self.item(self.all.item(f, 0));
        if name == GETS || name == SETS {
            let (Some(object), Some(key)) = (self.all.part(f, 1), self.all.part(f, 2)) else { return "?()".into() };
            let place = self.all.make_as(Kind::CELL, &[Item::Formula(object), Item::Formula(key)]);
            let place = self.text(place, 20);
            if name == GETS {
                return place;
            }
            return wrapped(format!("{place} = {}", self.part(f, 3, 2)), 2, outer);
        }
        if name == "delete []" {
            return wrapped(format!("delete {}[{}]", self.part(f, 1, 20), self.part(f, 2, 0)), 14, outer);
        }
        let args = self.list(f, 2);
        if name == "asIntN" || name == "asUintN" {
            return format!("BigInt.{name}({args})");
        }
        let this = self.all.part(f, 1).filter(|this| !self.is_undefined(*this));
        let owner = match this {
            _ if is_of_math(&name) => "Math.".into(),
            Some(this) => format!("{}.", self.text(this, 20)),
            None if is_of_texts(&name) => "String.".into(),
            None if name == "assign" => "Object.".into(),
            None => String::new(),
        };
        format!("{owner}{name}({args})")
    }
}
