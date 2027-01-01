//! Writes a value where it is used, if that is once and nothing it was made of changes in between, and drops what
//! nobody reads.

use super::live::{after, liveness, summaries, Named, Needs, Set, Summary};
use super::places::Places;
use super::{made_of, Block, End, Function, Id, Statement};
use crate::formula::kind::Kind;
use crate::formula::{Item, F};
use crate::value::Val;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

const MOST_ROUNDS: usize = 300;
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
}
/// The places that a function reads and writes
struct Runs {
    reads: Vec<F>,
    writes: Vec<F>,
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
        for _ in 0..MOST_ROUNDS {
            let round = self.round(functions);
            let mut is_changed = false;
            for one in functions.iter_mut() {
                for b in &mut one.blocks {
                    is_changed |= self.shorten_block(b, one.id, &round);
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
        let about = about.into_iter().map(|(id, one)| (id, Rc::new(runs(one)))).collect();
        Round { named, needs, about }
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
        let mut wanted: HashSet<F> = HashSet::new();
        for f in blocks().flat_map(|b| b.end.formulas()) {
            wanted.extend(self.inputs(f).iter());
        }
        let mut left: Vec<&Statement> = blocks().flat_map(|b| &b.body).collect();
        loop {
            let before = left.len();
            let mut still = Vec::new();
            for s in left {
                let new = self.list_of_new(s, &holders);
                let can_go = s.flag.is_none()
                    && s.runs.is_none()
                    && !stays.is_some_and(|stays| stays.contains(&s.id))
                    && (holders.contains(&s.to)
                        || !s.is_kept && self.all.is_fixed_place(s.to) && (self.is_own(s.to) || new.is_some()));
                // Whether anything asks for what it writes. An entry of a new object is only found by who has the
                // object.
                let is_wanted = match new {
                    Some(list) => wanted.contains(&list),
                    None => can_go && wanted.iter().any(|place| self.may_be(*place, s.to)),
                };
                if can_go && !is_wanted {
                    still.push(s);
                    continue;
                }
                wanted.extend(self.inputs(s.f).iter());
                if let Some((list, key)) = self.all.cell(s.to) {
                    wanted.extend(self.inputs(list).iter());
                    wanted.extend(self.inputs(key).iter());
                }
            }
            left = still;
            if left.len() == before {
                break;
            }
        }
        let useless: HashSet<u32> = left.iter().map(|s| s.id).collect();
        for b in functions.iter_mut().flat_map(|one| &mut one.blocks) {
            b.body.retain(|s| !useless.contains(&s.id));
        }
        !useless.is_empty()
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

    fn shorten_block(&mut self, b: &mut Block, id: Id, round: &Round) -> bool {
        let Round { named, needs, .. } = round;
        let (inside, at_end) = (&needs.live[&id], &needs.leaves[&id]);
        let live = after(self, named, &b.end, inside, at_end);
        let mut is_changed = false;
        for n in (0..b.body.len()).rev() {
            let s = b.body[n].clone();
            if !self.all.is_fixed_place(s.to) || !self.is_own(s.to) {
                continue;
            }
            let seen = self.uses_of(b, n, round);
            let in_end = if seen.is_ended { 0 } else { self.count_in(&b.end, s.to) };
            let is_later = seen.is_hidden || !seen.is_ended && (in_end > 0 || self.is_in(named, &live, s.to));
            let total = seen.all.iter().fold(0u64, |sum, one| sum.saturating_add(one.times));
            if total == 0 && !is_later {
                // To make an object does nothing else.
                if s.is_kept && !self.all.is(s.f, Kind::FRESH) {
                    b.body[n].to = self.all.make_as(Kind::UNUSED, &[]);
                } else {
                    b.body.remove(n);
                }
                is_changed = true;
                continue;
            }
            if s.flag.is_some() {
                continue;
            }
            let is_here = !is_later && total == 1;
            let fits = !seen.all.is_empty() && seen.all.iter().all(|one| one.is_clear) && self.all.size(s.f) < LARGE;
            // A call has to stay where it is, so it can only move into the very next statement.
            let is_next = s.is_kept
                && !s.is_wild
                && is_here
                && seen.all[0].at == n + 1
                && s.runs.is_none()
                && self.can_hold(&b.body[n + 1], s.to, self.all.is(s.f, Kind::FRESH));
            if fits && (is_next || !s.is_kept && (is_here || self.is_tiny(s.f))) {
                for one in &seen.all {
                    let o = &mut b.body[one.at];
                    let to = self.all.swap(o.to, s.to, s.f, true);
                    o.to = self.all.fold(to);
                    let f = self.all.swap(o.f, s.to, s.f, false);
                    o.f = self.all.fold(f);
                    o.is_kept |= s.is_kept;
                    o.made_of = made_of(&[&s.made_of, &o.made_of]);
                }
                if !is_later {
                    b.body.remove(n);
                }
                is_changed = true;
                continue;
            }
            let is_blocked = seen.is_ended || seen.is_hidden || !seen.is_clear || total > 0 || in_end == 0;
            let is_late = |returns: F| seen.is_shared && self.is_behind_call([returns], s.to);
            let is_blocked = is_blocked || matches!(&b.end, End::Last(last) if last.returns.is_some_and(is_late));
            if is_blocked || s.is_kept && !self.can_return(b, n) {
                continue;
            }
            is_changed |= self.into_end(b, n, in_end, |all, end| {
                let live = after(all, named, end, inside, at_end);
                all.is_in(named, &live, s.to)
            });
        }
        is_changed
    }
    /// Writes the value of statement `n` into the end of its block. Gives whether that was possible.
    fn into_end(&mut self, b: &mut Block, n: usize, in_end: u64, is_read: impl Fn(&mut Self, &End) -> bool) -> bool {
        let s = b.body[n].clone();
        let is_tiny = self.is_tiny(s.f);
        let is_still = match &mut b.end {
            End::Choice { test, yes, no, made_of: from } => {
                if in_end != self.all.count(*test, s.to) || in_end != 1 && !is_tiny {
                    return false;
                }
                let is_still = is_read(self, yes) || is_read(self, no);
                if is_still && !is_tiny {
                    return false;
                }
                let f = self.all.swap(*test, s.to, s.f, false);
                let f = self.all.fold(f);
                *test = self.all.condition(f);
                *from = made_of(&[&s.made_of, from]);
                is_still
            }
            End::Last(last) => {
                let Some(f) = last.returns.filter(|_| in_end == 1 || self.all.is(s.f, Kind::NUM)) else { return false };
                let f = self.all.swap(f, s.to, s.f, false);
                last.returns = Some(self.all.fold(f));
                last.made_of = made_of(&[&s.made_of, &last.made_of]);
                false
            }
        };
        if !is_still {
            b.body.remove(n);
        }
        true
    }
    /// Whether one of these places may be this one
    fn is_in(&mut self, named: &Named, set: &Set, place: F) -> bool {
        named.places(set).any(|other| self.may_be(other, place))
    }
    fn count_in(&mut self, end: &End, place: F) -> u64 {
        end.formulas().into_iter().fold(0, |sum, f| sum.saturating_add(self.count(f, place)))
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
    fn can_return(&mut self, b: &Block, n: usize) -> bool {
        let s = &b.body[n];
        let End::Last(super::Last { returns: Some(f), .. }) = &b.end else { return false };
        let is_last = n + 1 == b.body.len() && !s.is_wild && s.runs.is_none() && is_call(self.all.kind(s.f));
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
        !inner.into_iter().any(|g| {
            is_call(self.all.kind(g)) || g != place && self.inputs(g).iter().any(|input| !self.is_own(*input))
        })
    }
    fn uses_of(&mut self, b: &Block, n: usize, round: &Round) -> Uses {
        let s = &b.body[n];
        let mut inputs: Vec<F> = self.all.within(s.f).into_iter().collect();
        inputs.retain(|g| match self.all.kind(*g) {
            Kind::VAR => true,
            Kind::CELL if !self.is_standard(*g) => true,
            _ => !self.whole_of(*g).is_empty(),
        });
        let is_shared = inputs.iter().any(|g| !self.all.is_place(*g) || !self.is_own(*g));
        let mut out = Uses { all: Vec::new(), is_shared, is_ended: false, is_clear: true, is_hidden: false };
        for (at, o) in b.body.iter().enumerate().skip(n + 1) {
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
