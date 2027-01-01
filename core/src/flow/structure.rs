//! Turns a graph of blocks into nested code. Every reducible graph becomes loops, ifs and labelled blocks without a
//! jump (N. Ramsey, "Beyond Relooper", 2022); the rest becomes one loop around a switch, which is ugly but never
//! wrong. The same as src/structure.js, but for code that is nested very deep. It calls itself for each level, and
//! `MOST_LEVELS` says how many there can be.

use super::{Block, End, Id, Last, Statement};
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use std::collections::{BTreeSet, HashMap, VecDeque};

/// What `leave` ends
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Label {
    /// The labelled block in front of this block
    Before(Id),
    /// The loop that begins with this block
    Loop(Id),
}
#[derive(Debug)]
pub enum Condition {
    /// The loop only ends from inside.
    None,
    While(F),
    /// Asked behind the body, and the loop goes on as long as it holds
    Until(F),
}
/// One piece of nested code
#[derive(Debug)]
pub enum Code {
    Plain(Statement),
    Choice {
        test: F,
        yes: Vec<Code>,
        no: Vec<Code>,
        made_of: Vec<f64>,
    },
    Loop {
        body: Vec<Code>,
        label: Id,
        condition: Condition,
        made_of: Vec<f64>,
    },
    Block {
        body: Vec<Code>,
        label: Id,
    },
    Leave(Label),
    /// On with the next round of the loop
    Again(Id),
    /// It returns, goes back or stops.
    End(Last),
    /// A loop around a switch, for a graph that has no nested code
    Cases {
        entry: Id,
        cases: Vec<(Id, Vec<Code>)>,
    },
    /// On with this case
    Choose(Id),
}
use Code::{Again, Choice, Leave};

/// A graph by numbers. Blocks are numbered in an order in which each stands behind those before it, but for the ways
/// back in a loop.
struct Graph {
    blocks: Vec<Option<Block>>,
    number: HashMap<Id, usize>,
    /// Which blocks go to a block, as often as they do
    before: Vec<Vec<usize>>,
    dominator: Vec<usize>,
}
impl Graph {
    fn new(blocks: Vec<Block>, entry: Id) -> Self {
        let place: HashMap<Id, usize> = blocks.iter().enumerate().map(|(n, b)| (b.id, n)).collect();
        let goes: Vec<Vec<usize>> = blocks.iter().map(|b| targets(&b.end).map(|id| place[&id]).collect()).collect();
        let mut order = Vec::new();
        let mut is_seen = vec![false; blocks.len()];
        is_seen[place[&entry]] = true;
        let mut stack = vec![(place[&entry], 0)];
        while let Some((b, next)) = stack.last_mut() {
            let Some(to) = goes[*b].get(*next) else {
                order.push(*b);
                stack.pop();
                continue;
            };
            *next += 1;
            if !std::mem::replace(&mut is_seen[*to], true) {
                stack.push((*to, 0));
            }
        }
        order.reverse();
        let mut at = vec![usize::MAX; blocks.len()];
        order.iter().enumerate().for_each(|(n, b)| at[*b] = n);
        let mut before = vec![Vec::new(); order.len()];
        for (n, b) in order.iter().enumerate() {
            goes[*b].iter().for_each(|to| before[at[*to]].push(n));
        }
        let mut blocks: Vec<Option<Block>> = blocks.into_iter().map(Some).collect();
        let blocks: Vec<Option<Block>> = order.iter().map(|b| blocks[*b].take()).collect();
        let number = blocks.iter().enumerate().filter_map(|(n, b)| b.as_ref().map(|b| (b.id, n))).collect();
        let dominator = dominators(&before);
        Graph { blocks, number, before, dominator }
    }
    fn dominates(&self, a: usize, b: usize) -> bool {
        let mut x = b;
        while x > a {
            x = self.dominator[x];
        }
        x == a
    }
    fn ways_back(&self, to: usize) -> impl Iterator<Item = usize> + '_ {
        self.before[to].iter().copied().filter(move |from| to <= *from)
    }
    /// Whether it can be written without a jump
    fn is_reducible(&self) -> bool {
        (0..self.blocks.len()).all(|to| self.ways_back(to).all(|from| self.dominates(to, from)))
    }
}
fn targets(end: &End) -> impl Iterator<Item = Id> {
    end.lasts().into_iter().filter_map(|last| last.go).collect::<Vec<_>>().into_iter()
}
/// Which block every way to a block goes through at last
fn dominators(before: &[Vec<usize>]) -> Vec<usize> {
    const NONE: usize = usize::MAX;
    let mut dominator = vec![NONE; before.len()];
    dominator[0] = 0;
    loop {
        let mut is_changed = false;
        for n in 1..before.len() {
            let known = before[n].iter().copied().filter(|b| dominator[*b] != NONE);
            let best = known.reduce(|mut a, mut b| {
                while a != b {
                    while a > b {
                        a = dominator[a];
                    }
                    while b > a {
                        b = dominator[b];
                    }
                }
                a
            });
            if let Some(best) = best.filter(|best| dominator[n] != *best) {
                dominator[n] = best;
                is_changed = true;
            }
        }
        if !is_changed {
            return dominator;
        }
    }
}

