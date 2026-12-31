//! Names known hashes, ciphers and generators in decompiled code, by their constants and by what is done with them.
//! The same as src/algorithms.js.

use super::algorithm_list::{families, hex, table_named, tables, Family, Known, Member, Need, Order, Sign, KNOWN};
use super::algorithm_runs::{compare_run, Run, Values};
use super::held::with_held;
use super::{Block, End, Id};
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::value::{int32, Val};
use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

/// Bits
const WORD: u32 = 32;
/// Entries of a table that have to be right
const NEEDED: usize = 8;
/// Smaller numbers stand in every program.
const LARGE: u32 = 0xffff;

/// How sure an answer is
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Debug)]
pub enum Sure {
    /// Only a number of it is there, which is not said unless its run tells more.
    Tried,
    /// Only a sign that other code can have as well
    Possible,
    /// Most of its signs are there. A changed copy can look like this.
    Likely,
    /// The recorded run calculated it: a whole block, or some rounds of one without blocks, gave every word that the
    /// standard gives on the way. Of a table every entry was read and is right.
    Strong,
}
impl Sure {
    pub fn text(self) -> &'static str {
        match self {
            Sure::Tried => "tried",
            Sure::Possible => "possible",
            Sure::Likely => "likely",
            Sure::Strong => "strong",
        }
    }
}
/// Something that is close to the right one
#[derive(Clone, PartialEq, Debug)]
pub struct Changed {
    /// Its place in a table
    pub entry: Option<usize>,
    pub expected: String,
    pub is: String,
}
#[derive(Clone, Debug)]
pub struct Algorithm {
    pub name: String,
    pub sure: Sure,
    pub found: Vec<String>,
    /// What was not seen
    pub missing: Vec<String>,
    pub changed: Vec<Changed>,
    pub compared: Option<String>,
    /// What nobody can say yet
    pub not_compared: Vec<String>,
    /// The address where it was seen first
    pub pc: Option<f64>,
    /// The function that it is in
    pub within: Option<Id>,
    /// The list that is this table
    pub object: Option<u64>,
}

/// A function of a decompiled program
pub struct Part<'a> {
    pub name: Id,
    pub blocks: &'a [Block],
    /// What its recorded run read and made, if there is one
    pub numbers: Option<&'a Numbers>,
    /// The number or text that a place held whenever the function began
    pub given: &'a [(F, Val)],
}
/// An entry of an object that the program found when it began
pub struct Cell {
    /// The object and the index, if it has one
    pub place: Option<(u64, u64)>,
    pub value: Val,
}

/// What some steps of a recording read and made, as 32 bits without a sign
#[derive(Clone, Default)]
pub struct Numbers {
    pub values: Values,
    /// The address of an instruction -> for each time that it ran the numbers that it gave the program
    pub lines: Vec<(f64, Vec<Vec<u32>>)>,
    places: HashMap<u64, usize>,
}
impl Numbers {
    pub fn add(&mut self, v: Val) {
        if let Some(n) = whole(v) {
            self.values.add(n);
        }
    }
    /// One run of an instruction: what it wrote, and whether that was more than a register of the VM itself
    pub fn step(&mut self, pc: f64, effects: impl IntoIterator<Item = (Val, bool)>) {
        let mut given = Vec::new();
        for (v, is_given) in effects {
            self.add(v);
            given.extend(whole(v).filter(|_| is_given));
        }
        if !given.is_empty() {
            let n = *self.places.entry(pc.to_bits()).or_insert(self.lines.len());
            if n == self.lines.len() {
                self.lines.push((pc, Vec::new()));
            }
            self.lines[n].1.push(given);
        }
    }
}
fn whole(v: Val) -> Option<u32> {
    match v {
        Val::Number(n) if n.is_finite() && n.fract() == 0.0 => Some(int32(n) as u32),
        _ => None,
    }
}

// ---- Tables

/// Tables that the program read from
pub fn tables_in(cells: &[Cell]) -> Vec<Algorithm> {
    let mut lists: Vec<(u64, Vec<(usize, u32)>)> = Vec::new();
    let mut places = HashMap::new();
    for cell in cells {
        let (Some((id, key)), Some(v)) = (cell.place, whole(cell.value)) else { continue };
        let n = *places.entry(id).or_insert(lists.len());
        if n == lists.len() {
            lists.push((id, Vec::new()));
        }
        lists[n].1.push((key as usize, v));
    }
    let mut out = Vec::new();
    for (id, entries) in lists.iter().filter(|(_, entries)| entries.len() >= NEEDED) {
        for table in tables() {
            let values = &table.values;
            let wrong: Vec<_> = entries.iter().filter(|(n, v)| values.get(*n) != Some(v)).collect();
            let right = entries.len() - wrong.len();
            // A changed copy has some wrong ones, but no more than a quarter.
            if right < NEEDED || wrong.len() * 4 > entries.len() || entries.iter().any(|(n, _)| *n >= values.len()) {
                continue;
            }
            let count = if wrong.is_empty() { "all".into() } else { right.to_string() };
            let unread = values.len() - entries.len();
            out.push(Algorithm {
                name: table.name.into(),
                sure: if wrong.is_empty() && unread == 0 { Sure::Strong } else { Sure::Likely },
                found: vec![format!("{} of {} entries read, {count} of them right", entries.len(), values.len())],
                missing: Vec::new(),
                changed: wrong
                    .iter()
                    .map(|(n, v)| Changed { entry: Some(*n), expected: hex(values[*n]), is: hex(*v) })
                    .collect(),
                compared: None,
                not_compared: (unread > 0)
                    .then(|| format!("{unread} of its entries, which were not read"))
                    .into_iter()
                    .collect(),
                pc: None,
                within: None,
                object: Some(*id),
            });
            // The table of SHA-256 is the beginning of one of SHA-512, which is read to its end in every run.
            if table.name == "SHA-256" {
                break;
            }
        }
    }
    out
}

