//! What a formula is, from what is known of the places in it.

use super::values::{key_from, Env, Fun, Key, ListKind, New, Place, Value, L, MAIN, NOTHING, P, S};
use super::{Frames, Site, Stop, Told};
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::value::Val;
use std::collections::HashSet;

const MOST_PASSED: f64 = 64.0;
/// A formula with fewer parts is worked out again where it stands twice.
const SMALL: u64 = 64;

/// What an interpreter began with, as far as that is known
pub trait Start {
    fn variable(&mut self, all: &mut Formulas, name: u32) -> Option<Found>;
    /// `key`: a text or a number
    fn entry(&mut self, all: &mut Formulas, object: u32, key: Val) -> Option<Found>;
    /// The object that a name stands for, if only the interpreter has it
    fn object(&mut self, all: &mut Formulas, name: u32) -> Option<u32>;
    /// All objects that can be found from this one, and it itself
    fn reached_from(&mut self, all: &mut Formulas, object: u32) -> Vec<u32>;
    /// A map in which nothing was
    fn is_map(&mut self, object: u32) -> bool;
    /// Other runs of the interpreter use this variable as well.
    fn is_shared(&self, name: u32) -> bool;
}
/// What lay in a place when the program began: an object that only the interpreter has, or a value
#[derive(Clone, Copy, Default, Debug)]
pub struct Found {
    pub object: Option<u32>,
    /// It came in there.
    pub is_taken: bool,
    pub value: Option<Val>,
    /// The code of the page put it there.
    pub is_said: bool,
    /// No other run can begin with something else.
    pub is_sure: bool,
    /// A number that came in, so another run can bring another one
    pub is_given: bool,
}

fn says_how_it_is(kind: Kind) -> bool {
    kind == Kind::TYPEOF || is_equality(kind) || kind == Kind::NOT || kind == Kind::BOOL
}
fn is_equality(kind: Kind) -> bool {
    [Kind::SAME, Kind::NOT_SAME, Kind::EQUAL, Kind::NOT_EQUAL].contains(&kind)
}
fn is_no(kind: Kind) -> bool {
    kind == Kind::NOT_SAME || kind == Kind::NOT_EQUAL
}
/// How a question about which one is larger is answered, or nothing for another one
fn ordered(kind: Kind, a: f64, b: f64) -> Option<bool> {
    Some(match kind {
        Kind::LESS => a < b,
        Kind::MORE => a > b,
        Kind::AT_MOST => a <= b,
        Kind::AT_LEAST => a >= b,
        _ => return None,
    })
}

