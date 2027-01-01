//! What only the formulas of a program ask for, all that `isNew` of the eyes turns on in src/shadow.js: what the
//! language has a sign for and no function, such as `[...x]`, `{ ...x }`, `(...x) => x` and `for (const k in x)`,
//! and `arguments`. Classes, getters and setters, and closures have files of their own.

use super::closures::{Changes, OwnScope};
use super::code::{Does, Instruction, Kept, Slot};
use super::eyes::Eyes;
use super::made_functions::Found;
use super::node::{Call, Kind, Node, Nodes, Op, N, NONE};
use super::place::{Holder, Key, Place, Set, Table, ASSIGN, BOXES, LENGTH, SLICE};
use super::state::{Copied, Match, Pending, Setting, State, CALL};
use super::words::Word;
use super::Walk;
use crate::fault::Fault;
use crate::value::{Sign, Val};
use std::rc::Rc;

// Places in INTRINSICS of src/bytecodes.js
const COPIES: i64 = 12;
const COPIES_REST: i64 = 13;
const NO_LOOP: Fault = Fault::Wrong("a loop over names that never began");

#[derive(Default)]
pub(super) struct Forms {
    boxes: u32,
    deleted: Option<u64>,          // The step in which something was taken out of an object last
    since: Table<u32, u64>,        // The names of a loop, as an object -> the step in which it began
    spoiled: Table<Holder, u64>,   // The step in which V8 wrote into an object, and nobody knows what
    firm: Set<Holder>,             // Lists that a tag of a template gets: one for each place in the code, and frozen
    aliases: Table<Holder, Alias>, // `arguments` of a sloppy function
    /// What is one with the variable of a parameter or can be it: -> `arguments`, and the number of the call
    of_parameters: Table<Place, (Holder, u64)>,
    pub counts: Table<Holder, usize>, // How many entries `arguments` has, if the call showed it
    /// `arguments` of which an entry or its parameter was written, and the number of the call
    pub shared: Table<Holder, u64>,
    /// The constructors of the classes that an instruction made, and their prototypes. A variable of V8's own that holds
    /// one says nothing about the program: what is found with it is known here.
    pub classes: Set<Holder>,
    pub parents: Table<Holder, N>, // Constructor of a class -> what its class extends
    pub chains: Vec<(N, Rc<[N]>)>, // A constructor above that nobody knows yet -> those that it can be
    pub unseen: Set<Holder>,       // Objects that V8 made without a bytecode, until one gives their number
    /// `7.\0get v` -> the function that runs when v of object 7 is read, and the same for `set`
    pub accessors: Table<Place, Val>,
    pub accessor_names: Table<(bool, Key), Val>,
    /// The text of such a name -> the property
    pub accessor_keys: Table<u32, Val>,
    /// A function that changes variables of the one that makes it -> which
    pub changes: Table<N, Rc<Changes>>,
    /// A function that was made too early -> the same with its variables
    pub late: Table<N, N>,
    /// Place in a literal -> the list that the program makes for it, see fills()
    pub filled: Table<Place, N>,
    /// An object that is new -> the names that it was given, each with the stretch in which that was
    named: Table<N, Table<(u8, Key), i64>>,
}
/// `1` and `'1'` are one place, and two keys.
fn kind_of_key(v: Val) -> u8 {
    match v {
        Val::Number(_) => 0,
        Val::Text(_) => 1,
        Val::BigInt(_) => 3,
        _ => 2,
    }
}
type Alias = Vec<(u32, (N, N))>; // The number of a parameter -> the variable that holds it
impl Forms {
    pub fn next_box(&mut self) -> Holder {
        self.boxes += 1;
        BOXES + self.boxes - 1
    }
    pub fn is_spoiled(&self, id: Holder, at: u64) -> bool {
        !self.spoiled.is_empty() && self.spoiled.get(&id).is_some_and(|step| at <= *step)
    }
    /// Whether V8 ever wrote something into it that nobody knows
    pub fn was_spoiled(&self, id: Holder) -> bool {
        self.spoiled.contains_key(&id)
    }
    /// The object and the name of the variable that this entry of `arguments` is another name for
    pub fn variable_of(&self, id: Holder, entry: u32) -> Option<(N, N)> {
        self.aliases.get(&id)?.iter().find(|(n, _)| *n == entry).map(|(_, variable)| *variable)
    }
    pub fn nodes(&self) -> Vec<N> {
        let variables = self.aliases.values().flatten().flat_map(|(_, (object, key))| [*object, *key]);
        self.parents.values().chain(self.filled.values()).copied().chain(variables).collect()
    }
    /// Of a node that is gone nobody asks any more. What is known of the others stays with them.
    pub fn forget_unmarked(&mut self, nodes: &mut Nodes, hangs_on: &mut impl FnMut(N, &mut Vec<N>)) {
        loop {
            let of_chains = self.chains.iter().map(|(node, parents)| (*node, parents.to_vec()));
            let of_changes = self.changes.iter().map(|(node, changes)| (*node, changes.nodes().collect()));
            let of_late = self.late.iter().map(|(node, late)| (*node, vec![*late]));
            let mut is_more = false;
            let all = of_chains.chain(of_changes).chain(of_late).filter(|(node, _)| nodes.is_marked(*node));
            let others: Vec<N> = all.flat_map(|(_, others)| others).filter(|n| *n != NONE).collect();
            for n in others {
                is_more |= !nodes.is_marked(n);
                nodes.mark(n, hangs_on);
            }
            if !is_more {
                break;
            }
        }
        self.chains.retain(|(node, _)| nodes.is_marked(*node));
        self.changes.retain(|node, _| nodes.is_marked(*node));
        self.late.retain(|node, _| nodes.is_marked(*node));
        self.named.retain(|node, _| nodes.is_marked(*node));
    }
}
/// The same for one function that runs
pub(super) struct FrameForms {
    /// It counts as something that the program calls, and is no part of it.
    pub outside: bool,
    pub from: N,        // The function itself, as its caller found it
    pub formals: usize, // `this` and the parameters that have a name
    pub parents: N,     // What `super()` is about to call
    pub built: N,       // The object that the constructor which it calls got as `this`
    pub got: N,         // The one that it got itself
    pub stored: N,      // The scope that it stored a variable of its own into last
    pub found_at: i64,  // When its caller found it
    pub own: Vec<OwnScope>,
    /// The scopes outside of its code, by their level
    pub levels: Vec<(i64, N)>,
    /// `arguments`, the rest of them, and lists that were made by copying one of these
    pub brought: Vec<Holder>,
    // What core/src/walk/made_functions.rs knows of it
    pub found: Option<Found>,
    pub made: Option<usize>,
    pub within: Option<u32>,
    names: N, // Of the loop that began last
    /// The number of the round and the names, when it was asked whether there is one more
    over: Option<(N, N, u32)>,
}
impl Default for FrameForms {
    fn default() -> Self {
        FrameForms {
            outside: false,
            from: NONE,
            formals: 0,
            parents: NONE,
            built: NONE,
            got: NONE,
            stored: NONE,
            found_at: 0,
            own: Vec::new(),
            levels: Vec::new(),
            brought: Vec::new(),
            found: None,
            made: None,
            within: None,
            names: NONE,
            over: None,
        }
    }
}
impl FrameForms {
    pub fn nodes(&self) -> impl Iterator<Item = N> + '_ {
        let (at, of) = self.over.map_or((NONE, NONE), |(at, of, _)| (at, of));
        let all = [self.from, self.parents, self.built, self.got, self.stored, self.names, at, of].into_iter();
        all.chain(self.levels.iter().map(|(_, node)| *node)).chain(self.own.iter().flat_map(OwnScope::nodes))
    }
}

