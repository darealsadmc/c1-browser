//! What each bytecode does: `#execute` of src/shadow.js, and what V8 gave for it behind that.

use super::by_name::Variable;
use super::code::{Does, Instruction, Literal, Question, Rule, Scope, Slot, CLOSURE, CONTEXT};
use super::eyes::Eyes;
use super::formula::number;
use super::node::{Call, Kind, Node, Op, LOOKED_UP, N, NONE};
use super::place::{Holder, Place, MODULES, SCOPE};
use super::state::{Caught, Frame, Pending, Register, State, Suspended, Thrown, CALL};
use super::words::{What, Word};
use super::Walk;
use crate::fault::Fault;
use crate::value::big::Big;
use crate::value::{Sign, Val, TYPES};

const CAUGHT: i64 = 2; // The place of `e` in the scope of `catch (e)`
                       // What an object without any names of its own has all the same
const OF_OBJECT: &str = "\
constructor __defineGetter__ __defineSetter__ hasOwnProperty __lookupGetter__ __lookupSetter__ \
isPrototypeOf propertyIsEnumerable toString valueOf __proto__ toLocaleString";

/// Which object of a `with` has a name
enum Within {
    One(N),
    None,
    NobodyKnows,
}

impl<E: Eyes> Walk<'_, E> {
    // ---- Registers
    pub(super) fn put(&mut self, slot: Slot, node: N) -> Result<(), Fault> {
        let epoch = self.state.epoch;
        let f = self.state.frame()?;
        let at = slot as usize;
        if at >= f.registers.len() {
            f.registers.resize(at + 1, Register { node: NONE, epoch: 0, since: 0 });
        }
        let since = if f.registers[at].node == NONE {
            f.count += 1;
            f.count
        } else {
            f.registers[at].since
        };
        f.registers[at] = Register { node, epoch, since };
        self.eyes.put(&mut self.state, slot, node);
        Ok(())
    }
    pub(super) fn get(&mut self, slot: Slot) -> N {
        self.get_in(None, slot)
    }
    /// `gone`: the function that it is a register of, if that one is over
    pub(super) fn get_in(&mut self, gone: Option<&Frame>, slot: Slot) -> N {
        let s = &mut self.state;
        // Only a call asks which function it is: a handler can be made anew each time, and be another one.
        if slot == CLOSURE {
            let itself = gone.or(s.top()).map_or(Val::Undefined, |f| f.itself);
            let node = s.constant(Val::Other);
            s.nodes.set_itself(node, itself);
            return node;
        }
        let Some(held) = gone.or(s.top()).and_then(|f| f.register(slot)).copied() else {
            return s.constant(Val::Other);
        };
        if !s.is_old(held.epoch) || self.is_kept(held.node, Place::NONE) {
            return held.node;
        }
        let s = &mut self.state;
        let was = held.node;
        let (code, frame) = gone.or(s.top()).map_or((NONE, 0), |f| (f.code, f.id));
        let of = s.nodes.get(was);
        let is_looked_up = of.is(LOOKED_UP) || (of.op == Op::Cell && !s.is_const(of.args[1]));
        let flags = if is_looked_up { LOOKED_UP } else { 0 };
        let node = s.add(Node { p: code, q: slot, flags, ..Node::new(Op::Reg, s.v(was)).in_frame(frame) });
        if let Some(itself) = s.nodes.itself(was) {
            s.nodes.set_itself(node, itself);
        }
        let epoch = s.epoch;
        let top = s.frames.last_mut().filter(|_| gone.is_none());
        if let Some(place) = top.and_then(|f| f.registers.get_mut(slot as usize)) {
            place.node = node;
            place.epoch = epoch;
        }
        self.eyes.aged(&mut self.state, node, was);
        node
    }

    // ---- What fails
    /// An operation that fails is a step of the program like a call, and what it gives is the error. When a function that
    /// it ran threw, that is known already.
    pub(super) fn fails(&mut self) -> Result<(), Fault> {
        let is_for_code = self.eyes.is_for_code();
        let Some(f) = self.state.top() else { return Ok(()) };
        let (is_outside, entered, step) = (f.forms.outside, f.entered, self.state.steps);
        if self.state.thrown.is_some_and(|thrown| thrown.step == step && thrown.is_outside == is_outside) {
            return Ok(());
        }
        // Without a program nobody asks which call it was that a function of the script left.
        let mut node = match f.failed.clone().filter(|_| is_for_code || !entered) {
            Some(call) => self.node_of(&call, Val::Other, entered)?,
            None => NONE,
        };
        if is_for_code {
            if node == NONE {
                node = self.operation()?;
            }
            let s = &self.state;
            let is_step = |n: N| s.nodes.get(n).op == Op::Call && s.nodes.call(n).is_some_and(|call| !call.is_pure);
            if node != NONE && !is_step(node) {
                node = self.accessed("tried", vec![node], Val::Other);
            }
        } else {
            node = NONE;
        }
        self.state.thrown = Some(Thrown { node, step, is_outside, is_step: node != NONE });
        Ok(())
    }
    // What the last bytecode did, or NONE if there is no formula for that.
    fn operation(&mut self) -> Result<N, Fault> {
        let code = self.state.code;
        let Some(f) = self.state.top() else { return Ok(NONE) };
        let Some(i) = f.last else { return Ok(NONE) };
        let (of, name) = (&code.functions[f.code as usize], code.names[i.name as usize].text.as_str());
        let (was, acc, call) = (f.was, f.acc, f.call.clone());
        let pool = |n: u32| of.constant(&i, n);
        let slot = |n: u32| of.register(&i, n);
        Ok(match i.does {
            Does::Two(_) | Does::WithNumber(_) => acc,
            Does::Increase | Does::Decrease | Does::Negate | Does::BitNot | Does::ToNumber | Does::ToNumeric
                if acc != was =>
            {
                acc
            }
            Does::ToName | Does::ToText => self.state.add(Node::one(Op::Text, was, Val::Other)),
            Does::Named => {
                let object = self.get(slot(0)?);
                let key = self.state.constant(pool(1));
                self.failed_read(object, key)
            }
            Does::Keyed if name == "GetKeyedProperty" => {
                let object = self.get(slot(0)?);
                let key = self.key_of(was);
                self.failed_read(object, key)
            }
            Does::Global if name == "LdaGlobal" => {
                let s = &mut self.state;
                let name =
                    if let Val::Text(n) = pool(0) { String::from_utf16_lossy(s.texts.units(n)) } else { String::new() };
                let word = s.words.of(&name);
                s.add(Node { p: word, ..Node::new(Op::Global, Val::Other) })
            }
            Does::In | Does::InstanceOf => {
                let op = if i.does == Does::In { Op::In } else { Op::InstanceOf };
                let key = self.get(slot(0)?);
                self.state.add(Node::two(op, key, was, Val::Other))
            }
            Does::Construct => {
                let Some(call) = call else { return Ok(NONE) };
                self.eyes.takes(&mut self.state, &call.args);
                let node = self.state.add_call(call.name, call.callee, call.args.clone(), Val::Other, CALL);
                self.eyes.call(&mut self.state, node);
                node
            }
            Does::Iterator => {
                let from = self.get(slot(0)?);
                self.made(Kind::Iterator, false, vec![from], Val::Other)
            }
            Does::ListOf => {
                let all = self.state.spread(was);
                self.made(Kind::List, false, vec![all], Val::Other)
            }
            _ => NONE,
        })
    }
    fn failed_read(&mut self, object: N, key: N) -> N {
        if self.eyes.is_access(&self.state, object) {
            return self.accessed("get []", vec![object, key], Val::Other);
        }
        self.state.add(Node::two(Op::Cell, object, key, Val::Other))
    }

    // ---- Calculations
    pub(super) fn two(&mut self, sign: Sign, a: N, b: N) -> N {
        let s = &mut self.state;
        let (x, y) = (s.v(a), s.v(b));
        let v = s.calculated(sign, x, y);
        if v.is_other() || !x.is_plain() || !y.is_plain() || !s.is_const(a) || !s.is_const(b) {
            return s.add(Node::two(Op::Two(sign), a, b, v));
        }
        let node = s.constant(v);
        self.eyes.folded(&mut self.state, node, a, b);
        node
    }
    fn with_number(&mut self, sign: Sign, a: N, n: f64) -> N {
        let b = self.state.constant(Val::Number(n));
        self.two(sign, a, b)
    }
    // What `++` and `--` count by
    fn one_for(&mut self, node: N) -> N {
        let s = &mut self.state;
        let is_big = matches!(s.v(node), Val::BigInt(_));
        let one = if is_big { s.texts.big(Big::one()) } else { Val::Number(1.0) };
        s.constant(one)
    }
    // What `++` adds one to. What lies in memory can be a text the next time, which becomes a number first. A variable
    // of the interpreter that held a number counts something.
    fn counted(&mut self, node: N) -> N {
        let s = &mut self.state;
        if s.is_numeric(node) || matches!(s.v(node), Val::BigInt(_)) {
            return node;
        }
        let site = s.top().map(|f| s.code.site(f.code, f.last.map_or(0, |i| i.offset)));
        let is_text = site.is_some_and(|site| s.as_texts.contains(&site));
        if number(s.v(node)).is_some() && !s.is_in_memory(node) && !is_text {
            self.eyes.counts(&mut self.state, node);
            return node;
        }
        s.one(Op::Number, node)
    }
    fn type_of(&mut self, node: N) -> N {
        let s = &mut self.state;
        let v = match s.v(node) {
            Val::Other => Val::Other,
            Val::Number(_) => type_named("number"),
            Val::Text(_) | Val::Cut(_) => type_named("string"),
            Val::Bool(_) => type_named("boolean"),
            Val::BigInt(_) => type_named("bigint"),
            Val::Undefined => type_named("undefined"),
            v if s.is_code(v) => type_named("function"),
            _ => type_named("object"),
        };
        s.add(Node::one(Op::TypeOf, node, v))
    }
    fn question(&mut self, question: Question, acc: N) -> N {
        let s = &mut self.state;
        let v = s.v(acc);
        let answer = |is| if v.is_other() { Val::Other } else { Val::Bool(is) };
        let (sign, other, is) = match question {
            Question::Itself => return acc,
            Question::Receiver if s.iterated.is_given(s.id_of(v)) => return s.constant(Val::Bool(true)),
            Question::Receiver => {
                // V8 checks what next() gave. The browser's own iterators always give an object, so this is known.
                let callee = s.nodes.call(acc).map_or(NONE, |call| call.callee);
                if s.name_of(acc) == "next" && callee != NONE && s.is_native(s.v(callee)) {
                    return s.constant(Val::Bool(true));
                }
                return s.add(Node::one(Op::IsObject, acc, answer(v.is_ref())));
            }
            Question::Null => (Sign::Same, Val::Null, matches!(v, Val::Null)),
            Question::Undefined => (Sign::Same, Val::Undefined, matches!(v, Val::Undefined)),
            Question::Nothing => (Sign::Equal, Val::Null, v.is_nothing()),
        };
        let other = s.constant(other);
        s.add(Node::two(Op::Two(sign), acc, other, answer(is)))
    }

    // ---- Scopes
    fn variable(&mut self, place: Variable) -> Result<(N, N), Fault> {
        let context = self.context_of(place.context)?;
        let s = &mut self.state;
        let slot = s.slot(place.slot);
        Ok((s.constant(context), s.constant(slot)))
    }
    // How many scopes of the function lie outside of the one that a bytecode uses.
    fn level_of(&self, i: &Instruction, scope: Scope) -> Option<i64> {
        let f = self.state.top()?;
        let of = self.state.function(f);
        if scope.is_current {
            return Some(f.inner? - 1);
        }
        let slot = of.register(i, 0).ok()?;
        let at = if slot == CONTEXT { f.inner? } else { f.scope_in(slot)? };
        Some(at - of.number(i, 2) - 1)
    }
    // `catch (e)`: the scope begins with what was caught in it, which no bytecode writes there.
    fn catches(&mut self, i: &Instruction, scope: Scope, object: N, key: N) {
        if number(self.state.v(key)) != Some(CAUGHT as f64) {
            return;
        }
        let level = self.level_of(i, scope);
        let caught = level.and_then(|level| self.state.top()?.caught_at(level));
        let Some(Caught { node, epoch }) = caught else { return };
        let cell = self.state.place(object, key);
        if epoch == self.state.epoch && !self.state.cells.contains_key(&cell) {
            self.store(object, key, node);
        }
    }
    fn in_scope(&mut self, i: &Instruction, scope: Scope, context: Holder) -> Result<(), Fault> {
        let s = &mut self.state;
        let f = s.top().ok_or(Fault::Outside)?;
        let (acc, slot) = (f.acc, s.function(f).number(i, if scope.is_current { 0 } else { 1 }));
        let v = s.v(acc);
        let slot_key = s.key(Val::Number(slot as f64)).ok_or(Fault::Wrong("the place of a variable"))?;
        if let (true, Some(by_name)) = (scope.stores, &mut s.by_name) {
            by_name.wrote(context, slot_key, v, &mut s.texts);
        }
        let object = self.scope_of(i, scope, context)?;
        let key = self.state.constant(Val::Number(slot as f64));
        if !scope.stores {
            self.catches(i, scope, object, key);
            self.state.frame()?.pending = Some(Pending::Slot { object, key, context });
            return Ok(());
        }
        if slot == CAUGHT {
            if let Some(level) = self.level_of(i, scope) {
                self.state.frame()?.forget_caught(level); // It gets another value
            }
        }
        let s = &self.state;
        let is_class = !s.forms.classes.is_empty() && s.id_of(v).is_some_and(|id| s.forms.classes.contains(&id));
        if is_class || s.privates.contains_key(&acc) {
            self.apart(|walk| walk.store(object, key, acc));
        } else {
            self.store(object, key, acc);
        }
        if scope.is_current {
            self.state.frame()?.forms.stored = object;
        }
        let s = &mut self.state;
        if let Some(name) = s.privates.get(&acc).copied() {
            let place = s.place(object, key);
            s.private_places.insert(place, name);
        }
        Ok(())
    }
    // Inside of `with (object) { k = 1; }` V8 asks the objects from the inside out which of them has `k`, and so does
    // the program.
    fn within(&mut self, key: N, at: u32) -> Within {
        let inner = self.state.top().and_then(|f| f.inner).unwrap_or(0);
        for level in (1..=inner).rev() {
            let Some(object) = self.state.top().and_then(|f| f.with_at(level)) else { continue };
            let Some(has) = self.has_name(object, key) else { return Within::NobodyKnows };
            let s = &mut self.state;
            // An object that the instruction made has the same names for every input.
            let asked = s.add(Node::two(Op::In, key, object, Val::Bool(has)));
            if s.name_of(object) != "fresh" {
                self.eyes.branch(&mut self.state, asked, has, at);
            }
            if has {
                return Within::One(object);
            }
        }
        Within::None
    }
    // Whether an object has a property, or None if the recording does not say so.
    fn has_name(&mut self, object: N, key: N) -> Option<bool> {
        let s = &mut self.state;
        if s.what(s.v(object)) != Some(What::Object) {
            return None; // A list keeps some names to itself, see unscopables
        }
        let cell = s.place(object, key);
        if s.held_now(cell).is_some_and(|held| !held.is_over) {
            return Some(true);
        }
        let is_all_known = s.name_of(object) == "fresh"
            && s.nodes.args(object).is_empty()
            && !s.id_of(s.v(object)).is_some_and(|id| s.forms.was_spoiled(id));
        let Val::Text(name) = s.v(key) else { return None };
        let name = String::from_utf16_lossy(s.texts.units(name));
        let is_common = OF_OBJECT.split_ascii_whitespace().any(|one| one == name);
        (is_all_known && !is_common).then_some(false)
    }

    // ---- Bytecodes
    pub(super) fn execute(&mut self, i: Instruction, context: Option<Holder>) -> Result<(), Fault> {
        let code = self.state.code;
        let f = self.state.top().ok_or(Fault::Outside)?;
        let (of, acc) = (&code.functions[f.code as usize], f.acc);
        let name = &code.names[i.name as usize];
        if let (Some(scope), Some(context)) = (name.scope, context) {
            return self.in_scope(&i, scope, context);
        }
        let number = |n: u32| of.number(&i, n);
        let slot = |n: u32| of.register(&i, n);
        let pool = |n: u32| of.constant(&i, n);
        let made = match i.does {
            Does::PutShort(slot) => return self.put(slot, acc),
            Does::Two(sign) => {
                let a = self.get(slot(0)?);
                if sign == Sign::Add && self.joins_list(a, acc)? {
                    return Ok(());
                }
                self.two(sign, a, acc)
            }
            Does::WithNumber(sign) => {
                let b = self.state.constant(Val::Number(number(0) as f64));
                if sign == Sign::Add && self.joins_list(acc, b)? {
                    return Ok(());
                }
                self.two(sign, acc, b)
            }
            Does::JumpIf(question) => {
                if let Some(question) = question {
                    let asked = self.question(question, acc);
                    let v = self.state.v(asked);
                    let answer = match v {
                        Val::Other => self.way_taken(&i),
                        v => self.state.texts.truth(v),
                    };
                    if !self.is_answered(&i, acc) {
                        self.eyes.branch(&mut self.state, asked, answer, i.offset);
                    }
                }
                return Ok(());
            }
            Does::Load => self.get(slot(0)?),
            Does::Store => return self.put(slot(0)?, acc),
            Does::Move => {
                let from = slot(0)?;
                let node = match from {
                    CONTEXT => self.state.constant(Val::Other),
                    _ => self.get(from),
                };
                return self.put(slot(1)?, node);
            }
            Does::Zero => self.state.constant(Val::Number(0.0)),
            Does::Smi => self.state.constant(Val::Number(number(0) as f64)),
            Does::Undefined => self.state.constant(Val::Undefined),
            Does::Null => self.state.constant(Val::Null),
            Does::True => self.state.constant(Val::Bool(true)),
            Does::False => self.state.constant(Val::Bool(false)),
            Does::Hole | Does::JumpLoop => self.state.constant(Val::Other),
            Does::Constant => self.state.constant(pool(0)),
            Does::Increase => {
                let (a, by) = (self.counted(acc), self.one_for(acc));
                self.two(Sign::Add, a, by)
            }
            Does::ForInStep => {
                let a = self.get(slot(0)?);
                let next = self.with_number(Sign::Add, a, 1.0);
                return self.put(slot(0)?, next);
            }
            Does::Decrease => {
                let by = self.one_for(acc);
                self.two(Sign::Subtract, acc, by)
            }
            Does::Negate => self.state.one(Op::Neg, acc),
            Does::BitNot => self.state.one(Op::BitNot, acc),
            Does::ToNumber if self.state.is_numeric(acc) => acc,
            Does::ToNumber => self.state.one(Op::Number, acc),
            Does::ToNumeric => self.counted(acc),
            Does::ToBoolean => self.state.one(Op::Bool, acc),
            Does::ToName if self.state.v(acc).is_other() => return Ok(()), // A symbol is a name of its own
            Does::ToName | Does::ToText => return self.to_text(acc),
            Does::Not => self.state.one(Op::Not, acc),
            Does::TestNull | Does::TestUndefined => {
                let other = if i.does == Does::TestNull { Val::Null } else { Val::Undefined };
                let other = self.state.constant(other);
                self.two(Sign::Same, acc, other)
            }
            Does::TestUndetectable => return self.wait(Pending::Undetectable(acc)),
            Does::TestTypeOf => {
                let known = usize::try_from(number(0)).ok().filter(|n| *n < TYPES.len());
                let is = self.type_of(acc);
                let other = self.state.constant(known.map_or(Val::Undefined, |n| Val::Text(n as u32)));
                self.two(Sign::Same, is, other)
            }
            Does::TypeOf => self.type_of(acc),
            Does::PushContext => {
                let node = self.state.nodes.get(acc);
                let within = if node.op == Op::Given { node.from } else { NONE };
                let slot = slot(0)?;
                let f = self.state.frame()?;
                let inner = f.inner;
                f.forms.own.retain(|own| Some(own.at) != inner);
                if let (Some(found), Some(inner)) = (&f.forms.found, inner) {
                    found.borrow_mut().remove(&(-inner - 1));
                }
                // It holds the scope from before now
                if let Some(place) = f.registers.get_mut(slot as usize) {
                    place.node = NONE;
                }
                f.push_scope(slot, within);
                return Ok(());
            }
            Does::PopContext => {
                let slot = slot(0)?;
                let f = self.state.frame()?;
                f.pop_scope(slot);
                return Ok(());
            }
            Does::Nothing => return Ok(()),
            Does::Switch => {
                self.eyes.pick(&mut self.state, acc);
                return Ok(());
            }
            Does::Lookup { has_slot } => {
                let key = self.state.constant(pool(0));
                let within = self.within(key, i.offset);
                if let Within::One(object) = within {
                    return self.wait(Pending::Within { object, key });
                }
                let slot = if has_slot { self.state.key(Val::Number(number(1) as f64)) } else { None };
                let is_lost = matches!(within, Within::NobodyKnows);
                return self.wait(Pending::Lookup { name: key, slot, is_lost });
            }
            Does::StoreLookup => return self.store_lookup(pool(0), acc, i.offset),
            Does::Global => {
                let key = self.state.constant(pool(0));
                return self.wait(Pending::Global(key));
            }
            Does::StoreGlobal => {
                let name = pool(0);
                let page = self.of_page(name, self.state.v(acc));
                let key = self.state.constant(name);
                self.store(page, key, acc);
                let s = &mut self.state;
                if let (1, Some(key), Some(page)) = (s.frames.len(), s.key(name), s.id_of(s.page)) {
                    if s.shared.page_names.contains(&key) {
                        s.cells.remove(&super::place::Place::new(page, key));
                    }
                }
                self.state.constant(Val::Other)
            }
            // What a module exports lies in its cells, for all functions in it. What it imports can change in between.
            Does::Module { stores } => {
                let object = self.state.context(MODULES + super::place::small_id(of.script.into())?);
                let (object, key) = (self.state.constant(object), self.state.constant(Val::Number(number(0) as f64)));
                if stores {
                    self.store(object, key, acc);
                    return Ok(());
                }
                return self.wait(Pending::Within { object, key });
            }
            Does::Named => {
                let object = self.get(slot(0)?);
                let key = self.state.constant(pool(1));
                return self.gets(&i, object, key);
            }
            Does::Keyed => {
                let object = self.get(slot(0)?);
                let key = self.key_of(acc);
                return self.gets(&i, object, key);
            }
            Does::SetNamed { is_literal } => {
                if self.state.is_length(pool(1)) {
                    self.deletes();
                }
                let object = self.get(slot(0)?);
                let key = self.state.constant(pool(1));
                self.assign(&i, object, key, acc)?;
                let s = &self.state;
                let filled = s.id_of(s.v(object)).filter(|_| is_literal).and_then(|id| s.literals.get(&id)).copied();
                if let Some((node, inner)) = filled {
                    self.fill(node, inner, Some(pool(1)));
                }
                self.state.constant(Val::Other)
            }
            // As if it were a method of the object: it changes it, and gives whether it could.
            Does::Delete => {
                let object = self.get(slot(0)?);
                let cell = self.state.place(object, acc);
                return self.wait(Pending::Delete { object, key: acc, cell });
            }
            Does::SetKeyed => {
                let object = self.get(slot(0)?);
                let key = self.get(slot(1)?);
                let key = self.key_of(key);
                if self.state.is_length_name(key) {
                    self.deletes();
                }
                let length = self.state.length_of(self.state.v(object));
                let is_behind = name.text == "StaInArrayLiteral"
                    && self.eyes.is_for_code()
                    && !self.state.is_const(key)
                    && length.is_some_and(|length| super::formula::number(self.state.v(key)) == Some(length));
                if is_behind {
                    // Behind `...from` an entry of a list has no number of its own: it comes behind all that is there.
                    self.push(object, &[acc], Val::Number(length.unwrap_or(0.0) + 1.0));
                } else {
                    self.assign(&i, object, key, acc)?;
                }
                self.state.constant(Val::Other)
            }
            Does::SetInLiteral => {
                let (object, key) = (self.get(slot(0)?), self.get(slot(1)?));
                self.store(object, key, acc);
                return Ok(());
            }
            Does::CallProperty(count) => {
                let receiver = self.get(slot(1)?);
                let args = (2..2 + count as u32).map(slot).collect::<Result<Vec<_>, _>>()?;
                return self.call_of(slot(0)?, receiver, args.into_iter(), false);
            }
            Does::CallPlain(count) => {
                let receiver = self.state.constant(Val::Undefined);
                let args = (1..1 + count as u32).map(slot).collect::<Result<Vec<_>, _>>()?;
                return self.call_of(slot(0)?, receiver, args.into_iter(), false);
            }
            Does::CallPlainRow => {
                let receiver = self.state.constant(Val::Undefined);
                return self.call_of(slot(0)?, receiver, of.row(&i, 1, 2)?, false);
            }
            Does::CallRow | Does::CallSpread => {
                let mut row = of.row(&i, 1, 2)?;
                let receiver = match row.next() {
                    Some(slot) => self.get(slot),
                    None => self.state.constant(Val::Undefined),
                };
                return self.call_of(slot(0)?, receiver, row, i.does == Does::CallSpread);
            }
            Does::In | Does::InstanceOf => {
                let key = self.get(slot(0)?);
                let op = if i.does == Does::In { Op::In } else { Op::InstanceOf };
                return self.wait(Pending::Asked { op, key, object: acc });
            }
            _ => return self.outside(i, acc),
        };
        self.state.frame()?.acc = made;
        Ok(())
    }
    // `{} == null` has one answer, whatever the input is, and so has the way that super() goes.
    fn is_answered(&self, i: &Instruction, acc: N) -> bool {
        let s = &self.state;
        let is_of_parents = s.top().is_some_and(|f| f.forms.parents != NONE);
        self.eyes.is_for_code() && s.v(acc).is_ref() && s.name_of(acc) == "fresh"
            || is_of_parents && s.code.names[i.name as usize].text.starts_with("JumpIfTrue")
    }
    fn wait(&mut self, pending: Pending) -> Result<(), Fault> {
        self.state.frame()?.pending = Some(pending);
        Ok(())
    }
    fn call_of(
        &mut self,
        target: Slot,
        receiver: N,
        slots: impl Iterator<Item = Slot>,
        is_spread: bool,
    ) -> Result<(), Fault> {
        let args = self.get_all(slots);
        let callee = self.get(target);
        self.call(callee, receiver, args, is_spread)
    }
    // `${x}`. What an object gives is only known behind it, and a function of the script can make it.
    fn to_text(&mut self, acc: N) -> Result<(), Fault> {
        let s = &mut self.state;
        let v = s.v(acc);
        if s.is_const(acc) && v.is_plain() {
            let text = Val::Text(s.texts.text_of(v));
            let node = s.constant(text);
            s.frame()?.acc = node;
            if crate::repairs::are_on() {
                self.eyes.folded(&mut self.state, node, acc, acc); // #624
            }
            return Ok(());
        }
        if s.is_surely_text(acc) {
            return Ok(());
        }
        let is_object = v.is_ref() && !s.is_text(v);
        self.wait(if is_object { Pending::AsText(acc) } else { Pending::Text(acc) })
    }
    // `text + list` makes a text of the list without a call. What that is shows in the text that comes out.
    fn joins_list(&mut self, a: N, b: N) -> Result<bool, Fault> {
        let s = &self.state;
        let (is_first, is_second) = (s.is_array(s.v(a)), s.is_array(s.v(b)));
        let other = s.v(if is_first { b } else { a });
        if is_first == is_second || !other.is_plain() {
            return Ok(false);
        }
        self.wait(Pending::Joins { a, b, is_first })?;
        Ok(true)
    }
    fn joined(&mut self, a: N, b: N, is_first: bool, v: Val) -> N {
        let s = &mut self.state;
        let beside = s.texts.text_of(s.v(if is_first { b } else { a }));
        let beside = s.texts.units(beside).to_vec();
        let own = match v {
            Val::Text(n) => {
                let whole = s.texts.units(n);
                if is_first {
                    whole.strip_suffix(&beside[..])
                } else {
                    whole.strip_prefix(&beside[..])
                }
            }
            _ => None,
        };
        let Some(own) = own.map(<[u16]>::to_vec) else {
            return s.add(Node::two(Op::Two(Sign::Add), a, b, v));
        };
        let own = Val::Text(s.texts.add(own));
        let text = self.as_text(if is_first { a } else { b }, own);
        if is_first {
            self.two(Sign::Add, text, b)
        } else {
            self.two(Sign::Add, a, text)
        }
    }
    // `${x}` in a text: the same as String(x), but for a symbol, where it throws.
    fn as_text(&mut self, node: N, v: Val) -> N {
        let s = &mut self.state;
        let (receiver, callee) = (s.constant(Val::Undefined), s.constant(Val::Other));
        let is_pure = !s.v(node).is_ref();
        let name = s.words.of("String");
        let made = s.add_call(name, callee, vec![receiver, node], v, Call { is_pure, ..CALL });
        if !is_pure {
            self.eyes.takes(&mut self.state, &[node]);
        }
        let node = made;
        self.eyes.call(&mut self.state, node);
        node
    }
    fn store_lookup(&mut self, name: Val, acc: N, at: u32) -> Result<(), Fault> {
        let name_node = self.state.constant(name);
        match self.within(name_node, at) {
            Within::One(object) => self.store(object, name_node, acc),
            Within::NobodyKnows => {
                let name = self.state.texts.text_of(name);
                let name = String::from_utf16_lossy(self.state.texts.units(name));
                let name = self.state.words.of(&name);
                self.eyes.lost(&mut self.state, Some(name));
            }
            Within::None => {
                let s = &mut self.state;
                let (v, position) = (s.v(acc), s.position);
                let key = s.key(name).ok_or(Fault::Wrong("the name of a variable"))?;
                let by_name = s.by_name.as_mut().ok_or(Fault::Wrong("the name of a variable"))?;
                match by_name.write(&s.shared.found, key, acc, v, position, &mut s.texts) {
                    Some(place) => {
                        let (object, key) = self.variable(place)?;
                        self.store(object, key, acc);
                    }
                    None => self.eyes.lost(&mut self.state, None), // Nobody reads it either
                }
            }
        }
        Ok(())
    }
    // V8 finds a private field, `this.#at`, by a symbol that a variable of the class holds.
    fn key_of(&mut self, node: N) -> N {
        let s = &mut self.state;
        if !s.v(node).is_other() {
            return node;
        }
        let of = s.nodes.get(node);
        let place = if of.op == Op::Cell { s.private_places.get(&of.cell) } else { None };
        match s.privates.get(&node).or(place).copied() {
            Some(name) => s.constant(name),
            None => node,
        }
    }
    // The trace writes no symbols down, so the field gets a name here: that of the class, and a number if several
    // classes have one of that name.
    fn field_at(&mut self, name: Vec<u16>, i: &Instruction) -> Option<Val> {
        if name.first() != Some(&(b'#' as u16)) {
            return None;
        }
        let s = &mut self.state;
        let site = (s.top()?.code, i.offset);
        let mut text: Vec<u16> = "private ".encode_utf16().chain(name.iter().copied()).collect();
        let sites = s.fields.entry(name).or_default();
        if !sites.contains(&site) {
            sites.push(site);
        }
        let n = sites.iter().position(|other| *other == site)?;
        if n > 0 {
            text.extend(format!(" {}", n + 1).encode_utf16());
        }
        Some(Val::Text(s.texts.add(text)))
    }

    // Those that src/bytecodes.js has a rule for, or nobody
    fn outside(&mut self, i: Instruction, acc: N) -> Result<(), Fault> {
        let code = self.state.code;
        let of = &code.functions[self.state.top().ok_or(Fault::Outside)?.code as usize];
        let name = &code.names[i.name as usize];
        let what = self.state.names[i.name as usize];
        let slot = |n: u32| of.register(&i, n);
        let is_for_code = self.eyes.is_for_code();
        let mut is_class = false;
        let is_iterator = i.does == Does::Iterator && crate::repairs::are_on() && self.eyes.opens_iterators();
        if (is_for_code || is_iterator) && self.of_form(&i, acc)? {
            return Ok(());
        }
        match i.does {
            // For a direct eval of a text V8 first asks its runtime for the function that the text becomes, with eval
            // itself and the text.
            Does::Runtime => {
                let row = of.row(&i, 1, 2)?;
                if row.len() >= 2 {
                    let (callee, text) = (self.get(row.start), self.get(row.start + 1));
                    if self.state.makes_code(self.state.v(callee)) {
                        self.eyes.makes_code(&mut self.state, &[text]);
                    }
                }
                if is_for_code && of.number(&i, 2) > 2 {
                    if let [about, constructor, parent] = self.get_all(of.row_of(&i, 1, 3)?)[..] {
                        is_class = self.gets_parent(about, constructor, parent);
                    }
                }
                if is_for_code && matches!(of.number(&i, 2), 4 | 5) {
                    let all = self.get_all(of.row(&i, 1, 2)?);
                    self.gets_accessor(&all);
                }
            }
            Does::Construct => {
                let args = self.get_all(of.row(&i, 1, 2)?);
                let callee = self.get(slot(0)?);
                return self.construct(callee, args, name.text.ends_with("WithSpread"));
            }
            Does::Reflect if self.eyes.links_lists() && self.reflects(of.row(&i, 1, 2)?)? => return Ok(()),
            Does::RegExp if E::IS_PROGRAM => {
                let source = match of.constant(&i, 0) {
                    Val::Text(n) => n,
                    _ => return Err(Fault::Wrong("the text of a regular expression")),
                };
                return self.wait(Pending::RegExp((source, of.number(&i, 2) as u16)));
            }
            Does::Literal(kind, has_constants) => {
                return self.wait(Pending::Literal { kind, constants_at: has_constants.then_some(i.offset) });
            }
            Does::Throw => {
                let is_outside = self.state.top().is_some_and(|f| f.forms.outside);
                let step = self.state.steps;
                self.state.thrown = Some(Thrown { node: acc, step, is_outside, is_step: false });
            }
            Does::Catch => {
                let node = self.get(slot(0)?);
                let epoch = self.state.epoch;
                self.state.frame()?.thrown = Some(Caught { node, epoch });
            }
            Does::With => {
                let within = self.get(slot(0)?);
                return self.wait(Pending::With(within));
            }
            _ => {}
        }
        if name.rule == Rule::Unknown {
            *self.state.unhandled.entry(i.name).or_default() += 1;
        }
        for register in of.outputs(&i, name)? {
            let node = if i.does == Does::ToObject && self.state.v(acc).is_ref() {
                acc
            } else {
                self.state.given(Val::Other, what)
            };
            self.put(register, node)?;
        }
        if is_for_code && i.does == Does::FindConstructor {
            self.finds_parents(slot(0)?, of.outputs(&i, name)?.start + 1)?;
        }
        if i.does == Does::Suspend {
            self.suspend(slot(0)?)?;
        }
        if i.does == Does::Resume && !self.resume(slot(0)?, None)? {
            return self.wait(Pending::Resume(slot(0)?));
        }
        if name.rule == Rule::Nothing {
            return Ok(());
        }
        let mut field = None;
        if i.does == Does::Runtime && of.number(&i, 2) == 1 {
            let node = self.get(slot(1)?);
            if let Val::Text(n) = self.state.v(node) {
                let name = self.state.texts.units(n).to_vec();
                field = self.field_at(name, &i);
            }
        }
        self.wait(Pending::Made { field, does: i.does, is_class })
    }

    // ---- Generators
    // A generator or an async function stops, and later goes on in a new frame with the registers it had.
    fn suspend(&mut self, register: Slot) -> Result<(), Fault> {
        let generator = self.get(register);
        let s = &mut self.state;
        let of = s.v(generator);
        let id = if of.is_ref() { s.id_of(of).map(u64::from) } else { None };
        let f = s.top().ok_or(Fault::Outside)?;
        let mut registers: Vec<(Slot, Register)> =
            f.registers.iter().enumerate().filter(|(_, r)| r.node != NONE).map(|(n, r)| (n as Slot, *r)).collect();
        registers.sort_by_key(|(_, r)| r.since);
        let (code, id) = (f.code, id.unwrap_or(f.id));
        let runs = s.suspended.entry(code).or_default();
        let since = runs.get(&id).map_or(s.steps as i64, |run| run.since);
        runs.insert(id, Suspended { since, registers });
        Ok(())
    }
    // The runs of the function on top that stopped with the arguments that this one goes on with, in their order.
    fn runs_with_arguments(&mut self) -> Vec<u64> {
        let State { frames, code, suspended, texts, nodes, cuts, .. } = &mut self.state;
        let Some(f) = frames.last() else { return Vec::new() };
        let of = &code.functions[f.code as usize];
        let given = f.registers.iter().enumerate().skip(of.argument(0) as usize).filter(|(_, r)| r.node != NONE);
        let given: Vec<(Slot, Val)> = given.map(|(slot, r)| (slot as Slot, nodes.v(r.node))).collect();
        let mut runs: Vec<(i64, u64)> = Vec::new();
        for (id, run) in suspended.get(&f.code).into_iter().flatten() {
            let is_like = given.iter().filter(|(_, v)| !v.is_other()).all(|(slot, v)| {
                let old = run.registers.iter().find(|(own, _)| own == slot).map(|(_, r)| nodes.v(r.node));
                old.is_none_or(|old| old.is_other() || texts.is_same(old, *v, cuts))
            });
            if is_like {
                runs.push((run.since, *id));
            }
        }
        runs.sort_unstable();
        runs.into_iter().map(|(_, id)| id).collect()
    }
    // Nothing tells these runs apart, so a variable of each can be that of any. Only its generator stays its own.
    fn mix(&mut self, runs: &[u64], generator: Slot) -> Result<(), Fault> {
        let code = self.state.top().ok_or(Fault::Outside)?.code;
        let Some(all) = self.state.suspended.get(&code) else { return Ok(()) };
        let mut held: Vec<(Slot, Vec<Register>)> = Vec::new();
        for (slot, register) in runs.iter().filter_map(|id| all.get(id)).flat_map(|run| &run.registers) {
            match held.iter_mut().find(|(own, _)| own == slot) {
                _ if *slot == generator => {}
                Some((_, same)) => same.push(*register),
                None => held.push((*slot, vec![*register])),
            }
        }
        for (slot, same) in held {
            let nodes: Vec<N> = same.iter().map(|r| r.node).collect();
            let one = Register { node: self.eyes.one_of(&mut self.state, &nodes), ..same[0] };
            let Some(all) = self.state.suspended.get_mut(&code) else { return Ok(()) };
            for id in runs {
                let Some(run) = all.get_mut(id) else { continue };
                match run.registers.iter_mut().find(|(own, _)| *own == slot) {
                    Some(own) => own.1 = one,
                    None => run.registers.push((slot, one)),
                }
            }
        }
        Ok(())
    }
    // False when several runs of it wait and `known` does not say which one this is.
    fn resume(&mut self, register: Slot, known: Option<u64>) -> Result<bool, Fault> {
        let s = &mut self.state;
        let code = s.top().ok_or(Fault::Outside)?.code;
        let caller = s.frames.len().checked_sub(2).map(|n| &s.frames[n]);
        let receiver = caller.and_then(|f| f.call.as_ref()).map_or(NONE, |call| call.receiver);
        let asked = if receiver == NONE { None } else { s.id_of(s.v(receiver)).map(u64::from) };
        let Some(all) = s.suspended.get_mut(&code) else {
            self.eyes.resumed(&mut self.state, None);
            return Ok(true);
        };
        // Without a call to next() it is only certain when no other one waits.
        let only = if all.len() == 1 { all.keys().next().copied() } else { None };
        let Some(id) = asked.filter(|id| all.contains_key(id)).or(only).or(known) else { return Ok(false) };
        let held = all.remove(&id).map_or_else(Vec::new, |run| run.registers);
        self.eyes.resumed(&mut self.state, Some(id));
        for (slot, Register { node, .. }) in held {
            let s = &mut self.state;
            let f = s.top().ok_or(Fault::Outside)?;
            let is_own = slot > CLOSURE && !s.function(f).is_argument(slot);
            let now = f.register(slot).map(|r| s.v(r.node));
            if is_own || now.is_some_and(|now| s.texts.is_same(now, s.nodes.v(node), &[])) {
                self.put(slot, node)?;
            }
        }
        if self.state.top().is_some_and(|f| f.register(register).is_none()) {
            let what = self.state.words.of("ResumeGenerator");
            let node = self.state.given(Val::Other, what);
            self.put(register, node)?;
        }
        Ok(true)
    }

    // ---- What V8 gave
    pub(super) fn gave(&mut self, pending: Pending, v: Val, what: Word) -> Result<N, Fault> {
        Ok(match pending {
            Pending::Slot { object, key, context } => {
                let s = &mut self.state;
                let slot = s.key(s.v(key)).ok_or(Fault::Wrong("the place of a variable"))?;
                let mut late = None;
                if let Some(by_name) = s.by_name.as_mut() {
                    let mut known = super::by_name::Known { texts: &mut s.texts, cuts: &s.cuts };
                    late = by_name.look(&mut s.shared.found, context, slot, v, &mut known);
                }
                if let Some(node) = late {
                    self.store(object, key, node);
                }
                self.load(object, key, v)
            }
            Pending::AsText(node) => {
                let v = if v.is_nothing() { self.state.v(node) } else { v };
                self.as_text(node, v)
            }
            Pending::Text(node) => self.state.add(Node::one(Op::Text, node, v)),
            Pending::Undetectable(node) => {
                let null = self.state.constant(Val::Null);
                self.state.add(Node::two(Op::Two(Sign::Equal), node, null, v))
            }
            Pending::Within { object, key } => self.load(object, key, v),
            Pending::Lookup { name, slot, is_lost } => {
                let s = &mut self.state;
                let key = s.key(s.v(name)).ok_or(Fault::Wrong("the name of a variable"))?;
                let is_in_with = s.top().is_some_and(|f| !f.withs.is_empty());
                let mut place = None;
                if let Some(by_name) = s.by_name.as_mut().filter(|_| !is_lost) {
                    let known = &mut super::by_name::Known { texts: &mut s.texts, cuts: &s.cuts };
                    place = by_name.read(&mut s.shared.found, key, slot, v, known);
                    if place.is_none() {
                        place = match slot {
                            Some(slot) => by_name.read_unseen(key, slot, v, known),
                            None if is_in_with => by_name.read_in_with(key, v, known),
                            None => None,
                        };
                    }
                }
                match place {
                    Some(place) => {
                        let (object, key) = self.variable(place)?;
                        self.load(object, key, v)
                    }
                    None => self.state.given(v, what),
                }
            }
            Pending::Global(name) => {
                let s = &mut self.state;
                let key = s.key(s.v(name)).ok_or(Fault::Wrong("the name of a variable"))?;
                let mut place = None;
                if let Some(by_name) = s.by_name.as_mut() {
                    let known = &mut super::by_name::Known { texts: &mut s.texts, cuts: &s.cuts };
                    place = by_name.read_of_eval(&mut s.shared.found, key, v, known);
                }
                match place {
                    Some(place) => {
                        let (object, key) = self.variable(place)?;
                        self.load(object, key, v)
                    }
                    None => {
                        let page = self.of_page(self.state.v(name), v);
                        self.load(page, name, v)
                    }
                }
            }
            Pending::Read { object, key } => self.read(object, key, v),
            Pending::Delete { object, key, cell } => {
                let s = &mut self.state;
                let callee = s.constant(Val::Other);
                let name = s.words.of("delete []");
                let node = s.add_call(name, callee, vec![object, key], v, CALL);
                s.cells.remove(&cell);
                s.forget_piece(s.id_of(s.v(object)), s.v(key));
                self.deletes();
                if self.eyes.is_for_code() {
                    self.forget_alias(object, key);
                    self.without_accessor(object, key);
                }
                self.eyes.call(&mut self.state, node);
                node
            }
            Pending::Asked { op, key, object } => self.asked(op, key, object, v),
            Pending::RegExp(of) => {
                self.learn(v, of);
                match self.eyes.is_for_code().then(|| self.pattern(of)).flatten() {
                    Some(args) => self.made(Kind::Regexp, false, args, v),
                    None => self.made_of(v, what),
                }
            }
            Pending::Literal { kind, constants_at } => self.literal(kind, constants_at, v),
            Pending::With(within) => {
                let node = self.state.given(v, what);
                self.state.nodes.get_mut(node).from = within;
                node
            }
            Pending::Resume(register) => {
                // Which run of the function this is can be known by the value that it goes on with.
                let has_unseen = self.state.top().is_some_and(|f| self.state.has_unseen_run(f.code));
                let runs = if has_unseen { Vec::new() } else { self.runs_with_arguments() };
                let those = self.eyes.runs_with(&mut self.state, &runs, v);
                if those.len() > 1 {
                    self.mix(&those, register)?;
                }
                if !self.resume(register, those.first().copied())? {
                    self.eyes.resumed(&mut self.state, None);
                }
                let is_known = matches!(v, Val::Undefined) || v.is_ref();
                if is_known {
                    self.state.constant(v)
                } else {
                    self.state.given(v, what)
                }
            }
            Pending::Made { field, does, is_class } if self.eyes.is_for_code() => {
                let node = self.gave_made(does, is_class, v, what)?;
                if let (Some(field), true) = (field, v.is_other()) {
                    self.state.privates.insert(node, field);
                }
                node
            }
            Pending::Made { field, does, .. } => {
                // `[...x]` and `(...x) => x`
                if matches!(does, Does::ListOf | Does::Rest) {
                    let id = self.state.id_of(v);
                    self.state.worked.extend(id);
                }
                // Which function that is follows from the code.
                if matches!(v, Val::Undefined) || v.is_ref() {
                    return Ok(self.state.constant(v));
                }
                let node = self.made_of(v, what);
                if let (Some(field), true) = (field, v.is_other()) {
                    self.state.privates.insert(node, field);
                }
                node
            }
            Pending::New(call) => self.constructed(&call, v),
            Pending::Call(call) => self.called(&call, v)?,
            Pending::Joins { a, b, is_first } => self.joined(a, b, is_first, v),
            Pending::Sets { .. } | Pending::GetsAsStep { .. } | Pending::SetsAsStep { .. } => {
                self.gave_access(pending, v, self.has_entered())
            }
            _ => self.gave_form(pending, v, what)?,
        })
    }
    fn asked(&mut self, op: Op, key: N, object: N, v: Val) -> N {
        let s = &mut self.state;
        if op == Op::In && s.is_const(key) {
            let place = (s.id_of(s.v(object)), s.key(s.v(key)));
            if let ((Some(id), Some(name)), Val::Bool(is)) = (place, v) {
                if s.settings.answers.get(&(id, name)) == Some(&is) {
                    return s.constant(v);
                }
            }
        }
        if op == Op::In && matches!(v, Val::Bool(true)) && self.was_named(object, key) {
            return self.state.constant(v);
        }
        let node = self.state.add(Node::two(op, key, object, v));
        if op == Op::In {
            self.eyes.asked(&mut self.state, node);
        }
        node
    }
    // A property. The length of an array follows from what was put into it.
    fn read(&mut self, object: N, key: N, v: Val) -> N {
        if let Some(entry) = self.of_iterator(object, key, v) {
            return entry;
        }
        let s = &mut self.state;
        let returned = s.top().map_or(NONE, |f| f.returned);
        if returned != NONE && s.is_same(s.v(returned), v) {
            return returned; // A getter of the script
        }
        let (of, name) = (s.v(object), s.v(key));
        if s.is_length(name) {
            if let Some(place) = s.id_of(of).and_then(|id| s.lengths.get_mut(&id)) {
                // Anything else is the length of another object than the one that is known here.
                *place = number(v).filter(|x| *x >= 0.0).unwrap_or(*place);
            }
        }
        if s.settings.is_precise && s.is_text(of) && super::formula::is_whole(name) {
            if let Val::Text(piece) = v {
                if let Some(read) = self.letters(object, key, piece) {
                    return read;
                }
            }
        }
        self.load(object, key, v)
    }
    fn literal(&mut self, kind: Literal, constants_at: Option<u32>, v: Val) -> N {
        let s = &mut self.state;
        let length = if kind == Literal::Array { s.length_of(v) } else { None };
        let of = s.top().map(|f| s.function(f));
        let own = constants_at.zip(of).and_then(|(offset, of)| of.literal(offset, length));
        let is_empty = length.is_none_or(|length| length == 0.0);
        let kind_of = match kind {
            _ if own.is_some() && is_empty => Kind::Object,
            Literal::Array => Kind::Array,
            Literal::Empty => Kind::Object,
            Literal::Filled => Kind::Filled,
        };
        let node = self.made(kind_of, own.is_some(), Vec::new(), v);
        let s = &mut self.state;
        let id = s.id_of(v);
        // Only an empty one that is written as such has no constants.
        let is_outside = s.top().is_some_and(|f| f.forms.outside);
        if let (Some(id), None, Literal::Array) = (id, constants_at, kind) {
            // #515: one that the program got from a call can hold less than what it takes away.
            if is_outside && !crate::repairs::are_on() || !self.eyes.is_in_step(s) {
                s.stacks.insert(id);
            }
        }
        if let (Some(id), true) = (id, kind != Literal::Array) {
            s.name_in(id, None);
        }
        let Some(inner) = own.filter(|_| v.is_ref()) else { return node };
        self.fill(node, inner, None);
        let s = &mut self.state;
        // The rest is there already as well, but the fields have the order in which they stand in the code.
        let has_more = s.code.inners[inner as usize].entries.iter().any(|entry| entry.after.is_some());
        if let (Some(id), true, true) = (id, is_empty, has_more) {
            s.literals.insert(id, (node, inner));
        }
        node
    }
}
fn type_named(name: &str) -> Val {
    Val::Text(TYPES.iter().position(|one| *one == name).unwrap_or(0) as u32)
}
pub(super) fn holder_of_scope(id: u64) -> Result<Holder, Fault> {
    Ok(SCOPE | super::place::small_id(id)?)
}
