//! What an instruction calls and writes, one after the other. The same as withExactPlaces(), keeper(), cutBy(),
//! withCalls(), inTurn() and lateReads() in src/decompile.js, where it says why each of them is right.

use crate::flow::letters::pushes;
use crate::flow::order::Effect;
use crate::flow::places::Places;
use crate::flow::pops::{cell, length_of, plus, taken_from};
use crate::flow::Statement;
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::instructions::block::Write;
use crate::value::Val;
use std::collections::{HashMap, HashSet};

/// Something that a way writes, or a call that it makes
#[derive(Clone, Copy, Debug)]
pub struct Line {
    pub to: F,
    pub f: F,
    /// How many calls were made before
    pub since: usize,
    /// It fills an object that the instruction made itself.
    pub is_new: bool,
    /// See `is_popped` of a statement
    pub is_popped: bool,
    pub is_kept: bool,
    pub flag: Option<F>,
    /// The function of the program that it runs
    pub runs: Option<u32>,
}
impl Line {
    pub fn new(to: F, f: F) -> Self {
        Self { to, f, since: 0, is_new: false, is_popped: false, is_kept: false, flag: None, runs: None }
    }
}

/// Gives the names of variables that the decompiler makes. Without a number all are called `t`: that is for whoever
/// only asks what stands in the code.
pub struct Helpers {
    pub next: Option<u32>,
}
impl Helpers {
    pub fn make(&mut self, all: &mut Formulas) -> F {
        let name = self.next.map_or("t".into(), |n| format!("t{n}"));
        self.next = self.next.map(|n| n + 1);
        let name = Val::Text(all.word(&name));
        all.make_as(Kind::VAR, &[Item::Value(name)])
    }
}

/// The parts of a place that is written to: which list, and where in it
pub fn inside_of(all: &mut Formulas, to: F, mut make: impl FnMut(&mut Formulas, F) -> F) -> F {
    let items: Vec<Item> = all.items(to).to_vec();
    let items: Vec<Item> = items
        .into_iter()
        .map(|one| if let Item::Formula(f) = one { Item::Formula(make(all, f)) } else { one })
        .collect();
    all.make_as(all.kind(to), &items)
}

