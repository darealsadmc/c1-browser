//! Writes a value where it is used, if that is once and nothing it was made of changes in between, and drops what
//! nobody reads.

use super::by_place::{ByPlace, Sought};
use super::live::{after, liveness, summaries, Named, Needs, Summary};
use super::places::Places;
use super::{made_of, Block, End, Function, Id, Statement};
use crate::formula::kind::Kind;
use crate::formula::{Item, F};
use crate::value::Val;
use crate::walk::place::{Set as Seen, Table};
use std::collections::{BTreeSet, HashMap, HashSet};
use std::rc::Rc;

const MOST_ROUNDS: usize = 300;
/// So many rounds go once through each block. After them a block goes on alone until nothing in it changes any more:
/// in a long chain each link waits for the one behind it, and would take a round of the whole program.
const ROUNDS_TOGETHER: usize = 20;
/// Parts of a formula that is written into another one
const LARGE: u64 = 60;

struct Use {
    at: usize,
    times: u64,
    is_clear: bool,
}
/// Where the value of a statement is used until its place gets another one
struct Uses {
    all: Vec<Use>,
    /// It was made of something that others can change.
    is_shared: bool,
    /// Its place got another value in the same block.
    is_ended: bool,
    /// Nothing it was made of has changed up to there.
    is_clear: bool,
    /// It is used in a way that cannot be replaced.
    is_hidden: bool,
}
enum Before {
    Is(Vec<F>),
    /// The place is not always reached.
    Sometimes,
    Never,
}
/// What is known in one round about the whole program
struct Round {
    named: Named,
    needs: Needs,
    about: HashMap<Id, Rc<Runs>>,
    /// The functions by what they read and write, each with its place in `numbers`
    reads: ByPlace,
    writes: ByPlace,
    numbers: HashMap<Id, u32>,
}
/// The places that a function reads and writes
struct Runs {
    reads: Vec<F>,
    writes: Vec<F>,
}

