//! Formulas of a decompiled program: what they are made of, what they give, and how they read. Every formula is there
//! once and named by a number, and its parts have lower numbers than itself. So two are the same when their numbers
//! are, what is shared is worked out once, and nothing here has to call itself for each level but the writing of text.

pub mod accessor;
pub mod always;
pub mod builtin;
pub mod evaluate;
pub mod kind;
pub mod text;
pub mod times;

use crate::value::{text_of_number, Texts, Val, TYPES};
use kind::{Kind, NAMES};
use crate::walk::place::{Quick, Table};
use std::collections::BinaryHeap;
use std::hash::{BuildHasher, Hash, Hasher};

/// The number of a formula
pub type F = u32;
const NONE: F = u32::MAX;

/// What stands behind the name of a formula: another formula, or something written down
#[derive(Clone, Copy, Debug)]
pub enum Item {
    Formula(F),
    /// A text in here is the one of `Formulas::text_of`, so that equal ones have one number
    Value(Val),
    /// The digits, as a text
    BigInt(u32),
}
impl Item {
    fn key(self) -> (u8, u64) {
        match self {
            Item::Formula(f) => (0, f.into()),
            Item::BigInt(n) => (1, n.into()),
            Item::Value(Val::Other) => (2, 0),
            Item::Value(Val::Undefined) => (3, 0),
            Item::Value(Val::Null) => (4, 0),
            Item::Value(Val::Bool(is)) => (5, is.into()),
            Item::Value(Val::Number(n)) => (6, if n.is_nan() { f64::NAN.to_bits() } else { n.to_bits() }),
            Item::Value(Val::Text(n)) => (7, n.into()),
            Item::Value(Val::Object(n)) => (8, n.into()),
            Item::Value(Val::Cut(n)) => (9, n.into()),
            Item::Value(Val::Thing(n)) => (10, n.into()),
            Item::Value(Val::BigInt(n)) => (11, n.into()),
        }
    }
}

struct Node {
    kind: Kind,
    from: u32,
    count: u32,
    depth: u32,
    size: u64,
    is_whole: bool,
    is_number: bool,
    looks_into: bool,
    makes_list: bool,
    asks_call: bool,
}
#[derive(Default)]
pub struct Formulas {
    pub texts: Texts,
    /// By the hash of its letters, or the next number that is free if other letters have that one
    text_numbers: Table<u64, u32>,
    quick: Quick,
    nodes: Vec<Node>,
    items: Vec<Item>,
    /// What each is when all that is known in it is calculated, see src/flow/fold.rs
    pub(crate) folded: Table<F, F>,
    /// What a question about any value up to a largest one is always answered, see always.rs
    answered: Table<(u32, F), Option<bool>>,
    /// By the hash of what it is made of the last one with it, and behind each the one before
    index: Table<u64, F>,
    before: Vec<F>,
}

const WHOLE: [&str; 16] =
    ["|", "^", "&", "<<", ">>", ">>>", "not", "imul", "i8", "u8", "i16", "u16", "i32", "u32", "pc", "here"];
const COUNTS: [&str; 11] = ["-", "*", "/", "%", "**", "|", "^", "&", "<<", ">>", ">>>"];
/// So that no sum of a few is rounded
const LARGEST: f64 = 2147483648.0;

