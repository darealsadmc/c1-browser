//! Other inputs for a program that was recorded with one: chosen for the values at which a wrong formula shows itself,
//! and always the same ones. The same as src/trial-inputs.js.

use super::Plain;
use crate::formula::text::quoted;
use crate::ir::json::{read, Json};
use crate::regexp::RegExp;
use crate::value::big::Big;
use crate::value::{number_of_text, text_of_number};
use std::collections::HashSet;
use std::rc::Rc;

const SEED: u32 = 0x5452_4941;
const ALONE: usize = 12; // Values that are changed one at a time
const PAIRS: usize = 10;
const TOGETHER: usize = 60; // Inputs with everything changed at once
const MOST_COMPARED: usize = 24;
const MOST_ENTRIES: usize = 64; // Of one list that is filled

/// The number of an argument or `page`, and then the names of the entries
pub type Path = Vec<Rc<[u16]>>;
#[derive(Clone, Debug)]
pub enum To {
    Value(Plain),
    /// A list gets this length.
    Length(f64),
}
#[derive(Clone, Debug)]
pub struct Change {
    pub path: Path,
    pub to: To,
}
pub type Changes = Vec<Change>;
#[derive(Clone, Debug)]
pub struct Input {
    pub path: Path,
    pub value: Plain,
}
#[derive(Clone, Debug)]
pub struct List {
    pub path: Path,
    pub length: f64,
}

// Where 8, 16 and 32 bits end, what has a sign, what is no whole number, and what is no number.
const NUMBERS: [f64; 28] = [
    0.0,
    1.0,
    2.0,
    -1.0,
    127.0,
    128.0,
    255.0,
    256.0,
    257.0,
    -128.0,
    -129.0,
    32767.0,
    32768.0,
    65535.0,
    65536.0,
    -32768.0,
    2147483647.0,
    2147483648.0,
    -2147483648.0,
    -2147483649.0,
    4294967295.0,
    4294967296.0,
    9007199254740992.0,
    -0.0,
    0.5,
    -1.5,
    3.7,
    f64::NAN,
];
const TEXTS: [&str; 9] = ["", "a", "1", "10", "é", "€", "😀", "\0", "a longer text with 12 numbers"];
const LETTERS: &str = "abzAZ019 .é€";

fn number(x: f64) -> Plain {
    Plain::Number(x)
}
fn units(units: &[u16]) -> Plain {
    Plain::Text(units.into())
}
fn two_to(by: usize) -> Plain {
    Plain::BigInt(Rc::new(Big::one().left(by)))
}
fn upper(text: &[u16]) -> Vec<u16> {
    let mut out = Vec::new();
    for c in char::decode_utf16(text.iter().copied()) {
        match c {
            Ok(c) => c.to_uppercase().for_each(|c| out.extend_from_slice(c.encode_utf16(&mut [0; 2]))),
            Err(half) => out.push(half.unpaired_surrogate()),
        }
    }
    out
}
// By letters, and not by halves of them
fn backwards(text: &[u16]) -> Vec<u16> {
    let mut out: Vec<u16> = text.iter().rev().copied().collect();
    let (mut n, is_high, is_low) = (0, |c| (0xd800..0xdc00).contains(&c), |c| (0xdc00..0xe000).contains(&c));
    while n + 1 < out.len() {
        if is_low(out[n]) && is_high(out[n + 1]) {
            out.swap(n, n + 1);
            n += 1;
        }
        n += 1;
    }
    out
}
fn around(v: &Plain) -> Vec<Plain> {
    let text = Plain::of_text;
    match v {
        Plain::Number(v) => {
            let near = [v + 1.0, v - 1.0, v + 256.0, v + 65536.0, v + 4294967296.0, -v, v + 0.5];
            let mut out: Vec<Plain> = near.into_iter().map(number).collect();
            out.push(text(&text_of_number(*v)));
            out.extend(NUMBERS.into_iter().map(number));
            out.extend([text("1"), text(""), text("a"), Plain::Undefined, Plain::Null, Plain::Bool(true)]);
            out
        }
        Plain::Text(v) => {
            let mut other = v.to_vec();
            if let Some(first) = other.first_mut() {
                *first = u16::from(if *first == u16::from(b'b') { b'c' } else { b'b' });
            }
            let longer = [v, &[u16::from(b'a')][..]].concat();
            let (shorter, rest) = (&v[..v.len().saturating_sub(1)], v.get(1..).unwrap_or(&[]));
            let mut out = vec![units(&other), units(&longer), units(shorter), units(rest)];
            out.extend([units(&backwards(v)), units(&upper(v))]);
            out.extend(TEXTS.into_iter().map(text));
            out.extend([number(1.0), number(0.0), Plain::Undefined]);
            out
        }
        Plain::Bool(v) => vec![Plain::Bool(!v), number(0.0), number(1.0), text("a"), Plain::Undefined],
        Plain::BigInt(v) => {
            let (one, zero) = (Big::one(), Big::default());
            let near = [v.plus(&one), v.minus(&one), v.negated(), zero];
            let mut out: Vec<Plain> = near.into_iter().map(|big| Plain::BigInt(Rc::new(big))).collect();
            out.extend([two_to(32), two_to(64)]);
            out
        }
        _ => vec![number(0.0), number(1.0), text("a"), Plain::Bool(true), Plain::Null, Plain::Undefined],
    }
}
/// There is little around a value that is no number and no text, and eight others have to stay on the recorded ways. So
/// there are eight here that count as true, and all six that do not, apart from 0n.
fn others(v: &Plain) -> Vec<Plain> {
    let mut out = around(v);
    if matches!(v, Plain::Undefined | Plain::Null | Plain::Bool(_)) {
        let text = Plain::of_text;
        out.extend([number(2.0), text("0"), number(-1.0), number(0.5), number(256.0), text("10"), number(f64::NAN)]);
        out.extend([text(""), number(-0.0), Plain::Bool(false), Plain::Bool(true), Plain::Null]);
    }
    out
}