/// What became of a statement
#[derive(PartialEq, Eq)]
enum Done {
    Nothing,
    Changed,
    /// It is not needed any more.
    Gone,
}
/// The statements of a block behind the one that is looked at, by the places that they name
#[derive(Default)]
struct Behind {
    there: BTreeSet<u32>,
    /// Those that got the value of another one
    changed: BTreeSet<u32>,
    reads: ByPlace,
    writes: ByPlace,
    /// Those that run a function, by its number in the round
    runs: Table<u32, BTreeSet<u32>>,
    /// Those that do something besides, and those that may change everything
    kept: BTreeSet<u32>,
    wild: BTreeSet<u32>,
    /// What is asked for behind the block
    live: Vec<F>,
    live_by_place: ByPlace,
    /// How often each part is in what the end of the block asks or returns
    in_end: Option<Counts>,
}
/// What they were counted in, and the counts
type Counts = (Vec<F>, Table<F, u64>);
impl Behind {
    fn new(places: &mut Places, live: impl Iterator<Item = F>) -> Self {
        let mut all = Self { live: live.collect(), ..Self::default() };
        for (n, place) in (0..).zip(&all.live) {
            all.live_by_place.note(places, *place, n);
        }
        all
    }
    fn is_live(&self, places: &mut Places, place: F) -> bool {
        let sought = self.live_by_place.of(places, place);
        let mut found = self.live_by_place.all(&sought);
        found.any(|n| places.may_be(self.live[n as usize], place))
    }
    /// How often a place is in the end of the block, which grows while values are written into it
    fn count_in(&mut self, places: &Places, end: &End, place: F) -> u64 {
        let formulas = end.formulas();
        if !self.in_end.as_ref().is_some_and(|(known, _)| *known == formulas) {
            let mut all: Table<F, u64> = Table::default();
            for f in &formulas {
                let mut times = Table::from_iter([(*f, 1u64)]);
                for one in places.all.within(*f).into_iter().rev() {
                    let own = times[&one];
                    for part in places.all.parts(one) {
                        let sum = times.entry(part).or_default();
                        *sum = sum.saturating_add(own);
                    }
                }
                for (part, own) in times {
                    let sum = all.entry(part).or_default();
                    *sum = sum.saturating_add(own);
                }
            }
            self.in_end = Some((formulas, all));
        }
        self.in_end.as_ref().and_then(|(_, all)| all.get(&place)).copied().unwrap_or(0)
    }
    /// The next one, if there is any
    fn next(&self, n: usize) -> Option<usize> {
        self.there.range(n as u32 + 1..).next().map(|at| *at as usize)
    }
    fn note(&mut self, places: &mut Places, s: &Statement, at: u32, round: &Round) {
        self.there.insert(at);
        places.read_by(s).into_iter().for_each(|place| self.reads.note(places, place, at));
        s.flag.into_iter().chain([s.to]).for_each(|place| self.writes.note(places, place, at));
        if let Some(number) = s.runs.and_then(|run| round.numbers.get(&run)) {
            self.runs.entry(*number).or_default().insert(at);
        }
        if s.is_kept {
            self.kept.insert(at);
        }
        if s.is_wild {
            self.wild.insert(at);
        }
    }
    /// It goes, or is another one from now on. Gives whether it was there.
    fn forget(&mut self, places: &mut Places, s: &Statement, at: u32, round: &Round) -> bool {
        if !self.there.remove(&at) {
            return false;
        }
        places.read_by(s).into_iter().for_each(|place| self.reads.forget(places, place, at));
        s.flag.into_iter().chain([s.to]).for_each(|place| self.writes.forget(places, place, at));
        if let Some(all) = s.runs.and_then(|run| round.numbers.get(&run)).and_then(|number| self.runs.get_mut(number)) {
            all.remove(&at);
        }
        self.kept.remove(&at);
        self.wild.remove(&at);
        true
    }
    /// Where to look for what becomes of `place`, which got a value made of `inputs`
    fn ahead(&self, places: &mut Places, place: F, inputs: &[F], round: &Round) -> Ahead<'_> {
        let reads = self.reads.of(places, place);
        let writes = self.writes.of(places, place);
        let changes = self.writes.of_changes(places, inputs).and(&writes);
        let of_runs = |by: &ByPlace, sought: &Sought| {
            self.runs.iter().filter(|(number, _)| by.has(sought, **number)).map(|(_, at)| at).collect::<Vec<_>>()
        };
        let sought = round.reads.of(places, place);
        let run_reads = if self.runs.is_empty() { Vec::new() } else { of_runs(&round.reads, &sought) };
        let sought = round.writes.of_changes(places, inputs).and(&round.writes.of(places, place));
        let run_writes = if self.runs.is_empty() { Vec::new() } else { of_runs(&round.writes, &sought) };
        Ahead { reads, writes, changes, run_reads, run_writes }
    }
}
/// The statements that uses_of() has to look at. For all others it would find nothing.
struct Ahead<'a> {
    reads: Sought,
    writes: Sought,
    changes: Sought,
    run_reads: Vec<&'a BTreeSet<u32>>,
    run_writes: Vec<&'a BTreeSet<u32>>,
}
impl Ahead<'_> {
    /// The first one from `from` on. `known`: what was found until there, for which nothing more is looked at
    fn next(&self, behind: &Behind, from: usize, known: &Uses) -> Option<usize> {
        let from = from as u32;
        let first = |all: &BTreeSet<u32>| all.range(from..).next().copied();
        let mut found = [None; 7];
        found[0] = behind.reads.next(&self.reads, from, known.is_hidden);
        found[1] = behind.writes.next(&self.writes, from, true);
        if !known.is_hidden {
            found[2] = self.run_reads.iter().filter_map(|all| first(all)).min();
        }
        if known.is_clear {
            found[3] = behind.writes.next(&self.changes, from, false);
            found[4] = self.run_writes.iter().filter_map(|all| first(all)).min();
            found[5] = first(&behind.kept).filter(|_| known.is_shared);
        }
        if known.is_clear || !known.is_hidden {
            found[6] = first(&behind.wild);
        }
        found.into_iter().flatten().min().map(|at| at as usize)
    }
}