/// The list in `Math.max(a.length - 1, 0)`: how long it is behind a pop()
fn list_behind(all: &mut Formulas, f: F) -> Option<F> {
    let max = matches!(all.item(f, 0), Some(Item::Value(Val::Text(_)))) && all.name(f, 0).as_deref() == Some("max");
    if !all.is(f, Kind::CALL) || !max || all.item(f, 4).is_some() {
        return None;
    }
    let (less, least) = (all.part(f, 2)?, all.part(f, 3)?);
    let by = all.part(less, 1).filter(|_| all.is(less, Kind::ADD))?;
    let (list, _) = all.part(less, 0).and_then(|length| all.cell(length))?;
    let is_length = all.part(less, 0) == Some(length_of(all, list));
    (is_length && all.as_number(by).is_some() && all.as_number(least) == Some(0.0)).then_some(list)
}
/// A place as it is for each length of the list: `f` with `Math.max(length - low, 0)` for what it counts from
fn exact(all: &mut Formulas, f: F, low: f64) -> F {
    if all.as_number(f).is_some() {
        return f;
    }
    let by = all.part(f, 1).filter(|_| all.is(f, Kind::ADD)).and_then(|by| all.as_number(by));
    let (first, more) = by.zip(all.part(f, 0)).map_or((f, 0.0), |(by, first)| (first, by));
    let less = plus(all, first, -low);
    let (max, nothing, zero) = (all.word("max"), all.constant(Val::Undefined), all.number(0.0));
    let args = [Item::Value(Val::Text(max)), Item::Formula(nothing), Item::Formula(less), Item::Formula(zero)];
    let place = all.make_as(Kind::CALL, &args);
    if more + low == 0.0 {
        place
    } else {
        plus(all, place, more + low)
    }
}
/// Whether all that is written to a list behind a pop() is one value in the place of what was taken
fn is_one_refill(all: &mut Formulas, list: F, writes: &[&Write]) -> bool {
    let length = length_of(all, list);
    let put: Vec<&&Write> = writes.iter().filter(|e| e.to != length).collect();
    let end = writes.iter().find(|e| e.to == length).map(|e| e.f);
    let [put] = put[..] else { return false };
    let Some(count) = put.low.filter(|count| *count != 0.0 && !count.is_nan()) else { return false };
    let at = plus(all, length, -count);
    let rest = if count > 1.0 { plus(all, length, 1.0 - count) } else { length };
    writes.iter().all(|e| e.since == put.since)
        && put.to == cell(all, list, at)
        && end == Some(rest)
        && taken_from(all, put.f, list, length).is_some_and(|taken| taken.iter().all(|k| *k <= count))
}
/// Writes with places that are right for a list of each length. The other formulas of the way go through behind_pops().
pub fn with_exact_places(all: &mut Formulas, effects: &[Write], own: &HashSet<F>) -> Vec<Line> {
    let list_of = |all: &Formulas, e: &Write| all.cell(e.to).map(|(list, _)| list).filter(|_| is_marked(e));
    let mut marked: HashMap<F, Vec<&Write>> = HashMap::new();
    for e in effects {
        if let Some(list) = list_of(all, e) {
            marked.entry(list).or_default().push(e);
        }
    }
    let one: HashSet<F> = marked.iter().filter(|(l, w)| is_one_refill(all, **l, w)).map(|(l, _)| *l).collect();
    let mut out = Vec::new();
    for e in effects {
        let as_it_is = Line { since: e.since, ..Line::new(e.to, e.f) };
        let Some(list) = list_of(all, e) else {
            if !is_marked(e) || e.to != e.f {
                out.push(as_it_is);
            }
            continue;
        };
        let is_own = own.contains(&list);
        if is_own || one.contains(&list) {
            if e.to != e.f {
                out.push(Line { is_popped: !is_own, ..as_it_is });
            }
            continue;
        }
        let low = e.low.unwrap_or(0.0);
        out.push(if e.to != length_of(all, list) {
            let at = all.part(e.to, 1).map(|at| exact(all, at, low));
            Line { to: at.map_or(e.to, |at| cell(all, list, at)), ..as_it_is }
        } else if marked[&list].len() == 1 {
            Line { is_popped: low > 1.0, ..as_it_is }
        } else {
            Line { f: exact(all, e.f, low), ..as_it_is }
        });
    }
    out
}
fn is_marked(e: &Write) -> bool {
    e.low.is_some_and(|low| low != 0.0 && !low.is_nan())
}
/// `Math.max(a.length - 1, 0)` is `a.length - 1` for a list of the interpreter: what is there was put there.
pub fn behind_pops(all: &mut Formulas, f: F, own: &HashSet<F>) -> F {
    if own.is_empty() {
        return f;
    }
    all.change(f, |all, g| {
        let is_own = list_behind(all, g).is_some_and(|list| own.contains(&list));
        if is_own {
            all.part(g, 2).unwrap_or(g)
        } else {
            g
        }
    })
}

