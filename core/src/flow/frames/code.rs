//! The program again, with variables and parameters instead of the places in a list.

use super::ordered::{Ordered, Several};
use super::rounds::{Flow, Room, Where};
use super::values::{Env, Fun, Key, ListKind, Place, Value, L, MAIN, NOTHING, P, S};
use super::{Address, Frames, Opened, Site, Stop, Told};
use crate::flow::frames::returns::Makes;
use crate::flow::{Block, End, Function, Id, Last, Statement};
use crate::formula::kind::Kind;
use crate::formula::text::NoNames;
use crate::formula::{Item, F};
use crate::value::Val;
use std::borrow::Cow;
use std::collections::HashMap;

/// Parameters of a function. One that reads what an earlier call left behind its frame, and calls itself, has no end
/// of them.
const MOST_TAKEN: usize = 300;
/// A statement that has no number of its own yet
const MADE: u32 = u32::MAX;

/// A statement whose formulas name places, see `Frames::shown`
struct Row<'a> {
    /// The statement of the script, or one that stands in the place of what is left out
    s: Cow<'a, Statement>,
    is_useless: bool,
    does: Does,
}
enum Does {
    Writes {
        to: F,
        f: F,
    },
    /// It makes a list whose entries are variables from now on. These hold something else in the next round of a loop.
    Makes(L, Vec<P>),
    Calls(Fun, Site, Vec<Gets>),
}
/// A place that holds something else behind a call
#[derive(Clone, Copy)]
struct Gets {
    to: P,
    from: From,
}
#[derive(Clone, Copy)]
enum From {
    /// What another place held before it, and so much more
    Place(P, f64),
    Constant(F),
    /// What the function gives for this place of its own
    Result(P),
}
struct Made<'a> {
    id: Id,
    pc: f64,
    rows: Vec<Row<'a>>,
    end: End,
}
/// The places that a function takes and gives
#[derive(Default)]
struct Face {
    takes: Several<P>,
    gives: Several<P>,
}
type Faces = HashMap<Fun, Face>;