impl Formulas {
    pub fn new() -> Self {
        let mut all = Self { texts: Texts::new(), ..Self::default() };
        for (n, name) in TYPES.iter().enumerate() {
            let (at, _) = all.place_of_text(&name.encode_utf16().collect::<Vec<_>>());
            all.text_numbers.insert(at, n as u32);
        }
        for name in NAMES {
            all.word(name);
        }
        all
    }
    /// The one number that all equal texts have in here
    pub fn text_of(&mut self, units: &[u16]) -> u32 {
        let (at, known) = self.place_of_text(units);
        if let Some(n) = known {
            return n;
        }
        let n = self.texts.add(units.to_vec());
        self.text_numbers.insert(at, n);
        n
    }
    /// Where its number stands, or would stand, and the number if it has one
    fn place_of_text(&self, units: &[u16]) -> (u64, Option<u32>) {
        let mut at = self.quick.hash_one(units);
        loop {
            match self.text_numbers.get(&at) {
                Some(n) if self.texts.known(*n) != units => at = at.wrapping_add(1),
                found => return (at, found.copied()),
            }
        }
    }
    pub fn word(&mut self, text: &str) -> u32 {
        let units: Vec<u16> = text.encode_utf16().collect();
        self.text_of(&units)
    }
    /// Whether this text of `text_of` is the word
    pub fn is_word(&self, text: u32, word: &str) -> bool {
        let units: Vec<u16> = word.encode_utf16().collect();
        self.place_of_text(&units).1 == Some(text)
    }
    /// The number of the text that a value is as a key. Numbers are asked for again and again, and `texts` by itself
    /// would keep another text each time (#437).
    pub fn text_of_value(&mut self, v: Val) -> u32 {
        match v {
            Val::Text(n) => n,
            Val::Number(x) => self.word(&text_of_number(x)),
            v => {
                let text = self.texts.text_of(v);
                self.one_of_text(text)
            }
        }
    }
    // The number of `text_of` for a text that is there already
    fn one_of_text(&mut self, n: u32) -> u32 {
        self.texts.units(n); // Puts a joined one together
        let (at, known) = self.place_of_text(self.texts.known(n));
        if known.is_none() {
            self.text_numbers.insert(at, n);
        }
        known.unwrap_or(n)
    }
    /// A value whose text has the number that all equal ones have
    pub fn settled(&mut self, v: Val) -> Val {
        match v {
            Val::Text(n) => Val::Text(self.one_of_text(n)),
            v => v,
        }
    }

    pub fn make(&mut self, kind: &str, items: &[Item]) -> F {
        let kind = Kind(self.word(kind));
        self.make_as(kind, items)
    }
    pub fn make_as(&mut self, kind: Kind, items: &[Item]) -> F {
        let items: Vec<Item> = items
            .iter()
            .map(|item| match item {
                Item::Value(v) => Item::Value(self.settled(*v)),
                item => *item,
            })
            .collect();
        let mut hasher = self.quick.build_hasher();
        kind.hash(&mut hasher);
        items.iter().for_each(|item| item.key().hash(&mut hasher));
        let hash = hasher.finish();
        let mut one = self.index.get(&hash).copied().unwrap_or(NONE);
        while one != NONE {
            let is_same = |a: &Item, b: &Item| a.key() == b.key();
            let others = self.items(one);
            if self.nodes[one as usize].kind == kind
                && others.len() == items.len()
                && others.iter().zip(&items).all(|(a, b)| is_same(a, b))
            {
                return one;
            }
            one = self.before[one as usize];
        }
        let part_of = |item: &Item| if let Item::Formula(f) = item { Some(*f as usize) } else { None };
        let parts = || items.iter().filter_map(part_of);
        let node = Node {
            kind,
            from: self.items.len() as u32,
            count: items.len() as u32,
            depth: 1 + parts().map(|f| self.nodes[f].depth).max().unwrap_or(0),
            size: parts().fold(1, |sum: u64, f| sum.saturating_add(self.nodes[f].size)),
            is_whole: false,
            is_number: false,
            looks_into: false,
            makes_list: false,
            asks_call: [Kind::RESULT, Kind::THREW].contains(&kind) || parts().any(|f| self.nodes[f].asks_call),
        };
        let f = self.nodes.len() as F;
        self.nodes.push(node);
        self.items.extend(items);
        self.before.push(self.index.insert(hash, f).unwrap_or(NONE));
        let (is_whole, is_number) = (self.find_whole(f), self.find_number(f));
        let (looks_into, makes_list) = self.find_lists(f);
        let node = &mut self.nodes[f as usize];
        (node.is_whole, node.is_number) = (is_whole, is_number);
        (node.looks_into, node.makes_list) = (looks_into, makes_list);
        f
    }
    pub fn constant(&mut self, v: Val) -> F {
        self.make_as(Kind::NUM, &[Item::Value(v)])
    }
    pub fn number(&mut self, n: f64) -> F {
        self.constant(Val::Number(n))
    }