impl<E: Eyes> Walk<'_, E> {
    /// Something was taken out of an object.
    pub(super) fn deletes(&mut self) {
        self.state.forms.deleted = Some(self.state.steps);
        self.state.iterated.changes();
    }
    /// What is noted there is no part of the instruction.
    pub(super) fn apart(&mut self, note: impl FnOnce(&mut Self)) {
        let was = std::mem::replace(&mut self.state.is_aside, true);
        note(self);
        self.state.is_aside = was;
    }
    fn takes_all(&mut self, nodes: &[N]) {
        self.eyes.takes(&mut self.state, nodes);
    }
    /// Whether it was one of these bytecodes
    pub(super) fn of_form(&mut self, i: &Instruction, acc: N) -> Result<bool, Fault> {
        let code = self.state.code;
        let f = self.state.top().ok_or(Fault::Outside)?;
        let (of, names) = (&code.functions[f.code as usize], f.forms.names);
        let slot = |n: u32| of.register(i, n);
        let pending = match i.does {
            Does::Super => {
                let object = self.get(slot(0)?);
                self.state.frame()?.set = Some(Setting { by: i.offset, object, node: NONE });
                Pending::Super
            }
            Does::ForwardAll => {
                self.forwards(slot(0)?, self.state.names[i.name as usize])?;
                return Ok(true);
            }
            // A text has names as well, the numbers of its characters.
            Does::ToObject => {
                let is_loop = of.at(i.next as i64).is_some_and(|next| next.does == Does::Names);
                if is_loop {
                    self.put(slot(0)?, acc)?;
                }
                return Ok(is_loop);
            }
            // V8 keeps the names in registers of its own, and the trace has them one by one. Here they are a list that
            // is made at the beginning, and the loop goes on until an entry of it is undefined.
            Does::Names => {
                let from = self.get(slot(0)?);
                let v = self.state.box_of("Array", "");
                let node = self.made(Kind::Names, false, vec![from], v);
                self.state.frame()?.forms.names = node;
                if let Val::Object(list) = v {
                    self.state.forms.since.insert(list, self.state.steps);
                }
                return Ok(true);
            }
            Does::PrepareNames => {
                if names == NONE {
                    return Err(NO_LOOP);
                }
                for register in of.outputs(i, &code.names[i.name as usize])? {
                    self.put(register, names)?;
                }
                return Ok(true);
            }
            Does::NamesDone => {
                let over = (self.get(slot(1)?), self.get(slot(2)?), i.next);
                self.state.frame()?.forms.over = Some(over);
                return Ok(true);
            }
            Does::NextName => {
                let (list, at) = (self.get(slot(2)?), self.get(slot(1)?));
                // Unknown if this walk began inside of the loop
                let since = match self.state.v(list) {
                    Val::Object(names) => self.state.forms.since.get(&names).copied(),
                    _ => None,
                };
                Pending::NextName { names: list, at, since }
            }
            Does::Reflect => return self.reflects(of.row(i, 1, 2)?),
            Does::Copy => Pending::Makes { kind: Kind::Copy, args: vec![self.get(slot(0)?)] },
            Does::Iterator => Pending::Iterates(self.get(slot(0)?)),
            Does::Intrinsic => {
                let args = self.get_all(of.row(i, 1, 2)?);
                match of.number(i, 0) {
                    COPIES => Pending::CopiesInto(args),
                    COPIES_REST => Pending::Makes { kind: Kind::Rest, args },
                    _ => return Ok(false),
                }
            }
            Does::ListOf => Pending::ListOf(acc),
            Does::Closure => Pending::Closure,
            _ => return Ok(false),
        };
        self.state.frame()?.pending = Some(pending);
        Ok(true)
    }
    /// `f(...a, b)` and `new F(...a, b)`: V8 puts everything into a list and hands that to its own Reflect.apply() or
    /// Reflect.construct(). Only the first gets a list as its third argument. What a class of the browser makes of a list
    /// is only known for code.
    pub(super) fn reflects(&mut self, row: impl Iterator<Item = Slot>) -> Result<bool, Fault> {
        let all = self.get_all(row);
        let (callee, given) = all.split_first().ok_or(Fault::Wrong("a call of nothing"))?;
        match given {
            [receiver, list] if self.state.is_array(self.state.v(*list)) => {
                self.call(*callee, *receiver, vec![*list], true)?;
            }
            _ if !self.eyes.is_for_code() && self.state.is_native(self.state.v(*callee)) => return Ok(false),
            _ => self.construct(*callee, given.iter().take(1).copied().collect(), true)?,
        }
        Ok(true)
    }
    /// What V8 gave for one of these
    pub(super) fn gave_form(&mut self, pending: Pending, v: Val, what: Word) -> Result<N, Fault> {
        let s = &mut self.state;
        let returned = s.top().map_or(NONE, |f| f.returned);
        let has_returned = returned != NONE && s.is_same(s.v(returned), v);
        Ok(match pending {
            Pending::Constant => s.constant(v),
            // A method: which one it is follows from the classes.
            Pending::Super if s.is_code(v) => s.constant(v),
            Pending::Super if has_returned => returned,
            Pending::Super => s.given(v, what),
            Pending::Makes { kind, args } => {
                self.takes_all(&args[..args.len().min(1)]);
                self.is_made_of(v, &args);
                self.made(kind, false, args, v)
            }
            // `for (const one of from)`, `const [a, b] = from` and `f(a, ...from, b)` ask for the iterator and then call
            // its next() like any other code. A function of the script that makes it was followed itself.
            Pending::Iterates(_) if has_returned => returned,
            Pending::Iterates(from) => {
                if let Some(iterator) = self.iterates(v, from) {
                    return Ok(iterator);
                }
                if !self.eyes.is_for_code() {
                    return Ok(self.state.constant(v));
                }
                self.takes_all(&[from]);
                self.made(Kind::Iterator, false, vec![from], v)
            }
            Pending::ListOf(from) => {
                self.takes_all(&[from]);
                let entries = self.entries_in(from);
                let all = self.state.spread(from);
                self.list_of(v, vec![all], &entries, false)
            }
            Pending::CopiesInto(args) => {
                let into = *args.first().ok_or(Fault::Wrong("a copy into nothing"))?;
                if let Some(id) = s.id_of(s.v(into)) {
                    s.forms.spoiled.insert(id, s.steps);
                }
                let (receiver, callee) = (s.constant(Val::Undefined), s.built_in(ASSIGN, "assign"));
                let args = [receiver].into_iter().chain(args).collect();
                let name = s.words.of("assign");
                let node = s.add_call(name, callee, args, s.v(into), CALL);
                self.eyes.call(&mut self.state, node);
                self.state.constant(v)
            }
            Pending::NextName { names, at, since } => {
                // V8 leaves out what is gone by now, and which name that was is not in the trace.
                if !s.is_text(v) || since.is_none() || s.forms.deleted > since {
                    s.given(v, what)
                } else {
                    self.load(names, at, v)
                }
            }
            Pending::Closure if !v.is_ref() => s.constant(v),
            Pending::Closure => self.closure(v)?,
            _ => return Err(Fault::Wrong("a bytecode that gives nothing")),
        })
    }
    /// Behind the last name. In the other rounds `if (k === undefined)` asks the same: V8 has it behind each ForInNext.
    pub(super) fn names_are_over(&mut self, offset: i64) -> Result<(), Fault> {
        let f = self.state.frame()?;
        let code = f.code;
        let Some((at, names, next)) = f.forms.over.take().filter(|(.., next)| *next as i64 != offset) else {
            return Ok(());
        };
        let of = &self.state.code.functions[code as usize];
        let asks = of.at(next as i64).ok_or(NO_LOOP)?.next;
        let name = self.load(names, at, Val::Undefined);
        let s = &mut self.state;
        let nothing = s.constant(Val::Undefined);
        let asked = s.add(Node::two(Op::Two(Sign::Same), name, nothing, Val::Bool(true)));
        self.eyes.branch(&mut self.state, asked, true, asks);
        Ok(())
    }
    /// What V8 gave for a bytecode without a rule of its own. Any object is a new one, made of who knows what.
    pub(super) fn gave_made(&mut self, does: Does, is_class: bool, v: Val, what: Word) -> Result<N, Fault> {
        let s = &mut self.state;
        let Some(id) = s.id_of(v) else {
            return Ok(if matches!(v, Val::Undefined) { s.constant(v) } else { self.made_of(v, what) });
        };
        if does == Does::Template {
            s.forms.firm.insert(id);
        }
        // Its prototype. Only `super` asks for that one, and what is found there follows from the classes.
        if is_class && self.eyes.is_new(&self.state, v) {
            self.state.forms.classes.insert(id);
            return Ok(self.made(Kind::Object, false, Vec::new(), v));
        }
        if matches!(does, Does::Rest | Does::Arguments { .. }) {
            let s = &mut self.state;
            s.of_call.insert(id, s.epoch);
            if let Some(f) = s.frames.last_mut() {
                f.forms.brought.push(id);
            }
        }
        match does {
            Does::Rest => {
                if let Some(list) = self.rest(v) {
                    return Ok(list);
                }
            }
            Does::Arguments { is_mapped } => {
                if let Some(list) = self.arguments(is_mapped, v, id)? {
                    return Ok(list);
                }
            }
            _ => {}
        }
        Ok(self.made_of(v, what))
    }

    // ---- Lists and objects made of others
    fn is_made_of(&mut self, v: Val, args: &[N]) {
        let s = &mut self.state;
        if let (Some(id), false) = (s.id_of(v), args.iter().all(|n| s.is_firm(*n))) {
            s.worked.insert(id);
        }
    }
    // A new list `[...args]`. What lies in it is known as a value: whoever reads it, or is called with it, takes it out
    // of the new list.
    fn list_of(&mut self, v: Val, args: Vec<N>, entries: &[N], is_passed: bool) -> N {
        let kind = if args.is_empty() { Kind::Array } else { Kind::List };
        let node = self.made_as(Call { kind, is_passed, ..CALL }, args.clone(), v);
        let nodes = &self.state.nodes;
        let count = args.len();
        let spreads: Vec<N> = args.into_iter().filter(|n| *n != NONE && nodes.get(*n).op == Op::Spread).collect();
        self.is_made_of(v, &spreads);
        // #593
        if let ([spread], true) = (&spreads[..], crate::repairs::are_on()) {
            let s = &mut self.state;
            let list = s.v(s.nodes.arg(*spread, 0));
            if let (Some(id), Some(from), true) = (s.id_of(v), s.id_of(list), s.is_array(list)) {
                s.copied.insert(id, Copied { from, at: count as Key - 1, epoch: s.epoch });
            }
        }
        if let ([spread], 1) = (&spreads[..], count) {
            self.state.copies_brought(self.state.nodes.arg(*spread, 0), v);
        }
        self.holds(v, entries);
        node
    }
    fn holds(&mut self, list: Val, entries: &[N]) {
        let s = &mut self.state;
        let Some(id) = s.id_of(list) else { return };
        for (n, node) in entries.iter().enumerate().filter(|(_, node)| **node != NONE) {
            s.put_value(Place::new(id, n as Key), s.v(*node));
        }
    }
    // `(a, ...rest) => rest` is a list of what the caller passed. None if nobody saw all of that.
    fn rest(&mut self, v: Val) -> Option<N> {
        let f = self.state.top()?;
        let (formals, spread, passed) = (f.forms.formals, f.spread, f.passed.clone());
        if formals == 0 {
            return None; // Nobody saw the call
        }
        let nodes = passed.get(formals..).unwrap_or(&[]);
        if self.state.length_of(v) != Some(nodes.len() as f64) {
            return None;
        }
        let own = spread.filter(|(_, at)| *at >= formals).map_or(nodes, |(_, at)| &passed[formals..at]);
        let is_known = !own.contains(&NONE); // What another instruction bound to the function is not known here.
        let Some((list, at)) = spread else {
            return is_known.then(|| self.list_of(v, own.to_vec(), nodes, true));
        };
        if at >= formals {
            let args = own.iter().copied().chain([self.state.spread(list)]).collect();
            return is_known.then(|| self.list_of(v, args, nodes, true));
        }
        // The parameters took the first ones of the list.
        if !self.state.is_array(self.state.v(list)) {
            return None;
        }
        self.takes_all(&[list]);
        let s = &mut self.state;
        let (from, callee) = (s.constant(Val::Number((formals - at) as f64)), s.built_in(SLICE, "slice"));
        let name = s.words.of("slice");
        let node = s.add_call(name, callee, vec![list, from], v, CALL);
        self.eyes.call(&mut self.state, node);
        let id = self.state.id_of(v)?;
        self.state.worked.insert(id);
        self.holds(v, nodes);
        Some(node)
    }
    // `arguments` itself has no name in the code. What it holds is what the caller passed: for a program a list of that,
    // or None if it is not known as a whole or has other names for variables.
    fn arguments(&mut self, is_mapped: bool, v: Val, id: Holder) -> Result<Option<N>, Fault> {
        let f = self.state.top().ok_or(Fault::Outside)?;
        let of = self.state.function(f);
        let (given, passed, spread, brought) = (f.given.clone(), f.passed.clone(), f.spread, f.brought);
        let (formals, stored, last) = (f.forms.formals, f.forms.stored, f.last);
        let mut pieces = Vec::new();
        // A parameter that the call left out is no entry. Where nobody saw the call, the last one that is not undefined
        // was there.
        let some = given.iter().skip(1).rposition(|v| !matches!(v, Val::Undefined)).map_or(0, |n| n + 1);
        let count = brought.unwrap_or(some);
        if let Some(count) = brought {
            self.state.forms.counts.insert(id, count);
        }
        for (n, v) in given.iter().enumerate().take(count + 1).skip(1) {
            let node = if n < formals { self.get(of.argument(n - 1)) } else { passed.get(n).copied().unwrap_or(NONE) };
            if node != NONE && self.state.is_same(self.state.v(node), *v) {
                pieces.push((Val::Number((n - 1) as f64), node));
            }
        }
        let is_alias = is_mapped && stored != NONE;
        let is_whole = spread.is_none() && brought == Some(pieces.len());
        if is_whole && !is_alias && self.eyes.is_for_code() && self.eyes.is_new(&self.state, v) {
            let entries: Vec<N> = pieces.into_iter().map(|(_, node)| node).collect();
            return Ok(Some(self.list_of(v, entries.clone(), &entries, true)));
        }
        if let Some((list, at)) = spread {
            self.state.worked.insert(id);
            let s = &mut self.state;
            let (length, key) = (s.length_of(s.v(list)).map_or(Val::Undefined, Val::Number), s.length);
            let length = self.load(list, key, length);
            let length = self.state.plus(length, at as f64 - 1.0);
            pieces.push((self.state.length_text, length));
        }
        let s = &mut self.state;
        s.matches.insert(id, Match { pieces, named: Vec::new(), epoch: s.epoch });
        let Some(last) = last.filter(|_| is_alias) else { return Ok(None) };
        let call = s.top().map_or(0, |f| f.id);
        // The variables that the function copied its parameters into before
        let mut slots = Vec::new();
        for i in of.all.iter().take_while(|i| i.offset < last.offset).filter(|i| i.does == Does::Load) {
            let slot = of.register(i, 0)?;
            let next = of.at(i.next as i64).filter(|next| next.offset < last.offset);
            let is_copy = |next: &Instruction| {
                s.code.names[next.name as usize].scope.is_some_and(|scope| scope.is_current && scope.stores)
            };
            if let (true, Some(next)) = (of.is_argument(slot), next.filter(is_copy)) {
                let n = slot - of.argument(0);
                slots.push((n, of.number(&next, 0)));
            }
        }
        let mut variables: Alias = Vec::new();
        for (n, slot) in slots {
            let key = s.constant(Val::Number(slot as f64));
            let cell = s.place(stored, key);
            s.forms.of_parameters.insert(cell, (id, call));
            if (n as usize) < count {
                variables.retain(|(other, _)| *other != n);
                variables.push((n, (stored, key)));
            } else {
                // Two places here, and one in a call that brings it
                s.forms.of_parameters.insert(Place::new(id, n as Key), (id, call));
            }
        }
        s.forms.aliases.insert(id, variables);
        Ok(None)
    }
    /// The variable that an entry of `arguments` is another name for
    pub(super) fn alias(&self, object: N, key: N) -> Option<(N, N)> {
        let s = &self.state;
        if s.forms.aliases.is_empty() {
            return None;
        }
        let Val::Number(at) = s.v(key) else { return None };
        let all = s.forms.aliases.get(&s.id_of(s.v(object))?)?;
        all.iter().find(|(n, _)| *n as f64 == at).map(|(_, variable)| *variable)
    }
    /// Something is written to a parameter. What is written to an entry of `arguments` comes here as well.
    pub(super) fn shares(&mut self, cell: Place) {
        let forms = &mut self.state.forms;
        if let Some((id, call)) = forms.of_parameters.get(&cell).copied() {
            forms.shared.insert(id, call);
        }
    }
    pub(super) fn forget_alias(&mut self, object: N, key: N) {
        let s = &mut self.state;
        if let (Some(id), Val::Number(at)) = (s.id_of(s.v(object)), s.v(key)) {
            if let Some(all) = s.forms.aliases.get_mut(&id) {
                all.retain(|(n, _)| *n as f64 != at);
            }
        }
    }
    /// What a list of a template holds, which never changes
    pub(super) fn is_of_template(&mut self, object: N, key: N, v: Val) -> bool {
        let s = &mut self.state;
        if s.forms.firm.is_empty() || !s.id_of(s.v(object)).is_some_and(|id| s.forms.firm.contains(&id)) {
            return false;
        }
        let raw = Val::Text(s.texts.add_str("raw"));
        if let (Some(id), true) = (s.id_of(v), s.is_same(s.v(key), raw)) {
            s.forms.firm.insert(id);
        }
        v.is_plain()
    }

    /// In a literal of a handler the program makes such a list by itself. Its number shows when it is read, if ever.
    pub(super) fn fills(&mut self, holder: N, key: Val, inner: u32) {
        let code = self.state.code;
        let of = &code.inners[inner as usize];
        let v = if of.is_list { self.state.box_of("Array", "0") } else { self.state.box_of("object", "") };
        let Some(id) = self.state.id_of(v) else { return };
        if of.is_list {
            self.state.lengths.insert(id, 0.0);
        }
        let node = self.made(if of.is_list { Kind::Array } else { Kind::Object }, false, Vec::new(), v);
        self.state.name_in(id, None);
        for entry in &of.entries {
            match entry.kept {
                Kept::Inner(inner) => self.fills(node, entry.key, inner),
                Kept::Plain(value) => {
                    let (key, value) = (self.state.constant(entry.key), self.state.constant(value));
                    self.store(node, key, value);
                }
            }
        }
        let place = self.state.constant(key);
        self.store(holder, place, node);
        let cell = self.state.place(holder, place);
        self.keeps(cell, inner);
        self.state.forms.filled.insert(cell, node);
    }
    /// An object that only the formulas had is read, which tells its number.
    pub(super) fn is_read(&mut self, node: N, v: Val) {
        let s = &mut self.state;
        let was = s.v(node);
        let (Some(from), Some(to)) = (s.id_of(was), s.id_of(v)) else { return };
        s.nodes.get_mut(node).v = v;
        let mut keys: Vec<Key> = s.named.get(&from).map_or(Vec::new(), |names| names.all.clone());
        if let Some(length) = s.lengths.get(&from).copied() {
            s.lengths.insert(to, length);
            // Only what is known counts, and a list can say that it has 4 billion entries.
            keys.extend(0..length.min(s.cells.len() as f64) as Key);
        }
        keys.push(LENGTH);
        for key in keys {
            let (old, new) = (Place::new(from, key), Place::new(to, key));
            if let Some(inner) = s.inners.get(&old).copied() {
                s.inners.insert(new, inner);
            }
            if let Some(node) = s.forms.filled.get(&old).copied() {
                s.forms.filled.insert(new, node);
            }
            if let Some(held) = s.cells.get(&old).copied() {
                s.cells.insert(new, held);
                s.name_in(to, Some(key));
            }
        }
        self.eyes.numbered(&mut self.state, was, v);
    }
    /// One of fills() is read, which tells its number. False if something else lies there by now.
    pub(super) fn is_filled(&mut self, cell: Place, v: Val) -> bool {
        let s = &mut self.state;
        let Some(from) = s.forms.filled.remove(&cell) else { return false };
        let is_there = s.cells.get(&cell).is_some_and(|held| held.node == from);
        if is_there {
            self.is_read(from, v);
        }
        is_there
    }
    /// An instruction writes into an object.
    pub(super) fn is_named(&mut self, object: N, key: N) {
        let s = &mut self.state;
        if !self.eyes.is_in_step(s) {
            return;
        }
        let (v, name) = (s.v(object), s.v(key));
        if s.is_const(key) && s.name_of(object) == "fresh" {
            if let Some(key) = s.key(name) {
                s.forms.named.entry(object).or_default().insert((kind_of_key(name), key), s.epoch);
            }
        }
        // A list that an instruction fills is as long as its input says, and no table of the code.
        if let Some(id) = s.id_of(v).filter(|id| super::formula::is_whole(name) && s.lengths.contains_key(id)) {
            s.worked.insert(id);
        }
    }
    /// `const o = {}; o.m = x; 'm' in o`: an object that the instruction made has what it was given by name, whatever
    /// the input is. As a question it would be asked before the object is filled. What hung on a condition is only
    /// certain in the same instruction, which has that condition.
    pub(super) fn was_named(&mut self, object: N, key: N) -> bool {
        let s = &mut self.state;
        let name = s.v(key);
        let Some(names) = s.forms.named.get(&object).filter(|_| s.nodes.get(key).op == Op::Const) else { return false };
        let Some(place) = s.keys.of(name, &mut s.texts) else { return false };
        if names.get(&(kind_of_key(name), place)) != Some(&s.epoch) {
            return false;
        }
        let cell = s.place(object, key);
        s.held_now(cell).is_some_and(|held| !held.is_over)
    }
}
impl State<'_> {
    /// `copy` is a new list with the entries of `list`, or with all behind the first ones.
    pub(super) fn copies_brought(&mut self, list: N, copy: Val) {
        let of = if list == NONE { None } else { self.id_of(self.v(list)) };
        let (Some(of), Some(copy)) = (of, self.id_of(copy)) else { return };
        if let Some(f) = self.frames.iter_mut().rev().find(|f| f.forms.brought.contains(&of)) {
            f.forms.brought.push(copy);
        }
    }
    /// `...list`
    pub(super) fn spread(&mut self, list: N) -> N {
        self.add(Node::one(Op::Spread, list, Val::Other))
    }
    pub(super) fn spread_last(&mut self, mut args: Vec<N>) -> Vec<N> {
        if let Some(last) = args.pop() {
            args.push(self.spread(last));
        }
        args
    }
}