impl<'a> Frames<'a> {
    pub fn opened(&mut self, makes: &mut Makes) -> Told<Option<Opened>> {
        let flows = self.settle()?;
        let mut made = Vec::with_capacity(flows.len());
        for (fun, flow) in &flows {
            made.push((*fun, self.rewritten(*fun, flow)?));
        }
        if !self.is_gained {
            return Ok(None);
        }
        let faces = self.faces(&mut made)?;
        let mut functions = Vec::with_capacity(made.len());
        for (fun, blocks) in made {
            let blocks = blocks.into_iter().map(|b| self.written_as(b, fun, &faces, makes)).collect();
            let Function { id, entry, .. } = self.bodies[fun];
            functions.push(Function { id, entry, blocks });
        }
        let mut takes = HashMap::new();
        for (fun, _) in &flows {
            if *fun != MAIN {
                let places: Vec<P> = faces[fun].takes.keys().collect();
                takes.insert(self.bodies[*fun].id, places.into_iter().map(|p| self.local(p, *fun)).collect());
            }
        }
        let mut taken: Vec<String> = Vec::new();
        for (p, is_said) in self.taken.iter().map(|(p, is_said)| (p, *is_said)).collect::<Vec<_>>() {
            let says = self.says(p, is_said)?;
            if !taken.contains(&says) {
                taken.push(says);
            }
        }
        let mut addresses = Vec::new();
        for p in self.taken.keys().filter(|p| self.addresses.contains(p)) {
            addresses.extend(match self.places.place(p) {
                Place::Variable(name) => Some(Address::Variable(name)),
                Place::Entry { list, key, .. } => {
                    self.places.object_of(list).map(|object| Address::Entry(object, self.places.key_of(self.all, key)))
                }
            });
        }
        let begins = self.begins.iter().map(|(name, f)| (name, *f)).collect();
        Ok(Some(Opened { functions, takes, own: self.own.keys().collect(), begins, taken, addresses }))
    }
    /// What was taken for granted, in words
    fn says(&mut self, p: P, is_said: bool) -> Told<String> {
        if let (true, Some(list)) = (is_said, self.places.list_with(p)) {
            let root = self.roots.get(&list).copied();
            let root = root.and_then(|root| self.all.text(root, &NoNames)).unwrap_or_else(|| "a list".to_owned());
            return Ok(format!("{root} holding what the code put there"));
        }
        let f = self.local(p, MAIN);
        let begins = self.variable(f).and_then(|name| self.begins.get(name)).copied().unwrap_or(f);
        let place = self.all.text(begins, &NoNames).unwrap_or_else(|| "a place".to_owned());
        let what = match self.at_start(p, true, false)? {
            Value::Number(n) => crate::value::text_of_number(n),
            Value::Constant(f) => match self.all.value(f) {
                Some(Item::Value(v)) => {
                    let text = self.all.text_of_value(v);
                    self.all.written(text)
                }
                _ => "a constant".to_owned(),
            },
            _ => "the same list".to_owned(),
        };
        Ok(format!("{place} being {what} when it begins"))
    }
    /// How a function calls a place
    fn local(&mut self, p: P, fun: Fun) -> F {
        let is_main = fun == MAIN || !self.is_moving(p);
        let owner = if is_main { MAIN } else { fun };
        let (list, from, key) = match self.places.place(p) {
            Place::Variable(name) if is_main || self.places.is_helper(p) => return self.named(name),
            Place::Variable(name) => {
                let own = self.all.texts.units(self.bodies[fun].id).to_vec();
                let name = [&own, &[u16::from(b' ')][..], self.all.texts.units(name)].concat();
                let name = self.all.text_of(&name);
                return self.named(name);
            }
            Place::Entry { list, from, key } => (list, from, key),
        };
        let is_object = matches!(self.places.kind(list), ListKind::Object(_));
        let root = self.roots.get(&list).copied().filter(|_| is_main && from == NOTHING && is_object);
        let Some(root) = root else {
            let name = self.places.name_in(self.all, (fun, self.bodies[fun].id), p);
            return self.named(name);
        };
        let cell = self.cell(root, key);
        if matches!(key, Key::Number(_)) && self.fixed_roots.contains(&list) {
            self.own.add(root);
            return cell;
        }
        let name = self.places.name_in(self.all, (owner, self.bodies[owner].id), p);
        self.begins.set(name, cell);
        self.named(name)
    }
    fn named(&mut self, name: u32) -> F {
        self.all.make_as(Kind::VAR, &[Item::Value(Val::Text(name))])
    }

