//! What the registers of a program hold where they are read, to recognize algorithms. A VM moves each operand into a
//! register first: `r1 = r5; r2 = 403; r1 = r1 * r2; r2 = r5; r3 = 24; r2 = r2 << r3; r1 = r1 + r2` is a single
//! multiplication by 0x1000193. The same as src/held-values.js.
//!
//! Every value gets a number, and the same calculation from the same values the same number. Where two ways meet, a
//! place is known only if both bring the same value.

use super::{Block, End, Id};
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::value::{int32, Val};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

/// Places that are kept for all blocks together
const MOST: usize = 3_000_000;
/// Loops inside each other need a few.
const ROUNDS: usize = 20;
const HALF: u32 = 0xffff;

/// The number of a value
type Id32 = u32;
/// What each place holds
type Holds = Rc<HashMap<F, Id32>>;

#[derive(Clone, PartialEq, Eq, Hash)]
enum Key {
    Constant(F),
    /// A function by its name, and where it was taken from
    Member(F, F),
    /// What a place held when a block began
    At(Id, F),
    /// With what else its formula names, if there is something
    Made(Kind, Vec<Id32>, Option<F>),
}
/// `x * 403 + (x << 24)` is x by its factor.
#[derive(Clone, Copy)]
struct Product {
    base: Id32,
    factor: u32,
}
struct Node {
    key: Key,
    constant: Option<Val>,
    product: Product,
}
/// What two halves of a word were calculated to
enum Whole {
    Times(Product),
    Plus(u32),
}
#[derive(Default)]
struct Values {
    nodes: Vec<Node>,
    ids: HashMap<Key, Id32>,
    is_mixed_first: bool,
    is_multiplied_first: bool,
}
impl Values {
    fn of(&mut self, all: &mut Formulas, key: Key) -> Id32 {
        if let Some(id) = self.ids.get(&key) {
            return *id;
        }
        let id = self.nodes.len() as Id32;
        self.ids.insert(key.clone(), id);
        let constant = match &key {
            Key::Constant(f) => all.value(*f).and_then(|item| if let Item::Value(v) = item { Some(v) } else { None }),
            _ => None,
        };
        self.nodes.push(Node { key, constant, product: Product { base: id, factor: 1 } });
        if let Some(product) = self.product_of(all, id) {
            self.nodes[id as usize].product = product;
        }
        id
    }
    fn constant(&mut self, all: &mut Formulas, v: Val) -> Id32 {
        let f = all.constant(v);
        self.of(all, Key::Constant(f))
    }
    fn whole_number(&self, id: Id32) -> Option<f64> {
        match self.nodes[id as usize].constant {
            Some(Val::Number(n)) if n.is_finite() && n.fract() == 0.0 => Some(n),
            _ => None,
        }
    }
    fn is_number(&self, id: Id32, number: u32) -> bool {
        self.whole_number(id) == Some(f64::from(number))
    }
    fn made(&self, id: Id32) -> Option<(Kind, &[Id32])> {
        if let Key::Made(kind, parts, _) = &self.nodes[id as usize].key { Some((*kind, parts)) } else { None }
    }
    /// The same word with another sign counts as the same.
    fn word(&self, all: &mut Formulas, id: Id32) -> Id32 {
        let mut id = id;
        while let Some((kind, &[of, by])) = self.made(id) {
            let is_bare = match kind {
                Kind::AND => match self.nodes[by as usize].constant {
                    Some(v @ (Val::Number(_) | Val::Text(_) | Val::Bool(_))) => int32(all.texts.number_of(v)) == -1,
                    _ => false,
                },
                Kind::OR | Kind::UNSIGNED => self.is_number(by, 0),
                _ => false,
            };
            if !is_bare {
                break;
            }
            id = of;
        }
        id
    }
    /// Nothing if it is only itself. Its parts were there before, so theirs is known.
    fn product_of(&self, all: &mut Formulas, id: Id32) -> Option<Product> {
        let word = self.word(all, id);
        if word != id {
            return Some(self.nodes[word as usize].product);
        }
        let (kind, &[a, b]) = self.made(id)? else { return None };
        let times = |id: Id32, by: i32| {
            let Product { base, factor } = self.nodes[id as usize].product;
            Product { base, factor: factor.wrapping_mul(by as u32) }
        };
        match kind {
            Kind::MULTIPLY => match (self.whole_number(b), self.whole_number(a)) {
                (Some(by), _) => Some(times(a, int32(by))),
                (_, Some(by)) => Some(times(b, int32(by))),
                _ => None,
            },
            Kind::LEFT => self.whole_number(b).map(|by| times(a, 1i32.wrapping_shl(int32(by) as u32))),
            Kind::ADD | Kind::SUBTRACT => {
                let [left, right] = [a, b].map(|id| self.nodes[id as usize].product);
                if left.base == right.base {
                    let is_sum = kind == Kind::ADD;
                    let by = if is_sum { right.factor } else { right.factor.wrapping_neg() };
                    return Some(Product { base: left.base, factor: left.factor.wrapping_add(by) });
                }
                match self.of_halves(all, a, b).or_else(|| self.of_halves(all, b, a)) {
                    Some(Whole::Times(product)) if kind == Kind::ADD => Some(product),
                    _ => None,
                }
            }
            _ => None,
        }
    }
    /// `x & 0xffff` as x, `x >>> 16` as x
    fn half(&self, all: &mut Formulas, id: Id32, kind: Kind, by: u32) -> Option<Id32> {
        let (made, &[of, cut]) = self.made(id)? else { return None };
        if made == kind && self.is_number(cut, by) { Some(self.word(all, of)) } else { None }
    }
    /// `(x & 0xffff) * c + (((x >>> 16) * c & 0xffff) << 16)`, as programs without Math.imul multiply, and so with +
    fn of_halves(&self, all: &mut Formulas, low: Id32, high: Id32) -> Option<Whole> {
        let Product { base: cut, factor } = self.nodes[high as usize].product;
        let inner = self.half(all, cut, Kind::AND, HALF).filter(|_| factor == HALF + 1)?;
        let [first, second] = [low, inner].map(|id| self.nodes[id as usize].product);
        let base = self.half(all, first.base, Kind::AND, HALF);
        if base.is_some() && first.factor == second.factor && self.half(all, second.base, Kind::UNSIGNED, 16) == base {
            return base.filter(|_| first.factor != 1).map(|base| Whole::Times(Product { base, factor: first.factor }));
        }
        let [(Kind::ADD, &[from, by]), (Kind::ADD, &[above_from, above])] = [self.made(low)?, self.made(inner)?] else {
            return None;
        };
        let from = self.half(all, from, Kind::AND, HALF)?;
        if self.half(all, above_from, Kind::UNSIGNED, 16) != Some(from) {
            return None;
        }
        let [by, above] = [self.whole_number(by)?, self.whole_number(above)?].map(|n| int32(n) as u32);
        Some(Whole::Plus((above << 16).wrapping_add(by)))
    }
    /// The constant that a sum of two halves adds
    fn added(&self, all: &mut Formulas, low: Id32, high: Id32) -> Option<u32> {
        match self.of_halves(all, low, high).or_else(|| self.of_halves(all, high, low)) {
            Some(Whole::Plus(by)) => Some(by),
            _ => None,
        }
    }
    /// FNV-1a mixes and then multiplies, FNV-1 the other way round.
    fn see_order(&mut self, all: &mut Formulas, kind: Kind, ids: &[Id32]) {
        let mut has = |head: Kind| {
            ids.iter().any(|id| {
                let word = self.word(all, *id);
                self.made(word).is_some_and(|(made, _)| made == head)
            })
        };
        let is_mixed_first = kind == Kind::MULTIPLY && has(Kind::XOR);
        let is_multiplied_first = kind == Kind::XOR && has(Kind::MULTIPLY);
        self.is_mixed_first |= is_mixed_first;
        self.is_multiplied_first |= is_multiplied_first;
    }
}

