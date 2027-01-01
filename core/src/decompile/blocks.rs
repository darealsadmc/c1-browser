//! Blocks of statements from the ways of an instruction: one, and one more for each side that does something of its
//! own.

use super::turns::{behind_pops, in_turn, inside_of, statement, with_exact_places};
use super::turns::{Changing, Helpers, Keeper, Line, Moving};
use crate::flow::places::Places;
use crate::flow::{Block, End as Goes, Last, Statement};
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::instructions::block::{End, Go, Way, Written};
use crate::instructions::{NodeId, Spot};
use crate::lifted::Id;
use crate::value::{text_of_number, Val};
use std::collections::{HashMap, HashSet};

/// An instruction with places that are right for a list of each length
#[derive(Clone)]
struct Exact {
    id: Id,
    pc: f64,
    ways: Vec<Side>,
    /// The opcode, and the blocks that it went to with their addresses, if no formula explains it
    unexplained: Option<(Val, Vec<(Id, f64)>)>,
}
/// One way of it, with what was made of it so far
#[derive(Clone)]
struct Side {
    conditions: Vec<(F, bool)>,
    effects: Vec<Line>,
    calls: Vec<F>,
    end: Ends,
    /// The function that runs before it goes on
    call: Option<Id>,
    cuts: HashSet<usize>,
    moves: HashSet<usize>,
    /// The results that calls before these have given
    names: Vec<F>,
}
/// Where a way goes on, with what it does on each side
#[derive(Clone)]
enum Ends {
    Choice { test: F, yes: Box<Part>, no: Box<Part> },
    Last(Last),
}
#[derive(Clone)]
struct Part {
    body: Vec<Line>,
    end: Ends,
    /// How many questions stand in each other behind it
    depth: usize,
}
impl Part {
    fn only(end: Ends) -> Self {
        Self { body: Vec::new(), end, depth: 0 }
    }
}
/// A side that asks more than this in a row becomes a block of its own, so that nobody who walks through the questions
/// of a block needs a deep stack. There can be thousands: `x === 1 || x === 2 || …`.
const DEEPEST: usize = 100;
fn stops(why: String) -> Ends {
    Ends::Last(Last { stop: Some(why), ..Last::default() })
}
fn goes_to(go: Id) -> Ends {
    Ends::Last(Last { go: Some(go), ..Last::default() })
}

/// The name of the block for an address and the loop in its handler. `start`: the beginning of the handler
fn block_of(all: &mut Formulas, start: Id, id: &NodeId) -> Id {
    let name = if id.at == start { id.spot.to_string() } else { format!("{}@{}", id.spot, all.written(id.at)) };
    all.word(&name)
}
pub(crate) fn block_to(all: &mut Formulas, start: Id, to: &Go) -> Id {
    match to {
        Go::Node(id) => block_of(all, start, id),
        Go::Value(f) => {
            let v = all.part(*f, 0).map_or_else(|| all.value(*f), |_| None);
            if let Some(Item::Value(v)) = v {
                all.text_of_value(v)
            } else {
                0
            }
        }
    }
}
fn ends_of(all: &mut Formulas, start: Id, end: &End) -> (Ends, Option<Id>) {
    let called = |all: &mut Formulas, call: &Option<Spot>| call.map(|spot| all.word(&spot.to_string()));
    match end {
        End::Returns { f, is_left } => {
            (Ends::Last(Last { returns: Some(*f), is_left: *is_left, ..Last::default() }), None)
        }
        End::Go { to, call } => (goes_to(block_to(all, start, to)), called(all, call)),
        End::Stop { why, call } => (stops(why.clone()), called(all, call)),
        End::Back => (Ends::Last(Last { is_back: true, ..Last::default() }), None),
        End::Choice { test, yes, no } => {
            let yes = Part::only(goes_to(block_of(all, start, yes)));
            let (no, _) = ends_of(all, start, no);
            (Ends::Choice { test: *test, yes: Box::new(yes), no: Box::new(Part::only(no)) }, None)
        }
    }
}
/// The same for what a way goes on with: `make` gets what it returns and what is compared.
fn end_with(all: &mut Formulas, end: &Ends, make: &mut dyn FnMut(&mut Formulas, F) -> F) -> Ends {
    match end {
        Ends::Last(last) => {
            let returns = last.returns.map(|f| if last.is_left { f } else { make(all, f) });
            Ends::Last(Last { returns, ..last.clone() })
        }
        Ends::Choice { test, yes, no } => {
            let compared = all.part(*test, 0).map(|f| make(all, f));
            let test = with_first(all, *test, compared);
            let [yes, no] = [yes, no].map(|side| Box::new(Part::only(end_with(all, &side.end, make))));
            Ends::Choice { test, yes, no }
        }
    }
}
/// `test` with another first part
fn with_first(all: &mut Formulas, test: F, first: Option<F>) -> F {
    let Some(first) = first else { return test };
    let mut items = all.items(test).to_vec();
    items[0] = Item::Formula(first);
    all.make_as(all.kind(test), &items)
}