/// Levels from which on code stands behind a condition or a loop instead of inside of it
const NESTED: usize = 100;
/// Code with more levels becomes cases. Whoever reads or writes it calls itself for each of them, and so does an engine.
const MOST_LEVELS: usize = 200;

/// The loop around each block, without the block itself if a loop begins there. Loops inside of one another point to the
/// next one further out.
fn loops_around(graph: &Graph, is_loop: &[bool]) -> Vec<Option<usize>> {
    fn outermost(merged: &mut [usize], mut n: usize) -> usize {
        while merged[n] != n {
            merged[n] = merged[merged[n]];
            n = merged[n];
        }
        n
    }
    let count = graph.blocks.len();
    let mut around = vec![None; count];
    let mut merged: Vec<usize> = (0..count).collect();
    // The inner ones first. Each counts as one block for those around it.
    for head in (0..count).rev().filter(|n| is_loop[*n]) {
        let mut open: Vec<usize> = graph.ways_back(head).collect();
        while let Some(n) = open.pop() {
            let n = outermost(&mut merged, n);
            if n != head {
                around[n] = Some(head);
                merged[n] = head;
                open.extend(graph.before[n].iter().filter(|from| **from < n || !is_loop[n]));
            }
        }
    }
    around
}

struct Loops {
    around: Vec<Option<usize>>,
    is_loop: Vec<bool>,
}
impl Loops {
    fn at(&self, n: usize) -> Option<usize> {
        if self.is_loop[n] {
            Some(n)
        } else {
            self.around[n]
        }
    }
    fn is_in(&self, n: usize, head: usize) -> bool {
        // A loop begins in front of all that is in it.
        let out = |one: &usize| self.around[*one];
        std::iter::successors(self.at(n), out).take_while(|one| *one >= head).any(|one| one == head)
    }
    /// The loops that a way leaves, from the inner one on
    fn left(&self, from: usize, to: usize) -> impl Iterator<Item = usize> + '_ {
        std::iter::successors(self.at(from), |head| self.around[*head]).take_while(move |head| !self.is_in(to, *head))
    }
}