pub struct Held {
    /// With constants in the place of what holds them, with the name of a function where it is called, and a sum of
    /// shifts as the product it is
    pub blocks: Vec<Block>,
    /// Something was mixed and then multiplied.
    pub is_mixed_first: bool,
    /// Something was multiplied and then mixed.
    pub is_multiplied_first: bool,
}
/// The blocks of one function with what is known in them, or nothing if it is too large. `given`: the constant that a
/// place always holds
pub fn with_held(all: &mut Formulas, blocks: &[Block], given: &HashMap<F, Val>) -> Option<Held> {
    let places: HashSet<F> = blocks.iter().flat_map(|b| &b.body).map(|s| s.to).collect();
    if blocks.len().saturating_mul(places.len()) > MOST {
        return None;
    }
    let mut run = Run { all, given, values: Values::default(), held: Holds::default(), block: 0, seen: HashMap::new() };
    let (order, comes_from) = in_order(blocks);
    // What each block leaves behind. A loop needs another round, as its first block begins with what its last one left.
    let mut after: Vec<Option<Holds>> = vec![None; blocks.len()];
    let beginning = |after: &[Option<Holds>], n: usize| {
        let mut left = comes_from[n].iter().filter_map(|from| after[*from].as_ref());
        // The first block can be gone back to as well.
        let Some(first) = left.next().filter(|_| n != order[0]) else { return Holds::default() };
        let others: Vec<&Holds> = left.filter(|other| !Rc::ptr_eq(first, other)).collect();
        if others.is_empty() {
            return first.clone();
        }
        let is_known = |place: &F, id: &Id32| others.iter().all(|other| other.get(place) == Some(id));
        Rc::new(first.iter().filter(|(place, id)| is_known(place, id)).map(|(place, id)| (*place, *id)).collect())
    };
    let mut is_settled = false;
    for _ in 0..ROUNDS {
        is_settled = true;
        for n in &order {
            run.through(&blocks[*n], beginning(&after, *n));
            if after[*n].as_ref() != Some(&run.held) {
                is_settled = false;
            }
            after[*n] = Some(run.held.clone());
        }
        if is_settled {
            break;
        }
    }
    if !is_settled {
        return None;
    }
    // Only what is known in the end counts for the order: before, a loop seems to go on as it began.
    (run.values.is_mixed_first, run.values.is_multiplied_first) = (false, false);
    let known = blocks.iter().enumerate().map(|(n, b)| run.through(b, beginning(&after, n))).collect();
    let Values { is_mixed_first, is_multiplied_first, .. } = run.values;
    Some(Held { blocks: known, is_mixed_first, is_multiplied_first })
}
/// The blocks, each after those before it but for the way back in a loop, and where each of them is come to from
fn in_order(blocks: &[Block]) -> (Vec<usize>, Vec<Vec<usize>>) {
    let at: HashMap<Id, usize> = blocks.iter().enumerate().map(|(n, b)| (b.id, n)).collect();
    let mut comes_from = vec![Vec::new(); blocks.len()];
    let mut goes = Vec::new();
    for (n, b) in blocks.iter().enumerate() {
        let to: Vec<usize> = b.end.lasts().iter().filter_map(|last| at.get(&last.go?).copied()).collect();
        for go in &to {
            if !comes_from[*go].contains(&n) {
                comes_from[*go].push(n);
            }
        }
        goes.push(to);
    }
    let mut seen = vec![false; blocks.len()];
    let mut done = Vec::new();
    for start in 0..blocks.len() {
        if std::mem::replace(&mut seen[start], true) {
            continue;
        }
        let mut open = vec![(start, 0)];
        while let Some((n, next)) = open.last_mut() {
            let Some(go) = goes[*n].get(*next) else {
                done.push(*n);
                open.pop();
                continue;
            };
            *next += 1;
            if !std::mem::replace(&mut seen[*go], true) {
                open.push((*go, 0));
            }
        }
    }
    done.reverse();
    (done, comes_from)
}