/// An instruction as the blocks are made of it: without what it does to the list of handlers, which is a matter of the
/// interpreter
fn exact(all: &mut Formulas, b: &Written, start: Id, own: Option<&HashSet<F>>) -> Exact {
    let nothing = HashSet::new();
    let behind = |all: &mut Formulas, f| behind_pops(all, f, own.unwrap_or(&nothing));
    let mut ways = Vec::new();
    for w in &b.ways {
        let effects = if let Some(own) = own {
            let seen: Vec<_> = w.effects.iter().filter(|e| !e.is_handler).cloned().collect();
            with_exact_places(all, &seen, own)
        } else {
            w.effects.iter().map(|e| Line { since: e.since, ..Line::new(e.to, e.f) }).collect()
        };
        let (end, call) = ends_of(all, start, &w.end);
        let mut lines: Vec<Line> = effects;
        for line in &mut lines {
            line.to = inside_of(all, line.to, &behind);
            line.f = behind(all, line.f);
        }
        ways.push(side_of(all, w, lines, (end, call), &mut |all, f| behind(all, f)));
    }
    let id = block_of(all, start, &b.id);
    let unexplained = b.unexplained.as_ref().map(|(opcode, went)| {
        let mut place = |to: &Go| {
            let id = block_to(all, start, to);
            (id, address_in(&all.written(id)))
        };
        let went = went.iter().map(&mut place).collect();
        (*opcode, went)
    });
    Exact { id, pc: b.pc, ways, unexplained }
}
fn side_of(
    all: &mut Formulas,
    w: &Way,
    effects: Vec<Line>,
    (end, call): (Ends, Option<Id>),
    make: &mut dyn FnMut(&mut Formulas, F) -> F,
) -> Side {
    Side {
        conditions: w.conditions.iter().map(|(f, answer)| (make(all, *f), *answer)).collect(),
        effects,
        calls: w.calls.iter().map(|f| make(all, *f)).collect(),
        end: end_with(all, &end, make),
        call,
        cuts: w.cuts.clone(),
        moves: w.moves.clone(),
        names: Vec::new(),
    }
}

/// Which results of calls a formula speaks of, and whether they threw
fn results_in(all: &Formulas, f: F) -> impl Iterator<Item = i64> + '_ {
    let within = if all.asks_call(f) { all.within(f) } else { Vec::new() };
    within.into_iter().filter_map(|g| result_of(all, g, &[Kind::RESULT, Kind::THREW]))
}
fn last_in(all: &Formulas, f: F) -> Option<i64> {
    results_in(all, f).max()
}
/// The number of the call that `g` speaks of. It is below 0 if something threw that is no call.
fn result_of(all: &Formulas, g: F, kinds: &[Kind]) -> Option<i64> {
    let Some(Item::Value(Val::Number(n))) = all.item(g, 0).filter(|_| kinds.contains(&all.kind(g))) else {
        return None;
    };
    Some(n as i64)
}
/// How many calls have to be made before the next question can be asked: 0 if no way asks for a result, or if they do
/// other things until then
fn asked_of(all: &Formulas, last_asked: &mut HashMap<F, Option<i64>>, ways: &[Side]) -> usize {
    let done = ways[0].names.len();
    let conditions = ways.iter().flat_map(|w| &w.conditions);
    let needs = conditions.filter_map(|(f, _)| *last_asked.entry(*f).or_insert_with(|| last_in(all, *f)));
    let Some(asked) = needs.filter(|last| *last >= done as i64).map(|last| last as usize + 1 - done).min() else {
        return 0;
    };
    let early = |w: &Side| -> Vec<(F, F, usize)> {
        w.effects.iter().filter(|e| e.since < done + asked).map(|e| (e.to, e.f, e.since)).collect()
    };
    let first = early(&ways[0]);
    let is_same = |w: &Side| {
        w.calls.len() >= asked
            && w.calls[..asked] == ways[0].calls[..asked.min(ways[0].calls.len())]
            && early(w) == first
    };
    if ways.iter().all(is_same) {
        asked
    } else {
        0
    }
}