/// A list that can be distances for turning a word: index -> number
type Distances = Vec<(f64, u32)>;
/// Those with at least four small numbers. The program found them, or it fills them entry by entry.
fn distances_in(all: &Formulas, parts: &[Part], cells: &[Cell]) -> Vec<Distances> {
    #[derive(PartialEq, Eq, Hash)]
    enum List {
        Found(u64),
        Filled(usize, F),
    }
    let mut lists: Vec<Vec<(f64, Option<u32>)>> = Vec::new();
    let (mut places, mut entries) = (HashMap::new(), HashMap::new());
    let mut add = |list: List, key: f64, v: Option<Val>| {
        let n = *places.entry(list).or_insert(lists.len());
        if n == lists.len() {
            lists.push(Vec::new());
        }
        let v = match v {
            Some(Val::Number(v)) if v.fract() == 0.0 && v > 0.0 && v < f64::from(WORD) => Some(v as u32),
            _ => None,
        };
        let entry = *entries.entry((n, key.to_bits())).or_insert(lists[n].len());
        if entry == lists[n].len() {
            lists[n].push((key, v));
        }
        lists[n][entry].1 = v;
    };
    for cell in cells {
        if let Some((id, key)) = cell.place {
            add(List::Found(id), key as f64, Some(cell.value));
        }
    }
    for (n, part) in parts.iter().enumerate() {
        for s in part.blocks.iter().flat_map(|b| &b.body) {
            let Some((list, key)) = all.cell(s.to) else { continue };
            if let Some(key) = all.as_number(key) {
                add(List::Filled(n, list), key, all.as_number(s.f).map(Val::Number));
            }
        }
    }
    let whole = |list: Vec<(f64, Option<u32>)>| list.into_iter().map(|(key, v)| v.map(|v| (key, v))).collect();
    lists.into_iter().filter(|list| list.len() >= 4).filter_map(whole).collect()
}

// ---- What a function does with constants

struct Uses {
    within: Id,
    /// Each sign with the address where it was seen first, in the order in which they were seen
    seen: Vec<(Sign, f64)>,
    first: HashMap<Sign, f64>,
    addresses: HashMap<Sign, HashSet<u64>>,
    orders: Vec<Order>,
    /// The distances of whole turns in one formula
    turned: Vec<u32>,
    /// Some distances to both sides are no constants.
    is_by_variable: bool,
}
impl Uses {
    fn has(&self, sign: Sign) -> bool {
        self.first.contains_key(&sign)
    }
    fn note(&mut self, sign: Sign, pc: f64) {
        if !self.has(sign) {
            self.first.insert(sign, pc);
            self.seen.push((sign, pc));
        }
        self.addresses.entry(sign).or_default().insert(pc.to_bits());
    }
    fn constants(&self) -> impl Iterator<Item = u32> + '_ {
        self.seen.iter().filter_map(|(sign, _)| match sign {
            Sign::Number(n) if *n > LARGE => Some(*n),
            _ => None,
        })
    }
}

