//! Values as JavaScript has them, and its calculations, as far as a trace of steps can know them.
//! The same as `CALC`, `equal`, `isSame` and `typeOf` in src/shadow.js.
//!
//! Known differences from V8: `**` can differ in the last digit, because each has its own power function.

pub mod big;

use big::Big;
use std::cmp::Ordering;
use std::collections::HashMap;
use std::rc::Rc;

#[derive(Clone, Copy, Debug)]
pub enum Val {
    /// Something that is not kept
    Other,
    Undefined,
    Null,
    Bool(bool),
    Number(f64),
    /// Number of a text in `Texts`
    Text(u32),
    /// Number of a BigInt in `Texts`, the same for two that are the same
    BigInt(u32),
    /// Number of an object in the reader
    Object(u32),
    /// A text of which only the beginning is known: its number in the reader
    Cut(u32),
    /// A constant that is no plain value
    Thing(u32),
}
use Val::*;

impl Val {
    pub fn is_other(self) -> bool {
        matches!(self, Other)
    }
    /// What src/shadow.js calls a `Ref`
    pub fn is_ref(self) -> bool {
        matches!(self, Object(_) | Cut(_))
    }
    pub fn is_plain(self) -> bool {
        !self.is_other() && !self.is_ref()
    }
    pub fn is_nothing(self) -> bool {
        matches!(self, Null | Undefined)
    }
}

/// A text of which a trace has the first 1,024 characters.
pub struct CutText {
    pub id: u64,
    pub length: u64,
    pub beginning: u32,
}

#[derive(Clone)]
enum Text {
    Whole(Vec<u16>),
    /// The first characters of another text
    BeginOf(u32, usize),
    Joined(u32, u32),
}
#[derive(Clone)]
struct Entry {
    text: Text,
    length: usize,
}

/// All texts. A program that puts a long text together piece by piece would make a copy of it each time, so two joined
/// texts are kept as two until somebody looks into them, and then the first gives its letters to the whole.
#[derive(Clone, Default)]
pub struct Texts {
    all: Vec<Entry>,
    letters: usize, // That were put together, not those of the trace
    bigs: Vec<Rc<Big>>,
    by_big: HashMap<Rc<Big>, u32>,
    /// A script that doubles a text again and again asks for more than there is. Then nothing more is worked out.
    pub is_full: bool,
}

/// `TYPES` of src/shadow.js. They are the first texts, so the number of a type is the number of its name.
pub const TYPES: [&str; 8] = ["number", "string", "symbol", "boolean", "bigint", "undefined", "function", "object"];
pub const BEGINNING: usize = 1024;
const LONGEST: usize = (1 << 29) - 24; // V8 makes none that is longer
const MOST_LETTERS: usize = 1 << 28;
const MOST_TEXTS: usize = 1 << 27;