    // ---- Blocks whose formulas name places
    fn rewritten(&mut self, fun: Fun, flow: &Flow) -> Told<Vec<Made<'a>>> {
        let bodies = self.bodies;
        let mut out = Vec::new();
        let mut todo: Several<Id> = Several::default();
        todo.add(bodies[fun].entry);
        let mut next = 0;
        while let Some((id, _)) = todo.nth(next) {
            next += 1;
            let block = self.block(fun, id).ok_or(Stop::GivenUp)?;
            let mut env = flow.before.get(&id).ok_or(Stop::GivenUp)?.clone();
            let mut rows = Vec::with_capacity(block.body.len());
            let mut is_over = false;
            for (n, s) in block.body.iter().enumerate() {
                let at = Where { block, copy: id, n };
                let does = self.row(s, fun, &env, at)?;
                let put = if does.is_none() && s.runs.is_none() { self.put_in_map(s, fun, &env)? } else { None };
                let goes_on = self.through(s, fun, &mut env, at)?;
                let does = match (s.runs, does) {
                    (Some(_), _) => {
                        let callee = s.runs.and_then(|id| self.fun_of.get(&id).copied()).ok_or(Stop::GivenUp)?;
                        let site = self.sites.get(callee).and_then(|sites| sites.get((fun, id, n)));
                        Some(Does::Calls(callee, site.cloned().ok_or(Stop::GivenUp)?, Vec::new()))
                    }
                    (None, does) => does,
                };
                rows.extend(put);
                rows.extend(does.map(|does| Row { s: Cow::Borrowed(s), is_useless: false, does }));
                if !goes_on {
                    is_over = true;
                    break;
                }
            }
            let end = if is_over {
                End::Last(Last { stop: Some("the function never came back".into()), ..Last::default() })
            } else {
                let room = self.rooms.get(&block.id).copied();
                rows.extend(self.longer_in(block, room, fun, &env)?);
                self.end_of(&block.end, room, fun, &env, flow.goes.get(&id))?
            };
            for last in end.lasts() {
                if let Some(go) = last.go {
                    todo.add(go);
                }
            }
            out.push(Made { id, pc: block.pc, rows, end });
        }
        Ok(out)
    }
    /// What a statement that is no call does. Nothing if it puts a list somewhere: where a list lies is known.
    fn row(&mut self, s: &Statement, fun: Fun, env: &Env, at: Where) -> Told<Option<Does>> {
        if s.runs.is_some() {
            return Ok(None);
        }
        let f = self.shown(s.f, fun, env)?;
        let v = if self.all.is(s.f, Kind::FRESH) { Value::Any } else { self.value(s.f, fun, env)? };
        let is_target = !self.all.is(s.to, Kind::UNUSED);
        let target = if is_target { self.place_of(s.to, fun, env)? } else { None };
        let to = match target {
            Some(p) => self.in_formula(p),
            None if self.all.is(s.to, Kind::CELL) => self.with_shown(s.to, fun, env)?,
            None => s.to,
        };
        if super::values::New::of(self.all, s.f).is_some() {
            let list = self.places.made(self.all, self.bodies[fun].id, at.copy, at.n);
            if !self.open.contains(&list) {
                return Ok(Some(Does::Makes(list, Vec::new())));
            }
        }
        Ok(if let Value::List(_) = v { None } else { Some(Does::Writes { to, f }) })
    }
    /// `map.set(frame, 5)`: the entry is a variable.
    fn put_in_map(&mut self, s: &Statement, fun: Fun, env: &Env) -> Told<Option<Row<'a>>> {
        let parts = [1, 2, 3].map(|n| self.all.part(s.f, n));
        let ([Some(map), Some(key), Some(put)], true) = (parts, self.all.is(s.f, Kind::CALL)) else { return Ok(None) };
        if self.all.name(s.f, 0).as_deref() != Some("set") || self.value(put, fun, env)?.is_list() {
            return Ok(None);
        }
        let Some(place) = self.entry_of_map(map, key, fun, env)? else { return Ok(None) };
        let does = Does::Writes { to: self.in_formula(place), f: self.shown(put, fun, env)? };
        Ok(Some(Row { s: Cow::Owned(Statement { is_kept: false, ..s.clone() }), is_useless: false, does }))
    }
    /// A loop that made a list longer is not there any more, so its length is set in its place. Mostly nobody asks
    /// for it.
    fn longer_in(&mut self, block: &Block, room: Option<F>, fun: Fun, env: &Env) -> Told<Option<Row<'a>>> {
        let End::Choice { test, made_of, .. } = &block.end else { return Ok(None) };
        let Some(Room { place, .. }) = self.room_of(*test, room, fun, env)? else { return Ok(None) };
        let asked = self.value(*test, fun, env)?;
        let is_short = self.truth(asked);
        let Some(limit) = self.all.part(*test, 1).filter(|_| is_short != Some(false)) else { return Ok(None) };
        let limit = self.shown(limit, fun, env)?;
        let to = self.in_formula(place);
        let f = if is_short == Some(true) {
            limit
        } else {
            let test = self.shown(*test, fun, env)?;
            self.all.make_as(Kind::CHOICE, &[test, limit, to].map(Item::Formula))
        };
        let s = Statement {
            id: MADE,
            to,
            f,
            is_kept: false,
            is_wild: false,
            runs: None,
            flag: None,
            push: None,
            is_popped: false,
            pc: block.pc,
            made_of: made_of.clone(),
        };
        Ok(Some(Row { s: Cow::Owned(s), is_useless: false, does: Does::Writes { to, f } }))
    }
    fn end_of(&mut self, end: &End, room: Option<F>, fun: Fun, env: &Env, goes: Option<&HashMap<Id, Id>>) -> Told<End> {
        match end {
            End::Choice { test, yes, no, made_of } => {
                if let Some(asked) = self.goes_yes(*test, room, fun, env)? {
                    return self.end_of(if asked { yes } else { no }, None, fun, env, goes);
                }
                let test = self.shown(*test, fun, env)?;
                let yes = Box::new(self.end_of(yes, None, fun, env, goes)?);
                let no = Box::new(self.end_of(no, None, fun, env, goes)?);
                Ok(End::Choice { test, yes, no, made_of: made_of.clone() })
            }
            End::Last(last) => {
                let mut last = last.clone();
                if let Some(go) = last.go {
                    last.go = Some(goes.and_then(|goes| goes.get(&go)).copied().ok_or(Stop::GivenUp)?);
                } else if let Some(returns) = last.returns {
                    last.returns = Some(self.shown(returns, fun, env)?);
                }
                Ok(End::Last(last))
            }
        }
    }
    /// A place as a formula
    fn in_formula(&mut self, p: P) -> F {
        self.all.make_as(self.place_kind, &[Item::Value(Val::Thing(p))])
    }
    fn place_in(&self, f: F) -> Option<P> {
        match self.all.item(f, 0) {
            Some(Item::Value(Val::Thing(p))) if self.all.is(f, self.place_kind) => Some(p),
            _ => None,
        }
    }
    /// A formula in which each place that is known stands as itself
    fn shown(&mut self, f: F, fun: Fun, env: &Env) -> Told<F> {
        let mut known = HashMap::new();
        self.at_once(|frames| frames.shown_part(f, fun, env, &mut known))
    }
    fn shown_part(&mut self, f: F, fun: Fun, env: &Env, known: &mut HashMap<F, F>) -> Told<F> {
        let kind = self.all.kind(f);
        if kind == Kind::NUM || kind == Kind::OBJECT {
            return Ok(f);
        }
        if let Some(done) = known.get(&f) {
            return Ok(*done);
        }
        let done = self.shown_new(f, kind, fun, env, known)?;
        known.insert(f, done);
        Ok(done)
    }
    fn shown_new(&mut self, f: F, kind: Kind, fun: Fun, env: &Env, known: &mut HashMap<F, F>) -> Told<F> {
        let is_place = kind == Kind::VAR || kind == Kind::CELL;
        if is_place || kind.is_calculation() || kind == Kind::TYPEOF {
            match self.value(f, fun, env)? {
                Value::Number(n) => return Ok(self.all.number(n)),
                Value::Constant(f) => return Ok(f),
                _ => (),
            }
        }
        // Without an answer it would ask a variable for a list that is not put there any more.
        if kind.is_calculation() || kind == Kind::TYPEOF {
            for part in self.all.parts(f).collect::<Vec<_>>() {
                if let Value::List(list) = self.value(part, fun, env)? {
                    return Err(Stop::Open(vec![list]));
                }
            }
        }
        if kind == Kind::CALL && self.all.name(f, 0).as_deref() == Some("get") && self.is_map(f, fun, env)? {
            match self.value(f, fun, env)? {
                Value::Number(n) => return Ok(self.all.number(n)),
                Value::Constant(f) => return Ok(f),
                _ => (),
            }
            let [map, key] = [1, 2].map(|n| self.all.part(f, n).unwrap_or(f));
            let place = self.entry_of_map(map, key, fun, env)?.ok_or(Stop::GivenUp)?;
            return Ok(self.in_formula(place));
        }
        if let Some(passed) = self.passed(f, fun, env)? {
            let mut items = Vec::with_capacity(passed.len());
            for g in passed {
                items.push(Item::Formula(self.shown_part(g, fun, env, known)?));
            }
            return Ok(self.all.make_as(Kind::INVOKE, &items));
        }
        if is_place {
            if let Some(p) = self.place_of(f, fun, env)? {
                let is_from = self.places.entry_of(p).is_some_and(|(_, from, _)| from != NOTHING);
                let is_worked_out = self.all.part(f, 1).is_some_and(|key| !self.all.is(key, Kind::NUM));
                self.is_gained |= is_from || kind == Kind::CELL && is_worked_out;
                return Ok(self.in_formula(p));
            }
        }
        self.shown_inside(f, fun, env, known)
    }
    fn shown_inside(&mut self, f: F, fun: Fun, env: &Env, known: &mut HashMap<F, F>) -> Told<F> {
        let mut items = self.all.items(f).to_vec();
        for item in &mut items {
            if let Item::Formula(part) = item {
                *part = self.shown_part(*part, fun, env, known)?;
            }
        }
        Ok(self.all.make_as(self.all.kind(f), &items))
    }
    fn with_shown(&mut self, f: F, fun: Fun, env: &Env) -> Told<F> {
        self.at_once(|frames| frames.shown_inside(f, fun, env, &mut HashMap::new()))
    }

    // ---- What functions take and give
    fn faces(&mut self, made: &mut [(Fun, Vec<Made<'a>>)]) -> Told<Faces> {
        let mut faces: Faces = made.iter().map(|(fun, _)| (*fun, Face::default())).collect();
        let size = |faces: &Faces| faces.values().map(|one| one.takes.len() + one.gives.len()).sum::<usize>();
        let mut before = None;
        while before != Some(size(&faces)) {
            before = Some(size(&faces));
            for (fun, blocks) in made.iter_mut() {
                self.live(*fun, blocks, &mut faces)?;
                if *fun != MAIN && faces[fun].takes.len() > MOST_TAKEN {
                    return Err(Stop::GivenUp);
                }
            }
        }
        Ok(faces)
    }
    fn reads(&self, f: F, fun: Fun, out: &mut Several<P>) {
        for p in self.all.walk(f).into_iter().filter_map(|g| self.place_in(g)) {
            if fun == MAIN || self.is_moving(p) {
                out.add(p);
            }
        }
    }
    /// The places that are read behind the end of a block
    fn read_after(&self, end: &End, fun: Fun, live: &HashMap<Id, Several<P>>, faces: &Faces) -> Several<P> {
        let mut out = Several::default();
        match end {
            End::Choice { test, yes, no, .. } => {
                for side in [yes, no] {
                    self.read_after(side, fun, live, faces).keys().for_each(|p| out.add(p));
                }
                self.reads(*test, fun, &mut out);
            }
            End::Last(last) => {
                if last.is_back {
                    faces[&fun].gives.keys().for_each(|p| out.add(p));
                } else if let Some(there) = last.go.and_then(|go| live.get(&go)) {
                    there.keys().for_each(|p| out.add(p));
                }
                if let Some(returns) = last.returns {
                    self.reads(returns, fun, &mut out);
                }
            }
        }
        out
    }
    fn live(&mut self, fun: Fun, blocks: &mut [Made<'a>], faces: &mut Faces) -> Told<()> {
        let mut live: HashMap<Id, Several<P>> = blocks.iter().map(|b| (b.id, Several::default())).collect();
        let mut is_other = true;
        while is_other {
            is_other = false;
            for b in blocks.iter_mut().rev() {
                let mut out = self.read_after(&b.end, fun, &live, faces);
                for Row { s, is_useless, does } in b.rows.iter_mut().rev() {
                    match does {
                        Does::Calls(callee, site, gets) => *gets = self.live_call(*callee, site, faces, &mut out)?,
                        Does::Makes(list, unset) => {
                            *unset = out.keys().filter(|p| self.places.list_with(*p) == Some(*list)).collect();
                            unset.iter().for_each(|p| out.remove(*p));
                        }
                        Does::Writes { to, f } => {
                            let target = self.place_in(*to);
                            // What only leads to something that nobody reads is not read either, such as the height of
                            // a stack.
                            *is_useless = target.is_some_and(|p| !out.has(p)) && !s.is_kept && s.flag.is_none();
                            if *is_useless {
                                continue;
                            }
                            match target {
                                Some(p) => out.remove(p),
                                None => self.reads(*to, fun, &mut out),
                            }
                            if let Some(name) = s.flag.and_then(|flag| self.variable(flag)) {
                                let flag = self.places.variable(self.all, name);
                                out.remove(flag);
                            }
                            self.reads(*f, fun, &mut out);
                        }
                    }
                }
                if live.get(&b.id).is_some_and(|known| known.len() == out.len()) {
                    continue;
                }
                live.insert(b.id, out);
                is_other = true;
            }
        }
        if let (Some(read), Some(face)) = (live.get(&self.bodies[fun].entry), faces.get_mut(&fun)) {
            read.keys().for_each(|p| face.takes.add(p));
        }
        Ok(())
    }
    /// Before a call: what is read after it and what the function does not change, and what it takes
    fn live_call(&mut self, callee: Fun, site: &Site, faces: &mut Faces, out: &mut Several<P>) -> Told<Vec<Gets>> {
        let mut gets = Vec::new();
        if let Some(exit) = self.exits.get(&callee).cloned() {
            let before: Vec<P> = out.keys().collect();
            out.clear();
            for p in before {
                let inside = self.to_callee(p, site, callee);
                let given = match inside {
                    Some(inside) => self.look(callee, &exit.env, inside)?,
                    None => Value::Any,
                };
                let Some(inside) = inside else {
                    out.add(p);
                    continue;
                };
                if !self.may_write(&exit.env, &exit.from, inside) {
                    out.add(p);
                    continue;
                }
                let from = match given {
                    Value::In(same) if same == inside => {
                        out.add(p);
                        continue;
                    }
                    Value::In(other) => self.to_caller(other, site).map(|from| From::Place(from, 0.0)),
                    Value::Number(n) => Some(From::Constant(self.all.number(n))),
                    Value::Constant(f) => Some(From::Constant(f)),
                    Value::At(sym, k) => {
                        let place = self.holder_of(sym, callee)?;
                        let from = self.to_caller(place, site).ok_or(Stop::GivenUp)?;
                        Some(From::Place(from, k))
                    }
                    _ => None,
                };
                let from = from.unwrap_or(From::Result(inside));
                match from {
                    From::Place(from, _) => out.add(from),
                    From::Constant(_) => (),
                    From::Result(inside) => {
                        if let Some(face) = faces.get_mut(&callee) {
                            face.gives.add(inside);
                        }
                    }
                }
                gets.push(Gets { to: p, from });
            }
        }
        let takes: Vec<P> = faces.get(&callee).ok_or(Stop::GivenUp)?.takes.keys().collect();
        for p in takes {
            out.add(self.to_caller(p, site).ok_or(Stop::GivenUp)?);
        }
        Ok(gets)
    }
    fn holder_of(&self, sym: S, fun: Fun) -> Told<P> {
        self.holders[fun].get(&sym).copied().ok_or(Stop::GivenUp)
    }
    /// Whether something else can be in a place when a function, with all that it calls, is over
    fn may_write(&self, exit: &Env, from: &Env, p: P) -> bool {
        let Some(after) = exit.get(p) else {
            return self.places.numbered(p).is_some_and(|(region, k)| k >= exit.beyond(region));
        };
        match (from.get(p), after) {
            (Some(Value::Mixed(before)), Value::Mixed(after)) => before != after,
            (_, Value::Mixed(_)) => true,
            (before, after) => !self.mixed.is_equal(before.unwrap_or(Value::In(p)), after),
        }
    }

    // ---- Statements again: a call says what it hands over and what it gets
    fn with_names(&mut self, f: F, fun: Fun) -> F {
        let places: Vec<P> = self.all.walk(f).into_iter().filter_map(|g| self.place_in(g)).collect();
        let mut names = HashMap::new();
        for p in places {
            let (place, name) = (self.in_formula(p), self.local(p, fun));
            names.insert(place, name);
        }
        let f = if names.is_empty() { f } else { self.all.change(f, |_, g| names.get(&g).copied().unwrap_or(g)) };
        self.all.fold(f)
    }
    fn written_as(&mut self, made: Made<'a>, fun: Fun, faces: &Faces, makes: &mut Makes) -> Block {
        let Made { id, pc, rows, end } = made;
        let mut body = Vec::with_capacity(rows.len());
        for Row { s, is_useless, does } in rows {
            match does {
                _ if is_useless => (),
                Does::Makes(_, unset) => {
                    for p in unset {
                        let Some((list, _, key)) = self.places.entry_of(p) else { continue };
                        let f = match self.unset(list, key) {
                            Ok(Value::Number(n)) => self.all.number(n),
                            _ => self.nothing,
                        };
                        let to = self.local(p, fun);
                        body.push(Statement { id: (makes.id)(), to, f, is_kept: false, ..s.clone().into_owned() });
                    }
                }
                Does::Writes { to, f } => {
                    let f = self.with_names(f, fun);
                    let to = self.with_names(to, fun);
                    let id = if s.id == MADE { (makes.id)() } else { s.id };
                    body.push(Statement { id, to, f, ..s.into_owned() });
                }
                Does::Calls(callee, site, gets) => {
                    self.call_of(&s, (callee, &site, &gets), fun, &faces[&callee], &mut body, makes);
                }
            }
        }
        let end = self.ending_of(end, pc, fun, &faces[&fun]);
        Block { id, pc, body, end }
    }
    /// `pc`: the address of the block, which is where a function goes back
    fn ending_of(&mut self, end: End, pc: f64, fun: Fun, face: &Face) -> End {
        match end {
            End::Choice { test, yes, no, made_of } => {
                let test = self.with_names(test, fun);
                let yes = Box::new(self.ending_of(*yes, pc, fun, face));
                let no = Box::new(self.ending_of(*no, pc, fun, face));
                End::Choice { test, yes, no, made_of }
            }
            End::Last(last) if last.is_back => {
                let gives: Vec<P> = face.gives.keys().collect();
                let gives: Vec<F> = gives.into_iter().map(|p| self.local(p, fun)).collect();
                let returns = match gives[..] {
                    [] => self.nothing,
                    [one] => one,
                    _ => {
                        let items: Vec<Item> = gives.into_iter().map(Item::Formula).collect();
                        self.all.make_as(Kind::LIST, &items)
                    }
                };
                End::Last(Last { returns: Some(returns), made_of: vec![pc], ..Last::default() })
            }
            End::Last(mut last) => {
                last.returns = last.returns.map(|f| self.with_names(f, fun));
                End::Last(last)
            }
        }
    }
    fn call_of(
        &mut self,
        s: &Statement,
        (callee, site, gets): (Fun, &Site, &[Gets]),
        fun: Fun,
        face: &Face,
        body: &mut Vec<Statement>,
        makes: &mut Makes,
    ) {
        let name = (makes.name)(self.all, self.bodies[callee].id);
        let guest = self.all.make_as(Kind::GUEST, &[Item::Value(Val::Text(name))]);
        let mut items = vec![Item::Formula(guest), Item::Formula(self.nothing)];
        for p in face.takes.keys().collect::<Vec<P>>() {
            if let Some(theirs) = self.to_caller(p, site) {
                items.push(Item::Formula(self.local(theirs, fun)));
            }
        }
        let f = self.all.make_as(Kind::INVOKE, &items);
        let unused = self.all.make_as(Kind::UNUSED, &[]);
        let mut say =
            |to: F, f: F, is_kept: bool| Statement { id: (makes.id)(), to, f, is_kept, runs: None, ..s.clone() };
        // What a place gets that is known without the function is kept aside before it runs.
        let mut after: Vec<Statement> = Vec::new();
        for Gets { to, from } in gets {
            let v = match *from {
                From::Place(from, by) => {
                    let mine = self.local(from, fun);
                    if by == 0.0 {
                        mine
                    } else {
                        let by = self.all.number(by);
                        self.all.make_as(Kind::ADD, &[Item::Formula(mine), Item::Formula(by)])
                    }
                }
                From::Constant(f) => f,
                From::Result(_) => continue,
            };
            let aside = (makes.helper)(self.all);
            body.push(say(aside, v, false));
            after.push(say(self.local(*to, fun), aside, false));
        }
        let gives: Ordered<P, usize> = {
            let mut all = Ordered::default();
            face.gives.keys().enumerate().for_each(|(n, p)| all.set(p, n));
            all
        };
        let results: Vec<(P, usize)> = gets
            .iter()
            .filter_map(|one| if let From::Result(p) = one.from { gives.get(p).map(|n| (one.to, *n)) } else { None })
            .collect();
        match results[..] {
            [] => body.push(say(unused, f, true)),
            [(to, _), ..] if gives.len() == 1 => body.push(say(self.local(to, fun), f, true)),
            _ => {
                let list = (makes.helper)(self.all);
                body.push(say(list, f, true));
                for (to, n) in results {
                    let part = self.cell(list, Key::number(n as f64));
                    body.push(say(self.local(to, fun), part, false));
                }
            }
        }
        body.extend(after);
    }
}