/// The numbers of all algorithms, so that the one of one is no changed one of another
fn of_somebody() -> &'static HashSet<u32> {
    static ALL: OnceLock<HashSet<u32>> = OnceLock::new();
    ALL.get_or_init(|| {
        let numbers = |family: &'static Family| family.start.iter().chain(family.members.iter().flat_map(|m| &m.all));
        let known = KNOWN.iter().flat_map(signs_of).filter_map(Sign::number);
        families().iter().flat_map(numbers).copied().chain(known).collect()
    })
}
/// Constants that nobody has by accident. Without one of them it is not looked what each register holds. `x + c` can be
/// written as `x - (-c)`.
fn rare() -> &'static HashSet<u32> {
    static ALL: OnceLock<HashSet<u32>> = OnceLock::new();
    ALL.get_or_init(|| {
        let known = KNOWN.iter().flat_map(signs_of).filter_map(Sign::number);
        let all = families().iter().flat_map(|family| &family.start).copied().chain(known);
        all.filter(|n| *n > 0xff).flat_map(|n| [n, n.wrapping_neg()]).collect()
    })
}
fn signs_of(known: &'static Known) -> impl Iterator<Item = Sign> {
    known.needs.iter().chain(known.any.iter().copied().flatten()).copied().flatten().copied()
}
fn is_worth_it(all: &mut Formulas, blocks: &[Block], given: &HashMap<F, Val>) -> bool {
    // Also as a text, which becomes a number later
    let is_rare = |all: &mut Formulas, v: Val| {
        matches!(v, Val::Number(_) | Val::Text(_)) && rare().contains(&(int32(all.texts.number_of(v)) as u32))
    };
    if given.values().any(|v| is_rare(all, *v)) {
        return true;
    }
    let mut seen = HashSet::new();
    for s in blocks.iter().flat_map(|b| &b.body) {
        for f in all.walk(s.f) {
            if let Some(Item::Value(v)) = all.value(f).filter(|_| seen.insert(f)) {
                if is_rare(all, v) {
                    return true;
                }
            }
        }
    }
    false
}

