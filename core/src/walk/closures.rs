//! Functions that the code of a handler makes, with the variables that they use from outside, and scopes that there are
//! copies of: `#withVariables`, `#late`, `#inBoxes` and `#scope` of src/shadow.js.

use super::code::{Instruction, Scope, CONTEXT};
use super::eyes::Eyes;
use super::forms::FrameForms;
use super::node::{Call, Kind, Node, Op, EARLY, LEFT, N, NONE};
use super::place::Holder;
use super::state::State;
use super::words::{What, Word};
use super::Walk;
use crate::fault::Fault;
use crate::value::Val;
use std::rc::Rc;

const CAUGHT: f64 = 2.0; // The place of `e` in the scope of `catch (e)`

/// A variable from outside that a function uses, see src/made-functions.js
#[derive(Clone)]
pub struct Taken {
    /// The scope that holds it, if the trace names it
    pub scope: Option<Holder>,
    /// How many scopes outside of the function that is
    pub level: i64,
    pub slot: u32,
    /// Nothing writes it again.
    pub is_fixed: bool,
    /// The function itself changes it.
    pub is_written: bool,
    pub name: Word,
}
/// What a function changes outside of itself, and what it only reads there
pub(super) struct Changes {
    places: Vec<(Word, N, N)>,
    values: Vec<N>,
}
impl Changes {
    pub fn nodes(&self) -> impl Iterator<Item = N> + '_ {
        self.places.iter().flat_map(|(_, scope, slot)| [*scope, *slot]).chain(self.values.iter().copied())
    }
}
/// The object that such variables lie in as long as a call goes on
#[derive(Clone)]
pub struct Boxed {
    node: N,
    changes: Rc<Changes>,
}
impl Boxed {
    pub(super) fn nodes(&self) -> impl Iterator<Item = N> + '_ {
        self.changes.nodes().chain([self.node])
    }
}
/// A scope that a function made itself, and the functions that take it with them, each with its level there
#[derive(Default)]
pub(super) struct OwnScope {
    pub at: i64,
    node: Option<N>,
    closures: Vec<(N, i64)>,
}
impl OwnScope {
    pub fn nodes(&self) -> impl Iterator<Item = N> + '_ {
        self.closures.iter().map(|(node, _)| *node).chain(self.node)
    }
}
impl FrameForms {
    fn own_at(&mut self, at: i64) -> &mut OwnScope {
        let n = self.own.iter().position(|own| own.at == at).unwrap_or_else(|| {
            self.own.push(OwnScope { at, ..OwnScope::default() });
            self.own.len() - 1
        });
        &mut self.own[n]
    }
}
// A function that uses nothing from outside is the same one each time, unless somebody keeps it to compare it.
fn without_making(s: &State, n: N) -> N {
    match s.nodes.call(n) {
        Some(Call { kind: Kind::Closure, args, .. }) if args.len() == 1 => args[0],
        _ => n,
    }
}

