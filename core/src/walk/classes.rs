//! Classes with a parent, as the formulas of a program need them: which constructors stand above one, which of them
//! makes the object, and an object that only the formulas have until a bytecode tells its number.

use super::code::Slot;
use super::eyes::Eyes;
use super::node::{Kind, Node, Op, N, NONE};
use super::state::{Called, Pending};
use super::words::{What, Word};
use super::Walk;
use crate::fault::Fault;
use crate::value::Val;
use std::rc::Rc;

impl<E: Eyes> Walk<'_, E> {
    /// `class A extends B`: V8 hands a description, the constructor and B to its runtime. A parent that the program
    /// picks is another one the next time.
    pub(super) fn gets_parent(&mut self, about: N, constructor: N, parent: N) -> bool {
        let is_in_step = self.eyes.is_in_step(&self.state);
        let s = &mut self.state;
        let id = s.object(s.v(constructor)).filter(|o| o.what == What::Function).map(|o| o.id);
        let Some(id) = id.filter(|_| s.v(about).is_other()) else { return false };
        if is_in_step {
            s.forms.classes.insert(id);
        }
        let Node { op, args: [holder, key], v, .. } = *s.nodes.get(parent);
        let is_fixed = match op {
            Op::Cell => s.is_const(key),
            Op::Const | Op::Reg => true,
            _ => s.name_of(parent) == "fresh",
        };
        if s.is_code(v) && (is_fixed || !is_in_step) {
            let is_of_page = op == Op::Cell && s.about(s.v(holder)) == "global";
            let parent = if is_of_page { parent } else { s.constant(v) };
            s.forms.parents.insert(id, parent);
        }
        true
    }
    /// `super()`: V8 looks for the next constructor above that somebody wrote. If there is none it makes the object at
    /// once and leaves the call out. Which of them it was shows only behind that.
    pub(super) fn finds_parents(&mut self, from: Slot, register: Slot) -> Result<(), Fault> {
        let node = self.get(from);
        let s = &mut self.state;
        let mut at = s.nodes.itself(node).unwrap_or_else(|| s.v(node));
        let mut parents = Vec::new();
        while let Some(up) = s.id_of(at).and_then(|id| s.forms.parents.get(&id)).copied() {
            if parents.len() > s.forms.parents.len() {
                return Err(Fault::Wrong("a class above itself"));
            }
            parents.push(up);
            at = s.v(up);
        }
        if parents.is_empty() {
            return Ok(());
        }
        let what = s.words.of("a constructor");
        let node = s.given(Val::Other, what);
        s.forms.chains.push((node, parents.into()));
        s.frame()?.forms.parents = node;
        self.put(register, node)
    }
    /// The function that begins stays a call. If the script has it under a name that nothing else ever gets, the program
    /// has it under that name too, and not as something that it was given.
    pub(super) fn names_callee(&mut self, call: &Called, code: u32) {
        let s = &mut self.state;
        let passes = matches!(s.words.text(call.name), "apply" | "call");
        let found = if passes { call.receiver } else { call.callee };
        if !self.eyes.is_at_home(s, found, code) {
            return;
        }
        let named = s.constant(s.v(found));
        let (callee, receiver) = if passes { (call.callee, named) } else { (named, call.receiver) };
        let call = Rc::new(Called { callee, receiver, ..call.clone() });
        if let Some(caller) = s.frames.last_mut() {
            if let Some(Pending::Call(known)) = &mut caller.pending {
                *known = call.clone();
            }
            (caller.call, caller.failed) = (Some(call.clone()), Some(call));
        }
    }
    /// Which of the constructors above it was shows in the function that begins.
    pub(super) fn picks_parent(&mut self, code: u32) -> Result<(), Fault> {
        let Some(call) = self.state.top().and_then(|f| f.call.clone()) else { return Ok(()) };
        if let Some(callee) = call.parents.iter().copied().find(|n| self.is_function(*n, code)) {
            let call = Called { callee, ..(*call).clone() };
            self.state.frame()?.call = Some(Rc::new(call));
        }
        Ok(())
    }
    /// The new object that a constructor of the script gets as `this`. The function is on top of the others already.
    pub(super) fn built_by(&mut self, v: Option<Val>) -> Result<N, Fault> {
        let s = &self.state;
        let caller = s.frames.len().checked_sub(2).map(|n| &s.frames[n]).filter(|f| f.forms.built == NONE);
        let call = caller.and_then(|f| f.call.as_ref()).filter(|call| s.words.text(call.name) == "new");
        let (Some(call), Some(v)) = (call, v.filter(|v| v.is_ref())) else { return Ok(NONE) };
        if !self.eyes.is_new(s, v) || s.what(s.v(call.callee)) != Some(What::Function) {
            return Ok(NONE);
        }
        let node = self.made(Kind::Instance, false, Vec::new(), v);
        let caller = self.state.frames.len() - 2;
        self.state.frames[caller].forms.built = node;
        Ok(node)
    }
    /// The constructors above that a node can be, if it is such a one
    pub(super) fn parents_of(&self, n: N) -> Rc<[N]> {
        let found = self.state.forms.chains.iter().rfind(|(node, _)| *node == n);
        found.map_or_else(|| Rc::from([]), |(_, parents)| parents.clone())
    }
    /// V8 made the object itself, and no constructor ran.
    pub(super) fn builds(&mut self) -> Result<(), Fault> {
        let v = self.state.box_of("object", "");
        let Some(id) = self.state.id_of(v).filter(|_| self.eyes.is_new(&self.state, v)) else { return Ok(()) };
        self.state.forms.unseen.insert(id);
        let node = self.made(Kind::Instance, false, Vec::new(), v);
        self.state.name_in(id, None);
        let f = self.state.frame()?;
        let parents = f.forms.parents;
        let mut all: Vec<(u32, Slot)> = f.registers.iter().zip(0..).map(|(r, slot)| (r.since, slot)).collect();
        all.retain(|(_, slot)| f.registers[*slot as usize].node == parents);
        all.sort_unstable();
        for (_, slot) in all {
            self.put(slot, node)?;
        }
        Ok(())
    }
    /// An object of builds() gets its number.
    pub(super) fn is_seen(&mut self, node: N, v: Val) {
        let s = &self.state;
        if s.forms.unseen.is_empty() || node == NONE || !v.is_ref() {
            return;
        }
        if s.id_of(s.v(node)).is_some_and(|id| s.forms.unseen.contains(&id)) {
            self.is_read(node, v);
        }
    }
    /// `constructor(...args) { super(...args); }` that nobody wrote
    pub(super) fn forwards(&mut self, target: Slot, what: Word) -> Result<(), Fault> {
        let f = self.state.top().ok_or(Fault::Outside)?;
        let (given, passed, spread) = (f.given.clone(), f.passed.clone(), f.spread);
        let mut args = Vec::new();
        for (n, v) in given.into_iter().enumerate().skip(1) {
            let own = passed.get(n).copied().filter(|n| *n != NONE);
            let own = own.filter(|n| self.state.is_same(self.state.v(*n), v));
            args.push(own.unwrap_or_else(|| self.state.given(v, what)));
        }
        if let Some((list, at)) = spread {
            args.truncate(at.max(1) - 1);
            args.push(list);
        }
        let callee = self.get(target);
        self.construct(callee, args, spread.is_some())
    }
}