fn is_call(kind: Kind) -> bool {
    kind == Kind::CALL || kind == Kind::INVOKE
}
impl Places<'_> {
    /// Changes the blocks and gives which places the function `main` finds when it starts. `takes`: the parameters of
    /// the functions that have variables of their own
    pub fn shorten(&mut self, functions: &mut [Function], main: Id, takes: &HashMap<Id, Vec<F>>) -> Vec<F> {
        for f in functions.iter().flat_map(|one| &one.blocks).flat_map(|b| b.end.formulas()) {
            self.see_read(f);
        }
        self.see(functions.iter().flat_map(|one| &one.blocks).flat_map(|b| &b.body));
        self.drop_unseen(functions, None, &[]);
        for number in 0..MOST_ROUNDS {
            let passes = if number < ROUNDS_TOGETHER { 1 } else { usize::MAX };
            let round = self.round(functions);
            let mut is_changed = false;
            for one in functions.iter_mut() {
                for b in &mut one.blocks {
                    is_changed |= self.shorten_block(b, one.id, &round, passes);
                }
            }
            if !is_changed {
                break;
            }
        }
        let named = Named::of(self, functions);
        let Needs { needs, .. } = liveness(self, functions, &named);
        let mut seen = HashSet::new();
        let mut live: Vec<F> = needs.get(&main).map_or_else(Vec::new, |set| named.places(set).collect());
        live.iter().for_each(|place| _ = seen.insert(*place));
        for (id, own) in takes {
            let Some(set) = needs.get(id) else { continue };
            live.extend(named.places(set).filter(|place| !own.contains(place) && seen.insert(*place)));
        }
        live
    }
    fn round(&mut self, functions: &[Function]) -> Round {
        let named = Named::of(self, functions);
        let mut about = summaries(self, functions, &named);
        let needs = liveness(self, functions, &named);
        needs.trim(&mut about);
        let runs = |Summary { reads, writes }: Summary| Runs {
            reads: named.places(&reads).collect(),
            writes: named.places(&writes).collect(),
        };
        let about: HashMap<Id, Rc<Runs>> = about.into_iter().map(|(id, one)| (id, Rc::new(runs(one)))).collect();
        let (mut reads, mut writes, mut numbers) = (ByPlace::default(), ByPlace::default(), HashMap::new());
        for (n, (id, one)) in (0..).zip(&about) {
            numbers.insert(*id, n);
            one.reads.iter().for_each(|place| reads.note(self, *place, n));
            one.writes.iter().for_each(|place| writes.note(self, *place, n));
        }
        Round { named, needs, about, reads, writes, numbers }
    }

    /// `[]`, `{}` or `new Array(4)`: making one does nothing else.
    fn is_new_object(&self, f: F) -> bool {
        if self.all.is(f, Kind::FRESH) {
            return true;
        }
        let mut parts = self.all.parts(f);
        let is_array = |f| {
            let word = self.all.own_name(f);
            self.all.is(f, Kind::GLOBAL) && word.is_some_and(|word| self.all.is_word(word, "Array"))
        };
        self.all.is(f, Kind::NEW)
            && parts.next().is_some_and(is_array)
            && parts.next().is_none_or(|length| self.all.as_number(length).is_some())
            && parts.next().is_none()
    }
    /// The variables that only ever hold objects which the program has just made itself, and nothing from before it
    /// began
    fn holders_of_new(&self, functions: &[Function], live: &[F]) -> HashSet<F> {
        let mut holders = HashMap::new();
        for s in functions.iter().flat_map(|one| &one.blocks).flat_map(|b| &b.body) {
            if self.all.is(s.to, Kind::VAR) {
                let is_new = s.runs.is_none() && s.flag.is_none() && self.is_new_object(s.f) && self.is_own(s.to);
                *holders.entry(s.to).or_insert(true) &= is_new;
            }
        }
        holders.into_iter().filter(|(place, is_new)| *is_new && !live.contains(place)).map(|(place, _)| place).collect()
    }
    /// Drops what is only calculated for itself, such as a counter that nothing asks: junk code looks like that. With
    /// `stays`, an object that nothing looks at goes as well, with all that was put into it, such as the bytes that a
    /// number was made of. `stays`: numbers of statements that are not dropped. `live`: the places that have to be
    /// right when the program begins, from `shorten`. Gives whether anything went.
    pub fn drop_unseen(&mut self, functions: &mut [Function], stays: Option<&HashSet<u32>>, live: &[F]) -> bool {
        let blocks = || functions.iter().flat_map(|one| &one.blocks);
        if blocks().flat_map(|b| &b.body).any(|s| s.is_wild) {
            return false;
        }
        let holders = if stays.is_some() { self.holders_of_new(functions, live) } else { HashSet::new() };
        let all: Vec<&Statement> = blocks().flat_map(|b| &b.body).collect();
        let (mut writers, mut entries): (ByPlace, Table<F, Vec<u32>>) = Default::default();
        let mut wanted: Vec<F> = Vec::new();
        for f in blocks().flat_map(|b| b.end.formulas()) {
            wanted.extend(self.inputs(f).iter());
        }
        let mut can_go = vec![true; all.len()];
        for (n, s) in all.iter().enumerate() {
            let new = self.list_of_new(s, &holders);
            can_go[n] = s.flag.is_none()
                && s.runs.is_none()
                && !stays.is_some_and(|stays| stays.contains(&s.id))
                && (holders.contains(&s.to)
                    || !s.is_kept && self.all.is_fixed_place(s.to) && (self.is_own(s.to) || new.is_some()));
            // An entry of a new object is only found by who has the object.
            match new {
                _ if !can_go[n] => wanted.extend(self.read_by(s)),
                Some(list) => entries.entry(list).or_default().push(n as u32),
                None => writers.note(self, s.to, n as u32),
            }
        }
        let mut seen: Seen<F> = Seen::default();
        while let Some(place) = wanted.pop() {
            if !seen.insert(place) {
                continue;
            }
            let mut found = entries.remove(&place).unwrap_or_default();
            let sought = writers.of(self, place);
            for n in writers.all(&sought).collect::<Vec<_>>() {
                let to = all[n as usize].to;
                if self.may_be(place, to) {
                    writers.forget(self, to, n);
                    found.push(n);
                }
            }
            for n in found {
                can_go[n as usize] = false;
                wanted.extend(self.read_by(all[n as usize]));
            }
        }
        let left = all.iter().zip(&can_go).filter(|(_, can_go)| **can_go);
        let useless: HashSet<u32> = left.map(|(s, _)| s.id).collect();
        for b in functions.iter_mut().flat_map(|one| &mut one.blocks) {
            b.body.retain(|s| !useless.contains(&s.id));
        }
        !useless.is_empty()
    }
    /// The places that a statement reads
    fn read_by(&mut self, s: &Statement) -> Vec<F> {
        let parts = self.all.cell(s.to).into_iter().flat_map(|(list, key)| [list, key]);
        parts.chain([s.f]).collect::<Vec<F>>().into_iter().flat_map(|f| self.inputs(f).to_vec()).collect()
    }
    /// The variable with a new object, if the statement writes an entry of one
    fn list_of_new(&self, s: &Statement, holders: &HashSet<F>) -> Option<F> {
        let (list, key) = self.all.cell(s.to).filter(|(list, _)| holders.contains(list))?;
        let is_fine = match self.all.value(key)? {
            Item::Value(Val::Text(n)) if self.all.is_word(n, "length") => self.all.as_number(s.f).is_some(),
            _ => true,
        };
        is_fine.then_some(list)
    }

    fn shorten_block(&mut self, b: &mut Block, id: Id, round: &Round, passes: usize) -> bool {
        let Round { named, needs, .. } = round;
        let live = after(self, named, &b.end, &needs.live[&id], &needs.leaves[&id]);
        let mut behind = Behind::new(self, named.places(&live));
        let mut is_changed = false;
        let mut left: BTreeSet<u32> = (0..b.body.len() as u32).collect();
        for pass in 0..passes.min(b.body.len() + MOST_ROUNDS) {
            for n in std::mem::take(&mut left).into_iter().rev() {
                // The first time only those behind it are in there.
                if pass > 0 && !behind.forget(self, &b.body[n as usize], n, round) {
                    continue;
                }
                let done = self.shorten_one(b, n as usize, id, &mut behind, round);
                is_changed |= done != Done::Nothing;
                if done != Done::Gone {
                    behind.note(self, &b.body[n as usize], n, round);
                }
            }
            left.append(&mut behind.changed);
            if left.is_empty() {
                break;
            }
        }
        let mut numbers = 0..;
        b.body.retain(|_| numbers.next().is_some_and(|n| behind.there.contains(&n)));
        is_changed
    }
    /// One that goes stays in the block until all are done, so that those behind it keep their numbers.
    fn shorten_one(&mut self, b: &mut Block, n: usize, id: Id, behind: &mut Behind, round: &Round) -> Done {
        let s = b.body[n].clone();
        if !self.all.is_fixed_place(s.to) || !self.is_own(s.to) {
            return Done::Nothing;
        }
        let seen = self.uses_of(b, n, behind, round);
        let in_end = if seen.is_ended { 0 } else { behind.count_in(self, &b.end, s.to) };
        let is_later = seen.is_hidden || !seen.is_ended && (in_end > 0 || behind.is_live(self, s.to));
        let total = seen.all.iter().fold(0u64, |sum, one| sum.saturating_add(one.times));
        if total == 0 && !is_later {
            // To make an object does nothing else.
            if !s.is_kept || self.all.is(s.f, Kind::FRESH) {
                return Done::Gone;
            }
            b.body[n].to = self.all.make_as(Kind::UNUSED, &[]);
            return Done::Changed;
        }
        if s.flag.is_some() {
            return Done::Nothing;
        }
        let is_here = !is_later && total == 1;
        let fits = !seen.all.is_empty() && seen.all.iter().all(|one| one.is_clear) && self.all.size(s.f) < LARGE;
        // A call has to stay where it is, so it can only move into the very next statement.
        let is_next = s.is_kept
            && !s.is_wild
            && is_here
            && behind.next(n) == Some(seen.all[0].at)
            && s.runs.is_none()
            && self.can_hold(&b.body[seen.all[0].at], s.to, self.all.is(s.f, Kind::FRESH));
        if fits && (is_next || !s.is_kept && (is_here || self.is_tiny(s.f))) {
            for one in &seen.all {
                let (o, at) = (&mut b.body[one.at], one.at as u32);
                behind.forget(self, o, at, round);
                let to = self.all.swap(o.to, s.to, s.f, true);
                o.to = self.all.fold(to);
                let f = self.all.swap(o.f, s.to, s.f, false);
                o.f = self.all.fold(f);
                o.is_kept |= s.is_kept;
                o.made_of = made_of(&[&s.made_of, &o.made_of]);
                behind.note(self, o, at, round);
                behind.changed.insert(at);
            }
            return if is_later { Done::Changed } else { Done::Gone };
        }
        let is_blocked = seen.is_ended || seen.is_hidden || !seen.is_clear || total > 0 || in_end == 0;
        let is_late = |returns: F| seen.is_shared && self.is_behind_call([returns], s.to);
        let is_blocked = is_blocked || matches!(&b.end, End::Last(last) if last.returns.is_some_and(is_late));
        if is_blocked || s.is_kept && !self.can_return(b, n, behind) {
            return Done::Nothing;
        }
        let Round { named, needs, .. } = round;
        let (inside, at_end) = (&needs.live[&id], &needs.leaves[&id]);
        self.into_end(b, n, in_end, |all, end| {
            let live = after(all, named, end, inside, at_end);
            let is_read = named.places(&live).any(|other| all.may_be(other, s.to));
            is_read
        })
    }
    /// Writes the value of statement `n` into the end of its block. It stays if
    /// `is_read` says that something behind the block asks for it.
    fn into_end(&mut self, b: &mut Block, n: usize, in_end: u64, is_read: impl Fn(&mut Self, &End) -> bool) -> Done {
        let s = b.body[n].clone();
        let is_tiny = self.is_tiny(s.f);
        let is_still = match &mut b.end {
            End::Choice { test, yes, no, made_of: from } => {
                if in_end != self.all.count(*test, s.to) || in_end != 1 && !is_tiny {
                    return Done::Nothing;
                }
                let is_still = is_read(self, yes) || is_read(self, no);
                if is_still && !is_tiny {
                    return Done::Nothing;
                }
                let f = self.all.swap(*test, s.to, s.f, false);
                let f = self.all.fold(f);
                *test = self.all.condition(f);
                *from = made_of(&[&s.made_of, from]);
                is_still
            }
            End::Last(last) => {
                let Some(f) = last.returns.filter(|_| in_end == 1 || self.all.is(s.f, Kind::NUM)) else {
                    return Done::Nothing;
                };
                let f = self.all.swap(f, s.to, s.f, false);
                last.returns = Some(self.all.fold(f));
                last.made_of = made_of(&[&s.made_of, &last.made_of]);
                false
            }
        };
        if is_still {
            Done::Changed
        } else {
            Done::Gone
        }
    }
    /// The variables that a decompiler made itself are called t0, t1 and so on.
    pub fn is_helper(&mut self, f: F) -> bool {
        let Some(name) = self.all.own_name(f).filter(|_| self.all.is(f, Kind::VAR)) else { return false };
        let units = self.all.texts.units(name);
        units.len() > 1 && units[0] == u16::from(b't') && units[1..].iter().all(|unit| (48..58).contains(unit))
    }
    fn is_tiny(&mut self, f: F) -> bool {
        self.all.is(f, Kind::NUM) || self.all.is(f, Kind::GUEST) || self.is_helper(f)
    }
    /// Math.imul is always the same.
    fn is_standard(&self, f: F) -> bool {
        self.all.cell(f).is_some_and(|(list, _)| self.all.is(list, Kind::GLOBAL))
    }
    /// Whether the call of the last statement can stand in what the block returns: nothing there may be looked up
    /// before it that it could change.
    fn can_return(&mut self, b: &Block, n: usize, behind: &Behind) -> bool {
        let s = &b.body[n];
        let End::Last(super::Last { returns: Some(f), .. }) = &b.end else { return false };
        let is_last = behind.next(n).is_none() && !s.is_wild && s.runs.is_none() && is_call(self.all.kind(s.f));
        is_last && self.is_in_turn(&[*f], s.to)
    }
    /// What is worked out before a place when these formulas are, one after the other
    fn worked_out_before(&self, formulas: &[F], place: F) -> Before {
        let mut before = Vec::new();
        for f in formulas {
            if *f == place {
                return Before::Is(before);
            }
            let inside: Vec<F> = self.all.parts(*f).collect();
            // The other sides are only worked out sometimes.
            let is_sure = !matches!(self.all.kind(*f), Kind::CHOICE | Kind::BOTH | Kind::EITHER);
            let first = if is_sure { inside.len() } else { inside.len().min(1) };
            match self.worked_out_before(&inside[..first], place) {
                Before::Is(more) => return Before::Is([before, more].concat()),
                Before::Sometimes => return Before::Sometimes,
                Before::Never if inside[first..].iter().any(|g| self.all.count(*g, place) > 0) => {
                    return Before::Sometimes;
                }
                Before::Never => before.push(*f),
            }
        }
        Before::Never
    }
    /// Whether something that can change others runs before one of the places where `place` stands in these formulas.
    /// They are worked out one after the other, and each from its first part to its last.
    fn is_behind_call(&mut self, formulas: impl IntoIterator<Item = F>, place: F) -> bool {
        #[derive(Clone, Copy, Default)]
        struct About {
            has_call: bool,
            has_place: bool,
            /// The place stands behind a call in here.
            is_behind: bool,
        }
        let join = |a: About, b: About| About {
            has_call: a.has_call || b.has_call,
            has_place: a.has_place || b.has_place,
            is_behind: a.is_behind || b.is_behind || a.has_call && b.has_place,
        };
        let mut all: HashMap<F, About> = HashMap::new();
        let mut sum = About::default();
        for f in formulas {
            for one in self.all.within(f) {
                let about = if one == place {
                    About { has_place: true, ..About::default() }
                } else {
                    let inside = self.all.parts(one).fold(About::default(), |sum, part| join(sum, all[&part]));
                    About { has_call: inside.has_call || self.all.can_change(one), ..inside }
                };
                all.insert(one, about);
            }
            sum = join(sum, all[&f]);
        }
        sum.is_behind
    }
    /// Whether a call can stand where its result is used: it is always made there, and nothing is looked up before it
    /// that it could change
    fn is_in_turn(&mut self, formulas: &[F], place: F) -> bool {
        let Before::Is(before) = self.worked_out_before(formulas, place) else { return false };
        before.into_iter().flat_map(|f| self.all.within(f)).collect::<Vec<F>>().into_iter().all(|g| {
            if self.all.is_place(g) {
                return self.is_own(g) || self.is_standard(g);
            }
            !self.all.is(g, Kind::INVOKE) && self.whole_of(g).is_empty()
        })
    }
    /// Whether a call can move into the next statement: nothing there may be done or looked up before it that it could
    /// change.
    fn can_hold(&mut self, o: &Statement, place: F, is_new: bool) -> bool {
        // `{}.x = 1` is no JavaScript, and the object would be lost.
        if is_new && self.count(o.to, place) > 0 {
            return false;
        }
        // To make an object changes nothing.
        let mut formulas = self.all.cell(o.to).map_or_else(Vec::new, |(list, key)| vec![list, key]);
        formulas.push(o.f);
        if !is_new && !self.is_in_turn(&formulas, place) {
            return false;
        }
        if !o.is_kept {
            return true;
        }
        if o.runs.is_some() || o.flag.is_some() || !is_call(self.all.kind(o.f)) {
            return false;
        }
        let parts = self.all.within(o.f).into_iter().filter(|g| *g != o.f);
        let inner: Vec<F> = parts.filter(|g| !self.is_standard(*g)).collect();
        !inner
            .into_iter()
            .any(|g| is_call(self.all.kind(g)) || g != place && self.inputs(g).iter().any(|input| !self.is_own(*input)))
    }
    fn uses_of(&mut self, b: &Block, n: usize, behind: &Behind, round: &Round) -> Uses {
        let s = &b.body[n];
        let mut inputs: Vec<F> = self.all.within(s.f).into_iter().collect();
        inputs.retain(|g| match self.all.kind(*g) {
            Kind::VAR => true,
            Kind::CELL if !self.is_standard(*g) => true,
            _ => !self.whole_of(*g).is_empty(),
        });
        let is_shared = inputs.iter().any(|g| !self.all.is_place(*g) || !self.is_own(*g));
        let mut out = Uses { all: Vec::new(), is_shared, is_ended: false, is_clear: true, is_hidden: false };
        let ahead = behind.ahead(self, s.to, &inputs, round);
        let mut from = n + 1;
        while let Some(at) = ahead.next(behind, from, &out) {
            from = at + 1;
            let o = &b.body[at];
            let inside = self.all.cell(o.to);
            let mut times = self.count(o.f, s.to);
            if let Some((list, key)) = inside {
                times = times.saturating_add(self.count(list, s.to)).saturating_add(self.count(key, s.to));
            }
            let run = o.runs.and_then(|run| round.about.get(&run)).cloned();
            out.is_hidden |= run.as_ref().is_some_and(|run| run.reads.iter().any(|g| self.may_be(*g, s.to)));
            out.is_hidden |= o.is_wild || times == 0 && self.reads(o.to, o.f, s.to);
            if times > 0 {
                let formulas = inside.into_iter().flat_map(|(list, key)| [list, key]).chain([o.f]);
                let is_late = is_shared && o.is_kept && self.is_behind_call(formulas, s.to);
                out.all.push(Use { at, times, is_clear: out.is_clear && !is_late });
            }
            let mut writes = vec![(o.to, Some(o.f))];
            writes.extend(o.flag.map(|flag| (flag, None)));
            writes.extend(run.iter().flat_map(|run| &run.writes).map(|to| (*to, None)));
            let is_spoiled = writes
                .iter()
                .any(|(to, f)| inputs.iter().any(|g| self.changes(*to, *g, *f) || self.is_inside(*to, *g)));
            if is_spoiled || o.is_wild || o.is_kept && is_shared && !self.all.is(o.f, Kind::FRESH) {
                out.is_clear = false;
            }
            if o.to == s.to {
                out.is_ended = true;
                break;
            }
            if writes.iter().any(|(to, _)| self.may_be(*to, s.to)) {
                out.is_clear = false;
            }
        }
        out
    }
}
