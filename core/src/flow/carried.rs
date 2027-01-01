//! Interpreters that read their operands ahead keep them in variables: `v = 8` stands in one block, and
//! `v3 = code[v + 1]` in the next. Where every way into a block brings the same number, the variable is that number
//! there, and what is read from the program at a known place is known too. The same as src/carried-numbers.js.

use super::places::Places;
use super::{Block, End, Id, Statement};
use crate::formula::evaluate::Moment;
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::value::{CutText, Val};
use crate::walk::place::Table;
use std::collections::{HashMap, HashSet};

/// What is known of the program and of texts that the interpreter holds
pub trait Says {
    fn read(&mut self, all: &mut Formulas, object: Val, key: Val) -> Option<Val>;
    fn variable(&mut self, all: &mut Formulas, name: u32) -> Option<Val>;
    fn object(&mut self, all: &mut Formulas, name: u32) -> Option<Val>;
}
/// Nothing is known but the variables.
struct Nothing;
impl Says for Nothing {
    fn read(&mut self, _: &mut Formulas, _: Val, _: Val) -> Option<Val> {
        None
    }
    fn variable(&mut self, _: &mut Formulas, _: u32) -> Option<Val> {
        None
    }
    fn object(&mut self, _: &mut Formulas, _: u32) -> Option<Val> {
        None
    }
}
/// A moment at which no instruction runs
struct Between<'a, S: ?Sized> {
    says: &'a mut S,
    /// By the names of the variables
    now: &'a HashMap<u32, Val>,
}
impl<S: Says + ?Sized> Moment for Between<'_, S> {
    fn read(&mut self, all: &mut Formulas, object: Val, key: Val) -> Option<Val> {
        self.says.read(all, object, key)
    }
    fn variable(&mut self, all: &mut Formulas, name: u32) -> Option<Val> {
        self.now.get(&name).copied().or_else(|| self.says.variable(all, name))
    }
    fn object(&mut self, all: &mut Formulas, name: u32) -> Option<Val> {
        self.says.object(all, name)
    }
    fn known(&self, _: F) -> Option<Val> {
        None
    }
    fn result(&self, _: f64) -> Option<Val> {
        None
    }
    fn is_code(&self, _: Val) -> bool {
        false
    }
    fn cuts(&self) -> &[CutText] {
        &[]
    }
    fn program(&self) -> Val {
        Val::Undefined
    }
    fn pc(&self) -> f64 {
        f64::NAN
    }
    fn next(&self) -> Option<f64> {
        None
    }
    fn here(&self) -> Option<f64> {
        None
    }
    fn opcode(&self) -> Option<Val> {
        None
    }
    fn threw(&self) -> Option<Val> {
        None
    }
}

/// Values of variables by their names
type Now = HashMap<u32, Val>;
fn is_true(v: Val) -> Option<bool> {
    match v {
        Val::Bool(is) => Some(is),
        Val::Number(n) => Some(n != 0.0 && !n.is_nan()),
        _ => None,
    }
}
/// A block with what is known written into it
struct Through {
    body: Vec<Statement>,
    end: End,
    goes: Vec<(Id, Now)>,
    is_other: bool,
}