/// What is calculated, and from what. Math.imul(a, b) and a * b are one operation here, and >> is as good as >>> for a
/// shape.
type Operation = Option<(Kind, Option<F>, Option<F>)>;
/// Registers that only ever hold one thing, and that
struct Reader<'a> {
    all: &'a mut Formulas,
    only: HashMap<F, Option<F>>,
}
impl Reader<'_> {
    fn new<'a>(all: &'a mut Formulas, blocks: &[Block]) -> Reader<'a> {
        let mut only: HashMap<F, Option<F>> = HashMap::new();
        for s in blocks.iter().flat_map(|b| &b.body) {
            let held = only.entry(s.to).or_insert(Some(s.f));
            if *held != Some(s.f) {
                *held = None;
            }
        }
        Reader { all, only }
    }
    fn value(&self, f: Option<F>) -> Option<u32> {
        let f = f?;
        let held = if self.all.as_number(f).is_some() { f } else { self.only.get(&f).copied().flatten()? };
        self.all.as_number(held).and_then(|n| whole(Val::Number(n)))
    }
    fn is_named(&self, f: F, n: usize, name: &str) -> bool {
        matches!(self.all.item(f, n), Some(Item::Value(Val::Text(text))) if self.all.is_word(text, name))
    }
    fn operation(&self, f: F) -> Operation {
        let (kind, part) = (self.all.kind(f), |n| self.all.part(f, n));
        let named = match kind {
            Kind::INVOKE => part(0).filter(|callee| self.all.is(*callee, Kind::CELL)).and_then(|c| self.all.part(c, 1)),
            Kind::CALL => Some(f),
            _ => None,
        };
        if let Some(named) = named {
            let is_product = self.is_named(named, 0, "imul");
            let is_letter = self.is_named(named, 0, "charCodeAt");
            return match (is_product, is_letter) {
                (true, _) => Some((Kind::MULTIPLY, part(2), part(3))),
                (_, true) => Some((Kind::CHAR, None, None)),
                _ => None,
            };
        }
        match kind {
            Kind::CHAR => Some((Kind::CHAR, None, None)),
            Kind::IMUL => Some((Kind::MULTIPLY, part(0), part(1))),
            Kind::RIGHT => Some((Kind::UNSIGNED, part(0), part(1))),
            kind if self.all.items(f).len() == 2 && (Kind::ADD.0..=Kind::EITHER.0).contains(&kind.0) => {
                Some((kind, part(0), part(1)))
            }
            _ => None,
        }
    }
    /// Whether the value that is multiplied was just mixed with ^ or the other way round, also over several statements
    fn orders(&self, blocks: &[Block]) -> Vec<Order> {
        let mut orders = Vec::new();
        for b in blocks {
            let mut last: HashMap<F, F> = HashMap::new();
            for s in &b.body {
                for f in self.all.walk(s.f) {
                    let from = |f: F| self.bare(last.get(&self.bare(f)).copied().unwrap_or(self.bare(f)));
                    if self.multiplied(f).is_some_and(|x| self.all.is(from(x), Kind::XOR)) {
                        orders.push(Order::MixedFirst);
                    }
                    let mut parts = self.all.parts(f);
                    if self.all.is(f, Kind::XOR) && parts.any(|x| self.multiplied(from(x)).is_some()) {
                        orders.push(Order::MultipliedFirst);
                    }
                }
                last.insert(s.to, s.f);
            }
        }
        orders
    }
    /// The same word with another sign counts as the same.
    fn bare(&self, mut f: F) -> F {
        while matches!(self.all.kind(f), Kind::OR | Kind::UNSIGNED) && self.value(self.all.part(f, 1)) == Some(0) {
            let Some(of) = self.all.part(f, 0) else { break };
            f = of;
        }
        f
    }
    fn multiplied(&self, f: F) -> Option<F> {
        match self.operation(f)? {
            (Kind::MULTIPLY, x, y) => [x, y].into_iter().flatten().find(|x| self.value(Some(*x)).is_none()),
            // h + (h << 1) + (h << 4) ...
            (Kind::ADD, ..) => {
                let mut shifted: HashMap<F, u64> = HashMap::new();
                for one in self.all.within(f) {
                    let inside = self.all.parts(one).fold(0u64, |sum, part| sum.saturating_add(shifted[&part]));
                    shifted.insert(one, inside.saturating_add(self.all.is(one, Kind::LEFT).into()));
                }
                let first = self.all.walk(f).into_iter().find(|one| self.all.is(*one, Kind::LEFT));
                first.filter(|_| shifted[&f] >= 4).and_then(|first| self.all.part(first, 0))
            }
            _ => None,
        }
    }
    fn look(&self, f: F, pc: f64, uses: &mut Uses) {
        for one in self.all.walk(f) {
            if let Some(n) = self.all.as_number(one).and_then(|n| whole(Val::Number(n))) {
                uses.note(Sign::Number(n), pc);
            }
            let Some((kind, a, b)) = self.operation(one) else { continue };
            uses.note(Sign::Does(kind), pc);
            // 1 << n and n - 5 are not n << 1 and 5 - n.
            let is_sided = matches!(kind, Kind::LEFT | Kind::UNSIGNED | Kind::SUBTRACT | Kind::REMAINDER);
            if let Some(n) = self.value(a).filter(|_| !is_sided) {
                uses.note(Sign::With(kind, n), pc);
            }
            // `x >>> -7` is `x >>> 25`.
            let is_shift = matches!(kind, Kind::LEFT | Kind::UNSIGNED);
            if let Some(n) = self.value(b).map(|n| if is_shift { n % WORD } else { n }) {
                uses.note(Sign::With(kind, n), pc);
                if kind == Kind::SUBTRACT {
                    uses.note(Sign::With(Kind::ADD, n.wrapping_neg()), pc);
                }
            }
        }
    }
    fn look_at_end(&self, end: &End, pc: f64, uses: &mut Uses) {
        match end {
            End::Choice { test, yes, no, .. } => {
                self.look(*test, pc, uses);
                self.look_at_end(yes, pc, uses);
                self.look_at_end(no, pc, uses);
            }
            End::Last(last) => last.returns.into_iter().for_each(|f| self.look(f, pc, uses)),
        }
    }
    /// Turning a word to the left by n is `x << n | x >>> 32 - n`.
    fn see_turns(&self, blocks: &[Block], uses: &mut Uses) {
        for (sign, pc) in uses.seen.clone() {
            if let Sign::With(Kind::LEFT, n @ 1..WORD) = sign {
                if uses.has(Sign::With(Kind::UNSIGNED, WORD - n)) {
                    uses.first.insert(Sign::Turn(n), pc);
                }
            }
        }
        let mut by_variable = HashSet::new();
        for f in blocks.iter().flat_map(|b| &b.body).flat_map(|s| self.all.walk(s.f)) {
            let Some((kind, a, b)) = self.operation(f) else { continue };
            if matches!(kind, Kind::LEFT | Kind::UNSIGNED) && self.value(b).is_none() {
                by_variable.insert(kind);
            }
            if !matches!(kind, Kind::OR | Kind::XOR | Kind::ADD) {
                continue;
            }
            let half = |wanted: Kind| {
                let halves = [a, b].into_iter().flatten().filter_map(|half| self.operation(half));
                halves.into_iter().find(|(kind, ..)| *kind == wanted).map(|(_, of, by)| (of, self.value(by)))
            };
            let (Some((of, Some(n))), Some((other, Some(back)))) = (half(Kind::LEFT), half(Kind::UNSIGNED)) else {
                continue;
            };
            let n = n % WORD;
            if of == other && n > 0 && n.wrapping_add(back) % WORD == 0 && !uses.turned.contains(&n) {
                uses.turned.push(n);
            }
        }
        uses.is_by_variable = by_variable.len() == 2;
    }
}
fn uses_in(all: &mut Formulas, part: &Part, given: &HashMap<F, Val>, is_worth_it: bool) -> Uses {
    let known = if is_worth_it { with_held(all, part.blocks, given) } else { None };
    let blocks = known.as_ref().map_or(part.blocks, |known| &known.blocks);
    let reader = Reader::new(all, blocks);
    let mut uses = Uses {
        within: part.name,
        seen: Vec::new(),
        first: HashMap::new(),
        addresses: HashMap::new(),
        orders: Vec::new(),
        turned: Vec::new(),
        is_by_variable: false,
    };
    for b in blocks {
        for s in &b.body {
            reader.look(s.f, s.pc, &mut uses);
            reader.look(s.to, s.pc, &mut uses);
        }
        reader.look_at_end(&b.end, b.pc, &mut uses);
    }
    uses.orders = match &known {
        Some(known) => [(known.is_mixed_first, Order::MixedFirst), (known.is_multiplied_first, Order::MultipliedFirst)]
            .into_iter()
            .filter_map(|(is_there, order)| is_there.then_some(order))
            .collect(),
        None => reader.orders(blocks),
    };
    reader.see_turns(blocks, &mut uses);
    uses
}