struct Tree {
    graph: Graph,
    is_loop: Vec<bool>,
    /// A block that is reached in several ways is written once, behind a labelled block that those ways leave.
    is_merge: Vec<bool>,
    children: Vec<Vec<usize>>,
    /// How many lists lie in one another in the code from a block on
    levels: Vec<usize>,
    /// The only block that a loop goes on with, where that stands behind the loop, and the loop for such a block
    behind: Vec<Option<usize>>,
    leaves: Vec<Option<usize>>,
    ids: Vec<Id>,
}
impl Tree {
    fn new(graph: Graph) -> Self {
        let count = graph.blocks.len();
        let mut children = vec![Vec::new(); count];
        (1..count).for_each(|n| children[graph.dominator[n]].push(n));
        let is_loop: Vec<bool> = (0..count).map(|n| graph.ways_back(n).next().is_some()).collect();
        let is_merge = (0..count).map(|n| graph.before[n].iter().filter(|from| **from < n).count() > 1).collect();
        let (levels, behind, leaves) = (vec![1; count], vec![None; count], vec![None; count]);
        let ids = graph.blocks.iter().map(|b| b.as_ref().map_or(0, |b| b.id)).collect();
        let mut tree = Tree { graph, is_loop, is_merge, children, levels, behind, leaves, ids };
        tree.measure();
        tree
    }
    /// The blocks that stand behind a labelled block which begins with this one
    fn merges(&self, n: usize) -> Vec<usize> {
        self.children[n].iter().copied().filter(|c| self.is_merge[*c]).collect()
    }
    /// Counts the levels, and takes out of a loop what only follows it where that is long.
    fn measure(&mut self) {
        let count = self.graph.blocks.len();
        let loops = Loops { around: loops_around(&self.graph, &self.is_loop), is_loop: self.is_loop.clone() };
        let only_way = |graph: &Graph, to: usize| graph.before[to].iter().copied().find(|from| *from < to);
        let mut exits = vec![0_usize; count];
        for to in (1..count).filter(|to| !self.is_merge[*to]) {
            if let Some(from) = only_way(&self.graph, to) {
                loops.left(from, to).for_each(|head| exits[head] += 1);
            }
        }
        // In which blocks the labelled blocks begin that the code from here on leaves
        let mut leaves: Vec<BTreeSet<usize>> = vec![BTreeSet::new(); count];
        for n in (0..count).rev() {
            let mut all = std::mem::take(&mut leaves[n]);
            let mut levels = 1;
            if let Some(block) = &self.graph.blocks[n] {
                let to = targets(&block.end).map(|id| self.graph.number[&id]);
                all.extend(to.filter(|to| *to > n && self.is_merge[*to]).map(|to| self.graph.dominator[to]));
                levels = self.levels_of(n, &block.end);
            }
            all.remove(&n);
            for next in self.merges(n) {
                levels = (levels + 1).max(self.levels[next]);
            }
            levels += usize::from(self.is_loop[n]);
            self.levels[n] = self.behind[n].map_or(levels, |next| levels.max(self.levels[next]));
            if n == 0 {
                return;
            }
            if self.levels[n] >= NESTED && !self.is_merge[n] {
                let heads = only_way(&self.graph, n).into_iter().flat_map(|from| loops.left(from, n));
                let can_leave = |head: &usize| exits[*head] == 1 && all.last().is_none_or(|begin| begin < head);
                if let Some(head) = heads.filter(can_leave).last() {
                    self.behind[head] = Some(n);
                    self.leaves[n] = Some(head);
                }
            }
            let dominator = self.graph.dominator[n];
            if leaves[dominator].len() < all.len() {
                std::mem::swap(&mut leaves[dominator], &mut all);
            }
            leaves[dominator].extend(all);
        }
    }
    fn levels_of(&self, from: usize, end: &End) -> usize {
        match end {
            End::Choice { yes, no, .. } => {
                let (yes, no) = (self.levels_of(from, yes), self.levels_of(from, no));
                if yes.max(no) < NESTED {
                    1 + yes.max(no)
                } else {
                    yes.max(no).max(1 + yes.min(no))
                }
            }
            End::Last(last) => {
                let to = last.go.map(|go| self.graph.number[&go]);
                let to = to.filter(|to| *to > from && !self.is_merge[*to] && self.leaves[*to].is_none());
                to.map_or(1, |to| self.levels[to])
            }
        }
    }
    /// It calls itself for each level, and not for each block: most of them stand behind another one.
    fn tree(&mut self, n: usize) -> Vec<Code> {
        let mut out = Vec::new();
        let mut next = Some(n);
        while let Some(n) = next {
            let merges = self.merges(n);
            if self.is_loop[n] {
                let label = self.ids[n];
                let mut body = self.within(n, &merges);
                body.push(Again(label));
                out.push(Code::Loop { body, label, condition: Condition::None, made_of: Vec::new() });
                next = self.behind[n];
            } else if let Some((last, others)) = merges.split_last() {
                let label = self.ids[*last];
                let body = self.within(n, others);
                out.push(Code::Block { body, label });
                next = Some(*last);
            } else {
                next = self.block(n, &mut out);
            }
        }
        out
    }
    /// A block and what it goes on with, each of `merges` behind a labelled block around all before it
    fn within(&mut self, n: usize, merges: &[usize]) -> Vec<Code> {
        let mut inner = Vec::new();
        if let Some(next) = self.block(n, &mut inner) {
            inner.extend(self.tree(next));
        }
        for next in merges {
            let label = self.ids[*next];
            inner = vec![Code::Block { body: inner, label }];
            inner.extend(self.tree(*next));
        }
        inner
    }
    /// Gives the block that has to follow.
    fn block(&mut self, n: usize, out: &mut Vec<Code>) -> Option<usize> {
        let Block { body, end, .. } = self.graph.blocks[n].take()?;
        out.extend(body.into_iter().map(Code::Plain));
        self.ending(n, end, out)
    }
    fn ending(&mut self, from: usize, mut end: End, out: &mut Vec<Code>) -> Option<usize> {
        loop {
            let last = match end {
                End::Choice { test, yes, no, made_of } => {
                    let (in_yes, in_no) = (self.levels_of(from, &yes), self.levels_of(from, &no));
                    if in_yes.max(in_no) < NESTED {
                        let (yes, no) = (self.side(from, *yes), self.side(from, *no));
                        out.push(Choice { test, yes, no, made_of });
                        return None;
                    }
                    // Each side leaves, so the longer one can as well stand behind the condition.
                    let (yes, no, longer) = if in_yes > in_no {
                        (Vec::new(), self.side(from, *no), yes)
                    } else {
                        (self.side(from, *yes), Vec::new(), no)
                    };
                    out.push(Choice { test, yes, no, made_of });
                    end = *longer;
                    continue;
                }
                End::Last(last) => last,
            };
            let Some(go) = last.go else {
                out.push(Code::End(last));
                return None;
            };
            let to = self.graph.number[&go];
            if to <= from {
                out.push(Again(go));
            } else if self.is_merge[to] {
                out.push(Leave(Label::Before(go)));
            } else if let Some(head) = self.leaves[to] {
                out.push(Leave(Label::Loop(self.ids[head])));
            } else {
                return Some(to);
            }
            return None;
        }
    }
    fn side(&mut self, from: usize, end: End) -> Vec<Code> {
        let mut out = Vec::new();
        if let Some(next) = self.ending(from, end, &mut out) {
            out.extend(self.tree(next));
        }
        out
    }
}
fn as_switch(graph: Graph, entry: Id) -> Vec<Code> {
    fn ending(end: End) -> Code {
        match end {
            End::Choice { test, yes, no, made_of } => {
                Choice { test, yes: vec![ending(*yes)], no: vec![ending(*no)], made_of }
            }
            End::Last(last) => last.go.map_or_else(|| Code::End(last.clone()), Code::Choose),
        }
    }
    let cases = graph.blocks.into_iter().flatten().map(|b| {
        let mut list: Vec<Code> = b.body.into_iter().map(Code::Plain).collect();
        list.push(ending(b.end));
        (b.id, list)
    });
    vec![Code::Cases { entry, cases: cases.collect() }]
}

