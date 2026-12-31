//! What a caller finds when a function is over, and what a function finds when it begins.

use super::ordered::{Ordered, Several};
use super::values::{least, Env, Fun, Key, ListKind, Place, Value, L, NOTHING, P, S};
use super::{CallKey, Exit, Frames, Handed, Site, Stop, Told, ROUNDS};
use crate::flow::Statement;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

/// Letters of the name of a list that is handed on and on
const LONGEST: usize = 2000;

/// What was learned of a place at the beginning of a function. At first only one place is known that calls it, and then
/// everything has one value.
#[derive(Clone, Copy, PartialEq, Default)]
enum Sort {
    #[default]
    Same,
    /// It moves as another one does.
    Moves,
    Least,
    Handed,
    Mixed,
    Any,
}
#[derive(Clone, Default)]
pub struct Learned {
    sort: Sort,
    leader: Option<S>,
    /// Those that it does not move with
    apart: Rc<HashSet<S>>,
    lists: Vec<L>,
}
/// Something that addresses are counted from: where each caller has it, and the place that holds it
struct Leader {
    name: S,
    all: Vec<(S, f64)>,
    place: P,
}
#[derive(Default)]
struct Beginning {
    leaders: Vec<Leader>,
    /// List -> what each caller calls it
    lists: Ordered<L, Vec<L>>,
    todo: Vec<L>,
    seen: HashSet<P>,
    env: Env,
}

