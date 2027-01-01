//! The functions of a program are gone through until nothing new is learned.

use super::ordered::Ordered;
use super::values::{least, Env, Fun, New, Place, Value, L, MAIN, P};
use super::{Exit, Frames, Stop, Told, ROUNDS};
use crate::flow::{Block, End, Id, Statement};
use crate::formula::kind::Kind;
use crate::formula::F;
use std::collections::{HashMap, VecDeque};

const MOST_BEGINNINGS: usize = 300;
/// Of one block in one round: a place that moves on in each of them has no address
const MOST_VISITS: u32 = 40;
/// Of a loop inside of one instruction that are written one by one
const MOST_ROUNDS: usize = 100;
/// Statements that are gone through for one program
const MOST_WORK: u64 = 400_000;

/// Where a statement stands: in which block, as which copy of it, and as the how many-th
#[derive(Clone, Copy)]
pub struct Where<'a> {
    pub block: &'a Block,
    pub copy: Id,
    pub n: usize,
}
/// What holds before each block of a function, and which copy of a block each of them goes on to
#[derive(Default)]
pub struct Flow {
    pub before: HashMap<Id, Env>,
    pub goes: HashMap<Id, HashMap<Id, Id>>,
}
/// A list that is made as long as it has to be: its length, how long it is and how long it has to be
pub struct Room {
    pub place: P,
    length: Value,
    limit: Value,
}