// ---- Hashes that begin with the same numbers

/// A constant that somebody changed is still close to the right one: a few bits, or one byte.
fn changed_from(expected: u32, constants: &[u32]) -> Option<u32> {
    let is_close = |x: u32| x.count_ones() <= 4 || [0, 8, 16, 24].iter().any(|n| x & !(255 << n) == 0);
    constants.iter().copied().find(|x| *x != expected && is_close(x ^ expected))
}
/// What speaks for a member and not only for its family
#[derive(Clone, PartialEq)]
enum Speaks {
    Constant(u32),
    Table,
}
/// What the signs of a program say about one member, or about all that the same signs speak for
struct Looked {
    name: String,
    sure: Sure,
    is_whole: bool,
    /// So much speaks against it.
    against: usize,
    signs: Vec<Speaks>,
    missing: Vec<String>,
    changed: Vec<Changed>,
    has_uses: bool,
}
/// What all functions of a program share
struct Program<'a> {
    used: Vec<Uses>,
    numbers: Vec<Option<&'a Numbers>>,
    tables: Vec<Algorithm>,
    /// The large numbers in the lists that the program found
    listed: Vec<u32>,
    distances: Vec<Distances>,
}
impl Program<'_> {
    /// Which hash a function belongs to that has the start values of a family, and the functions it can stand in. The
    /// numbers of the rounds can stand in another function or in a list, but not in one that has start values of its
    /// own: that one has its rounds for itself.
    fn family_of(&self, family: &Family, at: usize) -> Option<(Looked, Vec<usize>)> {
        let own: HashSet<u32> = self.used[at].constants().collect();
        let has_start =
            |constants: &HashSet<u32>| family.start.iter().filter(|n| constants.contains(n)).count() >= family.least;
        if !has_start(&own) {
            return None;
        }
        let others = (0..self.used.len()).filter(|n| !has_start(&self.used[*n].constants().collect()));
        let places: Vec<usize> = [at].into_iter().chain(others).collect();
        let mut pool = Values::default();
        self.used[at].constants().chain(self.listed.iter().copied()).for_each(|n| pool.add(n));
        places[1..].iter().flat_map(|n| self.used[*n].constants()).for_each(|n| pool.add(n));
        let strange: Vec<u32> = pool.list.iter().copied().filter(|n| !of_somebody().contains(n)).collect();
        let looked = family.members.iter().map(|member| self.member(family, member, at, &places, &pool, &strange));
        Some((chosen(looked.collect()), places))
    }
    fn member(
        &self,
        family: &Family,
        member: &Member,
        at: usize,
        places: &[usize],
        pool: &Values,
        strange: &[u32],
    ) -> Looked {
        let is_it = |found: &Algorithm, name: &str| found.name.split(',').next() == Some(name);
        let read = member.table.and_then(|name| self.tables.iter().find(|table| is_it(table, name)));
        let values = member.table.filter(|_| read.is_none()).map_or(&[][..], table_named);
        let is_in_code = values.iter().filter(|n| pool.has(**n)).count() >= NEEDED;
        let is_there = read.is_some() || is_in_code;
        let wanted = family.start.iter().chain(&member.all).chain(if is_in_code { values } else { &[] });
        let lost: Vec<u32> = wanted.copied().filter(|n| !pool.has(*n)).collect();
        let is_seen = |sign: Sign| places.iter().any(|n| self.used[*n].has(sign));
        let unseen: Vec<String> = member.uses.iter().filter(|sign| !is_seen(**sign)).map(|sign| sign.text()).collect();
        let (lost_turns, other_turns) = self.turns(member, at, places);
        let mut missing: Vec<String> = lost.iter().copied().map(hex).collect();
        missing.extend((member.table.is_some() && !is_there).then(|| "its table".into()));
        let has_uses = member.uses.len() + member.turns.len() > 0 && unseen.is_empty() && lost_turns.is_empty();
        missing.extend(unseen.into_iter().chain(lost_turns));
        let is_near = |n: u32| pool.has(n) || changed_from(n, strange).is_some();
        let mut signs: Vec<Speaks> = member.all.iter().filter(|n| is_near(**n)).map(|n| Speaks::Constant(*n)).collect();
        signs.extend(is_there.then_some(Speaks::Table));
        let own: HashSet<u32> = self.used[at].constants().collect();
        let of_others = family.members.iter().flat_map(|other| &other.all);
        let against = of_others.filter(|n| own.contains(n) && !member.all.contains(n)).count();
        let of_table = read.map_or(&[][..], |table| &table.changed);
        let is_whole = missing.is_empty() && of_table.is_empty() && other_turns.is_empty();
        let close = lost.iter().filter_map(|n| {
            changed_from(*n, strange).map(|is| Changed { entry: None, expected: hex(*n), is: hex(is) })
        });
        let changed = close.chain(of_table.iter().cloned()).chain(other_turns).collect();
        let name = member.name.into();
        Looked { name, sure: Sure::Likely, is_whole, against, signs, missing, changed, has_uses }
    }
    /// The distances of a member that are missing, and others that are there. A distance can stand in the code or in a
    /// list, and there in a certain order.
    fn turns(&self, member: &Member, at: usize, places: &[usize]) -> (Vec<String>, Vec<Changed>) {
        let Member { turns, orders, .. } = member;
        if turns.is_empty() {
            return (Vec::new(), Vec::new());
        }
        let is_by_variable = places.iter().any(|n| self.used[*n].is_by_variable);
        let lists: Vec<&Distances> = self.distances.iter().filter(|_| is_by_variable).collect();
        let is_order = |list: &Distances, order: &[u32]| {
            list.iter().all(|(key, n)| key.fract() == 0.0 && *key >= 0.0 && order.get(*key as usize) == Some(n))
        };
        let in_order: Vec<&Distances> =
            lists.iter().copied().filter(|list| orders.iter().any(|order| is_order(list, order))).collect();
        let is_in = |lists: &[&Distances], n: u32| {
            places.iter().any(|place| self.used[*place].has(Sign::Turn(n)))
                || lists.iter().any(|list| list.iter().any(|(_, v)| *v == n))
        };
        let lost: Vec<u32> = turns.iter().copied().filter(|n| !is_in(&lists, *n)).collect();
        let is_shuffled = !orders.is_empty() && lost.is_empty() && !turns.iter().all(|n| is_in(&in_order, *n));
        let said = |n: Option<&u32>| n.map_or("no such turn".into(), |n| Sign::Turn(*n).text());
        // Whole bytes are turned to change their order, which says nothing about a hash.
        let is_other = |n: &&u32| !turns.contains(n) && !matches!(n, 8 | 16 | 24);
        let other = self.used[at].turned.iter().filter(is_other).enumerate();
        let changed = other.map(|(k, n)| Changed { entry: None, expected: said(lost.get(k)), is: said(Some(n)) });
        let mut missing: Vec<String> = lost.iter().map(|n| said(Some(n))).collect();
        let changed = changed.collect();
        missing.extend(is_shuffled.then(|| "the order of its turns".into()));
        (missing, changed)
    }
    /// What the recorded runs of some functions hold together
    fn joined(&self, places: &[usize]) -> Run {
        let mut run = Run::default();
        for n in places {
            let Some(numbers) = self.numbers[*n] else { continue };
            numbers.values.list.iter().for_each(|v| run.values.add(*v));
            run.lines.extend(numbers.lines.iter().map(|(pc, times)| ((*n, pc.to_bits()), times.clone())));
            for (sign, all) in &self.used[*n].addresses {
                run.with_constant.entry(*sign).or_default().extend(all.iter().map(|pc| (*n, *pc)));
            }
        }
        run
    }
    /// What a recorded run says about something that was found by its signs. `names`: what it can be, `places`: the
    /// functions it can stand in
    fn settled(&self, found: Algorithm, names: &[&str], places: &[usize]) -> Algorithm {
        let run = self.joined(places);
        let mut first = None;
        for name in names {
            let looked = compare_run(name, &run);
            if looked.compared.is_some() {
                let (name, missing) = (name.to_string(), Vec::new());
                let (compared, not_compared) = (looked.compared, looked.not_compared);
                return Algorithm { name, sure: Sure::Strong, missing, compared, not_compared, ..found };
            }
            // The first one is what it is called.
            first = first.or(Some(looked.not_compared));
        }
        if found.sure < Sure::Likely {
            return found;
        }
        Algorithm { sure: Sure::Likely, not_compared: first.unwrap_or_default(), ..found }
    }
    /// Algorithms that share no start values with others
    fn singles(&self, at: usize) -> Vec<Algorithm> {
        let uses = &self.used[at];
        let constants: Vec<u32> = uses.constants().filter(|n| !of_somebody().contains(n)).collect();
        KNOWN.iter().filter_map(|known| single(uses, known, &constants)).collect()
    }
}
/// One member, or all that the same signs speak for
fn chosen(mut looked: Vec<Looked>) -> Looked {
    let contains =
        |a: &Looked, b: &Looked| a.signs.len() > b.signs.len() && b.signs.iter().all(|sign| a.signs.contains(sign));
    let largest = |list: &[usize]| -> Vec<usize> {
        let is_largest = |m: &&usize| !list.iter().any(|x| contains(&looked[*x], &looked[**m]));
        list.iter().filter(is_largest).copied().collect()
    };
    let possible: Vec<usize> = (0..looked.len()).filter(|m| looked[*m].against == 0).collect();
    let whole: Vec<usize> = possible.iter().copied().filter(|m| looked[*m].is_whole).collect();
    let whole = largest(&whole);
    if let &[one] = &whole[..] {
        if !looked[one].signs.is_empty() || looked[one].has_uses {
            return Looked { sure: Sure::Strong, ..looked.swap_remove(one) };
        }
    }
    let everybody = (0..looked.len()).collect();
    let list = [whole, possible, everybody].into_iter().find(|list| !list.is_empty()).unwrap_or_default();
    let best = largest(&list);
    let most = best.iter().map(|m| looked[*m].signs.len()).max().unwrap_or(0);
    let tied: Vec<usize> = best.into_iter().filter(|m| looked[*m].signs.len() == most).collect();
    if let &[one] = &tied[..] {
        return looked.swap_remove(one);
    }
    let names: Vec<&str> = tied.iter().map(|m| &looked[*m].name[..]).collect();
    let (last, others) = names.split_last().map_or(("", &[][..]), |(last, others)| (*last, others));
    let name = format!("{} or {last}", others.join(", "));
    // Only what is missing for all of them can be named.
    let is_common = |x: &&String| tied.iter().all(|m| looked[*m].missing.contains(x));
    let missing = looked[tied[0]].missing.iter().filter(is_common).cloned().collect();
    Looked { name, missing, changed: Vec::new(), ..looked.swap_remove(tied[0]) }
}