impl Frames<'_> {
    // ---- What the interpreter began with
    /// `is_asked`: all callers were asked already what a function finds there.
    pub fn at_start(&mut self, p: P, is_main: bool, is_asked: bool) -> Told<Value> {
        let (list, key) = match self.places.place(p) {
            Place::Variable(name) => {
                if self.start.is_shared(name) {
                    return Ok(Value::Any);
                }
                let is_same = !self.written.has(name);
                if !is_main && !is_same {
                    return Ok(Value::In(p));
                }
                return Ok(match self.found_at_start(p) {
                    Some(found) if found.object.is_some() => {
                        let root = self.all.make_as(Kind::VAR, &[Item::Value(Val::Text(name))]);
                        self.list_of(found, Some(p), Some(root))
                    }
                    Some(Found { value: Some(v), is_said, is_sure, .. }) if !is_same => {
                        self.taken_as(p, v, is_said, is_sure)
                    }
                    _ => Value::In(p),
                });
            }
            Place::Entry { list, key, .. } => (list, key),
        };
        match self.places.kind(list) {
            ListKind::Made => return self.unset(list, key),
            ListKind::Handed => return Ok(Value::In(p)),
            ListKind::Object(_) => (),
        }
        let found = self.found_at_start(p);
        let is_written = self.is_written.contains(&list);
        let object = found.and_then(|found| found.object);
        if !is_main && is_written {
            // The function wanted to know and nobody could tell, so this list would have two names.
            if let Some(object) = object.filter(|_| is_asked) {
                return Err(Stop::Open(vec![self.places.object(self.all, object)]));
            }
            return Ok(Value::In(p));
        }
        let Some(found) = found else { return Ok(Value::In(p)) };
        if object.is_some() {
            let root = self.roots.get(&list).copied().map(|root| self.cell(root, key));
            return Ok(self.list_of(found, Some(p), root));
        }
        // Only of a list that the program writes to: any other can hold what it works with.
        Ok(match found.value {
            Some(v) if found.is_said || is_written => self.taken_as(p, v, found.is_said, found.is_sure),
            _ => Value::In(p),
        })
    }
    pub fn cell(&mut self, list: F, key: Key) -> F {
        let key = self.places.key_of(self.all, key);
        self.all.make_as(Kind::CELL, &[Item::Formula(list), Item::Formula(key)])
    }
    /// What a place of a new list, object or map holds that nobody wrote to
    pub fn unset(&mut self, list: L, key: Key) -> Told<Value> {
        let nothing = Value::Constant(self.nothing);
        let made = self.made.get(&list).copied();
        match (made, key) {
            (Some(New::Array(length)), Key::Text(text)) if text == self.places.length => Ok(Value::Number(length)),
            (Some(New::Map), Key::Of(_)) => Ok(nothing),
            (Some(made), Key::Text(text)) => match made.inherits(&self.all.written(text)) {
                Some(false) => Ok(nothing),
                _ => Err(Stop::Open(vec![list])), // Something may be found in what it inherits from.
            },
            (Some(New::Array(_) | New::Object), _) => Ok(nothing),
            _ => Err(Stop::Open(vec![list])),
        }
    }
    /// What the recorded run found. Another run can bring another number in, but that does not hold for one that names
    /// a place in the memory of the interpreter: it is taken for granted there.
    fn found_at_start(&mut self, p: P) -> Option<Found> {
        self.any_at_start(p).filter(|found| !found.is_given || self.addresses.contains(&p))
    }
    fn any_at_start(&mut self, p: P) -> Option<Found> {
        match self.places.place(p) {
            Place::Variable(name) => self.start.variable(self.all, name),
            Place::Entry { list, from, key } => {
                let object = self.places.object_of(list).filter(|_| from == NOTHING)?;
                let key = match key {
                    Key::Number(bits) => Val::Number(f64::from_bits(bits)),
                    Key::Text(text) => Val::Text(text),
                    Key::Of(_) => return None,
                };
                self.start.entry(self.all, object, key)
            }
        }
    }
    fn taken_as(&mut self, p: P, v: Val, is_said: bool, is_sure: bool) -> Value {
        if !is_sure {
            self.taken.set(p, is_said);
        }
        Value::of(self.all, v)
    }
    fn list_of(&mut self, found: Found, p: Option<P>, root: Option<F>) -> Value {
        let Some(object) = found.object else { return Value::Any };
        let list = self.places.object(self.all, object);
        let is_open = self.open.contains(&list);
        if let Some(p) = p.filter(|_| found.is_taken && !is_open) {
            self.taken.set(p, false);
        }
        if let Some(root) = root {
            // `current = [1, 2]` is another list later: then this one has no name but what it was when the program
            // began.
            let is_same = p.is_none_or(|p| !self.is_moving(p));
            if !self.roots.contains_key(&list) || is_same && !self.fixed_roots.contains(&list) {
                self.roots.insert(list, root);
            }
            let holder = p.and_then(|p| self.places.list_with(p));
            if is_same && holder.is_none_or(|holder| self.fixed_roots.contains(&holder)) {
                self.fixed_roots.insert(list);
            }
        }
        if is_open {
            Value::Any
        } else {
            Value::List(list)
        }
    }
    pub fn is_moving(&self, p: P) -> bool {
        match self.places.place(p) {
            Place::Variable(name) => self.written.has(name),
            Place::Entry { list, .. } => self.places.object_of(list).is_none() || self.is_written.contains(&list),
        }
    }
    pub fn look(&mut self, fun: Fun, env: &Env, p: P) -> Told<Value> {
        self.look_as(fun, env, p, true)
    }
    /// `is_asked`: the function wants to know what was there when it began.
    pub fn look_as(&mut self, fun: Fun, env: &Env, p: P, is_asked: bool) -> Told<Value> {
        if let Some(v) = env.get(p) {
            return Ok(v);
        }
        if self.places.numbered(p).is_some_and(|(region, k)| k >= env.beyond(region)) {
            if self.lost.is_empty() {
                return Ok(Value::Any);
            }
            let lost = self.lost.iter().copied().collect();
            return Ok(self.mixed.of(self.all, self.places, lost));
        }
        if is_asked && fun != MAIN && self.places.entry_of(p).is_some() && self.asked[fun].insert(p) {
            self.is_other = true;
        }
        let was_asked = self.was_asked[fun].contains(&p);
        self.at_start(p, fun == MAIN, was_asked)
    }

    // ---- Formulas
    /// The name of a variable, if it is one
    pub fn variable(&self, f: F) -> Option<u32> {
        match self.all.item(f, 0) {
            Some(Item::Value(Val::Text(name))) if self.all.is(f, Kind::VAR) => Some(name),
            _ => None,
        }
    }
    /// The place that a formula names, or nothing if it is none of ours
    pub fn place_of(&mut self, f: F, fun: Fun, env: &Env) -> Told<Option<P>> {
        if let Some(name) = self.variable(f) {
            return Ok(if self.start.is_shared(name) { None } else { Some(self.places.variable(self.all, name)) });
        }
        let (true, Some(holder), Some(key)) = (self.all.is(f, Kind::CELL), self.all.part(f, 0), self.all.part(f, 1))
        else {
            return Ok(None);
        };
        let Value::List(list) = self.value(holder, fun, env)? else { return Ok(None) };
        let v = self.value(key, fun, env)?;
        if let Some(key) = key_from(self.all, v) {
            if let Some(k) = key.as_number() {
                self.uses_list(fun, list, NOTHING, Some(k))?;
            }
            return Ok(Some(self.places.entry(list, NOTHING, key)));
        }
        let Value::At(from, k) = v else {
            let places = self.given_in(key, fun, env)?;
            return Err(if places.is_empty() { Stop::Open(vec![list]) } else { Stop::Addresses(places) });
        };
        self.uses_list(fun, list, from, Some(k))?;
        Ok(Some(self.places.entry(list, from, Key::number(k))))
    }
    /// The places where the values in it lay when the program began, as far as the code of the page put them there
    pub fn given_in(&mut self, f: F, fun: Fun, env: &Env) -> Told<Vec<P>> {
        let mut places = Vec::new();
        for g in self.all.walk(f) {
            if self.all.is(g, Kind::VAR) || self.all.is(g, Kind::CELL) {
                let v = self.value(g, fun, env)?;
                self.given_at(v, fun, &mut HashSet::new(), &mut places)?;
            }
        }
        Ok(places)
    }
    fn given_at(&mut self, v: Value, fun: Fun, seen: &mut HashSet<(Fun, P)>, out: &mut Vec<P>) -> Told<()> {
        let Value::In(p) = v else { return Ok(()) };
        if !seen.insert((fun, p)) {
            return Ok(());
        }
        if fun != MAIN {
            let sites: Vec<Site> =
                self.found.get(fun).into_iter().flat_map(|all| all.iter()).map(|(_, s)| s.clone()).collect();
            for site in sites {
                if let Some(theirs) = self.to_caller(p, &site) {
                    let v = self.look_as(site.from, &site.env, theirs, false)?;
                    self.given_at(v, site.from, seen, out)?;
                }
            }
            return Ok(());
        }
        if !self.addresses.contains(&p) && self.any_at_start(p).is_some_and(|found| found.is_given) {
            out.push(p);
        }
        Ok(())
    }
    /// Places of one list that are counted from different things could be the same one.
    pub fn uses_list(&mut self, fun: Fun, list: L, from: S, k: Option<f64>) -> Told<()> {
        match self.uses[fun].get(list) {
            Some(known) if *known == from => (),
            known => {
                if known.is_some() && self.is_known {
                    return Err(Stop::Open(vec![list]));
                }
                self.uses[fun].set(list, from);
                self.is_news = true;
            }
        }
        if let Some(k) = k {
            let highest = self.highest.entry((fun, (list, from))).or_insert(f64::NEG_INFINITY);
            if k <= *highest {
                return Ok(());
            }
            *highest = k;
            self.is_news = true;
        }
        Ok(())
    }

    /// What a formula is. While a large one is worked out, what its parts are is kept.
    pub fn value(&mut self, f: F, fun: Fun, env: &Env) -> Told<Value> {
        let is_large = self.all.size(f) > SMALL;
        if is_large {
            if let Some(v) = self.parts.get(&f) {
                return Ok(*v);
            }
        }
        self.level += 1;
        let v = self.value_of(f, fun, env);
        self.level -= 1;
        if self.level == 0 {
            self.parts.clear();
        } else if let (true, Ok(v)) = (is_large, &v) {
            self.parts.insert(f, *v);
        }
        v
    }
    /// While `work` is done nothing changes, so what is found of a part holds for all of it.
    pub fn at_once<T>(&mut self, work: impl FnOnce(&mut Self) -> Told<T>) -> Told<T> {
        self.level += 1;
        let done = work(self);
        self.level -= 1;
        if self.level == 0 {
            self.parts.clear();
        }
        done
    }
    fn value_of(&mut self, f: F, fun: Fun, env: &Env) -> Told<Value> {
        let kind = self.all.kind(f);
        match kind {
            Kind::NUM => {
                return Ok(self.all.as_number(f).map_or(Value::Constant(f), Value::Number));
            }
            Kind::OBJECT => {
                let Some(Item::Value(Val::Text(name))) = self.all.item(f, 0) else { return Ok(Value::Any) };
                let Some(object) = self.start.object(self.all, name) else { return Ok(Value::Any) };
                return Ok(self.list_of(Found { object: Some(object), ..Found::default() }, None, Some(f)));
            }
            Kind::VAR | Kind::CELL => {
                let v = self.read(f, fun, env)?;
                if let Value::Mixed(_) = v {
                    return Err(Stop::Open(self.mixed.lists(v)));
                }
                return Ok(v);
            }
            Kind::CHOICE => {
                let [test, yes, no] = [0, 1, 2].map(|n| self.all.part(f, n).unwrap_or(f));
                let asked = self.value(test, fun, env)?;
                if let Some(asked) = self.truth(asked) {
                    return self.value(if asked { yes } else { no }, fun, env);
                }
                self.is_data(yes, fun, env)?;
                self.is_data(no, fun, env)?;
                return Ok(Value::Any);
            }
            Kind::CALL if self.is_map(f, fun, env)? => return self.in_map(f, fun, env),
            _ => (),
        }
        if let Some(passed) = self.passed(f, fun, env)? {
            for g in passed {
                self.is_data(g, fun, env)?;
            }
            return Ok(Value::Any);
        }
        let parts: Vec<F> = self.all.parts(f).collect();
        let mut values = Vec::with_capacity(parts.len());
        for part in parts {
            values.push(self.value(part, fun, env)?);
        }
        // A question about a list tells nobody where it is. Anything else can hand it on.
        if !says_how_it_is(kind) {
            if let Some(Value::List(list)) = values.iter().find(|v| matches!(v, Value::List(_))) {
                return Err(Stop::Open(vec![*list]));
            }
        }
        let is_plain = kind.is_calculation() || says_how_it_is(kind);
        match values.as_slice() {
            [a, rest @ ..] if is_plain => Ok(self.calculated(kind, *a, rest.first().copied())),
            _ => Ok(Value::Any),
        }
    }
    fn read(&mut self, f: F, fun: Fun, env: &Env) -> Told<Value> {
        let Some(p) = self.place_of(f, fun, env)? else { return Ok(Value::Any) };
        if self.places.is_length(p) {
            let list = self.places.list_with(p);
            if list.is_some_and(|list| self.measured.insert(list)) {
                self.is_news = true;
            }
        }
        let v = self.look(fun, env, p)?;
        self.is_inside(p, fun, env)?;
        Ok(v)
    }
    /// Behind the end of a list is nothing, whatever was there before.
    fn is_inside(&mut self, p: P, fun: Fun, env: &Env) -> Told<()> {
        let Some(((list, from), k)) = self.places.numbered(p) else { return Ok(()) };
        if !self.measured.contains(&list) || !self.is_known {
            return Ok(());
        }
        match self.length_in(list, fun, env)? {
            Some((sym, length)) if sym == from && k < length => Ok(()),
            _ => Err(Stop::Open(vec![list])),
        }
    }
    /// How long a list is, or at least is
    pub fn length_in(&mut self, list: L, fun: Fun, env: &Env) -> Told<Option<(S, f64)>> {
        let place = self.places.length_of(list);
        let length = self.look(fun, env, place)?;
        Ok(if length.is_bound() { length.count() } else { None })
    }
    /// `f.apply(self, list)` with a list of the interpreter only passes on what is in it: [f, self, ...entries].
    pub fn passed(&mut self, f: F, fun: Fun, env: &Env) -> Told<Option<Vec<F>>> {
        if !self.all.is(f, Kind::CALL) || self.all.name(f, 0).as_deref() != Some("apply") {
            return Ok(None);
        }
        let parts: Vec<F> = self.all.parts(f).collect();
        let [callee, own, list] = parts[..] else { return Ok(None) };
        if self.all.items(f).len() != 4 || !self.is_named(list) {
            return Ok(None);
        }
        let Value::List(id) = self.value(list, fun, env)? else { return Ok(None) };
        let place = self.places.length_of(id);
        let Value::Number(length) = self.look(fun, env, place)? else { return Ok(None) };
        if length.is_nan() || length > MOST_PASSED {
            return Ok(None);
        }
        let entries = (0..length as usize).map(|n| self.cell(list, Key::number(n as f64)));
        Ok(Some([callee, own].into_iter().chain(entries).collect()))
    }
    fn is_named(&self, f: F) -> bool {
        self.all.is(f, Kind::VAR) || self.all.is(f, Kind::CELL)
    }
    /// Whether this only asks a map of the interpreter, `closures.get(f)`, or puts something into it
    pub fn is_map(&mut self, f: F, fun: Fun, env: &Env) -> Told<bool> {
        let count = self.all.items(f).len();
        let is_one = match self.all.name(f, 0).as_deref() {
            Some("get") => count == 3,
            Some("set") => count == 4,
            _ => false,
        };
        let map = self.all.part(f, 1).filter(|map| is_one && (self.is_named(*map) || self.all.is(*map, Kind::OBJECT)));
        let Some(map) = map else { return Ok(false) };
        let Value::List(list) = self.value(map, fun, env)? else { return Ok(false) };
        Ok(match self.places.object_of(list) {
            Some(object) => self.start.is_map(object),
            None => self.made.get(&list) == Some(&New::Map),
        })
    }
    pub fn entry_of_map(&mut self, map: F, key: F, fun: Fun, env: &Env) -> Told<Option<P>> {
        let Value::List(key) = self.value(key, fun, env)? else { return Ok(None) };
        let Value::List(map) = self.value(map, fun, env)? else { return Ok(None) };
        Ok(Some(self.places.entry(map, NOTHING, Key::Of(key))))
    }
    fn in_map(&mut self, f: F, fun: Fun, env: &Env) -> Told<Value> {
        let [map, key] = [1, 2].map(|n| self.all.part(f, n).unwrap_or(f));
        let holder = self.value(map, fun, env)?;
        let place = self.entry_of_map(map, key, fun, env)?;
        if let Some(put) = self.all.part(f, 3) {
            let v = self.value(put, fun, env)?;
            return match (place, v, holder) {
                (Some(_), ..) => Ok(holder),
                // Somebody can find it with what is not followed.
                (None, Value::List(list), _) | (None, _, Value::List(list)) => Err(Stop::Open(vec![list])),
                _ => Err(Stop::GivenUp),
            };
        }
        match place {
            Some(place) => self.look(fun, env, place),
            // Every entry was put there with a function or a list that never went anywhere else, so this is none of
            // them.
            None => Ok(Value::Constant(self.nothing)),
        }
    }
    fn plain(&self, v: Value) -> Option<Val> {
        match v {
            Value::Number(n) => Some(Val::Number(n)),
            Value::Constant(f) => match self.all.value(f) {
                Some(Item::Value(v)) if !v.is_ref() => Some(v),
                _ => None,
            },
            _ => None,
        }
    }
    fn calculated(&mut self, kind: Kind, a: Value, b: Option<Value>) -> Value {
        if a.is_constant() && b.is_none_or(Value::is_constant) {
            let values: Option<Vec<Val>> = [Some(a), b].into_iter().flatten().map(|v| self.plain(v)).collect();
            let v =
                values.filter(|_| kind.is_calculation()).and_then(|all| self.all.calculated(kind.name(), &all, &[]));
            return v.map_or(Value::Any, |v| Value::of(self.all, v));
        }
        if matches!(a, Value::List(_)) || matches!(b, Some(Value::List(_))) {
            return self.about_lists(kind, a, b);
        }
        let answer = |is: bool, all: &mut crate::formula::Formulas| Value::of(all, Val::Bool(is));
        let Some(b) = b else {
            return match (kind, self.truth(a)) {
                (Kind::NOT, Some(truth)) => answer(!truth, self.all),
                (Kind::BOOL, Some(truth)) => answer(truth, self.all),
                (Kind::NUMBER, _) if matches!(a, Value::At(..)) => a,
                _ => Value::Any,
            };
        };
        let (Some((x, k)), Some((y, l))) = (a.count(), b.count()) else { return Value::Any };
        let is_least = [a, b].map(|v| matches!(v, Value::Least(..)));
        if is_least[0] != is_least[1] {
            return self.about_length(kind, (x, k), (y, l), is_least[0]);
        }
        if is_least[0] {
            return Value::Any;
        }
        match kind {
            Kind::ADD if x == NOTHING || y == NOTHING => return Value::at(if x == NOTHING { y } else { x }, k + l),
            Kind::SUBTRACT if y == NOTHING => return Value::at(x, k - l),
            Kind::SUBTRACT if x == y => return Value::Number(k - l),
            _ => (),
        }
        if ordered(kind, 0.0, 0.0).is_none() && !is_equality(kind) {
            return Value::Any;
        }
        if x == y {
            return answer(ordered(kind, k, l).unwrap_or((k == l) != is_no(kind)), self.all);
        }
        if x != NOTHING && y != NOTHING {
            return Value::Any;
        }
        // One is an address: it is at least so much.
        let (from, by, other) = if x != NOTHING { (x, k, l) } else { (y, l, k) };
        let least = self.least_of(from, by);
        if least.is_nan() || other.is_nan() || least <= other {
            return Value::Any;
        }
        let [a, b] = [x, y].map(|sym| f64::from(u8::from(sym != NOTHING)));
        answer(ordered(kind, a, b).unwrap_or(is_no(kind)), self.all)
    }
    fn about_length(&mut self, kind: Kind, a: (S, f64), b: (S, f64), is_first: bool) -> Value {
        let ((from, least), (other, k)) = if is_first { (a, b) } else { (b, a) };
        if kind == Kind::ADD && other == NOTHING {
            return Value::Least(from, least + k);
        }
        if ordered(kind, 0.0, 0.0).is_none() || from != other {
            return Value::Any;
        }
        let is_more = matches!(kind, Kind::MORE | Kind::AT_LEAST) == is_first;
        let is_strict = matches!(kind, Kind::MORE | Kind::LESS);
        let is_told = if is_strict == is_more { least > k } else { least >= k };
        if is_told {
            Value::of(self.all, Val::Bool(is_more))
        } else {
            Value::Any
        }
    }
    fn about_lists(&mut self, kind: Kind, a: Value, b: Option<Value>) -> Value {
        let answer = |is: bool, all: &mut crate::formula::Formulas| Value::of(all, Val::Bool(is));
        match (kind, a) {
            (Kind::TYPEOF, Value::List(list)) => {
                let Some(made) = self.made.get(&list).filter(|_| self.places.is_made(list)) else { return Value::Any };
                let what = self.all.word(if *made == New::Function { "function" } else { "object" });
                return Value::of(self.all, Val::Text(what));
            }
            (Kind::NOT | Kind::BOOL, _) => return answer(kind == Kind::BOOL, self.all),
            _ => (),
        }
        let Some(b) = b.filter(|_| is_equality(kind)) else { return Value::Any };
        if let (Value::List(a), Value::List(b)) = (a, b) {
            if a == b {
                return answer(!is_no(kind), self.all);
            }
            let is_handed = [a, b].iter().any(|list| self.places.kind(*list) == ListKind::Handed);
            return if is_handed { Value::Any } else { answer(is_no(kind), self.all) };
        }
        let other = if matches!(a, Value::List(_)) { b } else { a };
        let is_plain = match other {
            Value::Number(_) => true,
            Value::Constant(f) => match self.all.value(f) {
                Some(Item::Value(v)) => v.is_nothing() || matches!(v, Val::Bool(_)),
                other => matches!(other, Some(Item::BigInt(_))),
            },
            _ => false,
        };
        if is_plain {
            answer(is_no(kind), self.all)
        } else {
            Value::Any
        }
    }
    fn least_of(&self, from: S, k: f64) -> f64 {
        self.lowest.get(&from).copied().unwrap_or(f64::NEG_INFINITY) + k
    }
    pub fn truth(&self, v: Value) -> Option<bool> {
        match v {
            Value::List(_) => Some(true),
            Value::Number(n) => Some(n != 0.0 && !n.is_nan()),
            Value::Constant(f) => match self.all.value(f)? {
                Item::Value(v) => Some(self.all.texts.truth(v)),
                Item::BigInt(_) => None,
                Item::Formula(_) => None,
            },
            Value::At(from, k) if self.least_of(from, k) > 0.0 => Some(true),
            _ => None,
        }
    }
    /// Something is handed on that may not be one of our lists.
    pub fn is_data(&mut self, f: F, fun: Fun, env: &Env) -> Told<Value> {
        match self.value(f, fun, env)? {
            Value::List(list) => Err(Stop::Open(vec![list])),
            v => Ok(v),
        }
    }
}