struct Maker<'a, 'b> {
    places: &'a mut Places<'b>,
    helpers: &'a mut Helpers,
    pc: f64,
    id: Id,
    /// Sides that are blocks of their own
    apart: Vec<(Id, Part)>,
    /// The last call whose result a condition speaks of. Each condition is looked at again after every question.
    last_asked: HashMap<F, Option<i64>>,
}
/// What build() still has to do
enum Left {
    Of(Vec<Side>),
    /// Joins the last two parts.
    Choice(F),
}
enum Split {
    Whole(Part),
    By { test: F, yes: Vec<Side>, no: Vec<Side> },
}
impl Maker<'_, '_> {
    /// Results of calls by their names, and whether they threw by the variables that say so
    fn named(&mut self, f: F, names: &[F], flags: &HashMap<usize, F>) -> F {
        self.places.all.change(f, |all, g| {
            let result = result_of(all, g, &[Kind::RESULT]).and_then(|n| names.get(usize::try_from(n).ok()?));
            let threw = result_of(all, g, &[Kind::THREW]).and_then(|n| flags.get(&usize::try_from(n).ok()?));
            result.or(threw).copied().unwrap_or(g)
        })
    }
    /// One instruction can ask thousands of things, so what is left to do is a list and not a call in a call.
    fn build(&mut self, ways: Vec<Side>) -> Part {
        let (mut left, mut done) = (vec![Left::Of(ways)], Vec::new());
        while let Some(next) = left.pop() {
            match next {
                Left::Of(ways) => match self.split(ways) {
                    Split::Whole(part) => done.push(part),
                    Split::By { test, yes, no } => left.extend([Left::Choice(test), Left::Of(no), Left::Of(yes)]),
                },
                Left::Choice(test) => {
                    let (Some(no), Some(yes)) = (done.pop(), done.pop()) else { continue };
                    let [yes, no] = [yes, no].map(|side| self.not_deep(side));
                    done.push(choice(self.places.all, test, yes, no));
                }
            }
        }
        done.pop().unwrap_or_else(|| Part::only(stops("nothing is known of it".into())))
    }
    fn not_deep(&mut self, side: Part) -> Part {
        if side.depth < DEEPEST {
            return side;
        }
        let name = format!("{}/apart{}", self.places.all.written(self.id), self.apart.len());
        let id = self.places.all.word(&name);
        self.apart.push((id, side));
        Part::only(goes_to(id))
    }
    fn split(&mut self, ways: Vec<Side>) -> Split {
        if ways.is_empty() {
            return Split::Whole(Part::only(stops(format!("never went another way at {}", text_of_number(self.pc)))));
        }
        let asked = asked_of(self.places.all, &mut self.last_asked, &ways);
        if asked > 0 {
            return Split::Whole(self.asking(ways, asked));
        }
        // The one that asks most is the most special.
        let most = ways.iter().map(|w| w.conditions.len()).max().unwrap_or(0);
        let first = ways.iter().position(|w| w.conditions.len() == most).unwrap_or(0);
        if most == 0 {
            return Split::Whole(self.side(&ways[first]));
        }
        // What asks for a result waits until only ways that make this call are left.
        let all = &*self.places.all;
        let conditions = &ways[first].conditions;
        let test = conditions.iter().find(|(f, _)| self.last_asked.get(f) == Some(&None)).unwrap_or(&conditions[0]).0;
        let answer = |f: F, is_yes: bool| {
            if f == test {
                Some(is_yes)
            } else if is_yes && is_other_value(all, test, f) {
                Some(false)
            } else {
                None
            }
        };
        let [yes, no] = [true, false].map(|is_yes| {
            let fits = |w: &&Side| w.conditions.iter().all(|(f, x)| answer(*f, is_yes).is_none_or(|a| a == *x));
            let open = |w: &Side| w.conditions.iter().filter(|(f, _)| answer(*f, is_yes).is_none()).copied().collect();
            ways.iter().filter(fits).map(|w| Side { conditions: open(w), ..w.clone() }).collect::<Vec<Side>>()
        });
        Split::By { test, yes, no }
    }
    /// A call whose result decides which of these ways it goes comes first, if all of them begin with it. So does one
    /// that may throw.
    fn asking(&mut self, ways: Vec<Side>, asked: usize) -> Part {
        let done = ways[0].names.len();
        let mut names = ways[0].names.clone();
        names.extend((0..asked).map(|_| self.helpers.make(self.places.all)));
        // Number of a call -> the variable that says whether it threw
        let mut flags: HashMap<usize, F> = HashMap::new();
        for (f, _) in ways.iter().flat_map(|w| &w.conditions) {
            let threw = result_of(self.places.all, *f, &[Kind::THREW]);
            let threw = threw.and_then(|n| usize::try_from(n).ok()).filter(|n| *n < names.len());
            if let Some(n) = threw.filter(|n| !flags.contains_key(n)) {
                flags.insert(n, self.helpers.make(self.places.all));
            }
        }
        // What was kept, and what came behind it. Later formulas still put something into what is kept.
        let mut kept: Vec<(Keeper, Vec<Line>)> = Vec::new();
        let first = &ways[0];
        self.places.begins(&first.calls[..asked], &names[done..], ways.iter().flat_map(spoken_by));
        for (n, f) in first.calls[..asked].iter().enumerate() {
            // What is written before the call is the same in all of these ways, see asked_of().
            let mut early = Vec::new();
            for e in first.effects.iter().filter(|e| e.since == done + n) {
                let is_new = is_made(self.places.all, e.to);
                let (to, f) = (self.named(e.to, &names, &flags), self.named(e.f, &names, &flags));
                let (to, f) = (self.saved_inside(&mut kept, to), self.saved(&mut kept, f));
                early.push(Line { is_new, is_popped: e.is_popped, ..Line::new(to, f) });
            }
            if !early.is_empty() {
                let keeper = Keeper::new(Changing::by(&early, &names, done + n));
                kept.push((keeper, in_turn(self.places, self.helpers, &early)));
            }
            let call = self.named(*f, &names, &flags);
            let call = self.saved_call(&mut kept, call);
            let moving = Moving { cuts: &first.cuts, moves: &first.moves };
            let keeper = Keeper::new(Changing::by_call(self.places, call, done + n, &moving, &names));
            let flag = flags.get(&(done + n)).copied();
            kept.push((keeper, vec![Line { is_kept: true, flag, ..Line::new(names[done + n], call) }]));
        }
        let mut after = Vec::new();
        for w in &ways {
            let mut conditions = Vec::new();
            for (f, answer) in &w.conditions {
                let f = self.named(*f, &names, &flags);
                conditions.push((self.saved(&mut kept, f), *answer));
            }
            let mut effects = Vec::new();
            for e in w.effects.iter().filter(|e| e.since >= done + asked) {
                let (to, f) = (self.named(e.to, &names, &flags), self.named(e.f, &names, &flags));
                let (to, f) = (self.saved_inside(&mut kept, to), self.saved(&mut kept, f));
                effects.push(Line { to, f, ..*e });
            }
            let end = self.end_of(&w.end, &names, &flags, &mut kept);
            let mut calls = Vec::new();
            for f in &w.calls[asked..] {
                let f = self.named(*f, &names, &flags);
                calls.push(self.saved_call(&mut kept, f));
            }
            let (cuts, moves) = (w.cuts.clone(), w.moves.clone());
            after.push(Side { conditions, effects, calls, end, call: w.call, cuts, moves, names: names.clone() });
        }
        self.places.ends();
        let Part { body, end, depth } = self.build(after);
        let before = kept.into_iter().flat_map(|(keeper, lines)| keeper.saved.into_iter().chain(lines));
        Part { body: before.chain(body).collect(), end, depth }
    }
    fn saved(&mut self, kept: &mut [(Keeper, Vec<Line>)], f: F) -> F {
        kept.iter_mut().fold(f, |f, (keeper, _)| keeper.save(self.places, self.helpers, f))
    }
    fn saved_inside(&mut self, kept: &mut [(Keeper, Vec<Line>)], to: F) -> F {
        kept.iter_mut().fold(to, |to, (keeper, _)| keeper.save_inside(self.places, self.helpers, to))
    }
    fn saved_call(&mut self, kept: &mut [(Keeper, Vec<Line>)], f: F) -> F {
        if self.places.all.is(f, Kind::CELL) {
            self.saved_inside(kept, f)
        } else {
            self.saved(kept, f)
        }
    }
    fn end_of(&mut self, end: &Ends, names: &[F], flags: &HashMap<usize, F>, kept: &mut [(Keeper, Vec<Line>)]) -> Ends {
        match end {
            Ends::Last(last) => {
                let returns = last.returns.map(|f| {
                    if last.is_left {
                        return f;
                    }
                    let f = self.named(f, names, flags);
                    self.saved(kept, f)
                });
                Ends::Last(Last { returns, ..last.clone() })
            }
            Ends::Choice { test, yes, no } => {
                let compared = self.places.all.part(*test, 0).map(|f| {
                    let f = self.named(f, names, flags);
                    self.saved(kept, f)
                });
                let test = with_first(self.places.all, *test, compared);
                let [yes, no] = [yes, no].map(|side| Box::new(Part::only(self.end_of(&side.end, names, flags, kept))));
                Ends::Choice { test, yes, no }
            }
        }
    }