/// Whether a formula speaks of what a call gives that was not made yet: `names` of the results, the first `made` of
/// them are there.
fn speaks_of_later(all: &Formulas, f: F, names: &[F], made: usize) -> bool {
    let later = names.get(made..).unwrap_or(&[]);
    !later.is_empty() && all.within(f).iter().any(|g| later.contains(g))
}
/// What is about to change
pub enum Changing {
    Nothing,
    /// All that these write. `made`: how many of the results in `names` are there.
    Written {
        lines: Vec<(F, F)>,
        names: Vec<F>,
        made: usize,
    },
    /// The end of a list
    End(F),
    /// What lies in these lists
    Moved {
        lists: Vec<F>,
        names: Vec<F>,
        made: usize,
    },
}
impl Changing {
    /// All that is written before a call
    pub fn by(early: &[Line], names: &[F], made: usize) -> Self {
        let lines = early.iter().filter(|e| !e.is_new).map(|e| (e.to, e.f)).collect();
        Changing::Written { lines, names: names.to_vec(), made }
    }
    /// What the nth call changes, if it takes the end off a list or moves what lies in one
    pub fn by_call(places: &mut Places, call: F, n: usize, moving: &Moving, names: &[F]) -> Self {
        if moving.cuts.contains(&n) {
            let list = places.all.part(call, 1);
            return list.map_or(Changing::Nothing, |list| Changing::End(length_of(places.all, list)));
        }
        if !moving.moves.contains(&n) {
            return Changing::Nothing;
        }
        Changing::Moved { lists: places.whole_of(call), names: names.to_vec(), made: n }
    }
    fn has(&self, places: &mut Places, g: F) -> bool {
        match self {
            Changing::Nothing => false,
            Changing::Written { lines, names, made } => {
                lines.iter().any(|(to, f)| places.changes(*to, g, Some(*f)))
                    && !speaks_of_later(places.all, g, names, *made)
            }
            Changing::End(length) => places.changes(*length, g, None),
            Changing::Moved { lists, names, made } => {
                let Some((of, _)) = places.all.cell(g) else { return false };
                !speaks_of_later(places.all, g, names, *made) && lists.iter().any(|list| places.is_one_list(*list, of))
            }
        }
    }
}
/// The calls of a way that take the end off a list, and those that move what lies in one
pub struct Moving<'a> {
    pub cuts: &'a HashSet<usize>,
    pub moves: &'a HashSet<usize>,
}
/// Keeps what formulas speak of and what is about to change: save() gives a formula with helpers in it, `saved` has
/// what they hold.
pub struct Keeper {
    changing: Changing,
    pub saved: Vec<Line>,
    done: HashMap<F, F>,
}
impl Keeper {
    pub fn new(changing: Changing) -> Self {
        Self { changing, saved: Vec::new(), done: HashMap::new() }
    }
    pub fn save(&mut self, places: &mut Places, helpers: &mut Helpers, f: F) -> F {
        if matches!(self.changing, Changing::Nothing) {
            return f;
        }
        if let Some(known) = self.done.get(&f) {
            return *known;
        }
        let is_read = matches!(places.all.kind(f), Kind::VAR | Kind::CELL);
        let kept = if is_read && self.changing.has(places, f) {
            let to = helpers.make(places.all);
            self.saved.push(Line::new(to, f));
            to
        } else {
            let items = places.all.items(f).to_vec().into_iter();
            let items: Vec<Item> = items
                .map(|one| if let Item::Formula(g) = one { Item::Formula(self.save(places, helpers, g)) } else { one })
                .collect();
            places.all.make_as(places.all.kind(f), &items)
        };
        self.done.insert(f, kept);
        kept
    }
    /// A place that is written to: only the parts of it are read.
    pub fn save_inside(&mut self, places: &mut Places, helpers: &mut Helpers, to: F) -> F {
        let items = places.all.items(to).to_vec().into_iter();
        let items: Vec<Item> = items
            .map(|one| if let Item::Formula(g) = one { Item::Formula(self.save(places, helpers, g)) } else { one })
            .collect();
        places.all.make_as(places.all.kind(to), &items)
    }
    /// A read that has its turn among the calls finds what is there by then. Only where it reads was known before.
    pub fn save_call(&mut self, places: &mut Places, helpers: &mut Helpers, f: F) -> F {
        if places.all.is(f, Kind::CELL) {
            self.save_inside(places, helpers, f)
        } else {
            self.save(places, helpers, f)
        }
    }
}