struct Run<'a> {
    all: &'a mut Formulas,
    given: &'a HashMap<F, Val>,
    values: Values,
    held: Holds,
    block: Id,
    /// What was found out about each formula since something was written last
    seen: HashMap<F, (F, Id32)>,
}
impl Run<'_> {
    /// One block from its beginning. `held` is what the places hold behind it.
    fn through(&mut self, block: &Block, before: Holds) -> Block {
        self.held = before;
        self.block = block.id;
        self.seen.clear();
        let mut out = block.clone();
        for s in &mut out.body {
            let (f, id) = self.see(s.f);
            let to = self.target(s.to);
            self.seen.clear();
            let held = Rc::make_mut(&mut self.held);
            // A function of the program, and an instruction that nobody explained, can change every register.
            if s.is_wild || s.runs.is_some() {
                held.clear();
            }
            if let Some(flag) = s.flag {
                held.remove(&flag);
            }
            // An entry at a place that is not known can be any of the list.
            let all = &*self.all;
            let cell = |place: F| all.is(place, Kind::CELL).then(|| (all.part(place, 0), all.part(place, 1)));
            if let Some((list, key)) = cell(to) {
                if !key.is_some_and(|key| all.is(key, Kind::NUM)) {
                    held.retain(|place, _| cell(*place).is_none_or(|(of, _)| of != list));
                }
            }
            held.insert(to, id);
            (s.to, s.f) = (to, f);
        }
        self.see_end(&mut out.end);
        out
    }
    fn see_end(&mut self, end: &mut End) {
        match end {
            End::Choice { test, yes, no, .. } => {
                *test = self.see(*test).0;
                self.see_end(yes);
                self.see_end(no);
            }
            End::Last(last) => last.returns = last.returns.map(|f| self.see(f).0),
        }
    }
    fn target(&mut self, to: F) -> F {
        let items: Vec<Item> = self.all.items(to).to_vec();
        let items: Vec<Item> = items.into_iter().map(|item| self.with_known(item)).collect();
        self.all.make_as(self.all.kind(to), &items)
    }
    fn with_known(&mut self, item: Item) -> Item {
        if let Item::Formula(part) = item { Item::Formula(self.see(part).0) } else { item }
    }
    /// The formula with what is known put in, and its value
    fn see(&mut self, f: F) -> (F, Id32) {
        for one in self.all.within(f) {
            if self.seen.contains_key(&one) {
                continue;
            }
            let found = if let Some(Item::Value(v)) = self.all.value(one) {
                (one, self.values.constant(self.all, v))
            } else {
                let items = self.all.items(one).to_vec();
                let ids: Vec<Id32> = self.all.parts(one).map(|part| self.seen[&part].1).collect();
                let put = |item| if let Item::Formula(part) = item { Item::Formula(self.seen[&part].0) } else { item };
                let items: Vec<Item> = items.into_iter().map(put).collect();
                let kind = self.all.kind(one);
                let g = self.all.make_as(kind, &items);
                if kind == Kind::VAR || kind == Kind::CELL { self.place(g, &ids) } else { self.calculated(kind, g, ids) }
            };
            self.seen.insert(one, found);
        }
        self.seen[&f]
    }
    fn known(&mut self, v: Val) -> (F, Id32) {
        (self.all.constant(v), self.values.constant(self.all, v))
    }
    fn place(&mut self, g: F, ids: &[Id32]) -> (F, Id32) {
        if let Some(v) = self.given.get(&g) {
            return self.known(*v);
        }
        if let Some(id) = self.held.get(&g).copied() {
            // Nothing is gained by `undefined` in the place of a register.
            let constant = self.values.nodes[id as usize].constant.filter(|v| !matches!(v, Val::Undefined));
            return constant.map_or((g, id), |v| self.known(v));
        }
        // `Math.imul`: what it is taken from does not matter.
        let name = ids.get(1).and_then(|key| self.values.nodes[*key as usize].constant);
        let key = match name {
            Some(v @ Val::Text(_)) => Key::Member(self.all.constant(v), g),
            _ => Key::At(self.block, g),
        };
        (g, self.values.of(self.all, key))
    }
    fn calculated(&mut self, kind: Kind, g: F, ids: Vec<Id32>) -> (F, Id32) {
        let name = if kind == Kind::CALL { self.all.name(g, 0) } else { None };
        if kind == Kind::NUMBER || name.as_deref() == Some("Number") {
            if let Some(n) = ids.last().and_then(|id| self.number_from(*id)) {
                return self.known(Val::Number(n));
            }
        }
        let (mut g, mut kind, mut ids) = (g, kind, ids);
        let mut is_product = kind == Kind::IMUL || name.as_deref() == Some("imul");
        if let Some(Key::Member(named, _)) = ids.first().filter(|_| kind == Kind::INVOKE).map(|id| self.key(*id)) {
            let callee = self.all.part(g, 0);
            if callee.and_then(|callee| self.all.part(callee, 1)) != Some(named) {
                let mut items = self.all.items(g).to_vec();
                let from = items.get(1).copied().unwrap_or(Item::Value(Val::Undefined));
                items[0] = Item::Formula(self.all.make_as(Kind::CELL, &[from, Item::Formula(named)]));
                g = self.all.make_as(kind, &items);
            }
            is_product = matches!(self.all.value(named), Some(Item::Value(Val::Text(n))) if self.all.is_word(n, "imul"));
        }
        let mut literals = None;
        if is_product {
            kind = Kind::MULTIPLY;
            ids.drain(..ids.len().saturating_sub(2));
        } else {
            let others = self.all.items(g).iter().filter(|item| !matches!(item, Item::Formula(_))).copied();
            let others: Vec<Item> = others.collect();
            literals = (!others.is_empty()).then(|| self.all.make_as(Kind::FRESH, &others));
        }
        let id = self.values.of(self.all, Key::Made(kind, ids.clone(), literals));
        if kind == Kind::ADD || kind == Kind::SUBTRACT {
            if let (Kind::ADD, &[low, high]) = (kind, &ids[..]) {
                if let Some(by) = self.values.added(self.all, low, high) {
                    return (self.with_number(Kind::ADD, g, by), id);
                }
            }
            let Product { base, factor } = self.values.nodes[id as usize].product;
            if base != self.values.word(self.all, id) {
                self.values.see_order(self.all, Kind::MULTIPLY, &[base]);
                // As what is multiplied, the sum itself is good enough: only the factor is looked at.
                let by = self.values.constant(self.all, Val::Number(f64::from(factor)));
                let product = self.values.of(self.all, Key::Made(Kind::MULTIPLY, vec![base, by], None));
                return (self.with_number(Kind::MULTIPLY, g, factor), product);
            }
        }
        self.values.see_order(self.all, kind, &ids);
        (g, id)
    }
    fn key(&self, id: Id32) -> Key {
        self.values.nodes[id as usize].key.clone()
    }
    fn with_number(&mut self, kind: Kind, f: F, n: u32) -> F {
        let n = self.all.number(f64::from(n));
        self.all.make_as(kind, &[Item::Formula(f), Item::Formula(n)])
    }
    /// What Number() makes of a constant, if that is a number
    fn number_from(&mut self, id: Id32) -> Option<f64> {
        let v = self.values.nodes[id as usize].constant?;
        let is_empty = matches!(v, Val::Text(n) if self.all.texts.length(n) == 0);
        if is_empty || !matches!(v, Val::Null | Val::Bool(_) | Val::Number(_) | Val::Text(_)) {
            return None;
        }
        Some(self.all.texts.number_of(v)).filter(|n| n.is_finite())
    }
}