    /// All that one way does, with nothing left to ask
    fn side(&mut self, w: &Side) -> Part {
        let mut names = w.names.clone();
        names.extend(w.calls.iter().map(|_| self.helpers.make(self.places.all)));
        self.places.begins(&w.calls, &names[w.names.len()..], spoken_by(w));
        let (end, effects, mut body) = self.with_calls(w, &names);
        self.places.ends();
        // Where it goes and what it gives was worked out before the effects, so what they change is kept aside.
        let mut early = Vec::new();
        let end = self.kept(&end, &effects, &mut early);
        body.extend(early);
        body.extend(effects);
        if let Some(call) = w.call {
            let all = &mut *self.places.all;
            let to = all.make_as(Kind::UNUSED, &[]);
            let f = all.make("run", &[Item::Value(Val::Text(call))]);
            body.push(Line { is_kept: true, runs: Some(call), ..Line::new(to, f) });
        }
        Part { body, end, depth: 0 }
    }
    fn kept(&mut self, end: &Ends, effects: &[Line], early: &mut Vec<Line>) -> Ends {
        match end {
            Ends::Last(last) => {
                let returns = last.returns.map(|f| if last.is_left { f } else { self.keep(f, effects, early) });
                Ends::Last(Last { returns, ..last.clone() })
            }
            Ends::Choice { test, yes, no } => {
                let compared = self.places.all.part(*test, 0).map(|f| self.keep(f, effects, early));
                let test = with_first(self.places.all, *test, compared);
                let [yes, no] = [yes, no].map(|side| Box::new(Part::only(self.kept(&side.end, effects, early))));
                Ends::Choice { test, yes, no }
            }
        }
    }
    fn keep(&mut self, f: F, effects: &[Line], early: &mut Vec<Line>) -> F {
        if !effects.iter().any(|e| self.places.is_stale(f, e.to, e.f)) {
            return f;
        }
        // A variable got the same value in its turn, behind what a call in it needs, and holds it until the end.
        let at = effects.iter().rposition(|e| self.places.all.is(e.to, Kind::VAR) && e.f == f);
        if let Some(at) = at.filter(|at| !effects[at + 1..].iter().any(|e| e.to == effects[*at].to)) {
            return effects[at].to;
        }
        if let Some(known) = early.iter().find(|e| e.f == f) {
            return known.to;
        }
        let to = self.helpers.make(self.places.all);
        early.push(Line::new(to, f));
        to
    }
    /// The calls of a way with what was written before each of them, and the effects after the last one. All formulas
    /// speak of what was there when the instruction began, so what an early effect changes is kept for those that come
    /// later.
    fn with_calls(&mut self, w: &Side, names: &[F]) -> (Ends, Vec<Line>, Vec<Line>) {
        let done = w.names.len();
        let none = HashMap::new();
        let mut out = Vec::new();
        let mut end = self.end_of(&w.end, names, &none, &mut []);
        let mut calls: Vec<F> = w.calls.iter().map(|f| self.named(*f, names, &none)).collect();
        let is_call: Vec<bool> = w.calls.iter().map(|f| !self.places.all.is(*f, Kind::GUEST)).collect();
        let mut left = Vec::new();
        for e in &w.effects {
            let since = e.since.saturating_sub(done).min(calls.len());
            let is_new = is_made(self.places.all, e.to);
            let (to, f) = (self.named(e.to, names, &none), self.named(e.f, names, &none));
            left.push(Line { since, is_new, is_popped: e.is_popped, ..Line::new(to, f) });
        }
        for n in 0..calls.len() {
            let early: Vec<Line> = left.iter().filter(|e| e.since == n).copied().collect();
            left.retain(|e| e.since != n);
            if early.iter().any(|e| !e.is_new) {
                let mut keeper = Keeper::new(Changing::by(&early, names, done + n));
                self.keep_all(&mut keeper, &mut left, &mut calls[n..], &mut end);
                out.extend(keeper.saved);
            }
            out.extend(in_turn(self.places, self.helpers, &early));
            let moving = Moving { cuts: &w.cuts, moves: &w.moves };
            let call = calls[n];
            let mut keeper = Keeper::new(Changing::by_call(self.places, call, done + n, &moving, names));
            self.keep_all(&mut keeper, &mut left, &mut calls[n + 1..], &mut end);
            out.extend(keeper.saved);
            out.push(Line { is_kept: is_call[n], ..Line::new(names[done + n], call) });
        }
        let effects = in_turn(self.places, self.helpers, &left);
        (end, effects, out)
    }
    fn keep_all(&mut self, keeper: &mut Keeper, left: &mut [Line], calls: &mut [F], end: &mut Ends) {
        for e in left {
            e.to = keeper.save_inside(self.places, self.helpers, e.to);
            e.f = keeper.save(self.places, self.helpers, e.f);
        }
        for f in calls {
            *f = keeper.save_call(self.places, self.helpers, *f);
        }
        let own = std::mem::replace(keeper, Keeper::new(Changing::Nothing));
        let mut kept = [(own, Vec::new())];
        *end = self.end_of(end, &[], &HashMap::new(), &mut kept);
        let [(own, _)] = kept;
        *keeper = own;
    }
}
/// The formulas of a way, as the instruction finds the places that they speak of
fn spoken_by(w: &Side) -> impl Iterator<Item = F> + '_ {
    let effects = w.effects.iter().flat_map(|e| [e.to, e.f]);
    effects.chain(w.calls.iter().copied()).chain(w.conditions.iter().map(|(f, _)| *f))
}
/// Whether it fills what a call of this instruction gave
fn is_made(all: &Formulas, to: F) -> bool {
    all.cell(to).is_some_and(|(list, _)| all.is(list, Kind::RESULT))
}
/// Whether a question asks if the same value is another number than the one in `test`. Whoever is 7 is not 9: without
/// this, each of n questions for the same value would double what is written.
fn is_other_value(all: &Formulas, test: F, f: F) -> bool {
    let number = |f: F| all.part(f, 1).filter(|_| all.is(f, Kind::SAME)).and_then(|n| all.as_number(n));
    number(test).zip(number(f)).is_some_and(|(a, b)| a != b) && all.part(test, 0) == all.part(f, 0)
}
/// `c ? a : b` instead of two sides, when all they do is give one place another value
fn choice(all: &mut Formulas, test: F, yes: Part, no: Part) -> Part {
    let go = |part: &Part| if let Ends::Last(last) = &part.end { last.go } else { None };
    if let (Some(goal), [a], [b]) = (go(&yes).filter(|id| go(&no) == Some(*id)), &yes.body[..], &no.body[..]) {
        if a.to == b.to && !a.is_kept && !b.is_kept {
            let is_yes_or_no = all.as_number(a.f) == Some(1.0) && all.as_number(b.f) == Some(0.0);
            let f = if is_yes_or_no && all.is_yes_or_no(test) {
                all.make_as(Kind::NUMBER, &[Item::Formula(test)])
            } else {
                all.make_as(Kind::CHOICE, &[Item::Formula(test), Item::Formula(a.f), Item::Formula(b.f)])
            };
            return Part { body: vec![Line::new(a.to, f)], ..Part::only(goes_to(goal)) };
        }
    }
    let depth = 1 + yes.depth.max(no.depth);
    Part { depth, ..Part::only(Ends::Choice { test, yes: Box::new(yes), no: Box::new(no) }) }
}