/// Lines in the order in which they can be written, with what is known about those that stay as they are
fn in_order(places: &mut Places, helpers: &mut Helpers, lines: &[Line]) -> Vec<Line> {
    let effects: Vec<(F, F)> = lines.iter().map(|e| (e.to, e.f)).collect();
    let order = places.in_order(&effects, &mut |all| helpers.make(all));
    let whole = |Effect { to, f, of }| of.map_or(Line::new(to, f), |n| Line { to, f, ..lines[n] });
    order.into_iter().map(whole).collect()
}
/// All lines of one moment in an order. Each speaks of the lists as they were, and a write behind the end makes one
/// longer, a new length can make one shorter. So what is read after such a write was read before all of them. Values
/// that are pushed come first, or the push could not be written as one.
pub fn in_turn(places: &mut Places, helpers: &mut Helpers, lines: &[Line]) -> Vec<Line> {
    let plain = in_order(places, helpers, lines);
    // Those who asked do not know the names that the order needed.
    let named: Vec<Line> = plain.iter().filter(|e| !lines.iter().any(|line| line.to == e.to)).copied().collect();
    let late: Vec<F> = late_reads(places, &plain)
        .into_iter()
        .map(|f| named.iter().rev().fold(f, |g, e| places.all.swap(g, e.to, e.f, false)))
        .collect();
    if late.is_empty() {
        return plain;
    }
    // #516: what came from a pop() speaks of how long the list is. Behind a write that could change it, it is no pop().
    if let Some(popped) = popped_first(places, lines).filter(|_| crate::repairs::are_on()) {
        let popping = in_order(places, helpers, &popped);
        if late_reads(places, &popping).is_empty() {
            return popping;
        }
    }
    let mut first = Vec::new();
    let mut values = lines.to_vec();
    for e in &mut values {
        if !places.is_longer(e.to, e.f) {
            e.f = early(places, helpers, lines, &late, e.f, &mut first);
        }
    }
    let pushing = in_order(places, helpers, &values);
    if late_reads(places, &pushing).is_empty() {
        first.extend(pushing);
        return first;
    }
    let mut kept: Vec<Line> = late.iter().map(|f| Line::new(helpers.make(places.all), *f)).collect();
    let mut old = |f: F, is_target| kept.iter().fold(f, |g, k| places.all.swap(g, k.f, k.to, is_target));
    let all: Vec<Line> = lines.iter().map(|e| Line { to: old(e.to, true), f: old(e.f, false), ..*e }).collect();
    kept.extend(in_order(places, helpers, &all));
    kept
}
/// What came from a pop() in front of all else, unless it would pass a call that looks into a list
fn popped_first(places: &mut Places, lines: &[Line]) -> Option<Vec<Line>> {
    let (mut popped, mut others): (Vec<Line>, Vec<Line>) = (Vec::new(), Vec::new());
    let mut has_call_into = |e: &Line, to: F| places.looks_into(e.f, to) || places.looks_into(e.to, to);
    for e in lines {
        if !e.is_popped {
            others.push(*e);
        } else if others.iter().any(|other| has_call_into(e, other.to) || has_call_into(other, e.to)) {
            return None;
        } else {
            popped.push(*e);
        }
    }
    if popped.is_empty() {
        return None;
    }
    popped.extend(others);
    Some(popped)
}
/// A formula that reads something late is worked out first. One that looks through a whole list that is written to has
/// to wait, and only what it is asked for does not.
fn early(places: &mut Places, helpers: &mut Helpers, lines: &[Line], late: &[F], f: F, first: &mut Vec<Line>) -> F {
    if !places.all.within(f).iter().any(|g| late.contains(g)) {
        return f;
    }
    if !late.contains(&f) && lines.iter().any(|e| places.looks_into(f, e.to)) {
        let items = places.all.items(f).to_vec().into_iter().map(|one| match one {
            Item::Formula(g) => Item::Formula(early(places, helpers, lines, late, g, first)),
            one => one,
        });
        let items: Vec<Item> = items.collect();
        return places.all.make_as(places.all.kind(f), &items);
    }
    let to = helpers.make(places.all);
    first.push(Line::new(to, f));
    to
}
/// What is read after something was written that changes it without naming it: the length of a list that got an entry,
/// and the entries of one that was made shorter
fn late_reads(places: &mut Places, lines: &[Line]) -> Vec<F> {
    let body: Vec<Statement> = lines.iter().zip(0..).map(|(line, id)| statement(line, id, 0.0)).collect();
    let (mut late, mut written): (Vec<F>, Vec<(F, F)>) = (Vec::new(), Vec::new());
    for s in pushes(places, &body) {
        let mut asked = places.all.walk(s.f);
        // A push asks for no length, and another write may, to find its place.
        if let Some((list, at)) = places.all.cell(s.to).filter(|_| s.push.is_none()) {
            asked.extend([list, at].into_iter().flat_map(|f| places.all.walk(f)));
        }
        for g in asked {
            let is_late = |places: &mut Places, to, f| !places.may_be(to, g) && places.changes(to, g, Some(f));
            if !late.contains(&g) && written.iter().any(|(to, f)| is_late(places, *to, *f)) {
                late.push(g);
            }
        }
        // What this instruction makes is spoken of as it is when it is filled. Only how long `[...list]` was is not
        // known, so what is put behind its end counts from there.
        if !lines[s.id as usize].is_new || is_behind_end(places.all, s.to, s.f) {
            written.push((s.to, s.f));
        }
    }
    // An entry goes before the length that finds it.
    let sizes: HashMap<F, u64> = late.iter().map(|f| (*f, places.all.size(*f))).collect();
    late.sort_by_key(|f| std::cmp::Reverse(sizes[f]));
    late
}
fn is_behind_end(all: &mut Formulas, to: F, f: F) -> bool {
    let Some((list, at)) = all.cell(to) else { return false };
    let length = length_of(all, list);
    all.within(if to == length { f } else { at }).contains(&length)
}
pub fn statement(line: &Line, id: u32, pc: f64) -> Statement {
    let Line { to, f, is_popped, is_kept, flag, runs, .. } = *line;
    Statement { id, to, f, is_kept, is_wild: false, runs, flag, push: None, is_popped, pc, made_of: vec![pc] }
}
