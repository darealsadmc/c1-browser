//! Getters and setters in the formulas, as src/accessors.js and `#gets`, `#assign` and `#getsAccessor` of src/shadow.js
//! have them. An object holds the two functions of a property like two methods whose names no script can write:
//! `\0get v` and `\0set v`.

use super::code::Instruction;
use super::eyes::Eyes;
use super::node::{Node, Op, N, NONE};
use super::place::Place;
use super::state::{Called, Pending, Setting, State, CALL};
use super::words::What;
use super::Walk;
use crate::fault::Fault;
use crate::value::{Sign, Val};
use std::rc::Rc;

impl State<'_> {
    /// Whether this is the name of a getter or a setter
    pub(super) fn is_accessor_name(&self, key: N) -> bool {
        matches!(self.v(key), Val::Text(text) if self.forms.accessor_keys.contains_key(&text))
    }
    /// The key of the property that this getter or setter belongs to
    pub(super) fn accessor_of(&mut self, key: N) -> Option<N> {
        let Val::Text(text) = self.v(key) else { return None };
        let of = *self.forms.accessor_keys.get(&text)?;
        Some(if self.is_const(key) { self.constant(of) } else { self.nodes.arg(key, 1) })
    }
}
impl<E: Eyes> Walk<'_, E> {
    // The key of the place that holds the getter or the setter of a property
    fn accessor_key(&mut self, is_setter: bool, key: N) -> N {
        let s = &mut self.state;
        let head = if is_setter { "\0set " } else { "\0get " };
        let v = s.v(key);
        let known = if v.is_ref() { s.keys.named("[object Object]") } else { s.key(v).unwrap_or_default() };
        let name = match s.forms.accessor_names.get(&(is_setter, known)) {
            Some(name) => *name,
            None => {
                let units = head.encode_utf16().chain(s.keys.text_of(known)).collect();
                let text = s.texts.add(units);
                let name = Val::Text(text);
                s.forms.accessor_keys.insert(text, v);
                s.forms.accessor_names.insert((is_setter, known), name);
                name
            }
        };
        if s.is_const(key) {
            return s.constant(name);
        }
        let head = Val::Text(s.texts.add_str(head));
        let head = s.constant(head);
        s.add(Node::two(Op::Two(Sign::Add), head, key, name))
    }
    fn loses_accessor(&mut self) {
        let what = self.state.words.of("an accessor");
        self.eyes.lost(&mut self.state, Some(what));
    }
    fn accessor_place(&mut self, is_setter: bool, object: N, key: N) -> Place {
        let key = self.accessor_key(is_setter, key);
        self.state.place(object, key)
    }
    /// `{ get v() { … }, set v(w) { … } }`: V8 hands the object, the name and both functions to its runtime, and later
    /// runs them without a call. Behind a name that is worked out each function comes alone, and how many parameters it
    /// has tells which one it is.
    pub(super) fn gets_accessor(&mut self, all: &[N]) {
        let s = &mut self.state;
        let [object, key, given @ .., attributes] = all else { return };
        let is_one = |n: &N| matches!(s.v(*n), Val::Null) || s.what(s.v(*n)) == Some(What::Function);
        let Some(id) = s.id_of(s.v(*object)) else { return };
        if !matches!(s.v(*attributes), Val::Number(x) if x == 0.0) || !given.iter().all(is_one) {
            return;
        }
        let both = match *given {
            [first] => {
                let about = s.about(s.v(first));
                let parameters = s.code.functions.iter().find(|f| f.about == about).map(|f| f.parameters);
                match (parameters, s.v(*key)) {
                    (Some(2), Val::Text(_)) => [NONE, first],
                    (Some(_), Val::Text(_)) => [first, NONE],
                    _ => return self.loses_accessor(),
                }
            }
            [first, second] if matches!(s.v(*key), Val::Text(_)) => [first, second],
            _ => return self.loses_accessor(),
        };
        for (node, is_setter) in both.into_iter().zip([false, true]) {
            if node == NONE || matches!(self.state.v(node), Val::Null) {
                continue;
            }
            let place = self.accessor_place(is_setter, *object, *key);
            let v = self.state.v(node);
            self.state.forms.accessors.insert(place, v);
            let key = self.accessor_key(is_setter, *key);
            self.store(*object, key, node);
        }
        if let Some((node, inner)) = self.state.literals.get(&id).copied() {
            self.fill(node, inner, Some(self.state.v(*key)));
        }
    }
    /// The same for `Object.defineProperty(object, 'v', { get, set })` and `object.__defineGetter__('v', get)`, which
    /// stay the calls that they are.
    pub(super) fn defines_accessor(&mut self, name: &str, receiver: N, args: &[N]) {
        let at = |n: usize| args.get(n).copied().unwrap_or(NONE);
        let (object, key, about, kinds) = match name {
            "defineProperty" => (at(0), at(1), at(2), &[false, true][..]),
            "__defineGetter__" => (receiver, at(0), at(1), &[false][..]),
            "__defineSetter__" => (receiver, at(0), at(1), &[true][..]),
            _ => return,
        };
        let s = &mut self.state;
        if object == NONE || key == NONE || about == NONE || !s.v(object).is_ref() || !s.v(key).is_plain() {
            return;
        }
        let Some(own) = s.id_of(s.v(about)) else { return };
        let is_only = name != "defineProperty";
        let mut held = [false, true].map(|is_setter| {
            let key = s.keys.named(if is_setter { "set" } else { "get" });
            s.held_now(Place::new(own, key))
        });
        if is_only {
            held = [None, None];
        } else if held.iter().all(Option::is_none) {
            self.without_accessor(object, key);
        }
        for is_setter in kinds {
            let now = held[*is_setter as usize];
            let (node, v) = match now {
                _ if is_only => (about, self.state.v(about)),
                Some(now) => (now.node, now.v),
                None => continue,
            };
            if !self.state.is_code(v) {
                continue;
            }
            let place = self.accessor_place(*is_setter, object, key);
            let s = &mut self.state;
            s.forms.accessors.insert(place, v);
            if node != NONE {
                let held = super::state::Held { node, v: Val::Other, epoch: s.epoch, at: s.steps };
                s.cells.insert(place, held);
            }
        }
    }
    pub(super) fn without_accessor(&mut self, object: N, key: N) {
        let s = &self.state;
        if s.forms.accessors.is_empty() || !s.v(object).is_ref() || s.v(key).is_other() {
            return;
        }
        for is_setter in [false, true] {
            let place = self.accessor_place(is_setter, object, key);
            self.state.forms.accessors.remove(&place);
        }
    }
    // Whether to read or write a property is to call a function of the script, which then is the call of this bytecode
    fn calls_accessor(&mut self, object: N, key: N, set: Option<N>) -> Result<bool, Fault> {
        let s = &self.state;
        if s.forms.accessors.is_empty() || !s.v(object).is_ref() || s.v(key).is_other() {
            return Ok(false);
        }
        let place = self.accessor_key(set.is_some(), key);
        let cell = self.state.place(object, place);
        let Some(v) = self.state.forms.accessors.get(&cell).copied() else { return Ok(false) };
        let callee = self.load(object, place, v);
        let newest = self.state.newest;
        let args = set.into_iter().collect();
        let call = Called {
            callee,
            receiver: object,
            args,
            name: 0,
            is_spread: false,
            newest,
            parents: Rc::from([]),
            boxed: None,
        };
        let f = self.state.frame()?;
        f.call = Some(Rc::new(call));
        f.entry = -1;
        // One that was not seen to run, such as a function of the browser: then the write is all that is known.
        if let Some(node) = set {
            f.pending = Some(Pending::Sets { object, key, node });
        }
        Ok(true)
    }
    pub(super) fn gets(&mut self, i: &Instruction, object: N, key: N) -> Result<(), Fault> {
        let mut pending = Pending::Read { object, key };
        if self.eyes.is_for_code() {
            self.state.frame()?.set = Some(Setting { by: i.offset, object, node: NONE });
            if self.state.nodes.itself(object).is_some() && matches!(self.state.v(key), Val::Null) {
                // What a class has under a name of V8's own are the values of its fields, as one function.
                pending = Pending::Constant;
            } else {
                self.calls_accessor(object, key, None)?;
                if self.eyes.is_access(&self.state, object) {
                    pending = Pending::GetsAsStep { object, key };
                }
            }
        }
        self.state.frame()?.pending = Some(pending);
        Ok(())
    }
    /// `object.key = value`, which runs the setter if there is one, and the same in a literal or a class, which does
    /// not.
    pub(super) fn assign(&mut self, i: &Instruction, object: N, key: N, node: N) -> Result<(), Fault> {
        if !self.state.code.names[i.name as usize].text.starts_with("Set") {
            self.without_accessor(object, key);
            self.store(object, key, node);
            return Ok(());
        }
        self.state.frame()?.set = Some(Setting { by: i.offset, object, node });
        if !self.eyes.is_for_code() {
            self.store(object, key, node);
            return Ok(());
        }
        let is_known = self.calls_accessor(object, key, Some(node))?;
        if self.eyes.is_access(&self.state, object) {
            self.state.frame()?.pending = Some(Pending::SetsAsStep { object, key, node, is_known });
        } else if matches!(self.state.v(key), Val::Null) {
            self.apart(|walk| walk.store(object, key, node)); // The fields of a class, see gets()
        } else if !is_known && self.is_push(object, key) {
            self.push(object, &[node], Val::Undefined);
        } else if !is_known {
            self.store(object, key, node);
        }
        Ok(())
    }
    // `list[list.length] = v` is what push() does.
    fn is_push(&mut self, list: N, key: N) -> bool {
        let s = &self.state;
        let v = s.v(list);
        let Some(id) = s.id_of(v).filter(|_| s.is_array(v)) else { return false };
        if !matches!(s.v(key), Val::Number(x) if s.length_of(v) == Some(x)) {
            return false;
        }
        let held = s.held_now(super::state::State::length_cell(id)).map_or(NONE, |held| held.node);
        let from = s.nodes.get(key).from;
        let length = if from == NONE { key } else { from };
        let of = s.nodes.size(length).of;
        held != NONE && held == if of == NONE { length } else { of }
    }
    // A step of the program, like a call
    pub(super) fn accessed(&mut self, name: &str, args: Vec<N>, v: Val) -> N {
        let s = &mut self.state;
        let (name, callee) = (s.words.of(name), s.constant(Val::Other));
        let node = s.add_call(name, callee, args, v, CALL);
        self.eyes.call(&mut self.state, node);
        node
    }
    /// What V8 gave for one of these
    pub(super) fn gave_access(&mut self, pending: Pending, v: Val, has_entered: bool) -> N {
        match pending {
            Pending::GetsAsStep { object, key } => return self.accessed("get []", vec![object, key], v),
            Pending::SetsAsStep { object, key, node, is_known } => {
                self.accessed("set []", vec![object, key, node], Val::Undefined);
                // What a setter wrote shows by itself.
                if !is_known {
                    self.apart(|walk| walk.store(object, key, node));
                }
            }
            Pending::Sets { object, key, node } if !has_entered => self.store(object, key, node),
            _ => {}
        }
        self.state.constant(Val::Other)
    }
}