/// The number that the name of a block begins with
fn address_in(name: &str) -> f64 {
    let end = name.find(|letter: char| !letter.is_ascii_digit()).unwrap_or(name.len());
    name[..end].parse().unwrap_or(f64::NAN)
}
/// An instruction that is not explained stands in the code by its number and address. What it did to registers and
/// memory is not known, so nothing before it may be left out. Where it went next is known from the recording.
fn unexplained(all: &mut Formulas, helpers: &mut Helpers, b: &Exact, opcode: Val, next: &[(Id, f64)]) -> Block {
    let helper = helpers.make(all);
    let name = all.word("unexplained");
    let parts = [Val::Undefined, opcode, Val::Number(b.pc)].map(|v| Item::Formula(all.constant(v)));
    let f = all.make_as(Kind::CALL, &[&[Item::Value(Val::Text(name))], &parts[..]].concat());
    let to = if next.len() > 1 { helper } else { all.make_as(Kind::UNUSED, &[]) };
    let first = next.first().map(|(go, _)| Goes::to(*go));
    let last = || Goes::Last(Last { stop: Some("the recording ends here".into()), ..Last::default() });
    let end = next.iter().skip(1).fold(first.unwrap_or_else(last), |no, (go, pc)| {
        let pc = all.number(*pc);
        let test = all.make_as(Kind::SAME, &[Item::Formula(helper), Item::Formula(pc)]);
        Goes::Choice { test, yes: Box::new(Goes::to(*go)), no: Box::new(no), made_of: Vec::new() }
    });
    let line = Line { is_kept: true, ..Line::new(to, f) };
    Block { id: b.id, pc: b.pc, body: vec![Statement { is_wild: true, ..statement(&line, 0, b.pc) }], end }
}