/// `doing` gives the statement that keeps what a condition does when both of its ways are the same, or nothing when it
/// only gives a value.
pub fn structure(
    all: &mut Formulas,
    blocks: Vec<Block>,
    entry: Id,
    doing: &mut dyn FnMut(&mut Formulas, F) -> Option<Statement>,
) -> Vec<Code> {
    let graph = Graph::new(blocks, entry);
    let tree = if graph.is_reducible() { Ok(Tree::new(graph)) } else { Err(graph) };
    let mut list = match tree {
        Ok(mut tree) if tree.levels[0] <= MOST_LEVELS => tree.tree(0),
        Ok(Tree { graph, .. }) | Err(graph) => as_switch(graph, entry),
    };
    let mut tidy = Tidy { all, doing };
    let mut before = Vec::new();
    for _ in 0..ROUNDS {
        list = tidy.pass(list, None).into();
        let mut shape = Vec::new();
        shape_of(&list, &mut shape);
        if shape == before {
            break;
        }
        before = shape;
    }
    list
}
const ROUNDS: usize = 50;

/// Everything that can become different in a round, in one row of numbers
fn shape_of(list: &[Code], out: &mut Vec<u32>) {
    out.push(list.len() as u32);
    for one in list {
        match one {
            Code::Plain(s) => out.extend([0, s.id]),
            Choice { test, yes, no, .. } => {
                out.extend([1, *test]);
                shape_of(yes, out);
                shape_of(no, out);
            }
            Code::Loop { body, label, condition, .. } => {
                let (kind, f) = match condition {
                    Condition::None => (2, 0),
                    Condition::While(f) => (3, *f),
                    Condition::Until(f) => (4, *f),
                };
                out.extend([kind, f, *label]);
                shape_of(body, out);
            }
            Code::Block { body, label } => {
                out.extend([5, *label]);
                shape_of(body, out);
            }
            Leave(Label::Before(id)) => out.extend([6, *id]),
            Leave(Label::Loop(id)) => out.extend([7, *id]),
            Again(id) => out.extend([8, *id]),
            Code::End(last) => out.extend([9, last.returns.unwrap_or(0)]),
            Code::Choose(id) => out.extend([10, *id]),
            Code::Cases { cases, .. } => out.extend([11, cases.len() as u32]), // Nothing changes in there
        }
    }
}
/// Where code goes that stands nowhere else
#[derive(Clone, Copy, PartialEq)]
enum Way {
    Leave(Label),
    Again(Id),
}
fn way_of(one: &Code) -> Option<Way> {
    match one {
        Leave(label) => Some(Way::Leave(*label)),
        Again(id) => Some(Way::Again(*id)),
        _ => None,
    }
}
/// Whether nothing after this list ever runs because of it
fn leaves(list: &[Code]) -> bool {
    is_leaving(list.last())
}
fn is_leaving(last: Option<&Code>) -> bool {
    match last {
        Some(Code::End(_) | Leave(_) | Again(_)) => true,
        Some(Choice { yes, no, .. }) => leaves(yes) && leaves(no),
        Some(Code::Block { body, label }) => leaves(body) && !uses(body, Way::Leave(Label::Before(*label))),
        Some(Code::Loop { body, label, condition: Condition::None, .. }) => {
            !uses(body, Way::Leave(Label::Loop(*label)))
        }
        _ => false,
    }
}
fn uses(list: &[Code], way: Way) -> bool {
    list.iter().any(|one| match one {
        Choice { yes, no, .. } => uses(yes, way) || uses(no, way),
        Code::Loop { body, .. } | Code::Block { body, .. } => uses(body, way),
        one => way_of(one) == Some(way),
    })
}
/// Whether something in the list ends the function
fn ends(one: &Code) -> bool {
    match one {
        Code::End(_) => true,
        Choice { yes, no, .. } => yes.iter().chain(no).any(ends),
        Code::Loop { body, .. } | Code::Block { body, .. } => body.iter().any(ends),
        _ => false,
    }
}
/// The ways of a choice without an `else`
fn only_yes(one: &Code) -> Option<&[Code]> {
    if let Choice { yes, no, .. } = one {
        Some(yes.as_slice()).filter(|_| no.is_empty())
    } else {
        None
    }
}