/// The same numbers as randomFrom() of src/chosen-inputs.js
struct Choice(u32);
impl Choice {
    fn next(&mut self) -> u32 {
        self.0 = self.0.wrapping_mul(1664525).wrapping_add(1013904223);
        let y = (self.0 ^ self.0 >> 15).wrapping_mul(0x2c1b_3c6d);
        y ^ y >> 13
    }
    fn below(&mut self, n: usize) -> usize {
        self.next() as usize % n
    }
    fn one<T: Clone>(&mut self, list: &[T]) -> T {
        list[self.below(list.len())].clone()
    }
    /// One of the same kind, mostly small, so that it has a chance to stay on the recorded way
    fn like(&mut self, v: &Plain) -> Plain {
        match v {
            Plain::Number(v) => {
                let wide = (2.0 * v.trunc().abs() + 2.0).max(2.0);
                let most = self.one(&[4.0, 16.0, if v.is_nan() { f64::NAN } else { wide }, 256.0, 65536.0]);
                let most = if most.is_finite() { most.min(2147483648.0) } else { 256.0 };
                let whole = self.below(most as usize) as f64;
                let other = self.below(4) == 0;
                number(if other { self.one(&[v + whole, v - whole, -whole]) } else { whole })
            }
            Plain::Text(v) => {
                let length = if self.below(3) != 0 { v.len() } else { self.below(v.len() + 4) };
                let letters: Vec<u16> = LETTERS.encode_utf16().collect();
                units(&(0..length).map(|_| self.one(&letters)).collect::<Vec<_>>())
            }
            _ => {
                let all = around(v);
                self.one(&all)
            }
        }
    }
}

fn is_directly_in(path: &Path, list: &Path) -> bool {
    path.len() == list.len() + 1 && path.starts_with(list)
}
fn is_in(path: &Path, list: &Path) -> bool {
    path.len() > list.len() && path.starts_with(list)
}
fn with(path: &Path, key: &str) -> Path {
    let mut path = path.clone();
    path.push(key.encode_utf16().collect());
    path
}
fn is_word(key: &[u16], word: &str) -> bool {
    key.iter().copied().eq(word.encode_utf16())
}