    pub fn kind(&self, f: F) -> Kind {
        self.nodes[f as usize].kind
    }
    pub fn is(&self, f: F, kind: Kind) -> bool {
        self.kind(f) == kind
    }
    /// A text of `texts`. Half a pair becomes a mark, so this is for names and not for values.
    pub fn written(&mut self, text: u32) -> String {
        String::from_utf16_lossy(self.texts.units(text))
    }
    pub fn items(&self, f: F) -> &[Item] {
        let Node { from, count, .. } = self.nodes[f as usize];
        &self.items[from as usize..(from + count) as usize]
    }
    pub fn item(&self, f: F, n: usize) -> Option<Item> {
        self.items(f).get(n).copied()
    }
    pub fn part(&self, f: F, n: usize) -> Option<F> {
        match self.item(f, n) {
            Some(Item::Formula(part)) => Some(part),
            _ => None,
        }
    }
    pub fn parts(&self, f: F) -> impl DoubleEndedIterator<Item = F> + '_ {
        self.items(f).iter().filter_map(|item| if let Item::Formula(part) = item { Some(*part) } else { None })
    }
    /// What a constant is, and nothing for anything else
    pub fn value(&self, f: F) -> Option<Item> {
        if self.is(f, Kind::NUM) {
            self.item(f, 0)
        } else {
            None
        }
    }
    pub fn as_number(&self, f: F) -> Option<f64> {
        match self.value(f) {
            Some(Item::Value(Val::Number(n))) => Some(n),
            _ => None,
        }
    }
    /// The text that stands at this place, such as the name of a variable
    pub fn name(&mut self, f: F, n: usize) -> Option<String> {
        match self.item(f, n) {
            Some(Item::Value(Val::Text(text))) => Some(self.written(text)),
            _ => None,
        }
    }

    /// How many parts it has. One that is used twice counts twice, as it does for whoever prints it.
    pub fn size(&self, f: F) -> u64 {
        self.nodes[f as usize].size
    }
    pub fn depth(&self, f: F) -> u32 {
        self.nodes[f as usize].depth
    }
    /// Whether it gives a whole number whatever its inputs are. Only then may constants behind it be added up: with a
    /// text `x + 5 + 5` is not `x + 10`, and with a fraction it is rounded another way.
    pub fn is_whole(&self, f: F) -> bool {
        self.nodes[f as usize].is_whole
    }
    /// Whether it is a number whatever its inputs are, so that a `+` in front of it says nothing
    pub fn is_surely_number(&self, f: F) -> bool {
        self.nodes[f as usize].is_number
    }
    fn is_whole_number(&self, f: F) -> bool {
        self.as_number(f).is_some_and(|n| n.fract() == 0.0 && n.abs() <= LARGEST)
    }
    fn find_whole(&mut self, f: F) -> bool {
        let kind = self.kind(f);
        if WHOLE.contains(&kind.name()) || self.is_whole_number(f) {
            return true;
        }
        match (kind.name(), self.part(f, 0), self.part(f, 1)) {
            ("+" | "-", Some(a), Some(b)) => self.items(f).len() == 2 && self.is_whole(a) && self.is_whole(b),
            ("cell", _, Some(key)) => {
                let key = self.value(key);
                matches!(key, Some(Item::Value(Val::Text(n))) if self.written(n) == "length")
            }
            ("call", ..) => matches!(self.name(f, 0).as_deref(), Some("charCodeAt" | "codePointAt" | "indexOf")),
            _ => false,
        }
    }
    // A calculation can give a BigInt as well, but not with a number on one side.
    fn find_number(&mut self, f: F) -> bool {
        let kind = self.kind(f);
        if kind == Kind::NUMBER || self.as_number(f).is_some() {
            return true;
        }
        let (Some(a), Some(b), 2) = (self.part(f, 0), self.part(f, 1), self.items(f).len()) else { return false };
        let (a, b) = (self.is_surely_number(a), self.is_surely_number(b));
        if kind == Kind::ADD {
            a && b
        } else {
            COUNTS.contains(&kind.name()) && (a || b)
        }
    }
    /// Whether it can look into a whole list or object that it gets, and whether what it gives is a list that nobody
    /// else has, or a text, which is no list
    fn find_lists(&mut self, f: F) -> (bool, bool) {
        let kind = self.kind(f);
        if kind != Kind::CALL {
            let looks_into = [Kind::INVOKE, Kind::IN, Kind::NEW, Kind::SPREAD, Kind::COPY, Kind::REST, Kind::TEXT];
            return (looks_into.contains(&kind), kind == Kind::TEXT);
        }
        let name = self.name(f, 0).unwrap_or_default();
        (!builtin::takes_letters(&name) && !builtin::is_of_math(&name), builtin::makes_list(&name))
    }
    /// Whether what a call gave is in it, or that it threw
    pub fn asks_call(&self, f: F) -> bool {
        self.nodes[f as usize].asks_call
    }
    pub fn looks_into(&self, f: F) -> bool {
        self.nodes[f as usize].looks_into
    }
    pub fn makes_list(&self, f: F) -> bool {
        self.nodes[f as usize].makes_list
    }

    /// a + b, with the constants behind a whole number added up
    pub fn sum(&mut self, a: F, b: F) -> F {
        if let (Some(Item::Value(x)), Some(Item::Value(y))) = (self.value(a), self.value(b)) {
            if x.is_plain() && y.is_plain() && !matches!(x, Val::Thing(_)) && !matches!(y, Val::Thing(_)) {
                let v = self.texts.two(crate::value::Sign::Add, x, y, &[]);
                return self.constant(v);
            }
        }
        if self.is(a, Kind::ADD) && self.is_whole_number(b) {
            if let (Some(first), Some(last)) = (self.part(a, 0), self.part(a, 1)) {
                if self.is_whole_number(last) && self.is_whole(first) {
                    let more = self.as_number(last).unwrap_or(0.0) + self.as_number(b).unwrap_or(0.0);
                    if more == 0.0 {
                        return first;
                    }
                    let more = self.number(more);
                    return self.make_as(Kind::ADD, &[Item::Formula(first), Item::Formula(more)]);
                }
            }
        }
        self.make_as(Kind::ADD, &[Item::Formula(a), Item::Formula(b)])
    }
    /// It and everything in it, once each, each before those inside it, from left to right
    pub fn walk(&self, f: F) -> Vec<F> {
        let (mut seen, mut open, mut all) = (std::collections::HashSet::new(), vec![f], Vec::new());
        while let Some(one) = open.pop() {
            if seen.insert(one) {
                all.push(one);
                open.extend(self.parts(one).rev());
            }
        }
        all
    }
    /// It and everything in it, once each, the innermost first
    pub fn within(&self, f: F) -> Vec<F> {
        // What it is made of was there before it. So the highest number that is left is in nothing else that is left,
        // and the same one again comes right behind it.
        let mut all = Vec::new();
        let mut open = BinaryHeap::from([f]);
        while let Some(one) = open.pop() {
            if all.last() != Some(&one) {
                all.push(one);
                open.extend(self.parts(one));
            }
        }
        all.reverse();
        all
    }
    /// The same formula with other parts: `make` gets each with its parts changed already, and gives what stands there.
    pub fn change(&mut self, f: F, mut make: impl FnMut(&mut Self, F) -> F) -> F {
        let mut now = Table::default();
        for one in self.within(f) {
            if self.parts(one).all(|part| now[&part] == part) {
                now.insert(one, make(self, one));
                continue;
            }
            let kind = self.nodes[one as usize].kind;
            let items: Vec<Item> = self
                .items(one)
                .iter()
                .map(|item| match item {
                    Item::Formula(part) => Item::Formula(now[part]),
                    item => *item,
                })
                .collect();
            let changed = self.make_as(kind, &items);
            now.insert(one, make(self, changed));
        }
        now[&f]
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_formula_is_there_once() {
        let mut all = Formulas::new();
        let (x, seven) = (all.make("var", &[Item::Value(Val::Text(0))]), all.number(7.0));
        let a = all.make("^", &[Item::Formula(x), Item::Formula(seven)]);
        let text = all.texts.add_str("number"); // Another text with the letters of text 0
        let again = all.make("var", &[Item::Value(Val::Text(text))]);
        assert_eq!(x, again);
        assert_eq!(a, all.make("^", &[Item::Formula(again), Item::Formula(seven)]));
        let (zero, minus) = (all.number(0.0), all.number(-0.0));
        assert_ne!(zero, minus);
        assert_eq!(all.number(f64::NAN), all.number(-f64::NAN));
    }
    #[test]
    fn what_doubles_with_every_round_stays_small() {
        let mut all = Formulas::new();
        let mut h = all.make("var", &[]);
        let seven = all.number(7.0);
        for _ in 0..200 {
            let moved = all.make(">>>", &[Item::Formula(h), Item::Formula(seven)]);
            h = all.make("^", &[Item::Formula(h), Item::Formula(moved)]);
        }
        assert_eq!(all.size(h), u64::MAX);
        assert_eq!(all.within(h).len(), 402);
        let nine = all.number(9.0);
        let other = all.change(h, |_, one| if one == seven { nine } else { one });
        assert_eq!((all.within(other).len(), all.size(other)), (402, u64::MAX));
    }
}