/// The blocks of one instruction, the first with its name. The statements get their numbers later.
fn as_blocks(places: &mut Places, helpers: &mut Helpers, b: &Exact) -> Vec<Block> {
    if let Some((opcode, next)) = &b.unexplained {
        return vec![unexplained(places.all, helpers, b, *opcode, next)];
    }
    let (apart, last_asked) = (Vec::new(), HashMap::new());
    let mut maker = Maker { places, helpers, pc: b.pc, id: b.id, apart, last_asked };
    let part = maker.build(b.ways.clone());
    let apart = maker.apart;
    let mut blocks = Vec::new();
    add_block(places.all, b, b.id, part, &mut blocks);
    for (id, part) in apart {
        add_block(places.all, b, id, part, &mut blocks);
    }
    blocks
}
fn add_block(all: &mut Formulas, b: &Exact, id: Id, Part { body, end, depth }: Part, blocks: &mut Vec<Block>) {
    let at = blocks.len();
    let body = body.iter().map(|line| statement(line, 0, b.pc)).collect();
    blocks.push(Block { id, pc: b.pc, body, end: Goes::Last(Last::default()) });
    blocks[at].end = split(all, b, Part { depth, ..Part::only(end) }, blocks);
}
fn split(all: &mut Formulas, b: &Exact, part: Part, blocks: &mut Vec<Block>) -> Goes {
    if !part.body.is_empty() {
        let name = format!("{}/{}", all.written(b.id), blocks.len());
        let side = all.word(&name);
        add_block(all, b, side, part, blocks);
        return Goes::to(side);
    }
    match part.end {
        Ends::Choice { test, yes, no } => {
            let test = all.condition(test);
            let [yes, no] = [yes, no].map(|side| Box::new(split(all, b, *side, blocks)));
            Goes::Choice { test, yes, no, made_of: vec![b.pc] }
        }
        Ends::Last(last) if last.returns.is_some() => Goes::Last(Last { made_of: vec![b.pc], ..last }),
        Ends::Last(last) => Goes::Last(last),
    }
}

