//! Values that a script gives names to and never changes: src/own-constants.js.

use super::given::Given;
use super::node::{Kind, Op, N, NONE};
use super::place::{Holder, Key, Place, Set, Table, GLOBAL};
use super::state::State;
use super::ways::{named, Named, Site, Writers};
use super::words::{What, Word};
use crate::value::Val;

const LOOKS: &str = "freeze seal keys values entries hasOwnProperty getOwnPropertyNames isArray isFrozen";
const MOST: usize = 100_000; // Objects that are kept for one name, or for one place that makes them
const NEVER: u64 = u64::MAX;

fn is_plain(v: Val) -> bool {
    matches!(v, Val::Number(_) | Val::Text(_) | Val::Bool(_))
}
/// An object or a list, and no other thing
fn object(s: &State, v: Val) -> Option<Holder> {
    s.object(v).filter(|o| matches!(o.what, What::Object | What::Array)).map(|o| o.id)
}
fn scope(s: &State, v: Val) -> Option<Holder> {
    s.object(v).filter(|o| o.what == What::Scope).map(|o| o.id)
}

/// When each object was written and handed on for the last time, one more than the step. 0 in the first stands for an
/// object that nobody knows.
#[derive(Default)]
struct Times(Vec<(u64, u64)>);
impl Times {
    fn know(&mut self, id: Holder) -> &mut (u64, u64) {
        let at = id as usize;
        if at >= self.0.len() {
            self.0.resize((at + 1).max(self.0.len() * 2), (0, 0));
        }
        let one = &mut self.0[at];
        one.0 = one.0.max(1);
        one
    }
    fn wrote(&mut self, id: Holder, step: u64) {
        self.know(id).0 = step + 1;
    }
    fn handed(&mut self, id: Holder, step: u64) {
        let one = self.know(id);
        one.1 = one.1.max(step + 1);
    }
    fn never(&mut self, id: Holder) {
        self.know(id).1 = NEVER;
    }
}

/// Places of the code that write the same field or the same variable, and the objects that were seen there
struct Doubt {
    waiting: Vec<Option<Site>>, // None never runs
    is_open: bool,              // One of them hung on a branch
    ids: Set<Holder>,
    is_over: bool,
}
impl Doubt {
    fn new(writers: &[Option<Site>]) -> Self {
        Doubt { waiting: writers.to_vec(), is_open: false, ids: Set::default(), is_over: false }
    }
    fn ran(&mut self, site: Option<Site>) -> bool {
        let before = self.waiting.len();
        if site.is_some() {
            self.waiting.retain(|one| *one != site);
        }
        self.waiting.len() < before
    }
    fn see(&mut self, id: Holder, objects: &mut Times) {
        if self.is_over {
            objects.never(id);
        } else {
            self.ids.insert(id);
        }
        self.is_over |= self.ids.len() > MOST;
        if self.is_over {
            self.ids.drain().for_each(|id| objects.never(id));
        }
    }
}