impl<'a> Frames<'a> {
    // ---- Statements
    /// What holds after a statement, in `env` itself. False if it never comes back.
    ///
    /// An object that the program made itself and that others can have does not end the round: all of them are looked
    /// for first, and then it begins again without them. What follows until then may be less than what could be known.
    fn tried(&mut self, s: &Statement, fun: Fun, env: &mut Env, at: Where) -> Told<bool> {
        *self.work += 1;
        if *self.work > MOST_WORK {
            return Err(Stop::GivenUp);
        }
        match self.through(s, fun, env, at) {
            Err(Stop::Open(lists)) if !self.is_exact && lists.iter().all(|list| self.places.is_made(*list)) => {
                self.to_open.extend(lists);
                if let Some(name) = self.variable(s.to) {
                    let p = self.places.variable(self.all, name);
                    env.set(p, Value::Any);
                }
                Ok(true)
            }
            done => done,
        }
    }
    pub fn through(&mut self, s: &Statement, fun: Fun, env: &mut Env, at: Where) -> Told<bool> {
        if s.runs.is_some() {
            return self.calls(s, fun, env, (fun, at.copy, at.n));
        }
        let mut v = match New::of(self.all, s.f) {
            Some(made) => {
                let list = self.places.made(self.all, self.bodies[fun].id, at.copy, at.n);
                self.makes(list, made, env)
            }
            None => self.value(s.f, fun, env)?,
        };
        if let Value::Any = v {
            self.see_addresses(s.f, fun, env)?;
        }
        if v.is_list() && self.all.is(s.f, Kind::CALL) && self.all.name(s.f, 0).as_deref() == Some("set") {
            if let [Some(map), Some(key), Some(put)] = [1, 2, 3].map(|n| self.all.part(s.f, n)) {
                let put = self.value(put, fun, env)?;
                if let Some(entry) = self.entry_of_map(map, key, fun, env)? {
                    env.set(entry, put);
                }
            }
        }
        if let Some(flag) = s.flag {
            if let Value::List(list) = v {
                return Err(Stop::Open(vec![list]));
            }
            if let Some(name) = self.variable(flag) {
                let p = self.places.variable(self.all, name);
                env.set(p, Value::Any);
            }
            v = Value::Any;
        }
        if self.all.is(s.to, Kind::UNUSED) {
            return Ok(true);
        }
        let Some(p) = self.place_of(s.to, fun, env)? else {
            if let Value::List(list) = v {
                return Err(Stop::Open(vec![list]));
            }
            if self.all.is(s.to, Kind::CELL) {
                for part in self.all.parts(s.to).collect::<Vec<F>>() {
                    self.value(part, fun, env)?;
                }
            }
            return Ok(true);
        };
        self.sees_write(p, v, fun, env, at)?;
        env.set(p, v);
        Ok(true)
    }
    fn sees_write(&mut self, p: P, v: Value, fun: Fun, env: &mut Env, at: Where) -> Told<()> {
        let Place::Entry { list, from, key } = self.places.place(p) else { return Ok(()) };
        if self.is_written.insert(list) {
            self.is_news = true;
        }
        if self.places.is_length(p) {
            // One more than it was, however many that are
            if let (Value::Least(sym, k), Value::Least(was, by)) = (v, self.look(fun, env, p)?) {
                if sym == was && by < k {
                    return Ok(());
                }
            }
            let (true, Some((from, k))) = (v.is_at(), v.count()) else { return Err(Stop::Open(vec![list])) };
            self.shortens((list, from), k, env);
            return Ok(());
        }
        let Some(k) = key.as_number().filter(|_| self.is_known && self.measured.contains(&list)) else { return Ok(()) };
        let length = self.length_in(list, fun, env)?;
        let is_of_it = length.is_some_and(|(sym, _)| sym == from);
        if is_of_it && length.is_some_and(|(_, length)| k < length) {
            return Ok(());
        }
        // Behind the end: the list is longer from now on, and a statement behind this one has to say so.
        if is_of_it && self.says_length(list, fun, env, at)? {
            Ok(())
        } else {
            Err(Stop::Open(vec![list]))
        }
    }
    fn says_length(&mut self, list: L, fun: Fun, env: &Env, at: Where) -> Told<bool> {
        for s in &at.block.body[at.n + 1..] {
            if self.is_length_of(s.to, list, fun, env)? {
                return Ok(true);
            }
            if s.runs.is_some() {
                return Ok(false);
            }
            for g in self.all.walk(s.f) {
                if self.is_length_of(g, list, fun, env)? {
                    return Ok(false);
                }
            }
        }
        Ok(false)
    }
    fn is_length_of(&mut self, f: F, list: L, fun: Fun, env: &Env) -> Told<bool> {
        let (true, Some(holder), Some(key)) = (self.all.is(f, Kind::CELL), self.all.part(f, 0), self.all.part(f, 1))
        else {
            return Ok(false);
        };
        let is_length = key == self.length;
        Ok(is_length && matches!(self.value(holder, fun, env)?, Value::List(of) if of == list))
    }
    fn shortens(&mut self, region: (L, u32), k: f64, env: &mut Env) {
        let is_gone = |p: &P| self.places.numbered(*p).is_some_and(|(of, n)| of == region && n >= k);
        for p in env.places().filter(is_gone).collect::<Vec<P>>() {
            self.drops(p, env);
        }
        env.wrote_from(region, k);
    }
    /// A new list in each round of a loop: the one before may still be somewhere.
    fn makes(&mut self, list: L, made: New, env: &mut Env) -> Value {
        if self.open.contains(&list) {
            return Value::Any;
        }
        self.made.insert(list, made);
        let is_in = |p: P| self.places.list_with(p) == Some(list);
        let is_it = |v: Value| matches!(v, Value::List(of) if of == list);
        for (p, v) in env.all().filter(|(p, v)| is_in(*p) || is_it(*v)).collect::<Vec<(P, Value)>>() {
            if self.places.list_with(p) == Some(list) {
                env.remove(p);
            } else {
                let v = self.mixed.mix(self.all, self.places, &[v]);
                env.set(p, v);
            }
        }
        Value::List(list)
    }