impl<E: Eyes> Walk<'_, E> {
    /// A function that is made now, and is none of those that the program has from the beginning
    pub(super) fn closure(&mut self, v: Val) -> Result<N, Fault> {
        self.eyes.makes(&mut self.state, v);
        if self.eyes.is_new(&self.state, v) {
            let node = self.made(Kind::Function, false, Vec::new(), v);
            self.with_scopes(node)?;
            return Ok(node);
        }
        if let Some(node) = self.with_variables(v, false)? {
            return Ok(node);
        }
        let node = self.state.constant(v);
        Ok(if self.eyes.is_one_of_many(&self.state, v) { self.made(Kind::Closure, false, vec![node], v) } else { node })
    }
    // A new function with the values of the variables that it uses from outside
    fn with_variables(&mut self, v: Val, is_late: bool) -> Result<Option<N>, Fault> {
        let Some(takes) = self.eyes.takes_of(&mut self.state, v) else { return Ok(None) };
        let (inner, epoch) = (self.state.top().and_then(|f| f.inner), self.state.epoch);
        let mut places = Vec::new();
        let mut held = Vec::new(); // The value of each, and the node of what was caught
        for one in takes.iter() {
            let context = one.scope.map(|scope| self.context_of(scope)).transpose()?;
            let s = &mut self.state;
            let context = context.filter(|v| s.what(*v) == Some(What::Scope));
            let slot = Val::Number(one.slot as f64);
            let place = context.map(|context| (s.constant(context), s.constant(slot)));
            places.push(place);
            let caught =
                inner.filter(|_| one.slot as f64 == CAUGHT).and_then(|inner| s.top()?.caught_at(inner - 1 - one.level));
            held.push(match (caught, place) {
                (Some(caught), _) => (caught.epoch == epoch).then(|| (s.v(caught.node), caught.node)),
                (None, Some((scope, slot))) => s.value_at(scope, slot).map(|v| (v, NONE)),
                (None, None) => None,
            });
        }
        let is_known = |held: &Option<(Val, N)>| {
            held.is_some_and(|(v, _)| !v.is_other() && (!self.state.is_code(v) || self.eyes.is_written(&self.state, v)))
        };
        if !held.iter().all(is_known) {
            // `function f() {}` is made at the beginning of a block, before the variables behind it have a value.
            let is_code = |held: &Option<(Val, N)>| held.is_some_and(|(v, _)| self.state.is_code(v));
            let is_early = !is_late && takes.iter().zip(&held).all(|(one, held)| one.is_fixed && !is_code(held));
            return Ok(is_early.then(|| self.state.add(Node { flags: EARLY, ..Node::new(Op::Const, v) })));
        }
        let mut values = Vec::new();
        for ((one, held), place) in takes.iter().zip(&held).zip(&places) {
            let (Some((v, node)), false) = (*held, one.is_written) else { continue };
            values.push(match place {
                _ if node != NONE => node, // What was caught
                _ if one.is_fixed && self.state.is_code(v) => self.state.constant(v),
                Some((scope, slot)) => self.load(*scope, *slot, v),
                None => return Err(Fault::Wrong("a variable without a place")),
            });
        }
        let mut changed = Vec::new();
        for ((one, place), held) in takes.iter().zip(places).zip(held).filter(|((one, _), _)| one.is_written) {
            let Some((scope, slot)) = place else { return Ok(None) };
            // What was caught lies nowhere before somebody reads it.
            if let (Some((_, caught)), None) = (held.filter(|(_, n)| *n != NONE), self.state.value_at(scope, slot)) {
                self.store(scope, slot, caught);
            }
            changed.push((one.name, scope, slot));
        }
        if changed.is_empty() {
            let mut args = vec![self.state.constant(v)];
            args.extend(values);
            return Ok(Some(self.made(Kind::Closure, false, args, v)));
        }
        let s = &mut self.state;
        let what = s.words.of("a function that changes variables");
        let node = s.given(v, what);
        s.forms.changes.insert(node, Rc::new(Changes { places: changed, values }));
        Ok(Some(node))
    }
    // A function that was made before its variables had values has them when it is called or handed on.
    fn late(&mut self, node: N) -> Result<N, Fault> {
        let mut from = node;
        while from != NONE {
            let of = *self.state.nodes.get(from);
            if of.is(EARLY) {
                if let Some(late) = self.state.forms.late.get(&from) {
                    return Ok(*late);
                }
                let late = self.with_variables(self.state.v(node), true)?;
                if let Some(late) = late {
                    self.state.forms.late.insert(from, late);
                }
                return Ok(late.unwrap_or(node));
            }
            from = if of.op == Op::Cell { of.from } else { NONE };
        }
        Ok(node)
    }
    /// The function that is called and what it is given, with the variables of those that were made too early
    pub(super) fn all_late(&mut self, called: N, given: Vec<N>) -> Result<(N, Vec<N>), Fault> {
        let s = &self.state;
        let about = s.object(s.v(called)).filter(|o| o.what == What::Native).map(|o| s.words.about(o.about));
        let is_at_once = about.is_some_and(|about| about.calls_at_once);
        let callee = self.late(called)?;
        let mut args = Vec::new();
        for node in given {
            let node = self.late(node)?;
            args.push(if is_at_once { without_making(&self.state, node) } else { node });
        }
        Ok((without_making(&self.state, callee), args))
    }
    /// A function of the language gets functions that change variables of the one that calls it. These lie in an object
    /// as long as the call goes on: gives the arguments with it.
    pub(super) fn in_boxes(&mut self, name: Word, mut args: Vec<N>) -> Result<(Vec<N>, Option<Boxed>), Fault> {
        let s = &self.state;
        if s.forms.changes.is_empty() || !s.words.about(name).calls_at_once {
            return Ok((args, None));
        }
        // Two of them would change the same variables in two objects.
        let mut all = args.iter().enumerate().filter_map(|(n, arg)| Some((n, s.forms.changes.get(arg)?.clone())));
        let (Some((n, changes)), None) = (all.next(), all.next()) else { return Ok((args, None)) };
        let v = self.state.box_of("object", "");
        let node = self.made(Kind::Object, false, Vec::new(), v);
        for (name, scope, slot) in &changes.places {
            let key = self.state.word_constant(*name);
            let v = self.state.value_at(*scope, *slot).unwrap_or(Val::Other);
            let read = self.load(*scope, *slot, v);
            self.store(node, key, read);
        }
        let v = self.state.v(args[n]);
        let mut own = vec![self.state.constant(v)];
        own.extend(&changes.values);
        own.push(node);
        args[n] = self.made(Kind::Closure, false, own, v);
        Ok((args, Some(Boxed { node, changes })))
    }
    /// The call is over.
    pub(super) fn out_of_box(&mut self, boxed: &Boxed) -> Result<(), Fault> {
        for (name, scope, slot) in &boxed.changes.places {
            let s = &mut self.state;
            let key = s.word_constant(*name);
            let v = s.value_at(*scope, *slot).unwrap_or(Val::Other);
            let cell = s.place(boxed.node, key);
            let out = s.add(Node { cell, flags: LEFT, ..Node::two(Op::Cell, boxed.node, key, v) });
            self.store(*scope, *slot, out);
        }
        Ok(())
    }

    // ---- Scopes
    /// The scope that a bytecode names. One that there are copies of is found through the function that runs, see
    /// src/scope-copies.js, as long as nobody forgot how that one was found.
    pub(super) fn scope_of(&mut self, i: &Instruction, scope: Scope, id: Holder) -> Result<N, Fault> {
        let context = self.context_of(id)?;
        if !self.eyes.is_for_code() {
            return Ok(self.state.constant(context));
        }
        let f = self.state.top().ok_or(Fault::Outside)?;
        let of = self.state.function(f);
        let hops = if scope.is_current { 0 } else { of.number(i, 2) };
        let is_current = scope.is_current || of.register(i, 0)? == CONTEXT;
        // Counted from the scope that is the current one, or from one that PushContext put into a register
        let open = if is_current { f.inner } else { f.scope_in(of.register(i, 0)?) };
        let level = open.map(|open| hops - open);
        let (from, is_found) = (f.forms.from, f.forms.found_at == self.state.epoch);
        self.eyes.finds_scope(&mut self.state, level, id);
        let is_copy = self.state.what(context) == Some(What::Copied);
        if !(is_copy || self.eyes.asks_scopes()) {
            return Ok(self.state.constant(context));
        }
        if let Some(level) = level.filter(|level| *level < 0 && is_copy) {
            return self.own_scope(-level - 1, context);
        }
        let Some(level) = level.filter(|level| *level >= 0 && from != NONE && is_found) else {
            self.eyes.uses_own_scope(&mut self.state, level, context);
            return Ok(self.state.constant(context));
        };
        self.eyes.uses_scope(&mut self.state, level, context);
        if !is_copy {
            return Ok(self.state.constant(context));
        }
        let known = self.state.frame()?.forms.levels.iter().find(|(other, _)| *other == level);
        if let Some((_, node)) = known {
            return Ok(*node);
        }
        let s = &mut self.state;
        let key = s.scope_key(level);
        let cell = s.place(from, key);
        let node = s.add(Node { cell, ..Node::two(Op::Cell, from, key, context) });
        s.frame()?.forms.levels.push((level, node));
        Ok(node)
    }
    pub(super) fn context_of(&mut self, id: Holder) -> Result<Val, Fault> {
        if self.eyes.is_copy(&self.state, id) {
            return self.state.copy_of(id);
        }
        Ok(self.state.context(id))
    }
    // One that the function which runs has made itself, `at` scopes inside of the one it was made in. It is a new
    // object, which the trace has a number for once something is written into it.
    fn own_scope(&mut self, at: i64, scope: Val) -> Result<N, Fault> {
        if !self.eyes.is_new(&self.state, scope) {
            return Ok(self.state.constant(scope));
        }
        if let Some(node) = self.state.frame()?.forms.own_at(at).node {
            let is_it = matches!((self.state.v(node), scope), (Val::Object(a), Val::Object(b)) if a == b);
            return Ok(if is_it { node } else { self.state.constant(scope) });
        }
        let node = self.made(Kind::Object, false, Vec::new(), scope);
        let own = self.state.frame()?.forms.own_at(at);
        own.node = Some(node);
        for (closure, level) in own.closures.clone() {
            let key = self.state.scope_key(level);
            self.store(closure, key, node);
        }
        Ok(node)
    }
    // A new function takes the scopes with it that it was made in.
    fn with_scopes(&mut self, closure: N) -> Result<(), Fault> {
        let Some(inner) = self.state.frame()?.inner else { return Ok(()) };
        for level in 0..inner {
            let own = self.state.frame()?.forms.own_at(inner - 1 - level);
            let Some(node) = own.node else {
                own.closures.push((closure, level));
                continue;
            };
            let key = self.state.scope_key(level);
            self.store(closure, key, node);
        }
        for (level, node) in self.state.frame()?.forms.levels.clone() {
            let key = self.state.scope_key(level + inner);
            self.store(closure, key, node);
        }
        Ok(())
    }
}
impl State<'_> {
    // What lies in a place of memory. Of an old value only that is kept.
    fn value_at(&mut self, object: N, key: N) -> Option<Val> {
        let cell = self.place(object, key);
        let held = self.cells.get(&cell)?;
        Some(if held.node == NONE { held.v } else { self.v(held.node) })
    }
    fn word_constant(&mut self, word: Word) -> N {
        let text = self.texts.add_str(self.words.text(word));
        self.constant(Val::Text(text))
    }
    // The name under which a function holds the scope it was made in, or with `level` 1 the one around that
    fn scope_key(&mut self, level: i64) -> N {
        let text = self.texts.add_str(&format!("<scope {level}>"));
        self.constant(Val::Text(text))
    }
}