pub struct OwnConstants {
    objects: Times,
    places: Table<Place, bool>, // Variable -> whether it was written once, with a plain value
    order: Vec<Place>,
    changing: Set<Place>, // Variables that V8 did not read as a `const`
    now: Option<Site>,
    name: u32, // Of the bytecode that runs
    doubts: Vec<Doubt>,
    fields: Table<Named, u32>,   // Name -> its doubt
    variables: Table<Site, u32>, // Bytecode that reads or writes one -> its doubt
    filled: Set<Holder>, // Objects and lists that had something in them from the beginning, and those inside of them
    is_lost: bool,
    made: Table<Option<Site>, Option<Vec<Holder>>>, // Bytecode that makes objects -> them, or None for too many
    named: Set<Key>, // Names of fields that were written. An object can have the variables of the page as its fields
    ages: Table<Holder, f64>, // Scope -> the newest object when it was seen first
    globals: Table<Key, u32>,
    fresh: Word,
    looks: Vec<Word>,
    deletes: Vec<bool>, // By the name of a bytecode
    immutable: Vec<bool>,
    stores: Vec<bool>,
}
impl OwnConstants {
    pub fn new(s: &mut State, writers: &Writers) -> Self {
        let mut doubts: Vec<Doubt> = Vec::new();
        let mut add = |writers: &[Option<Site>]| {
            doubts.push(Doubt::new(writers));
            doubts.len() as u32 - 1
        };
        let fields = writers.fields.iter().map(|(name, all)| (*name, add(all))).collect();
        // One that is written once has nothing else ever in it.
        let of_slots: Vec<Option<u32>> = writers.slots.iter().map(|all| (all.len() >= 2).then(|| add(all))).collect();
        let doubt = |(site, slot): (&Site, &u32)| Some((*site, of_slots[*slot as usize]?));
        let variables = writers.variables.iter().filter_map(doubt).collect();
        let names = |begins: &[&str]| {
            s.code.names.iter().map(|name| begins.iter().any(|one| name.text.starts_with(one))).collect::<Vec<bool>>()
        };
        let (deletes, immutable) = (names(&["DeleteProperty"]), names(&["LdaImmutable"]));
        let stores = names(&["Sta", "SetNamed"]);
        OwnConstants {
            objects: Times::default(),
            places: Table::default(),
            order: Vec::new(),
            changing: Set::default(),
            now: None,
            name: 0,
            doubts,
            fields,
            variables,
            filled: Set::default(),
            is_lost: false,
            made: Table::default(),
            named: Set::default(),
            ages: Table::default(),
            globals: writers.globals.clone(),
            fresh: s.words.of("fresh"),
            looks: LOOKS.split(' ').map(|name| s.words.of(name)).collect(),
            deletes,
            immutable,
            stores,
        }
    }
    pub fn at(&mut self, s: &mut State) {
        let Some((code, i)) = s.top().and_then(|f| Some((f.code, f.last?))) else { return };
        self.now = Some((code, i.offset));
        self.name = i.name;
        if !self.deletes[i.name as usize] {
            return;
        }
        let of = s.top().and_then(|f| f.register(s.function(f).register(&i, 0).ok()?)).map(|held| held.node);
        if let Some(id) = of.and_then(|node| object(s, s.v(node))) {
            self.objects.never(id);
        }
        let key = s.top().map_or(Val::Other, |f| s.v(f.acc));
        if let Some(doubt) = self.field(s, key) {
            self.doubts[doubt as usize].ran(self.now);
        }
    }
    fn field(&self, s: &mut State, key: Val) -> Option<u32> {
        if self.fields.is_empty() {
            return None;
        }
        self.fields.get(&named(key, &mut s.keys, &mut s.texts)?).copied()
    }
    fn hand(&mut self, s: &State, v: Val) {
        if let Some(id) = object(s, v) {
            self.objects.handed(id, s.steps);
        }
    }
    // An object that is read from or written to a place which other code writes as well
    fn doubt(&mut self, s: &mut State, node: N, of: Val, key: Val) -> Option<u32> {
        let doubt = if scope(s, of).is_some() { self.variables.get(&self.now?).copied() } else { self.field(s, key) }?;
        for id in [object(s, of), object(s, s.v(node))].into_iter().flatten() {
            self.doubts[doubt as usize].see(id, &mut self.objects);
        }
        Some(doubt)
    }
    // Taken out of a list that was made of something else, such as the length of `[...x]`
    fn is_worked_out(s: &State, n: N) -> bool {
        let mut seen = Set::default();
        let mut left = vec![n];
        while let Some(n) = left.pop() {
            if n == NONE || s.nodes.args(n).is_empty() || !seen.insert(n) {
                continue;
            }
            let is_cell = s.nodes.get(n).op == Op::Cell;
            if is_cell && s.id_of(s.v(s.nodes.arg(n, 0))).is_some_and(|id| s.worked.contains(&id)) {
                return true;
            }
            left.extend(s.nodes.args(n));
        }
        false
    }
    fn is_constant(s: &mut State, given: &mut Given, node: N) -> bool {
        s.is_fixed(node) && !given.has(s, node) && !Self::is_worked_out(s, node)
    }
    fn age_of(&mut self, scope: Holder, newest: Holder) -> f64 {
        if scope == GLOBAL {
            0.0
        } else {
            *self.ages.entry(scope).or_insert(newest as f64 + 0.5)
        }
    }
    pub fn write(&mut self, s: &mut State, given: &mut Given, node: N, of: N, at: N) {
        let (of, key, v) = (s.v(of), s.v(at), s.v(node));
        let in_scope = scope(s, of);
        if let Some(doubt) = self.doubt(s, node, of, key) {
            let doubt = doubt as usize;
            if self.doubts[doubt].ran(self.now) || !self.doubts[doubt].is_open {
                let age = match in_scope {
                    Some(scope) => self.age_of(scope, s.newest),
                    None => s.id_of(of).map_or(f64::NAN, |id| id as f64),
                };
                if self.stores[self.name as usize] && !self.doubts[doubt].is_open {
                    self.doubts[doubt].is_open = given.is_chosen(age);
                }
            }
        }
        if let Some(scope) = in_scope {
            let Some(key) = s.key(key) else { return };
            let place = Place::new(scope, key);
            if let Some(is_known) = self.places.get_mut(&place) {
                *is_known = false;
                return;
            }
            let is_known = is_plain(v) && Self::is_constant(s, given, node);
            self.places.insert(place, is_known);
            self.order.push(place);
            return;
        }
        let is_name = matches!(key, Val::Text(_));
        if is_name {
            self.named.extend(s.key(key));
        }
        if let Some(id) = object(s, of) {
            // One calculated value, or one that was given, and it is no table of constants.
            let is_value = is_plain(v) || v.is_nothing();
            let is_chosen = given.is_chosen(id as f64);
            // An entry at the end can have made the list longer, and that is the constant of a list.
            let is_last = matches!((s.length_of(of), key), (Some(length), Val::Number(n)) if n + 1.0 == length);
            let is_longer = is_last && crate::repairs::are_on() && (is_chosen || !Self::is_constant(s, given, at));
            let is_iterator = s.iterated.is_iterator(id); // It goes on with each next()
            if is_longer || is_iterator || (is_name && is_value && (is_chosen || !Self::is_constant(s, given, node))) {
                self.objects.never(id);
            } else {
                self.objects.wrote(id, s.steps);
            }
        }
        self.hand(s, v);
    }
    /// An object that comes out of another one, or out of a list by a number that is calculated
    pub fn load(&mut self, s: &mut State, node: N, of: N, key: N) {
        let (of, name, v) = (s.v(of), s.v(key), s.v(node));
        let in_scope = scope(s, of);
        let is_const = s.nodes.get(key).op == Op::Const;
        if let Some(scope) = in_scope.filter(|_| !self.immutable[self.name as usize]) {
            self.changing.extend(s.key(name).map(|key| Place::new(scope, key)));
        }
        if let Some(id) = object(s, of) {
            self.objects.know(id);
        }
        let is_object = object(s, v).is_some();
        if if in_scope.is_some() { is_object } else { is_const } {
            self.doubt(s, node, of, name);
        }
        if is_object && !(is_const && in_scope.is_some()) {
            self.hand(s, v);
        }
    }
    /// V8 found something that nobody was seen writing: a built-in function did, or it comes from a prototype. What the
    /// script wrote down in the braces of an object is in it from the beginning.
    pub fn surprise(&mut self, s: &mut State, of: N, key: N, v: Val, is_new: bool) {
        let (of, key) = (s.v(of), s.v(key));
        if let Some(scope) = scope(s, of) {
            if let Some(key) = s.key(key).filter(|_| !is_new) {
                let place = Place::new(scope, key);
                if self.places.insert(place, false).is_none() {
                    self.order.push(place);
                }
            }
        } else if is_new && s.id_of(of).is_some_and(|id| self.filled.contains(&id)) {
            self.filled.extend(object(s, v));
        } else if let Some(id) = object(s, of).filter(|_| matches!(key, Val::Text(_)) && is_plain(v)) {
            self.objects.never(id);
        }
    }
    /// Something was written, and nobody knows where.
    pub fn lose(&mut self) {
        self.is_lost = true;
    }
    pub fn enter(&mut self, s: &State) {
        for node in s.top().into_iter().flat_map(|f| &f.passed) {
            if *node != NONE {
                self.hand(s, s.v(*node));
            }
        }
    }
    pub fn call(&mut self, s: &State, node: N) {
        let Some(call) = s.nodes.call(node) else { return };
        if call.name == self.fresh && (call.kind == Kind::Filled || call.length > 0.0) {
            self.filled.extend(s.id_of(s.v(node)));
        }
        if call.name == self.fresh {
            if let Some(id) = object(s, s.v(node)) {
                self.makes(id);
            }
        }
        if !self.looks.contains(&call.name) {
            for one in &call.args {
                if *one != NONE {
                    self.hand(s, s.v(*one));
                }
            }
        }
    }
    fn makes(&mut self, id: Holder) {
        let made = self.made.entry(self.now).or_insert_with(|| Some(Vec::new()));
        let Some(all) = made else { return self.objects.never(id) };
        all.push(id);
        if all.len() > MOST {
            all.iter().for_each(|one| self.objects.never(*one));
            *made = None;
        }
    }
    /// The variables, and for each object the step from which on it is one
    pub fn found(&self, given: &Given) -> (Vec<Place>, Vec<(Holder, u64)>) {
        if self.is_lost {
            return (Vec::new(), Vec::new());
        }
        let open = self.doubts.iter().filter(|doubt| doubt.is_open || !doubt.waiting.is_empty());
        // The search can go on behind this, and then other code can have run.
        let mut never: Set<Holder> = open.flat_map(|doubt| &doubt.ids).chain(&given.chosen).copied().collect();
        let is_once = |place: &Place| {
            if !self.places[place] {
                return false;
            }
            if place.holder() != GLOBAL {
                return !self.changing.contains(place);
            }
            self.globals.get(&place.key()) == Some(&1) && !self.named.contains(&place.key())
        };
        let places = self.order.iter().copied().filter(is_once).collect();
        let since = |never: &Set<Holder>, id: Holder| {
            let (written, handed) = *self.objects.0.get(id as usize)?;
            (written > 0 && handed <= written && !never.contains(&id)).then(|| written - 1)
        };
        // Of what one place makes, all count or none: a VM inside of another one can end before it changes its own list.
        for made in self.made.values().flatten().filter(|made| made.len() > 1) {
            if made.iter().any(|id| since(&never, *id).is_none()) {
                never.extend(made);
            }
        }
        let all = 0..self.objects.0.len() as Holder;
        (places, all.filter_map(|id| Some((id, since(&never, id)?))).collect())
    }
}