fn single(uses: &Uses, known: &'static Known, constants: &[u32]) -> Option<Algorithm> {
    let find = |need: &Need| need.iter().copied().find(|sign| uses.has(*sign));
    let spellings = if known.any.is_empty() { &[&[][..]] } else { known.any };
    // The spelling of which the largest share is there, and of equal ones the first
    let mut best: Option<(usize, Vec<Need>)> = None;
    for more in spellings {
        let needs: Vec<Need> = known.needs.iter().chain(*more).copied().collect();
        let count = needs.iter().filter(|need| find(need).is_some()).count();
        if best.as_ref().is_none_or(|(other, others)| count * others.len() > other * needs.len()) {
            best = Some((count, needs));
        }
    }
    let (_, needs) = best?;
    let found: Vec<(Need, Sign)> = needs.iter().filter_map(|need| Some((*need, find(need)?))).collect();
    let lost: Vec<Need> = needs.iter().copied().filter(|need| find(need).is_none()).collect();
    let is_large = |sign: &Sign| sign.number().is_some_and(|n| n > LARGE);
    let is_ordered = known.order.is_none_or(|order| uses.orders.contains(&order));
    let rare = found.iter().filter(|(_, sign)| is_large(sign)).count();
    let sure = match (lost.len(), is_ordered) {
        _ if known.never.iter().any(|sign| uses.has(*sign)) => Sure::Tried,
        (0, true) if known.is_weak => Sure::Possible,
        (0, true) => Sure::Strong,
        // The other order of the same two steps is another algorithm, which has an entry of its own.
        (_, false) => Sure::Tried,
        _ if known.is_weak => Sure::Tried,
        _ if rare >= 2 => Sure::Likely,
        (1, _) if rare == 1 => Sure::Possible,
        _ => Sure::Tried,
    };
    // Written in a way that nobody knows here, or with other code around it, only its run can tell. So it is looked
    // for as soon as one of its numbers is there. But FNV-1 gives what FNV-1a makes of the same text behind a zero.
    if sure == Sure::Tried {
        if !is_ordered && !uses.orders.is_empty() {
            return None;
        }
        let own = signs_of(known).filter_map(Sign::number).filter(|n| *n > LARGE && uses.has(Sign::Number(*n)));
        let own: Vec<u32> = own.filter(|_| !known.is_weak).collect();
        return (!own.is_empty()).then(|| Algorithm {
            name: known.name.into(),
            sure,
            found: own.iter().copied().map(hex).collect(),
            missing: Vec::new(),
            changed: Vec::new(),
            compared: None,
            not_compared: Vec::new(),
            pc: own.iter().map(|n| uses.first[&Sign::Number(*n)]).reduce(f64::min),
            within: Some(uses.within),
            object: None,
        });
    }
    let changed = lost.iter().filter_map(|need| {
        let expected = need.first()?.number().filter(|n| need.len() == 1 && *n > LARGE)?;
        let is = changed_from(expected, constants)?;
        Some(Changed { entry: None, expected: hex(expected), is: hex(is) })
    });
    Some(Algorithm {
        name: known.name.into(),
        sure,
        missing: lost.iter().filter_map(|need| need.first()).map(|sign| sign.text()).collect(),
        changed: changed.collect(),
        compared: None,
        not_compared: Vec::new(),
        pc: found.iter().map(|(_, sign)| uses.first[sign]).reduce(f64::min),
        within: Some(uses.within),
        object: None,
        found: found.into_iter().map(|(_, sign)| sign.text()).collect(),
    })
}
/// A loop that was written out several times mixes and multiplies in turns, which is right for both.
fn both_orders(mut found: Vec<Algorithm>) -> Vec<Algorithm> {
    let place = |name: &str| found.iter().position(|one| one.name == name);
    let (Some(a), Some(b)) = (place("FNV-1a, 32 bit"), place("FNV-1, 32 bit")) else { return found };
    if found[a].sure != found[b].sure {
        found.remove(if found[a].sure == Sure::Strong { b } else { a });
    } else {
        found[a].name = "FNV-1a or FNV-1, 32 bit".into();
        found.remove(b);
    }
    found
}
/// One place in a function has one name: the surest, and only what is as sure as that. All signs are more than some.
fn best(list: Vec<Algorithm>) -> Vec<Algorithm> {
    let rank = |one: &Algorithm| match one.sure {
        Sure::Strong => 3,
        Sure::Likely if one.missing.is_empty() && one.changed.is_empty() => 2,
        Sure::Likely => 1,
        Sure::Possible | Sure::Tried => 0,
    };
    let is_better = |b: &Algorithm, a: &Algorithm| {
        b.within == a.within && rank(b) > rank(a) && a.found.iter().any(|sign| b.found.contains(sign))
    };
    let stays: Vec<bool> = list.iter().map(|a| !list.iter().any(|b| is_better(b, a))).collect();
    list.into_iter().zip(stays).filter_map(|(one, stays)| stays.then_some(one)).collect()
}