    // ---- How a block goes on
    /// Which way, if that is known. A list gets as long as it has to be without going round for each entry: behind its
    /// end is nothing, and that is what is put there. `room`: the length of that list
    pub fn goes_yes(&mut self, test: F, room: Option<F>, fun: Fun, env: &Env) -> Told<Option<bool>> {
        if self.room_of(test, room, fun, env)?.is_some() {
            return Ok(Some(false));
        }
        let v = self.value(test, fun, env)?;
        Ok(self.truth(v))
    }
    pub fn room_of(&mut self, test: F, room: Option<F>, fun: Fun, env: &Env) -> Told<Option<Room>> {
        let (Some(room), Some(end)) = (room, self.all.part(test, 1)) else { return Ok(None) };
        let (length, limit) = (self.value(room, fun, env)?, self.value(end, fun, env)?);
        let Some(list) = self.all.part(room, 0).filter(|_| limit.is_at()) else { return Ok(None) };
        let Value::List(_) = self.value(list, fun, env)? else { return Ok(None) };
        Ok(self.place_of(room, fun, env)?.map(|place| Room { place, length, limit }))
    }
    fn makes_room(&mut self, test: F, room: Option<F>, fun: Fun, env: &mut Env) -> Told<()> {
        let Some(Room { place, length, limit }) = self.room_of(test, room, fun, env)? else { return Ok(()) };
        let Some((from, k)) = limit.count() else { return Ok(()) };
        let is_of_it = length.is_bound() && length.count().is_some_and(|(sym, _)| sym == from);
        if !(is_of_it && length.count().is_some_and(|(_, length)| length >= k)) {
            env.set(place, if length.is_at() && is_of_it { limit } else { Value::Least(from, k) });
        }
        Ok(())
    }
    fn ending(&mut self, end: &End, room: Option<F>, fun: Fun, env: &mut Env, goes: &mut Vec<(Id, Env)>) -> Told<()> {
        match end {
            End::Choice { test, yes, no, .. } => {
                let asked = self.goes_yes(*test, room, fun, env)?;
                self.makes_room(*test, room, fun, env)?;
                if asked.is_none() {
                    self.see_addresses(*test, fun, env)?;
                }
                if asked != Some(false) {
                    self.ending(yes, None, fun, env, goes)?;
                }
                if asked != Some(true) {
                    self.ending(no, None, fun, env, goes)?;
                }
            }
            End::Last(last) => {
                if let Some(go) = last.go {
                    goes.push((go, env.clone()));
                } else if last.is_back {
                    let known = self.exits.get(&fun).map(|exit| exit.env.clone());
                    let env = self.joined(known.as_ref(), env, fun)?;
                    self.exits.insert(fun, Exit { env, from: Env::default() });
                } else if let Some(returns) = last.returns {
                    if fun != MAIN {
                        return Err(Stop::GivenUp); // It ends the program in the middle of its functions
                    }
                    self.is_data(returns, fun, env)?;
                }
            }
        }
        Ok(())
    }
    /// What is added to the base of a frame says where something lies as well, such as the size of the frame.
    fn see_addresses(&mut self, f: F, fun: Fun, env: &Env) -> Told<()> {
        for g in self.all.walk(f) {
            let (true, Some(a), Some(b)) = (self.all.is(g, Kind::ADD), self.all.part(g, 0), self.all.part(g, 1)) else {
                continue;
            };
            for (base, by) in [(a, b), (b, a)] {
                let places = if self.bases.contains(&base) { self.given_in(by, fun, env)? } else { Vec::new() };
                if !places.is_empty() {
                    return Err(Stop::Addresses(places));
                }
            }
        }
        Ok(())
    }
    /// What holds where two ways meet
    fn joined(&mut self, a: Option<&Env>, b: &Env, fun: Fun) -> Told<Env> {
        let Some(a) = a else { return Ok(b.clone()) };
        let mut out = a.clone();
        if a.is_copy_of(b) {
            return Ok(out);
        }
        for (region, k) in b.regions() {
            if least(k, a.beyond(region)) != a.beyond(region) {
                out.wrote_from(region, k);
            }
        }
        let more = b.places().filter(|p| !a.has(*p));
        for p in a.places().chain(more).collect::<Vec<P>>() {
            let (x, y) = (self.look_as(fun, a, p, false)?, self.look_as(fun, b, p, false)?);
            let is_one = match (x, y) {
                (Value::Mixed(x), Value::Mixed(y)) => x == y,
                _ => self.mixed.is_equal(x, y),
            };
            if is_one {
                if !a.has(p) {
                    out.set(p, x);
                }
                continue;
            }
            let v = if x.is_list() || y.is_list() {
                self.mixed.mix(self.all, self.places, &[x, y])
            } else if self.places.is_length(p) {
                shorter(x, y)
            } else {
                Value::Any
            };
            out.set(p, v);
        }
        Ok(out)
    }
    fn is_same(&mut self, a: &Env, b: &Env, fun: Fun) -> Told<bool> {
        if a.is_copy_of(b) {
            return Ok(true);
        }
        if !a.has_same_regions(b) {
            return Ok(false);
        }
        for p in a.places().chain(b.places().filter(|p| !a.has(*p))).collect::<Vec<P>>() {
            let (x, y) = (self.look_as(fun, a, p, false)?, self.look_as(fun, b, p, false)?);
            if !self.mixed.is_equal(x, y) {
                return Ok(false);
            }
        }
        Ok(true)
    }