/// A list while it is made
type Row = VecDeque<Code>;
/// Puts one list behind the other. The shorter one moves: a chain of conditions is joined once for each of them.
fn append(list: &mut Row, mut more: Row) {
    if more.len() > list.len() {
        std::mem::swap(list, &mut more);
        more.into_iter().rev().for_each(|one| list.push_front(one));
    } else {
        list.append(&mut more);
    }
}

struct Tidy<'a> {
    all: &'a mut Formulas,
    doing: &'a mut dyn FnMut(&mut Formulas, F) -> Option<Statement>,
}
impl Tidy<'_> {
    /// Only comparisons that stay right for NaN and undefined get another sign.
    fn not(&mut self, f: F) -> F {
        let parts = self.all.items(f).to_vec();
        let kind = match self.all.kind(f) {
            Kind::NOT => return self.all.part(f, 0).unwrap_or(f),
            Kind::SAME => Kind::NOT_SAME,
            Kind::NOT_SAME => Kind::SAME,
            Kind::EQUAL => Kind::NOT_EQUAL,
            Kind::NOT_EQUAL => Kind::EQUAL,
            _ => return self.all.make_as(Kind::NOT, &[Item::Formula(f)]),
        };
        self.all.make_as(kind, &parts)
    }
    /// `falls`: where the code goes behind the end of this list anyway
    fn pass(&mut self, list: Vec<Code>, falls: Option<Way>) -> Row {
        let mut out = VecDeque::new();
        let count = list.len();
        for (n, one) in list.into_iter().enumerate() {
            if is_leaving(out.back()) {
                break;
            }
            let next = falls.filter(|_| n + 1 == count);
            match one {
                Choice { test, yes, no, made_of } => {
                    let (yes, no) = (self.pass(yes, next), self.pass(no, next));
                    self.choice(test, yes, no, made_of, &mut out);
                }
                Code::Block { body, label } => {
                    let way = Way::Leave(Label::Before(label));
                    let mut body = self.pass(body, Some(way));
                    if uses(body.make_contiguous(), way) {
                        out.push_back(Code::Block { body: body.into(), label });
                    } else {
                        append(&mut out, body);
                    }
                }
                Code::Loop { body, label, condition, made_of } => {
                    self.turning(body, label, condition, made_of, &mut out);
                }
                one if next.is_some() && way_of(&one) == next => {} // It goes there anyway
                one => out.push_back(one),
            }
        }
        out
    }
    fn choice(&mut self, test: F, yes: Row, no: Row, made_of: Vec<f64>, out: &mut Row) {
        if yes.is_empty() && no.is_empty() {
            out.extend((self.doing)(self.all, test).map(Code::Plain));
        } else if yes.is_empty() {
            out.push_back(Choice { test: self.not(test), yes: no.into(), no: Vec::new(), made_of });
        } else if !no.is_empty() && is_leaving(yes.back()) {
            out.push_back(Choice { test, yes: yes.into(), no: Vec::new(), made_of });
            append(out, no);
        } else if is_leaving(no.back()) {
            out.push_back(Choice { test: self.not(test), yes: no.into(), no: Vec::new(), made_of });
            append(out, yes);
        } else {
            out.push_back(Choice { test, yes: yes.into(), no: no.into(), made_of });
        }
    }
    fn turning(&mut self, body: Vec<Code>, label: Id, condition: Condition, made_of: Vec<f64>, out: &mut Row) {
        let (again, leave) = (Way::Again(label), Way::Leave(Label::Loop(label)));
        let is_until = matches!(condition, Condition::Until(_));
        let mut body: Vec<Code> = self.pass(body, if is_until { None } else { Some(again) }).into();
        if !matches!(condition, Condition::None) {
            return out.push_back(Code::Loop { body, label, condition, made_of });
        }
        // `if (more) { ...; continue } done` reads better the other way round.
        let goes_on = |one: &Code| only_yes(one).and_then(<[Code]>::last).and_then(way_of) == Some(again);
        if let Some(n) = body.iter().position(goes_on) {
            let rest = &body[n + 1..];
            if !rest.is_empty() && leaves(rest) && !uses(rest, again) {
                let rest = body.split_off(n + 1);
                if let Some(Choice { test, mut yes, made_of, .. }) = body.pop() {
                    yes.pop();
                    body.push(Choice { test: self.not(test), yes: rest, no: Vec::new(), made_of });
                    body.extend(yes);
                }
            }
        }
        // What follows the loop ended up inside of it: `while (true) { if (done) { ...; return } ... }`.
        let is_exit = |one: &Code| only_yes(one).is_some_and(|yes| leaves(yes) && !uses(yes, again));
        let is_plain_exit =
            |one: &Code| only_yes(one).is_some_and(|yes| yes.len() == 1 && way_of(&yes[0]) == Some(leave));
        let exits: Vec<usize> = (0..body.len()).filter(|n| is_exit(&body[*n])).collect();
        let mut after = Vec::new();
        if let [n] = exits[..] {
            // Whether the loop only ends there, so that what is there can as well stand behind it
            let is_only = !body.iter().enumerate().any(|(k, one)| k != n && ends(one));
            if !is_plain_exit(&body[n]) && !uses(&body, leave) && is_only {
                if let Choice { yes, .. } = &mut body[n] {
                    after = std::mem::replace(yes, vec![Leave(Label::Loop(label))]);
                }
            }
        }
        if body.first().is_some_and(is_plain_exit) {
            if let Choice { test, made_of, .. } = body.remove(0) {
                let condition = Condition::While(self.not(test));
                out.push_back(Code::Loop { body, label, condition, made_of });
            }
        } else if body.last().is_some_and(is_plain_exit) && !uses(&body, again) {
            if let Some(Choice { test, made_of, .. }) = body.pop() {
                let condition = Condition::Until(self.not(test));
                out.push_back(Code::Loop { body, label, condition, made_of });
            }
        } else {
            out.push_back(Code::Loop { body, label, condition: Condition::None, made_of });
        }
        out.extend(after);
    }
}