impl Places<'_> {
    /// Puts numbers into the blocks of one function and takes out what they decide. `first`: the numbers that variables
    /// hold when the function begins, by name. Gives whether anything changed.
    pub fn carry_numbers(&mut self, blocks: &mut [Block], entry: Id, says: &mut dyn Says, first: Now) -> bool {
        let place: HashMap<Id, usize> = blocks.iter().enumerate().map(|(n, b)| (b.id, n)).collect();
        let mut before: Vec<Option<Now>> = vec![None; blocks.len()];
        let mut order = vec![place[&entry]];
        before[place[&entry]] = Some(first);
        let mut left = order.clone();
        while let Some(n) = left.pop() {
            let now = before[n].clone().unwrap_or_default();
            for (go, now) in self.through(&blocks[n], now, says).goes {
                let Some(to) = place.get(&go).copied() else { continue };
                if let Some(known) = &mut before[to] {
                    let count = known.len();
                    known.retain(|name, v| now.get(name).is_some_and(|other| is_same(*v, *other)));
                    if known.len() == count {
                        continue;
                    }
                } else {
                    before[to] = Some(now);
                    order.push(to);
                }
                left.push(to);
            }
        }
        let mut is_changed = false;
        for n in order {
            let now = before[n].take().unwrap_or_default();
            let Through { body, end, is_other, .. } = self.through(&blocks[n], now, says);
            if is_other {
                (blocks[n].body, blocks[n].end) = (body, end);
                is_changed = true;
            }
        }
        is_changed
    }
    fn through(&mut self, b: &Block, mut now: Now, says: &mut dyn Says) -> Through {
        let mut is_other = false;
        let mut body = Vec::with_capacity(b.body.len());
        for s in &b.body {
            let mut to = s.to;
            if self.all.is(to, Kind::CELL) {
                let items = self.all.items(to).to_vec();
                let known: Vec<Item> = items.iter().map(|item| self.known_item(*item, &now, says)).collect();
                to = self.all.make_as(Kind::CELL, &known);
            }
            let f = self.worked(s.f, &now, says).0;
            is_other |= to != s.to || f != s.f;
            // A function of the program, and an instruction that nobody explained, can change every variable.
            if s.is_wild || s.runs.is_some() {
                now.clear();
            }
            self.forget(&mut now, s.flag);
            self.forget(&mut now, Some(s.to));
            if let (Some(name), Some(Val::Number(n)), None) = (self.own_variable(s.to), self.number_in(f), s.flag) {
                now.insert(name, Val::Number(n));
            }
            body.push(Statement { to, f, ..s.clone() });
        }
        let mut goes = Vec::new();
        let end = self.ending(&b.end, now, says, &mut goes, &mut is_other);
        Through { body, end, goes, is_other }
    }
    fn known_item(&mut self, item: Item, now: &Now, says: &mut dyn Says) -> Item {
        if let Item::Formula(part) = item {
            Item::Formula(self.worked(part, now, says).0)
        } else {
            item
        }
    }
    fn ending(
        &mut self,
        end: &End,
        now: Now,
        says: &mut dyn Says,
        goes: &mut Vec<(Id, Now)>,
        is_other: &mut bool,
    ) -> End {
        match end {
            End::Choice { test, yes, no, made_of } => {
                let (f, v) = self.worked(*test, &now, says);
                if let Some(is) = v.and_then(is_true) {
                    *is_other = true;
                    return self.ending(if is { yes } else { no }, now, says, goes, is_other);
                }
                *is_other |= f != *test;
                let behind = self.told(f, &now);
                let yes = self.ending(yes, behind, says, goes, is_other);
                let no = self.ending(no, now, says, goes, is_other);
                End::Choice { test: f, yes: Box::new(yes), no: Box::new(no), made_of: made_of.clone() }
            }
            End::Last(last) => {
                let mut last = last.clone();
                if let Some(returns) = last.returns.filter(|_| !last.is_left) {
                    let f = self.worked(returns, &now, says).0;
                    *is_other |= f != returns;
                    last.returns = Some(f);
                }
                goes.extend(last.go.map(|go| (go, now)));
                End::Last(last)
            }
        }
    }
    /// Behind `if (v === 8)` it is 8. That does not tell 0 from -0.
    fn told(&mut self, test: F, now: &Now) -> Now {
        let mut now = now.clone();
        if self.all.is(test, Kind::SAME) {
            let sides = self.all.part(test, 0).zip(self.all.part(test, 1));
            let of = sides.and_then(|(a, b)| self.own_variable(a).zip(self.number_in(b)));
            if let Some((name, v)) = of.filter(|(_, v)| is_true(*v) == Some(true)) {
                now.insert(name, v);
            }
        }
        now
    }
    /// The name of a variable that only the interpreter itself can reach
    fn own_variable(&self, to: F) -> Option<u32> {
        if self.all.is(to, Kind::VAR) && self.is_own(to) {
            self.all.own_name(to)
        } else {
            None
        }
    }
    fn forget(&self, now: &mut Now, place: Option<F>) {
        if let Some(name) = place.filter(|to| self.all.is(*to, Kind::VAR)).and_then(|to| self.all.own_name(to)) {
            now.remove(&name);
        }
    }
    /// The number that is written there, unless it is only assumed
    fn number_in(&mut self, f: F) -> Option<Val> {
        let n = self.all.as_number(f)?;
        Some(Val::Number(n)).filter(|_| !self.is_assumed(f))
    }
    fn is_assumed(&mut self, f: F) -> bool {
        let Some(Item::Value(Val::Text(note))) = self.all.item(f, 1) else { return false };
        self.all.is(f, Kind::NUM) && self.all.is_word(note, "assumed")
    }
    /// The formula with every part written as a number that is one, and its value if that is known
    fn worked(&mut self, f: F, now: &Now, says: &mut dyn Says) -> (F, Option<Val>) {
        let mut written: Table<F, F> = Table::default();
        let mut values: Table<F, Option<Val>> = Table::default();
        for one in self.all.within(f) {
            let kind = self.all.kind(one);
            if kind == Kind::NUM {
                let v = self.all.value(one).filter(|_| !self.is_assumed(one));
                values.insert(one, if let Some(Item::Value(v)) = v { Some(v) } else { None });
                written.insert(one, one);
                continue;
            }
            let items = self.all.items(one).to_vec();
            // Their first part is a name and no formula.
            let is_named = matches!(kind, Kind::VAR | Kind::OBJECT | Kind::CALL);
            let is_open = items.iter().enumerate().any(|(n, item)| match item {
                // `Number.parseInt` and `Math.imul` are the same whatever they are taken from.
                Item::Formula(part) => values[part].is_none() && !(kind == Kind::CALL && n == 1),
                _ => !is_named,
            });
            let mut v = None;
            if !is_open {
                // What it is taken from can be open even then.
                let open = self.all.part(one, 1).filter(|part| kind == Kind::CALL && values[part].is_none());
                open.map(|part| values.insert(part, Some(Val::Undefined)));
                v = self.all.one(one, &values, &mut Between { says, now });
                open.map(|part| values.insert(part, None));
            }
            values.insert(one, v);
            if let Some(Val::Number(n)) = v {
                written.insert(one, self.all.number(n));
                continue;
            }
            let new: Vec<Item> = items
                .iter()
                .map(|item| if let Item::Formula(part) = item { Item::Formula(written[part]) } else { *item })
                .collect();
            let is_changed = items.iter().any(|item| matches!(item, Item::Formula(part) if written[part] != *part));
            let mut g = one;
            if is_changed {
                g = self.all.make_as(kind, &new);
                g = self.all.fold(g);
            }
            written.insert(one, g);
        }
        (written[&f], values[&f])
    }

    /// Runs the loops inside of one instruction that ask for nothing but what stands in the code, such as one that
    /// decodes a text letter by letter, and writes down what they leave. Loops of the program stay. Gives whether there
    /// was one.
    pub fn run_loops(&mut self, blocks: &mut [Block], next_id: &mut dyn FnMut() -> u32) -> bool {
        let place: HashMap<Id, usize> = blocks.iter().enumerate().map(|(n, b)| (b.id, n)).collect();
        let mut is_changed = false;
        for n in 0..blocks.len() {
            let Some(go) = blocks[n].end.go() else { continue };
            let mut now = Now::new();
            for s in &blocks[n].body {
                let name = self.own_variable(s.to).filter(|_| s.flag.is_none());
                let v = name.and_then(|_| self.value_in(s.f, &now));
                if s.is_wild || s.runs.is_some() {
                    now.clear();
                }
                self.forget(&mut now, Some(s.to));
                self.forget(&mut now, s.flag);
                if let Some((name, v)) = name.zip(v) {
                    now.insert(name, v);
                }
            }
            let Some((go, statements)) = self.left_behind(go, now, blocks, &place, next_id) else { continue };
            blocks[n].body.extend(statements);
            if let End::Last(last) = &mut blocks[n].end {
                last.go = Some(go);
            }
            is_changed = true;
        }
        is_changed
    }
    /// What a formula gives where nothing is known but these variables
    fn value_from(&mut self, f: F, now: &Now) -> Option<Val> {
        if self.all.walk(f).into_iter().any(|one| self.is_assumed(one)) {
            return None;
        }
        self.all.evaluate(f, &mut Between { says: &mut Nothing, now })
    }
    /// The same, if a person could write it down
    fn value_in(&mut self, f: F, now: &Now) -> Option<Val> {
        self.value_from(f, now).filter(|v| !matches!(v, Val::Other | Val::Object(_) | Val::Cut(_) | Val::Thing(_)))
    }
    /// Where it goes on behind the loops that begin at a block with these values, and what they wrote. Nothing if there
    /// are none that end.
    fn left_behind(
        &mut self,
        from: Id,
        mut now: Now,
        blocks: &[Block],
        place: &HashMap<Id, usize>,
        next_id: &mut dyn FnMut() -> u32,
    ) -> Option<(Id, Vec<Statement>)> {
        let mut go = from;
        let mut seen: HashSet<usize> = HashSet::new();
        let mut written: Vec<(F, &Statement)> = Vec::new(); // The last statement for each variable
        let mut is_loop = false;
        for _ in 0..MOST_BLOCKS {
            let n = place.get(&go).copied();
            let next = n.and_then(|n| Some((n, self.ran_through(&blocks[n], &now)?)));
            let Some((n, (to, after))) = next else {
                if !is_loop || n.is_some_and(|n| seen.contains(&n)) {
                    return None;
                }
                let made_of = |n: &usize| {
                    let b = &blocks[*n];
                    b.end.made_of().iter().chain(b.body.iter().flat_map(|s| &s.made_of)).copied().collect::<Vec<_>>()
                };
                let mut addresses = seen.iter().flat_map(made_of);
                let first = addresses.next()?;
                if addresses.any(|address| address != first) {
                    return None;
                }
                let mut statements = Vec::new();
                for (_, s) in written {
                    let f = self.all.constant(now[&self.all.own_name(s.to)?]);
                    statements.push(Statement { id: next_id(), f, is_kept: false, ..s.clone() });
                }
                return Some((go, statements));
            };
            is_loop |= !seen.insert(n);
            for s in &blocks[n].body {
                match written.iter_mut().find(|(to, _)| *to == s.to) {
                    Some(one) => one.1 = s,
                    None => written.push((s.to, s)),
                }
            }
            now = after;
            go = to;
        }
        None
    }
    /// Where a block goes on and what is known then, if that follows from what is known before
    fn ran_through(&mut self, b: &Block, before: &Now) -> Option<(Id, Now)> {
        let mut now = before.clone();
        for s in &b.body {
            if s.is_wild || s.runs.is_some() || s.flag.is_some() {
                return None;
            }
            let name = self.own_variable(s.to)?;
            let v = self.value_in(s.f, &now)?;
            now.insert(name, v);
        }
        let mut end = &b.end;
        while let End::Choice { test, yes, no, .. } = end {
            let v = self.value_from(*test, &now)?;
            end = if self.all.texts.truth(v) { yes } else { no };
        }
        Some((end.go()?, now))
    }
}
const MOST_BLOCKS: usize = 20_000; // That a loop is followed through
fn is_same(a: Val, b: Val) -> bool {
    matches!((a, b), (Val::Number(a), Val::Number(b)) if a.to_bits() == b.to_bits() || a.is_nan() && b.is_nan())
}
/// Those that can still be reached, in the order they had
pub fn reached(blocks: Vec<Block>, entry: Id) -> Vec<Block> {
    let place: HashMap<Id, usize> = blocks.iter().enumerate().map(|(n, b)| (b.id, n)).collect();
    let mut seen = HashSet::from([entry]);
    let mut left = vec![entry];
    while let Some(id) = left.pop() {
        let Some(n) = place.get(&id) else { continue };
        left.extend(blocks[*n].end.lasts().into_iter().filter_map(|last| last.go).filter(|go| seen.insert(*go)));
    }
    blocks.into_iter().filter(|b| seen.contains(&b.id)).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::flow::Last;

    /// Formulas and blocks by hand: `v`, `w` and `y` are variables of the program, and others see `x` as well.
    struct Made {
        all: Formulas,
        blocks: Vec<Block>,
    }
    impl Made {
        fn new() -> Self {
            Made { all: Formulas::new(), blocks: Vec::new() }
        }
        fn var(&mut self, name: &str) -> F {
            let name = self.all.word(name);
            self.all.variable(name)
        }
        fn two(&mut self, kind: &str, a: F, b: F) -> F {
            self.all.make(kind, &[Item::Formula(a), Item::Formula(b)])
        }
        fn set(&mut self, name: &str, f: F) -> Statement {
            let to = self.var(name);
            let (id, pc, is_no) = (0, 0.0, false);
            let (is_kept, is_wild, is_popped) = (is_no, is_no, is_no);
            Statement {
                id,
                to,
                f,
                is_kept,
                is_wild,
                runs: None,
                flag: None,
                push: None,
                is_popped,
                pc,
                made_of: vec![],
            }
        }
        fn to(&mut self, name: &str) -> End {
            End::to(self.all.word(name))
        }
        fn block(&mut self, name: &str, body: Vec<Statement>, end: End) {
            let id = self.all.word(name);
            self.blocks.push(Block { id, pc: 0.0, body, end });
        }
        fn carry(&mut self) -> bool {
            let shared = HashSet::from([self.all.word("x")]);
            let entry = self.blocks[0].id;
            let mut places = Places::new(&mut self.all, HashSet::new(), shared, Box::new(|_, _, _| false));
            places.carry_numbers(&mut self.blocks, entry, &mut Nothing, Now::new())
        }
        /// What `w = v + 1` is in a block behind one with this body
        fn behind(&mut self, body: Vec<Statement>) -> F {
            let to = self.to("b");
            self.block("a", body, to);
            let (v, one) = (self.var("v"), self.all.number(1.0));
            let f = self.two("+", v, one);
            let set = self.set("w", f);
            self.block("b", vec![set], returns(v));
            self.carry();
            self.blocks[1].body[0].f
        }
    }
    fn returns(f: F) -> End {
        End::Last(Last { returns: Some(f), ..Last::default() })
    }
    fn stops() -> End {
        End::Last(Last { stop: Some("never".into()), ..Last::default() })
    }
    fn choice(test: F, yes: End, no: End) -> End {
        End::Choice { test, yes: Box::new(yes), no: Box::new(no), made_of: Vec::new() }
    }
    fn returned(end: &End) -> Option<F> {
        end.lasts().into_iter().find_map(|last| last.returns)
    }

    #[test]
    fn a_number_goes_on_into_the_next_block() {
        let mut made = Made::new();
        let eight = made.all.number(8.0);
        let set = made.set("v", eight);
        assert_eq!(made.behind(vec![set]), made.all.number(9.0));
    }
    #[test]
    fn what_is_not_known_to_be_that_number_stays_a_question() {
        // Another value, another one behind the number, and what can change every variable
        for case in 0..4 {
            let mut made = Made::new();
            let (x, eight) = (made.var("x"), made.all.number(8.0));
            let (number, other) = (made.set("v", eight), made.set("v", x));
            let unused = made.set("y", x);
            let runs = Some(made.all.word("f"));
            let body = match case {
                0 => vec![other],
                1 => vec![number, other],
                2 => vec![number, Statement { is_wild: true, ..unused }],
                _ => vec![number, Statement { runs, ..unused }],
            };
            let (v, one) = (made.var("v"), made.all.number(1.0));
            let asked = made.two("+", v, one);
            assert_eq!(made.behind(body), asked, "case {case}");
        }
    }
    #[test]
    fn a_variable_that_others_see_as_well_is_never_taken_for_a_number() {
        let mut made = Made::new();
        let (x, eight, to) = (made.var("x"), made.all.number(8.0), made.to("b"));
        let set = made.set("x", eight);
        made.block("a", vec![set], to);
        made.block("b", Vec::new(), returns(x));
        assert!(!made.carry());
        assert_eq!(returned(&made.blocks[1].end), Some(x));
    }
    #[test]
    fn two_ways_have_to_bring_the_same_and_0_is_not_below_0() {
        for (one, other, is_known) in [(4.0, 4.0, true), (4.0, 5.0, false), (0.0, -0.0, false)] {
            let mut made = Made::new();
            let (x, v) = (made.var("x"), made.var("v"));
            let (b, d) = (made.to("b"), made.to("d"));
            made.block("a", Vec::new(), choice(x, b, d));
            for (name, n) in [("b", one), ("d", other)] {
                let n = made.all.number(n);
                let (set, to) = (made.set("v", n), made.to("c"));
                made.block(name, vec![set], to);
            }
            made.block("c", Vec::new(), returns(v));
            made.carry();
            let says = if is_known { made.all.number(one) } else { v };
            assert_eq!(returned(&made.blocks[3].end), Some(says), "{one} and {other}");
        }
    }
    #[test]
    fn a_loop_that_changes_the_number_has_none() {
        let mut made = Made::new();
        let (x, v) = (made.var("x"), made.var("v"));
        let [zero, one] = [0.0, 1.0].map(|n| made.all.number(n));
        let (set, to) = (made.set("v", zero), made.to("b"));
        made.block("a", vec![set], to);
        let (next, test, to) = (made.two("+", v, one), made.two("<", v, x), made.to("b"));
        let set = made.set("v", next);
        made.block("b", vec![set], choice(test, to, returns(v)));
        made.carry();
        assert_eq!(made.blocks[1].body[0].f, next);
        assert_eq!(returned(&made.blocks[1].end), Some(v));
    }
    #[test]
    fn a_question_that_a_number_answers_is_gone_with_what_stood_behind_the_other_answer() {
        let mut made = Made::new();
        let (x, v, eight) = (made.var("x"), made.var("v"), made.all.number(8.0));
        let (set, test) = (made.set("v", eight), made.two("===", v, eight));
        let (b, c) = (made.to("b"), made.to("c"));
        made.block("a", vec![set], choice(test, b, c));
        made.block("b", Vec::new(), returns(x));
        made.block("c", Vec::new(), stops());
        assert!(made.carry());
        let b = made.blocks[1].id;
        assert_eq!(made.blocks[0].end.go(), Some(b));
        assert!(!made.carry());
        let entry = made.blocks[0].id;
        let left: Vec<Id> = reached(made.blocks, entry).iter().map(|block| block.id).collect();
        assert_eq!(left, [entry, b]);
    }
    #[test]
    fn behind_the_answer_yes_the_variable_is_that_number_but_not_for_0_which_can_be_below_0() {
        for n in [8.0, 0.0] {
            let mut made = Made::new();
            let (v, number, to) = (made.var("v"), made.all.number(n), made.to("b"));
            let test = made.two("===", v, number);
            made.block("a", Vec::new(), choice(test, to, stops()));
            made.block("b", Vec::new(), returns(v));
            made.carry();
            assert_eq!(returned(&made.blocks[1].end), Some(if n == 0.0 { v } else { number }), "{n}");
        }
    }
}