impl Texts {
    pub fn new() -> Self {
        let mut texts = Texts::default();
        for name in TYPES {
            texts.add_str(name);
        }
        texts
    }
    pub fn add(&mut self, units: Vec<u16>) -> u32 {
        let length = units.len();
        self.push(Text::Whole(units), length)
    }
    pub fn add_str(&mut self, text: &str) -> u32 {
        self.add(text.encode_utf16().collect())
    }
    pub fn big(&mut self, big: Big) -> Val {
        if let Some(n) = self.by_big.get(&big) {
            return BigInt(*n);
        }
        // About as much room as the letters of a text
        self.letters += 64 + big.bits() as usize / 16;
        if self.letters > MOST_LETTERS {
            self.is_full = true;
            return Other;
        }
        let (n, big) = (self.bigs.len() as u32, Rc::new(big));
        self.bigs.push(big.clone());
        self.by_big.insert(big, n);
        BigInt(n)
    }
    pub fn big_of(&self, n: u32) -> &Big {
        &self.bigs[n as usize]
    }
    fn push(&mut self, text: Text, length: usize) -> u32 {
        self.all.push(Entry { text, length });
        (self.all.len() - 1) as u32
    }
    /// How many there are
    pub fn count(&self) -> usize {
        self.all.len()
    }
    pub fn length(&self, n: u32) -> usize {
        self.all[n as usize].length
    }
    pub fn join(&mut self, a: u32, b: u32) -> u32 {
        // Without letters it is the other one. So every piece has a letter, and putting them together ends.
        if self.length(a) == 0 || self.length(b) == 0 {
            return if self.length(a) == 0 { b } else { a };
        }
        let length = self.length(a) + self.length(b);
        if length > LONGEST || self.all.len() > MOST_TEXTS {
            self.is_full = true;
            return a;
        }
        self.push(Text::Joined(a, b), length)
    }
    /// The letters of a text.
    pub fn units(&mut self, n: u32) -> &[u16] {
        let (owner, length) = self.owner_of(n);
        match &self.all[owner as usize].text {
            Text::Whole(units) => units.get(..length).unwrap_or(&[]),
            _ => &[], // owner_of() gives none but whole ones
        }
    }
    /// Two of them at once. Call units() for both before, if one of them can be a joined one.
    pub(crate) fn known(&self, n: u32) -> &[u16] {
        let length = self.length(n);
        let mut at = n;
        loop {
            match &self.all[at as usize].text {
                Text::Whole(units) => return units.get(..length).unwrap_or(&[]),
                Text::BeginOf(other, _) => at = *other,
                Text::Joined(..) => return &[],
            }
        }
    }
    fn owner_of(&mut self, n: u32) -> (u32, usize) {
        let length = self.length(n);
        let mut owner = n;
        while let Text::BeginOf(other, _) = self.all[owner as usize].text {
            owner = other;
        }
        if matches!(self.all[owner as usize].text, Text::Joined(..)) {
            self.flatten(owner);
        }
        // The next one that asks finds it at once.
        let mut at = n;
        while let Text::BeginOf(other, length) = self.all[at as usize].text {
            self.all[at as usize].text = Text::BeginOf(owner, length);
            at = other;
        }
        (owner, length)
    }
    // Puts the pieces of a joined text one behind the other. Not recursive: a loop makes thousands of levels.
    fn flatten(&mut self, n: u32) {
        let mut pieces = Vec::new(); // From the last to the first
        let mut first = n;
        while let Text::Joined(a, b) = self.all[first as usize].text {
            pieces.push(b);
            first = a;
        }
        let (owner, length) = match self.all[first as usize].text {
            Text::BeginOf(..) => self.owner_of(first),
            _ => (first, self.length(first)),
        };
        // The letters move to the whole if nobody has added to them yet.
        let mut units = Vec::new();
        let is_all = self.length(owner) == length;
        self.letters += self.length(n) - if is_all { length } else { 0 };
        if self.letters > MOST_LETTERS {
            self.is_full = true;
            return;
        }
        if let Text::Whole(held) = &mut self.all[owner as usize].text {
            if is_all && !pieces.is_empty() {
                units = std::mem::take(held);
                self.all[owner as usize].text = Text::BeginOf(n, length);
            } else {
                units.extend_from_slice(&held[..length]);
            }
        }
        for piece in pieces.into_iter().rev() {
            self.append(piece, &mut units);
        }
        // Between the two, `owner` said that its letters are here, so the same text twice needs them below.
        self.all[n as usize].text = Text::Whole(units);
    }
    // Adds the letters of a text, also of one that has pieces itself.
    fn append(&mut self, n: u32, units: &mut Vec<u16>) {
        let mut open = vec![n];
        while let Some(at) = open.pop() {
            let mut from = at;
            while let Text::BeginOf(other, _) = self.all[from as usize].text {
                from = other;
            }
            let length = self.length(at);
            match &self.all[from as usize].text {
                Text::Whole(held) => units.extend_from_slice(&held[..length]),
                // The whole that is being made: it begins with this text.
                Text::Joined(..) if from != at => units.extend_from_within(..length),
                Text::Joined(a, b) => open.extend([*b, *a]),
                Text::BeginOf(..) => {}
            }
        }
    }
    pub fn is_equal(&mut self, a: u32, b: u32) -> bool {
        if a == b {
            return true;
        }
        if self.length(a) != self.length(b) {
            return false;
        }
        self.units(a);
        self.units(b);
        self.known(a) == self.known(b)
    }
    pub fn starts_with(&mut self, a: u32, beginning: u32) -> bool {
        self.units(a);
        self.units(beginning);
        !self.is_full && self.known(a).starts_with(self.known(beginning))
    }
    fn is_less(&mut self, a: u32, b: u32) -> bool {
        self.units(a);
        self.units(b);
        self.known(a) < self.known(b)
    }
}