/// The instructions as they can be written down, and their blocks. `opcode_of`: the opcode of an instruction. `ids`: the
/// number of the next statement.
pub fn blocks_of(
    places: &mut Places,
    helpers: &mut Helpers,
    written: Vec<Written>,
    start: Id,
    opcode_of: impl Fn(&NodeId) -> Val,
    next_id: &mut u32,
) -> (Vec<Written>, Vec<Block>) {
    let ways = || written.iter().flat_map(|b| &b.ways);
    for f in ways().flat_map(|w| w.calls.iter().copied().chain(w.conditions.iter().map(|(f, _)| *f))) {
        places.see_read(f);
    }
    places.see_writes(ways().flat_map(|w| &w.effects).map(|e| (e.to, e.f)));
    let named: Vec<Written> = written.into_iter().map(|b| without_nameless(places, b, start, &opcode_of)).collect();
    let own = places.own.clone();
    let exact: Vec<Exact> = named.iter().map(|b| exact(places.all, b, start, Some(&own))).collect();
    let mut blocks: Vec<Block> = exact.iter().flat_map(|b| as_blocks(places, helpers, b)).collect();
    for s in blocks.iter_mut().flat_map(|b| &mut b.body) {
        s.id = *next_id;
        *next_id += 1;
    }
    (named, blocks)
}