    // ---- All together
    fn flow(&mut self, fun: Fun) -> Told<Flow> {
        let bodies = self.bodies;
        let from = bodies[fun].entry;
        let mut flow = Flow::default();
        flow.before.insert(from, self.entries.get(&fun).cloned().unwrap_or_default());
        let mut visits: HashMap<Id, u32> = HashMap::new();
        let mut left = VecDeque::from([from]);
        while let Some(id) = left.pop_front() {
            let block = self.block(fun, id).ok_or(Stop::GivenUp)?;
            let count = visits.entry(id).or_insert(0);
            *count += 1;
            if *count > MOST_VISITS {
                return Err(Stop::GivenUp);
            }
            let mut env = flow.before[&id].clone();
            let mut is_over = false;
            for (n, s) in block.body.iter().enumerate() {
                if !self.tried(s, fun, &mut env, Where { block, copy: id, n })? {
                    is_over = true;
                    break;
                }
            }
            if is_over {
                continue;
            }
            let mut goes = Vec::new();
            let room = self.rooms.get(&block.id).copied();
            self.ending(&block.end, room, fun, &mut env, &mut goes)?;
            let mut went = HashMap::new();
            for (to, now) in goes {
                let go = self.copy_of(to, &now, fun, &flow)?;
                went.insert(to, go);
                let known = flow.before.get(&go).cloned();
                let both = self.joined(known.as_ref(), &now, fun)?;
                if let Some(known) = known {
                    if self.is_same(&known, &both, fun)? {
                        continue;
                    }
                }
                flow.before.insert(go, both);
                if !left.contains(&go) {
                    left.push_back(go);
                }
            }
            flow.goes.insert(id, went);
        }
        Ok(flow)
    }
    /// The block that this is, or that it is a copy of
    pub fn block(&self, fun: Fun, id: Id) -> Option<&'a Block> {
        let id = self.copies.get(&id).copied().unwrap_or(id);
        self.blocks[fun].get(&id).map(|n| &self.bodies[fun].blocks[*n])
    }
    /// A loop inside of one instruction, such as one that makes room for a frame, runs as often as its numbers say. So
    /// each round of it is a block of its own, as long as something else is known in each of them.
    fn copy_of(&mut self, id: Id, now: &Env, fun: Fun, flow: &Flow) -> Told<Id> {
        if self.loops.contains(&(fun, id)) || !self.all.texts.units(id).contains(&u16::from(b'@')) {
            return Ok(id);
        }
        for n in 0..MOST_ROUNDS {
            let copy = if n == 0 { id } else { self.copy(id, n) };
            let Some(known) = flow.before.get(&copy) else { return Ok(copy) };
            if self.is_alike(known, now, fun, id)? {
                return Ok(copy);
            }
        }
        self.loops.insert((fun, id));
        self.is_other = true;
        Ok(id)
    }
    fn copy(&mut self, id: Id, n: usize) -> Id {
        let name: Vec<u16> = self.all.texts.units(id).iter().copied().chain(format!("~{n}").encode_utf16()).collect();
        let copy = self.all.text_of(&name);
        self.copies.insert(copy, id);
        copy
    }
    /// `block`: which one these are copies of. What told two of them apart, such as a counter, mostly tells the next
    /// two apart as well, so it is looked at first.
    fn is_alike(&mut self, a: &Env, b: &Env, fun: Fun, block: Id) -> Told<bool> {
        let last = self.telling.get(&(fun, block)).copied();
        for p in last.into_iter().chain(a.places()).chain(b.places()).collect::<Vec<P>>() {
            let (x, y) = (self.look_as(fun, a, p, false)?, self.look_as(fun, b, p, false)?);
            if !self.mixed.is_equal(x, y) && (x.is_at() || y.is_at()) {
                self.telling.insert((fun, block), p);
                return Ok(false);
            }
        }
        Ok(true)
    }
    /// What each function finds and leaves, until that is the same twice
    pub fn settle(&mut self) -> Told<Vec<(Fun, Flow)>> {
        for _ in 0..MOST_BEGINNINGS {
            self.entries.clear();
            self.exits.clear();
            self.sites.clear();
            self.uses.iter_mut().for_each(Ordered::clear);
            self.highest.clear();
            self.lowest.clear();
            self.holders.iter_mut().for_each(HashMap::clear);
            self.is_known = false;
            self.was_asked.clone_from(&self.asked);
            if let Some(flows) = self.settled()? {
                return Ok(flows);
            }
        }
        Err(Stop::GivenUp)
    }
    /// Nothing if something was learned that nothing was worked out with so far
    fn settled(&mut self) -> Told<Option<Vec<(Fun, Flow)>>> {
        for round in 0..ROUNDS {
            self.round = round;
            (self.is_news, self.is_other) = (false, false);
            self.found = std::mem::take(&mut self.sites);
            self.left = std::mem::take(&mut self.exits);
            let (mut flows, mut todo) = (Vec::new(), vec![MAIN]);
            let mut n = 0;
            while let Some(fun) = todo.get(n).copied() {
                n += 1;
                match self.flow(fun) {
                    Ok(flow) => flows.push((fun, flow)),
                    Err(_) if !self.to_open.is_empty() => break, // It can come from what is not known since then
                    Err(why) => return Err(why),
                }
                if let Some(exit) = self.exits.get_mut(&fun) {
                    exit.from = self.entries.get(&fun).cloned().unwrap_or_default();
                }
                for next in self.sites.keys() {
                    if self.entries.contains_key(&next) && !todo.contains(&next) {
                        todo.push(next);
                    }
                }
            }
            if !self.to_open.is_empty() {
                return Err(Stop::Open(self.to_open.iter().copied().collect()));
            }
            let mut is_more = false;
            for fun in self.sites.keys().collect::<Vec<Fun>>() {
                let env = self.entry_of(fun)?;
                let is_same = match self.entries.get(&fun).cloned() {
                    Some(known) => self.is_same(&known, &env, fun)?,
                    None => false,
                };
                is_more |= !is_same;
                self.entries.insert(fun, env);
            }
            if self.is_other {
                return Ok(None);
            }
            for fun in todo {
                let ends = [&self.left, &self.exits].map(|all| all.get(&fun).map(|exit| exit.env.clone()));
                is_more |= match &ends {
                    [Some(a), Some(b)] => !self.is_same(a, b, fun)?,
                    [a, b] => a.is_some() != b.is_some(),
                };
            }
            if is_more || self.is_news {
                continue;
            }
            if self.is_known {
                return Ok(Some(flows));
            }
            self.is_known = true;
        }
        Err(Stop::GivenUp)
    }
}
/// `known` is what was there in the round before: a length that gets less in each round has no end.
fn shorter(known: Value, now: Value) -> Value {
    let (true, true, Some((x, k)), Some((y, l))) = (known.is_bound(), now.is_bound(), known.count(), now.count())
    else {
        return Value::Any;
    };
    if x != y || matches!(known, Value::Least(..)) && l < k {
        Value::Any
    } else {
        Value::Least(x, least(k, l))
    }
}