/// The signs of two values, in the order of `SIGNS` below
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Sign {
    Add,
    Subtract,
    Multiply,
    Divide,
    Remainder,
    Power,
    Or,
    Xor,
    And,
    Left,
    Right,
    Unsigned,
    Equal,
    Same,
    Less,
    More,
    AtMost,
    AtLeast,
}
pub const SIGNS: [(&str, Sign); 18] = [
    ("+", Sign::Add),
    ("-", Sign::Subtract),
    ("*", Sign::Multiply),
    ("/", Sign::Divide),
    ("%", Sign::Remainder),
    ("**", Sign::Power),
    ("|", Sign::Or),
    ("^", Sign::Xor),
    ("&", Sign::And),
    ("<<", Sign::Left),
    (">>", Sign::Right),
    (">>>", Sign::Unsigned),
    ("==", Sign::Equal),
    ("===", Sign::Same),
    ("<", Sign::Less),
    (">", Sign::More),
    ("<=", Sign::AtMost),
    (">=", Sign::AtLeast),
];

/// JavaScript's ToInt32.
#[inline]
pub fn int32(x: f64) -> i32 {
    let quick = x as i32;
    if quick as f64 == x {
        return quick;
    }
    if !x.is_finite() {
        return 0;
    }
    (x.trunc() % 4_294_967_296.0) as i64 as i32
}
fn power(a: f64, b: f64) -> f64 {
    if b.is_nan() || (a.abs() == 1.0 && b.is_infinite()) {
        return f64::NAN;
    }
    a.powf(b)
}
#[inline]
pub fn numbers(sign: Sign, a: f64, b: f64) -> Val {
    let shift = || int32(b) as u32 & 31;
    match sign {
        Sign::Add => Number(a + b),
        Sign::Subtract => Number(a - b),
        Sign::Multiply => Number(a * b),
        Sign::Divide => Number(a / b),
        Sign::Remainder => Number(a % b),
        Sign::Power => Number(power(a, b)),
        Sign::Or => Number((int32(a) | int32(b)) as f64),
        Sign::Xor => Number((int32(a) ^ int32(b)) as f64),
        Sign::And => Number((int32(a) & int32(b)) as f64),
        Sign::Left => Number((int32(a) << shift()) as f64),
        Sign::Right => Number((int32(a) >> shift()) as f64),
        Sign::Unsigned => Number((int32(a) as u32 >> shift()) as f64),
        Sign::Equal | Sign::Same => Bool(a == b),
        Sign::Less => Bool(a < b),
        Sign::More => Bool(a > b),
        Sign::AtMost => Bool(a <= b),
        Sign::AtLeast => Bool(a >= b),
    }
}