/// What stands for something inside of the interpreter, such as the result of a call that is not there. It has no name
/// in the code of the program.
const NAMELESS: [Kind; 10] = [
    Kind::RESULT,
    Kind::HERE,
    Kind::AT,
    Kind::OP,
    Kind::PC,
    Kind::OPCODE,
    Kind::NEXT,
    Kind::TO,
    Kind::GIVEN,
    Kind::THREW,
];
/// The same for an object that nobody read or wrote. The lift found no name for it and says what it is: `Array:3`.
fn is_unknown(all: &mut Formulas, f: F) -> bool {
    let is_function = |name: &str| name.starts_with("function:") || name.starts_with("maker:");
    all.is(f, Kind::OBJECT) && all.name(f, 0).is_some_and(|name| name.contains(':') && !is_function(&name))
}
/// An instruction that needs something without a name cannot be written down, so it becomes one that is not explained.
fn without_nameless(places: &mut Places, b: Written, start: Id, opcode_of: &impl Fn(&NodeId) -> Val) -> Written {
    if b.unexplained.is_some() {
        return b;
    }
    let as_it_is = exact(places.all, &b, start, None);
    let blocks = as_blocks(places, &mut Helpers { next: None }, &as_it_is);
    let mut formulas = Vec::new();
    for b in &blocks {
        formulas.extend(b.body.iter().flat_map(|s| [Some(s.to), Some(s.f), s.flag]).flatten());
        formulas.extend(b.end.formulas());
    }
    let is_nameless = formulas.into_iter().any(|f| {
        let within = places.all.within(f);
        within.into_iter().any(|g| NAMELESS.contains(&places.all.kind(g)) || is_unknown(places.all, g))
    });
    if !is_nameless {
        return b;
    }
    let mut next: Vec<Go> = Vec::new();
    for w in &b.ways {
        if let End::Go { to, .. } = &w.end {
            if !next.contains(to) {
                next.push(to.clone());
            }
        }
    }
    Written { ways: Vec::new(), unexplained: Some((opcode_of(&b.id), next)), ..b }
}