/// The numbers and texts that the code of a program compares something with, and the numbers beside them
pub fn compared_in(code: &[u16]) -> Vec<Plain> {
    const PLAIN: &str = r#"(-?\d[\w.]*|"(?:[^"\\]|\\.)*")"#; // A number or a text in the code of a program
    let pattern = format!(r#"(?<![\w.$"]){PLAIN} (?:[=!]==?|[<>]=?) |(?: [=!]==?| [<>]=?) {PLAIN}(?! ?[-+*/%&|^])"#);
    let mut found: Vec<Plain> = Vec::new();
    let mut add = |v: Plain| {
        // -0 is no other number here
        let is_zero = |v: &Plain| matches!(v, Plain::Number(x) if *x == 0.0);
        if !found.iter().any(|one| one.is(&v) || (is_zero(one) && is_zero(&v))) {
            found.push(v);
        }
        found.len()
    };
    let Ok(pattern) = RegExp::new(&pattern.encode_utf16().collect::<Vec<_>>(), "") else { return found };
    let mut from = 0;
    while let Ok(Some(groups)) = pattern.exec(code, from) {
        let at = |n: usize| groups.get(n).cloned().flatten();
        let Some(place) = at(1).or_else(|| at(2)) else { break };
        from = at(0).map_or(code.len(), |all| all.end.max(all.start + 1));
        let text = String::from_utf16_lossy(&code[place]);
        let mut count = 0;
        if text.starts_with('"') {
            if let Ok(Json::Text(text)) = read(&text) {
                count = add(units(&text.units()));
            }
        } else {
            let v = number_of_text(&text);
            if v.is_finite() {
                count = [v, v + 1.0, v - 1.0].map(|v| add(number(if v == 0.0 { 0.0 } else { v })))[2];
            }
        }
        if count >= MOST_COMPARED {
            break;
        }
    }
    found
}

/// All inputs that were chosen, each once
struct Chosen {
    out: Vec<Changes>,
    known: HashSet<String>,
    largest: f64,
}
impl Chosen {
    fn is_large(&self, change: &Change) -> bool {
        match &change.to {
            To::Value(Plain::Number(x)) => *x > self.largest || *x < -self.largest,
            To::Value(Plain::BigInt(big)) => {
                let order = |x: f64| big.order_of_number(x);
                order(self.largest).is_some_and(|o| o.is_gt()) || order(-self.largest).is_some_and(|o| o.is_lt())
            }
            _ => false,
        }
    }
    fn add(&mut self, changes: Changes) {
        if changes.iter().any(|change| self.is_large(change)) {
            return;
        }
        let mut key = String::new();
        for Change { path, to } in &changes {
            path.iter().for_each(|name| key.push_str(&quoted(name)));
            match to {
                To::Value(v @ Plain::Text(units)) => key.extend([v.type_name(), &quoted(units), ";"]),
                To::Value(v) => key.extend([v.type_name(), &v.literal(), ";"]),
                To::Length(length) => key.extend(["length ", &text_of_number(*length), ";"]),
            }
        }
        if self.known.insert(key) {
            self.out.push(changes);
        }
    }
}
fn change(path: &Path, v: Plain) -> Change {
    Change { path: path.clone(), to: To::Value(v) }
}

/// `compared` is what compared_in() gives. The first one changes nothing. At most `most` of them, without numbers
/// beyond `largest`
pub fn changes_for(inputs: &[Input], lists: &[List], compared: &[Plain], largest: f64, most: usize) -> Vec<Changes> {
    let mut random = Choice(SEED);
    let mut chosen = Chosen { out: Vec::new(), known: HashSet::new(), largest };
    chosen.add(Vec::new());
    // The length of a list changes with its entries and not alone: a list that says 1 and holds 4 is no input.
    let is_length = |path: &Path| {
        path.last().is_some_and(|name| is_word(name, "length"))
            && lists.iter().any(|list| is_directly_in(path, &list.path))
    };
    // Among many, those that were not there stay so while the others change, or most inputs would leave the known ways.
    let is_missing = |one: &&Input| matches!(one.value, Plain::Undefined) && inputs.len() >= ALONE;
    let own: Vec<&Input> = inputs.iter().filter(|one| !is_length(&one.path)).collect();
    let (missing, plain): (Vec<&Input>, Vec<&Input>) = own.into_iter().partition(is_missing);
    let alone = &plain[..plain.len().min(ALONE)];
    // By turns, so that a limit takes something of each away and not all of the last one.
    let each = alone.iter().chain(missing.iter().take(ALONE)).map(|Input { path, value }| {
        let values = compared.iter().cloned().chain(others(value));
        values.map(|v| vec![change(path, v)]).collect::<Vec<Changes>>()
    });
    let each: Vec<Vec<Changes>> = each.collect();

    let mut pairs: Vec<Changes> = Vec::new();
    let some = &alone[..alone.len().min(PAIRS)];
    for (n, a) in some.iter().enumerate() {
        for b in &some[n + 1..] {
            let (x, y) = (random.like(&a.value), random.like(&b.value));
            let both = |p: &Plain, q: &Plain| vec![change(&a.path, p.clone()), change(&b.path, q.clone())];
            if a.value.is(&b.value) {
                pairs.extend([both(&x, &x), both(&x, &y), both(&y, &y)]);
            } else {
                pairs.extend([vec![change(&b.path, a.value.clone())], vec![change(&a.path, b.value.clone())]]);
                pairs.extend([both(&x, &x), both(&y, &x)]);
            }
        }
    }
    let mut all_at_once = |to: &dyn Fn(f64) -> Option<f64>| -> Changes {
        let value = |one: &&Input| match one.value {
            Plain::Number(x) => to(x).map_or_else(|| random.like(&one.value), number),
            _ => random.like(&one.value),
        };
        let values: Vec<Plain> = plain.iter().map(value).collect();
        plain.iter().zip(values).map(|(one, v)| change(&one.path, v)).collect()
    };
    let mixed: Vec<Changes> = (0..TOGETHER).map(|_| all_at_once(&|_| None)).collect();
    // Everything at once and small: that has the best chance to stay on the recorded way with every input changed.
    let small: Vec<Changes> = [1.0, 2.0, 3.0, 5.0].iter().map(|by| all_at_once(&|x| Some(x + by))).collect();
    let alike: Vec<Changes> = [1.0, 7.0].iter().map(|v| all_at_once(&|_| Some(*v))).collect();
    let sized: Vec<Changes> = lists.iter().flat_map(|list| sizes_of(list, &plain, &mut random)).collect();

    let mut kinds = vec![small, alike, mixed, pairs, sized];
    kinds.extend(each);
    for n in 0..kinds.iter().map(Vec::len).max().unwrap_or(0) {
        for kind in &mut kinds {
            if let Some(changes) = kind.get_mut(n) {
                chosen.add(std::mem::take(changes));
            }
        }
    }
    chosen.out.truncate(most);
    chosen.out
}
// A list with more entries or fewer
fn sizes_of(list: &List, plain: &[&Input], random: &mut Choice) -> Vec<Changes> {
    let List { path, length: long } = list;
    let inside: Vec<Plain> =
        plain.iter().filter(|one| is_directly_in(&one.path, path)).map(|one| one.value.clone()).collect();
    let beside: Vec<&&Input> = plain.iter().filter(|one| !is_in(&one.path, path)).collect();
    let example = if inside.is_empty() { vec![number(1.0)] } else { inside };
    let entry = |random: &mut Choice, n: f64| {
        let like = random.one(&example);
        change(&with(path, &text_of_number(n)), random.like(&like))
    };
    let to_length = |length: f64| Change { path: path.clone(), to: To::Length(length) };
    let filled = |random: &mut Choice, length: f64| -> Changes {
        let mut out = vec![to_length(length)];
        out.extend((0..(length as usize).min(MOST_ENTRIES)).map(|n| entry(random, n as f64)));
        out
    };
    let longer = entry(random, *long);
    let mut out =
        vec![vec![to_length(0.0)], vec![to_length((long - 1.0).max(0.0))], vec![to_length(long + 1.0), longer]];
    out.extend([*long, *long, long + 1.0, 2.0 * long + 1.0, 1.0].map(|length| filled(random, length)));
    for length in [2.0, 3.0, long + 2.0, 1.0, 4.0, long + 1.0, 2.0, long + 3.0] {
        let mut all = filled(random, length);
        all.extend(beside.iter().map(|one| change(&one.path, random.like(&one.value))));
        out.push(all);
    }
    out
}

/// What stands at a path after the changes: a list that became shorter has nothing there.
pub fn value_at(path: &Path, value: &Plain, changes: &Changes) -> Plain {
    let cut = changes.iter().find_map(|change| match change.to {
        To::Length(length) if is_in(path, &change.path) => Some((length, &path[change.path.len()])),
        _ => None,
    });
    if let Some((length, _)) = cut.filter(|(_, key)| is_word(key, "length")) {
        return number(length);
    }
    for change in changes {
        if let (To::Value(v), true) = (&change.to, change.path == *path) {
            return v.clone();
        }
    }
    match cut {
        Some((length, key)) if number_of_text(&String::from_utf16_lossy(key)) >= length => Plain::Undefined,
        _ => value.clone(),
    }
}
/// Whether something else stands there
pub fn is_changed(path: &Path, value: &Plain, changes: &Changes) -> bool {
    !value_at(path, value, changes).is(value)
}