const MOST_DIGITS: usize = 770; // Of the exact value of a number
/// The fewest digits that give the number back, `1.25e-7`. Halfway between two such texts V8 takes the one with the even
/// digit at its end, and Rust the larger one: 244460905146.203125 is `...20312`.
fn shortest(x: f64) -> String {
    let text = format!("{x:e}");
    let Some((digits, exponent)) = text.split_once('e') else { return text };
    let Some(last) = digits.bytes().last().filter(|last| last % 2 == 1) else { return text };
    let count = digits.len() - usize::from(digits.contains('.'));
    let other = format!("{}{}", &digits[..digits.len() - 1], char::from(last - 1));
    // `5` behind the other one and nothing more. Only few numbers get to the second question, which is a long one.
    let is_halfway = |most: usize| {
        let exact = format!("{x:.most$e}");
        let behind = exact.strip_prefix(&other).and_then(|rest| rest.split('e').next());
        behind.is_some_and(|rest| {
            rest.trim_start_matches('.').strip_prefix('5').is_some_and(|rest| !rest.contains(|c| c != '0'))
        })
    };
    let is_other = is_halfway(count) && is_halfway(MOST_DIGITS);
    let other = format!("{other}e{exponent}");
    if is_other && other.parse() == Ok(x) {
        other
    } else {
        text
    }
}
/// A number as JavaScript writes it.
pub fn text_of_number(x: f64) -> String {
    if x.is_nan() {
        return "NaN".into();
    }
    if x.is_infinite() {
        return if x > 0.0 { "Infinity" } else { "-Infinity" }.into();
    }
    if x == 0.0 {
        return "0".into();
    }
    let written = shortest(x.abs());
    let (digits, exponent) = written.split_once('e').unwrap_or((&written, "0"));
    let digits: String = digits.chars().filter(|c| *c != '.').collect();
    let (count, point) = (digits.len() as i32, exponent.parse::<i32>().unwrap_or(0) + 1);
    let sign = if x < 0.0 { "-" } else { "" };
    let zeros = |n: i32| "0".repeat(n.max(0) as usize);
    let body = if count <= point && point <= 21 {
        format!("{digits}{}", zeros(point - count))
    } else if 0 < point && point <= 21 {
        format!("{}.{}", &digits[..point as usize], &digits[point as usize..])
    } else if -6 < point && point <= 0 {
        format!("0.{}{digits}", zeros(-point))
    } else {
        let e = point - 1;
        let rest = if count > 1 { format!(".{}", &digits[1..]) } else { String::new() };
        format!("{}{rest}e{}{}", &digits[..1], if e < 0 { "-" } else { "+" }, e.abs())
    };
    format!("{sign}{body}")
}
pub fn is_space(c: char) -> bool {
    matches!(c, '\t'..='\r' | ' ' | '\u{a0}' | '\u{feff}' | '\u{1680}' | '\u{2000}'..='\u{200a}')
        || matches!(c, '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}')
}
/// What JavaScript's `Number(text)` gives.
pub fn number_of_text(text: &str) -> f64 {
    let text = text.trim_matches(is_space);
    if text.is_empty() {
        return 0.0;
    }
    let bits = match text.get(..2) {
        Some("0x" | "0X") => 4,
        Some("0o" | "0O") => 3,
        Some("0b" | "0B") => 1,
        _ => 0,
    };
    if bits > 0 {
        return number_of_bits(&text[2..], bits);
    }
    match text {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    // Rust also reads "inf" and "nan".
    if !text.bytes().all(|b| b.is_ascii_digit() || matches!(b, b'.' | b'e' | b'E' | b'+' | b'-')) {
        return f64::NAN;
    }
    text.parse().unwrap_or(f64::NAN)
}
fn number_of_bits(digits: &str, bits: u32) -> f64 {
    let mut value: u128 = 0;
    let mut more = 0i32; // Bits that had no room
    let mut is_inexact = false;
    for c in digits.chars() {
        let Some(digit) = c.to_digit(1 << bits) else { return f64::NAN };
        if value >> 120 == 0 {
            value = value << bits | digit as u128;
        } else {
            more = more.saturating_add(bits as i32);
            is_inexact |= digit != 0;
        }
    }
    if digits.is_empty() {
        return f64::NAN;
    }
    (value | is_inexact as u128) as f64 * 2f64.powi(more)
}

const THING: &str = "[object Object]";
impl Texts {
    pub fn number_of(&mut self, v: Val) -> f64 {
        match v {
            Number(x) => x,
            Bool(b) => b as u8 as f64,
            Null => 0.0,
            Text(n) => number_of_text(&String::from_utf16_lossy(self.units(n))),
            _ => f64::NAN,
        }
    }
    pub fn text_of(&mut self, v: Val) -> u32 {
        let text = match v {
            Text(n) => return n,
            Number(x) => return self.add_str(&text_of_number(x)),
            BigInt(n) => return self.add_str(&self.big_of(n).text()),
            Undefined => return 5,
            Null => "null",
            Bool(true) => "true",
            Bool(false) => "false",
            _ => THING,
        };
        self.add_str(text)
    }
    pub fn truth(&self, v: Val) -> bool {
        match v {
            Undefined | Null => false,
            Bool(b) => b,
            Number(x) => x != 0.0 && !x.is_nan(),
            Text(n) => self.length(n) > 0,
            BigInt(n) => !self.big_of(n).is_zero(),
            _ => true,
        }
    }
    /// `CALC` for two values that are known.
    fn plain(&mut self, sign: Sign, a: Val, b: Val) -> Val {
        let is_text = |v| matches!(v, Text(_) | Thing(_));
        let is_joined = sign == Sign::Add && (is_text(a) || is_text(b));
        match (a, b) {
            (BigInt(_), Text(_)) | (Text(_), BigInt(_)) if is_joined => {}
            (BigInt(_), _) | (_, BigInt(_)) if sign != Sign::Same => return self.with_big(sign, a, b),
            _ => {}
        }
        match sign {
            Sign::Add if is_joined => {
                let (a, b) = (self.text_of(a), self.text_of(b));
                Text(self.join(a, b))
            }
            Sign::Same => Bool(self.is_identical(a, b)),
            Sign::Equal => Bool(self.is_loosely_equal(a, b)),
            Sign::Less | Sign::More | Sign::AtMost | Sign::AtLeast if is_text(a) && is_text(b) => {
                let (a, b) = (self.text_of(a), self.text_of(b));
                Bool(match sign {
                    Sign::Less => self.is_less(a, b),
                    Sign::More => self.is_less(b, a),
                    Sign::AtMost => !self.is_less(b, a),
                    _ => !self.is_less(a, b),
                })
            }
            _ => {
                let (a, b) = (self.number_of(a), self.number_of(b));
                numbers(sign, a, b)
            }
        }
    }
    // One of the two at least is a BigInt.
    fn with_big(&mut self, sign: Sign, a: Val, b: Val) -> Val {
        let is_asked = |order: Option<Ordering>| match sign {
            Sign::Equal => Some(order == Some(Ordering::Equal)),
            Sign::Less => Some(order == Some(Ordering::Less)),
            Sign::More => Some(order == Some(Ordering::Greater)),
            Sign::AtMost => Some(matches!(order, Some(Ordering::Less | Ordering::Equal))),
            Sign::AtLeast => Some(matches!(order, Some(Ordering::Greater | Ordering::Equal))),
            _ => None,
        };
        if is_asked(None).is_some() {
            let order = match (a, b) {
                _ if sign == Sign::Equal && (a.is_nothing() || b.is_nothing()) => None,
                (BigInt(a), _) => self.order_of_big(a, b),
                (_, BigInt(b)) => self.order_of_big(b, a).map(Ordering::reverse),
                _ => None,
            };
            return is_asked(order).map_or(Other, Bool);
        }
        let (BigInt(a), BigInt(b)) = (a, b) else { return Other };
        let made = self.big_of(a).calculated(sign, self.big_of(b));
        made.map_or(Other, |made| self.big(made))
    }
    fn order_of_big(&mut self, a: u32, b: Val) -> Option<Ordering> {
        match b {
            BigInt(b) => Some(self.big_of(a).order(self.big_of(b))),
            Text(n) => {
                let text = String::from_utf16_lossy(self.units(n));
                self.big_of(a).order_of_text(&text)
            }
            _ => {
                let x = self.number_of(b);
                self.big_of(a).order_of_number(x)
            }
        }
    }
    /// `-a` and `~a` of a BigInt
    pub fn one_of_big(&mut self, is_not: bool, n: u32) -> Val {
        let big = self.big_of(n);
        let made = if is_not { big.not() } else { big.negated() };
        if made.is_kept() {
            self.big(made)
        } else {
            Other
        }
    }
    fn is_loosely_equal(&mut self, a: Val, b: Val) -> bool {
        match (a, b) {
            _ if a.is_nothing() || b.is_nothing() => a.is_nothing() && b.is_nothing(),
            (Text(_), Text(_)) | (Thing(_), Thing(_)) => self.is_identical(a, b),
            (Text(_), Thing(_)) | (Thing(_), Text(_)) => {
                let (a, b) = (self.text_of(a), self.text_of(b));
                self.is_equal(a, b)
            }
            _ => self.number_of(a) == self.number_of(b),
        }
    }
    /// `===`
    fn is_identical(&mut self, a: Val, b: Val) -> bool {
        match (a, b) {
            (Number(x), Number(y)) => x == y,
            (Text(x), Text(y)) => self.is_equal(x, y),
            (Bool(x), Bool(y)) => x == y,
            (BigInt(x), BigInt(y)) => x == y,
            (Object(x), Object(y)) | (Cut(x), Cut(y)) | (Thing(x), Thing(y)) => x == y,
            (Undefined, Undefined) | (Null, Null) | (Other, Other) => true,
            _ => false,
        }
    }
    /// Whether V8 wrote down in `v` what was worked out as `mine`, also if it wrote only the beginning.
    pub fn is_same(&mut self, mine: Val, v: Val, cuts: &[CutText]) -> bool {
        match (mine, v) {
            (Number(x), Number(y)) => x.to_bits() == y.to_bits() || (x.is_nan() && y.is_nan()),
            (Text(n), Cut(c)) => {
                let CutText { length, beginning, .. } = cuts[c as usize];
                self.length(n) as u64 == length && self.starts_with(n, beginning)
            }
            _ => self.is_identical(mine, v),
        }
    }
    pub fn two(&mut self, sign: Sign, a: Val, b: Val, cuts: &[CutText]) -> Val {
        if a.is_plain() && b.is_plain() {
            return self.plain(sign, a, b);
        }
        match sign {
            Sign::Equal | Sign::Same => self.equal(a, b, sign == Sign::Same, cuts),
            _ => Other,
        }
    }
    // One of them at least is an object, a text that is not known whole, or nothing that is kept.
    fn equal(&mut self, a: Val, b: Val, is_strict: bool, cuts: &[CutText]) -> Val {
        let is_text = |v| matches!(v, Text(_) | Cut(_));
        if is_text(a) && is_text(b) {
            // What was cut can differ.
            if self.is_same(a, b, cuts) || self.is_same(b, a, cuts) {
                return Other;
            }
            if let (Cut(x), Cut(y)) = (a, b) {
                let (x, y) = (&cuts[x as usize], &cuts[y as usize]);
                if x.length == y.length && self.is_equal(x.beginning, y.beginning) {
                    return Other;
                }
            }
            return Bool(false);
        }
        // What nobody knows can be equal to everything.
        if a.is_other() || b.is_other() {
            return Other;
        }
        let same = self.is_identical(a, b);
        if is_strict || same || (a.is_ref() && b.is_ref()) {
            return Bool(same);
        }
        if a.is_nothing() || b.is_nothing() {
            Bool(false)
        } else {
            Other
        }
    }
    /// What a sign for one value gives: `which` is 0 for `-v`, 1 for `~v`, 2 for `+v`, 3 for `!!v`, else `!v`.
    pub fn one(&mut self, which: i32, v: Val) -> Val {
        if !v.is_plain() {
            return match which {
                _ if v.is_other() => Other,
                3 => Bool(true),
                4 => Bool(false),
                _ => Other,
            };
        }
        match which {
            0 => Number(-self.number_of(v)),
            1 => Number(!int32(self.number_of(v)) as f64),
            2 => Number(self.number_of(v)),
            3 => Bool(self.truth(v)),
            _ => Bool(!self.truth(v)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_are_written_as_javascript_writes_them() {
        let known: [(f64, &str); 14] = [
            (0.0, "0"),
            (-0.0, "0"),
            (1.0, "1"),
            (-1.5, "-1.5"),
            (100.0, "100"),
            (123456789012345680000.0, "123456789012345680000"),
            (1e21, "1e+21"),
            (1.25e25, "1.25e+25"),
            (0.000001, "0.000001"),
            (1e-7, "1e-7"),
            (1.5e-9, "1.5e-9"),
            (0.1 + 0.2, "0.30000000000000004"),
            (5e-324, "5e-324"),
            (f64::MAX, "1.7976931348623157e+308"),
        ];
        for (x, text) in known {
            assert_eq!(text_of_number(x), text);
        }
    }
    #[test]
    fn texts_become_numbers_as_in_javascript() {
        let known =
            [("", 0.0), (" 12\n", 12.0), ("0x1F", 31.0), ("0b101", 5.0), (".5", 0.5), ("5.", 5.0), ("-1e3", -1000.0)];
        for (text, x) in known {
            assert_eq!(number_of_text(text), x, "{text}");
        }
        for text in ["inf", "nan", "1 2", "0x", "-0x1", "1e", ".", "+", "1_0", "infinity"] {
            assert!(number_of_text(text).is_nan(), "{text}");
        }
        // 2^53 + 1 lies in the middle and goes to the even one, one bit further down it does not.
        assert_eq!(number_of_text("0x20000000000001"), 9007199254740992.0);
        assert_eq!(number_of_text("0x200000000000010000000000000000000000001"), 9007199254740994.0 * 2f64.powi(100));
    }
    #[test]
    fn numbers_become_32_bits() {
        for (x, n) in [(4294967295.0, -1), (2147483648.0, i32::MIN), (-2147483649.0, i32::MAX), (1e300, 0), (-1.9, -1)]
        {
            assert_eq!(int32(x), n, "{x}");
        }
        assert_eq!(int32(f64::NAN), 0);
        assert_eq!(int32(4294967296.0 * 4294967296.0 + 4096.0), 4096);
    }
    #[test]
    fn a_text_that_a_loop_makes_keeps_every_state() {
        let mut texts = Texts::new();
        let piece = texts.add_str("ab");
        let mut states = vec![piece];
        for _ in 0..500 {
            let last = *states.last().unwrap();
            let next = texts.join(last, piece);
            if states.len() % 7 == 0 {
                assert_eq!(texts.units(next).len(), 2 * (states.len() + 1));
            }
            states.push(next);
        }
        for (n, state) in states.iter().enumerate() {
            let text = String::from_utf16(texts.units(*state)).unwrap();
            assert_eq!(text, "ab".repeat(n + 1));
        }
    }
    #[test]
    fn a_text_can_be_joined_with_itself_and_twice() {
        let mut texts = Texts::new();
        let a = texts.add_str("xy");
        let twice = texts.join(a, a);
        let four = texts.join(twice, twice);
        let other = texts.add_str("!");
        let one = texts.join(a, other);
        for (n, text) in [(four, "xyxyxyxy"), (twice, "xyxy"), (one, "xy!"), (a, "xy")] {
            assert_eq!(String::from_utf16(texts.units(n)).unwrap(), text);
        }
        let same = texts.add_str("xyxy");
        assert!(texts.is_equal(twice, same) && !texts.is_equal(a, same));
    }
}