impl Frames<'_> {
    /// False if nothing is known of what holds behind the call.
    pub fn calls(&mut self, s: &Statement, fun: Fun, env: &mut Env, key: CallKey) -> Told<bool> {
        let callee = s.runs.and_then(|id| self.fun_of.get(&id).copied()).ok_or(Stop::GivenUp)?;
        let known = self.found.get(callee).and_then(|sites| sites.get(key)).and_then(|site| site.handed.clone());
        let site = Site { from: fun, env: env.clone(), handed: known };
        if self.sites.get(callee).is_none() {
            self.sites.set(callee, Ordered::default());
        }
        if let Some(sites) = self.sites.get_mut(callee) {
            sites.set(key, site.clone());
        }
        if site.handed.is_none() {
            // Nobody could get here in the round before, so what comes behind this call is not looked at yet.
            self.is_news = true;
            return Ok(false);
        }
        let Some(exit) = self.left.get(&callee).cloned() else { return Ok(false) };
        self.leaves(&site, &exit, callee, env)?;
        Ok(true)
    }
    /// What the caller finds when a function is over
    fn leaves(&mut self, site: &Site, exit: &Exit, fun: Fun, env: &mut Env) -> Told<()> {
        let before = env.clone();
        let mut over: HashMap<(L, S), f64> = HashMap::new(); // From where on it wrote over what the caller had
        let mut writes_from = |region: (L, S), k: f64, env: &mut Env| {
            let known = over.entry(region).or_insert(f64::INFINITY);
            *known = least(k, *known);
            env.wrote_from(region, k);
        };
        for ((list, from), k) in exit.env.regions() {
            let place = self.places.entry(list, from, Key::number(k));
            if let Some((region, k)) = self.to_caller(place, site).and_then(|p| self.places.numbered(p)) {
                writes_from(region, k, env);
            }
        }
        for (place, v) in exit.env.all() {
            let Some(p) = self.to_caller(place, site) else { continue };
            // What the function found there and left alone is what it is.
            if let (Value::Mixed(now), Some(Value::Mixed(was))) = (v, exit.from.get(place)) {
                if now == was {
                    continue;
                }
            }
            if let Some((region, k)) = self.places.numbered(p) {
                if k > self.highest.get(&(site.from, region)).copied().unwrap_or(f64::NEG_INFINITY) {
                    self.loses(v);
                    self.drops(p, env);
                    writes_from(region, k, env);
                    continue;
                }
            }
            let v = self.value_to_caller(v, site, &before)?;
            env.set(p, v);
        }
        // What lies behind `beyond` and was written before the call was written over, unless the function says
        // otherwise.
        for p in env.places().collect::<Vec<P>>() {
            let Some((region, k)) = self.places.numbered(p) else { continue };
            if !over.get(&region).is_some_and(|from| k >= *from) {
                continue;
            }
            let inside = self.to_callee(p, site, fun);
            if !inside.is_some_and(|inside| exit.env.has(inside)) {
                self.drops(p, env);
            }
        }
        Ok(())
    }
    pub fn drops(&mut self, p: P, env: &mut Env) {
        if let Some(v) = env.get(p) {
            self.loses(v);
        }
        env.remove(p);
    }
    fn loses(&mut self, v: Value) {
        for list in self.mixed.lists(v) {
            if self.lost.insert(list) {
                self.is_other = true;
            }
        }
    }
    fn value_to_caller(&mut self, v: Value, site: &Site, before: &Env) -> Told<Value> {
        Ok(match v {
            Value::At(sym, k) | Value::Least(sym, k) if sym != NOTHING => {
                let Some((from, by)) = site.handed.as_ref().and_then(|handed| handed.syms.get(&sym)).copied() else {
                    return Ok(Value::Any);
                };
                if let Value::At(..) = v {
                    Value::at(from, by + k)
                } else {
                    Value::Least(from, by + k)
                }
            }
            Value::List(list) => match self.list_to_caller(list, site) {
                Some(list) => Value::List(list),
                None => self.mixed.mix(self.all, self.places, &[v]),
            },
            Value::In(p) => match self.to_caller(p, site) {
                Some(p) => return self.look(site.from, before, p),
                None => Value::Any,
            },
            v => v,
        })
    }
    fn list_to_caller(&self, list: L, site: &Site) -> Option<L> {
        match self.places.kind(list) {
            ListKind::Object(_) => Some(list),
            ListKind::Handed => site.handed.as_ref()?.lists.iter().find(|(own, _)| *own == list).map(|(_, l)| *l),
            ListKind::Made => None,
        }
    }
    /// The same place, as the caller calls it. Nothing for one that only the function has.
    pub fn to_caller(&mut self, p: P, site: &Site) -> Option<P> {
        let (list, from, key) = match self.places.place(p) {
            Place::Variable(_) => return Some(p).filter(|p| !self.places.is_helper(*p)),
            Place::Entry { list, from, key } => (list, from, key),
        };
        let list = self.list_to_caller(list, site)?;
        match key {
            Key::Of(own) => {
                let own = self.list_to_caller(own, site)?;
                Some(self.places.entry(list, NOTHING, Key::Of(own)))
            }
            Key::Number(bits) if from != NOTHING => {
                let (from, by) = *site.handed.as_ref()?.syms.get(&from)?;
                Some(self.places.entry(list, from, Key::number(by + f64::from_bits(bits))))
            }
            key => Some(self.places.entry(list, NOTHING, key)),
        }
    }
    pub fn to_callee(&mut self, p: P, site: &Site, fun: Fun) -> Option<P> {
        let (list, sym, key) = match self.places.place(p) {
            Place::Variable(_) => return Some(p).filter(|p| !self.places.is_helper(*p)),
            Place::Entry { list, from, key } => (list, from, key),
        };
        let handed = site.handed.as_ref()?;
        let inside = |list: L| handed.lists.iter().find(|(_, theirs)| *theirs == list).map(|(own, _)| *own);
        let list = inside(list).or_else(|| self.places.object_of(list).map(|_| list))?;
        let k = match key {
            Key::Of(theirs) => {
                let own = inside(theirs)?;
                return Some(self.places.entry(list, NOTHING, Key::Of(own)));
            }
            Key::Text(_) => return Some(self.places.entry(list, NOTHING, key)),
            Key::Number(bits) => f64::from_bits(bits),
        };
        let own = *self.uses[fun].get(list)?;
        if own == NOTHING {
            return if sym == NOTHING { Some(self.places.entry(list, NOTHING, key)) } else { None };
        }
        let (from, by) = *handed.syms.get(&own)?;
        if from == sym {
            Some(self.places.entry(list, own, Key::number(k - by)))
        } else {
            None
        }
    }

    /// What a function finds when it begins, from all places that call it
    pub fn entry_of(&mut self, fun: Fun) -> Told<Env> {
        let found = self.sites.get(fun).into_iter().flat_map(|all| all.iter());
        let (keys, sites): (Vec<CallKey>, Vec<Site>) = found.map(|(key, site)| (key, site.clone())).unzip();
        let mut begins = Beginning::default();
        // Always in the same order, since the first one of several that move alike gives them its name.
        for name in self.written.keys().collect::<Vec<u32>>() {
            let p = self.places.variable(self.all, name);
            if !self.start.is_shared(name) && !self.places.is_helper(p) {
                self.begins_with(fun, p, &vec![Some(p); sites.len()], &sites, &mut begins)?;
            }
        }
        let mut named: Several<P> = Several::default();
        for p in sites.iter().flat_map(|s| s.env.places()).chain(self.asked[fun].iter().copied()) {
            let is_named = |(list, _, key)| self.places.object_of(list).is_some() && matches!(key, Key::Text(_));
            if self.places.entry_of(p).is_some_and(is_named) {
                named.add(p);
            }
        }
        let mut named: Vec<(Vec<u16>, P)> = named.keys().map(|p| (self.places.text(self.all, p), p)).collect();
        named.sort();
        for (_, p) in named {
            self.begins_with(fun, p, &vec![Some(p); sites.len()], &sites, &mut begins)?;
        }
        while let Some(list) = begins.todo.pop() {
            self.looks_inside(fun, list, &sites, &mut begins)?;
        }
        let handed: Vec<Rc<Handed>> = (0..sites.len()).map(|n| Rc::new(handed_by(n, &begins))).collect();
        let theirs = |n: usize| Site { handed: Some(handed[n].clone()), ..sites[n].clone() };
        let theirs: Vec<Site> = (0..sites.len()).map(theirs).collect();
        let mut n = 0;
        while let Some((list, from)) = self.uses[fun].nth(n).map(|(list, from)| (list, *from)) {
            n += 1;
            self.begins_with_numbered(fun, (list, from), &theirs, &mut begins)?;
        }
        for (n, key) in keys.iter().enumerate() {
            let now = Handed { lists: handed[n].lists.clone(), ..handed_by(n, &begins) };
            if let Some(site) = self.sites.get_mut(fun).and_then(|all| all.get_mut(*key)) {
                site.handed = Some(Rc::new(now));
            }
        }
        self.holders[fun] = begins.leaders.iter().map(|one| (one.name, one.place)).collect();
        for Leader { name, all, .. } in &begins.leaders {
            // A caller of which nothing is known yet says nothing: it is looked at again in the next round.
            let known = |from: S| self.lowest.get(&from).copied().unwrap_or(f64::INFINITY);
            let lowest = |from: S| if from == NOTHING { 0.0 } else { known(from) };
            let least = all.iter().fold(f64::INFINITY, |known, (from, k)| least(known, lowest(*from) + k));
            if least == known(*name) {
                continue;
            }
            self.is_news = true;
            // In a function that calls itself from further down it gets less each time.
            self.lowest.insert(*name, if self.round > ROUNDS / 2 { f64::NEG_INFINITY } else { least });
        }
        Ok(begins.env)
    }
    /// What lies in a list that the callers handed over, and what maps have for it
    fn looks_inside(&mut self, fun: Fun, list: L, sites: &[Site], begins: &mut Beginning) -> Told<()> {
        let theirs = begins.lists.get(list).cloned().unwrap_or_default();
        let (mut keys, mut maps) = (Several::default(), Several::default());
        for (s, their) in sites.iter().zip(&theirs) {
            for p in s.env.places() {
                match self.places.entry_of(p) {
                    Some((of, NOTHING, key @ (Key::Number(_) | Key::Text(_)))) if of == *their => keys.add(key),
                    Some((map, _, Key::Of(of))) if of == *their && self.places.object_of(map).is_some() => {
                        maps.add(map)
                    }
                    _ => (),
                }
            }
        }
        for key in keys.keys() {
            let p = self.places.entry(list, NOTHING, key);
            let those: Vec<Option<P>> = theirs.iter().map(|of| Some(self.places.entry(*of, NOTHING, key))).collect();
            self.begins_with(fun, p, &those, sites, begins)?;
        }
        for map in maps.keys() {
            let p = self.places.entry(map, NOTHING, Key::Of(list));
            let those = theirs.iter().map(|of| Some(self.places.entry(map, NOTHING, Key::Of(*of)))).collect::<Vec<_>>();
            self.begins_with(fun, p, &those, sites, begins)?;
        }
        Ok(())
    }
    /// The places with a number that a function asks for in one of its lists
    fn begins_with_numbered(
        &mut self,
        fun: Fun,
        (list, from): (L, S),
        sites: &[Site],
        begins: &mut Beginning,
    ) -> Told<()> {
        let mut theirs = Vec::with_capacity(sites.len());
        for s in sites {
            let base = s.handed.as_ref().and_then(|handed| handed.syms.get(&from)).copied();
            if from != NOTHING && base.is_none() {
                return Ok(());
            }
            // No caller knows a list that the function makes itself.
            theirs.push((self.list_to_caller(list, s), base.unwrap_or((NOTHING, 0.0))));
        }
        for (s, (their, (from, _))) in sites.iter().zip(&theirs) {
            if let Some(their) = their {
                self.uses_list(s.from, *their, *from, None)?;
            }
        }
        let numbers =
            self.asked[fun].iter().filter_map(|p| self.places.numbered(*p).map(|(region, k)| (region, k, *p)));
        let mut numbers: Vec<(f64, P)> =
            numbers.filter(|(region, ..)| *region == (list, from)).map(|(_, k, p)| (k, p)).collect();
        numbers.sort_by(|a, b| a.0.total_cmp(&b.0));
        for (k, p) in numbers {
            let of = |(their, (from, by)): &(Option<L>, (S, f64))| {
                their.map(|their| self.places.entry(their, *from, Key::number(k + by)))
            };
            let those: Vec<Option<P>> = theirs.iter().map(of).collect();
            self.begins_with(fun, p, &those, sites, begins)?;
        }
        Ok(())
    }
    /// `those`: what each caller calls the place
    fn begins_with(&mut self, fun: Fun, p: P, those: &[Option<P>], sites: &[Site], begins: &mut Beginning) -> Told<()> {
        if !begins.seen.insert(p) {
            return Ok(());
        }
        let mut values = Vec::with_capacity(sites.len());
        for (s, their) in sites.iter().zip(those) {
            values.push(match their {
                Some(their) => self.look(s.from, &s.env, *their)?,
                None => Value::Any,
            });
        }
        let v = self.common(fun, p, &values, begins)?;
        if !matches!(v, Value::In(same) if same == p) {
            begins.env.set(p, v);
        }
        Ok(())
    }
    /// What a place holds when a function begins, from what all callers have there.
    ///
    /// When another caller says otherwise, all that was worked out with the first value is wrong. So what was learned
    /// is kept, and all begins again with it: a number is the same each time, or moves as another one does, or is
    /// anything.
    fn common(&mut self, fun: Fun, p: P, values: &[Value], begins: &mut Beginning) -> Told<Value> {
        let key = (fun, p);
        let known = self.kinds.get(&key).cloned().unwrap_or_default();
        let anything = Value::In(p);
        if known.sort == Sort::Mixed {
            let lists = values.iter().flat_map(|v| self.mixed.lists(*v)).chain(known.lists).collect();
            return Ok(self.mixed.of(self.all, self.places, lists));
        }
        if values.iter().any(|v| v.is_list()) {
            return self.common_list(key, values, known, begins);
        }
        if known.sort == Sort::Any {
            return Ok(anything);
        }
        let is_bound = values.iter().all(|v| v.is_bound());
        if known.sort == Sort::Least || is_bound && values.iter().any(|v| matches!(v, Value::Least(..))) {
            if known.sort != Sort::Least {
                self.learn(key, &known, Sort::Least, None);
            }
            if is_bound {
                let all: Vec<(S, f64)> = values.iter().filter_map(|v| v.count()).collect();
                let has_same = |of: &[(S, f64)]| all.iter().zip(of).all(|(a, b)| a.0 == b.0);
                let numbers = vec![(NOTHING, 0.0); all.len()];
                let mut leaders = begins.leaders.iter().map(|one| (one.name, &one.all)).chain([(NOTHING, &numbers)]);
                let leader = leaders.find(|(_, of)| has_same(of));
                if let Some((name, of)) = leader {
                    let by = all.iter().zip(of).fold(f64::INFINITY, |known, (a, b)| least(known, a.1 - b.1));
                    return Ok(Value::Least(name, by));
                }
            }
            self.learn(key, &known, Sort::Any, None);
            return Ok(anything);
        }
        if !values.iter().all(|v| v.is_at()) {
            let first = values[0];
            let is_same = known.sort == Sort::Same;
            if is_same && first.is_constant() && values.iter().all(|v| self.mixed.is_equal(*v, first)) {
                return Ok(first);
            }
            // Also what nobody wrote yet: the same as before
            if !is_same || values.iter().any(|v| v.is_constant() || matches!(v, Value::At(..))) {
                self.learn(key, &known, Sort::Any, None);
            }
            return Ok(anything);
        }
        let all: Vec<(S, f64)> = values.iter().filter_map(|v| v.count()).collect();
        if known.sort == Sort::Same {
            if all.iter().all(|(sym, k)| *sym == NOTHING && is_same_number(*k, all[0].1)) {
                return Ok(values[0]);
            }
            self.learn(key, &known, Sort::Moves, None);
        }
        // One that is always as far from another one is counted from that.
        let mut apart = known.apart.clone();
        for Leader { name, all: of, .. } in &begins.leaders {
            if known.leader.is_some_and(|leader| leader != *name) || apart.contains(name) {
                continue;
            }
            let by = all[0].1 - of[0].1;
            if all.iter().zip(of).all(|(a, b)| a.0 == b.0 && is_same_number(b.1 + by, a.1)) {
                self.keep_apart(key, apart);
                if known.leader.is_none() {
                    self.learn(key, &self.kinds[&key].clone(), Sort::Moves, Some(*name));
                }
                return Ok(Value::at(*name, by));
            }
            Rc::make_mut(&mut apart).insert(*name);
        }
        self.keep_apart(key, apart);
        let name = self.places.name_in(self.all, (fun, self.bodies[fun].id), p);
        if known.leader != Some(name) {
            self.learn(key, &self.kinds[&key].clone(), Sort::Moves, Some(name));
        }
        begins.leaders.push(Leader { name, all, place: p });
        Ok(Value::at(name, 0.0))
    }
    fn learn(&mut self, key: (Fun, P), known: &Learned, sort: Sort, leader: Option<S>) {
        self.kinds.insert(key, Learned { sort, leader, ..known.clone() });
        self.is_other = true;
    }
    fn keep_apart(&mut self, key: (Fun, P), apart: Rc<HashSet<S>>) {
        if let Some(known) = self.kinds.get_mut(&key) {
            known.apart = apart;
        }
    }
    fn common_list(&mut self, key: (Fun, P), values: &[Value], known: Learned, begins: &mut Beginning) -> Told<Value> {
        let theirs: Vec<L> =
            values.iter().filter_map(|v| if let Value::List(l) = v { Some(*l) } else { None }).collect();
        if theirs.len() < values.len() {
            return Ok(self.mix(key, values, known));
        }
        let first = theirs[0];
        let is_same = self.places.object_of(first).is_some() && theirs.iter().all(|list| *list == first);
        if known.sort == Sort::Same && is_same {
            return Ok(Value::List(first));
        }
        if known.sort != Sort::Handed {
            self.learn(key, &known, Sort::Handed, None);
        }
        if let Some((list, _)) = begins.lists.iter().find(|(_, all)| **all == theirs) {
            return Ok(Value::List(list));
        }
        // Two names for what is one list for one of the callers.
        if begins.lists.iter().any(|(_, all)| all.iter().zip(&theirs).any(|(a, b)| a == b)) {
            return Ok(self.mix(key, values, known));
        }
        let name = self.places.name_in(self.all, (key.0, self.bodies[key.0].id), key.1);
        if self.all.texts.length(name) + 1 > LONGEST {
            return Err(Stop::GivenUp);
        }
        let list = self.places.handed(self.all, name);
        if self.open.contains(&list) {
            let other = theirs.iter().find(|list| !self.open.contains(list));
            return Err(Stop::Open(vec![*other.unwrap_or(&list)]));
        }
        begins.lists.set(list, theirs);
        begins.todo.push(list);
        Ok(Value::List(list))
    }
    fn mix(&mut self, key: (Fun, P), values: &[Value], known: Learned) -> Value {
        let v = self.mixed.mix(self.all, self.places, values);
        self.kinds.insert(key, Learned { sort: Sort::Mixed, lists: self.mixed.lists(v), ..known });
        self.is_other = true;
        v
    }
}
fn handed_by(n: usize, begins: &Beginning) -> Handed {
    Handed {
        syms: begins.leaders.iter().map(|one| (one.name, one.all[n])).collect(),
        lists: begins.lists.iter().map(|(list, theirs)| (list, theirs[n])).collect(),
    }
}
/// As `Object.is` has it: 0 and -0 are two numbers.
fn is_same_number(a: f64, b: f64) -> bool {
    a.to_bits() == b.to_bits() || a.is_nan() && b.is_nan()
}