/// All known algorithms in a program. `cells`: what it found when it began
pub fn algorithms_in(all: &mut Formulas, parts: &[Part], cells: &[Cell]) -> Vec<Algorithm> {
    let written: HashSet<F> = parts.iter().flat_map(|part| part.blocks).flat_map(|b| &b.body).map(|s| s.to).collect();
    let is_given = |(place, _): &&(F, Val)| !written.contains(place);
    let given: Vec<HashMap<F, Val>> =
        parts.iter().map(|part| part.given.iter().filter(is_given).copied().collect()).collect();
    // The rounds of a hash can stand in another function than its first numbers.
    let is_worth_it = parts.iter().zip(&given).any(|(part, given)| is_worth_it(all, part.blocks, given));
    let used = parts.iter().zip(&given).map(|(part, given)| uses_in(all, part, given, is_worth_it)).collect();
    let program = Program {
        used,
        numbers: parts.iter().map(|part| part.numbers).collect(),
        tables: tables_in(cells),
        listed: cells.iter().filter_map(|cell| whole(cell.value)).filter(|n| *n > LARGE).collect(),
        distances: distances_in(all, parts, cells),
    };
    let mut out: Vec<Algorithm> = Vec::new();
    let mut taken = HashSet::new();
    for (at, uses) in program.used.iter().enumerate() {
        let family = families().iter().find_map(|family| Some((family, program.family_of(family, at)?)));
        if let Some((family, (looked, places))) = family {
            let Looked { name, sure, missing, changed, .. } = looked;
            let here: Vec<u32> = family.start.iter().copied().filter(|n| uses.has(Sign::Number(*n))).collect();
            let mut names: Vec<&str> = family.members.iter().map(|member| member.name).collect();
            names.sort_by_key(|one| *one != name);
            for (n, table) in program.tables.iter().enumerate() {
                if table.name.split(',').next().is_some_and(|table| name.starts_with(table)) {
                    taken.insert(n);
                }
            }
            let signs = Algorithm {
                name,
                sure,
                found: here.iter().copied().map(hex).collect(),
                missing,
                changed,
                compared: None,
                not_compared: Vec::new(),
                pc: here.iter().map(|n| uses.first[&Sign::Number(*n)]).reduce(f64::min),
                within: Some(uses.within),
                object: None,
            };
            out.push(program.settled(signs, &names, &places));
        }
        let everywhere: Vec<usize> = (0..parts.len()).collect();
        let singles = program.singles(at).into_iter().map(|one| {
            let name = one.name.clone();
            let alone = program.settled(one.clone(), &[&name], &[at]);
            if alone.sure == Sure::Strong || parts.len() == 1 {
                return alone;
            }
            // The final mix of a hash can be a function of its own.
            let together = program.settled(one, &[&name], &everywhere);
            if together.sure == Sure::Strong {
                together
            } else {
                alone
            }
        });
        for one in both_orders(singles.filter(|one| one.sure > Sure::Tried).collect()) {
            if !out.iter().any(|other| other.within == one.within && other.name == one.name) {
                out.push(one);
            }
        }
    }
    let left = program.tables.into_iter().enumerate().filter(|(n, _)| !taken.contains(n)).map(|(_, mut table)| {
        if !table.name.contains(" table") && !table.name.contains("S-box") {
            table.name += " table";
        }
        table
    });
    best(out).into_iter().chain(left).collect()
}
