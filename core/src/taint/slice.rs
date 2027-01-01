//! The calculations behind one text or buffer that a script handed out, in the order in which they ran, without the VM,
//! the functions and the loops around them. Before that it was `Slice` of src/source-slice.js.
//!
//! Nothing is guessed, and nothing is calculated here: the host does every calculation again while the list is made,
//! and one that does not give what V8 had becomes an input with its recorded value. So the list always gives the
//! recorded text, and the inputs say how much of it is explained. `Again` of src/source-slice.js is the other side of
//! each message.

use super::at::{At, Taint};
use super::follow::{pieces, Told};
use super::hand::Wanted;
use super::history::{
    is_alone, is_changing, is_class, is_encoder, is_object, is_of_list, is_of_math, is_of_values, is_owned, is_text,
    is_way_out, owner_of, plain, Bound, Decision, Happened, History, Limit, Shown,
};
use super::lists::MapKey;
use super::ordered::Ordered;
use super::sets::{Name, Set};
use super::store::{Label, Of, What};
use crate::fault::Fault;
use crate::table::Bytes;
use crate::value::Val;
use crate::walk::host::{Doer, Host};
use crate::walk::node::{Op, CHAR, NONE};
use crate::walk::place::{Holder, Set as Those, Table};
use crate::walk::search::{known, left_for_the_next, size_of_steps, Answer, Known};
use crate::walk::state::{LongTexts, Settings, State};
use crate::walk::words::What as Class;
use crate::walk::Walk;
use std::rc::Rc;

const LONGEST: usize = 200_000; // Calculations. More would not be read by anybody
const MOST_BYTES: usize = 12; // Buffers handed out that are looked at, the ones that were sent first
const EVERY: usize = 1 << 14; // What is looked at between two times that the host is asked whether to go on
const NOBODY: u32 = u32::MAX; // In the place of a decision
const TOO_LONG: u32 = 2; // In the place of whether something was found

/// What a message to the host begins with
#[derive(Clone, Copy)]
enum Say {
    /// Another list of calculations begins.
    Begins,
    /// Which of the texts that were found belongs to the request: one more than its number, or 0
    Chooses,
    /// A calculation that gave this: 1 if it gives the same again and is one of the list now, or 0. Or 2 more than the
    /// number of an object of which it has to be known first what was written into it
    Line,
    Written,
    /// Gives the number of the input, which can be there already.
    Input,
    /// 0 if it could not be made that way
    Object,
    /// A method that changes an object, and what it gave: 1 if it could be done again, 2 if something else came back, or
    /// 0
    Changes,
    Stores,
    /// What ended a loop: 1 if it ends it with what is known here as well, or 0
    Ends,
    /// Whether this buffer has the bytes that are looked for: 1, or 2 when it only has as many, or 0
    Shows,
}

/// How a value is calculated
#[derive(Clone)]
enum Form {
    /// Nobody can say how.
    Input(Option<Name>),
    Same(Of),
    Does(Rc<Does>),
}
struct Does {
    op: &'static str,
    name: Option<String>,
    args: Vec<Of>,
    /// The last one is a list of arguments.
    is_spread: bool,
}
impl Does {
    fn new(op: &'static str, args: Vec<Of>) -> Self {
        Does { op, name: None, args, is_spread: false }
    }
}
impl From<Does> for Form {
    fn from(does: Does) -> Form {
        Form::Does(Rc::new(does))
    }
}
/// What stands for a value in the list: a constant, or the number that the host has for a line, an object or an input
#[derive(Clone, Copy)]
enum Arg {
    Constant(Val),
    Made(u32),
}
/// Something that happened to an object and is needed
#[derive(Clone, Copy)]
enum Needed {
    Node(Of),
    Event(Holder, usize),
    Birth(Holder),
}
struct Ended {
    bound: usize,
    line: u32,
}

/// What the host was told and what it said
struct Talk {
    does: Doer,
    made: u32,
    lists: u32,
}
impl Talk {
    fn say(&self, what: Say, write: impl FnOnce(&mut Answer)) -> u32 {
        let mut to = Answer::default();
        to.number(what as u32);
        write(&mut to);
        (self.does)(&to.whole())
    }
    /// The number of what the host has just made
    fn next(&mut self) -> u32 {
        self.made += 1;
        self.made - 1
    }
}
/// Whoever waits is asked now and then whether this goes on.
struct Patience<'h> {
    host: &'h dyn Host,
    size: usize,
    steps: u64,
    left: usize,
}
impl Patience<'_> {
    fn spend(&mut self) -> Result<(), Fault> {
        self.left -= 1;
        if self.left == 0 {
            self.left = EVERY;
            if !self.host.goes_on(1, self.size, self.steps) {
                return Err(Fault::Stopped);
            }
        }
        Ok(())
    }
}

struct Slice<'x, 't, 's, 'a, 'h> {
    at: &'x mut At<'t, 's, 'a>,
    history: &'x History,
    talk: &'x mut Talk,
    patience: &'x mut Patience<'h>,
    target: Of,
    until: f64,
    now: f64,
    /// Whether a value is the same for all inputs
    fixed: Table<Of, bool>,
    asked: Those<Of>,
    /// Object -> when an input first decided where something stands in it
    moves: Table<Holder, f64>,
    /// Objects that were needed
    kept: Those<Holder>,
    forms: Table<Of, Form>,
    is_settled: bool,
    done: Table<Of, Arg>,
    objects: Table<Holder, u32>,
    nodes: Ordered<Of, ()>,
    result: Arg,
    limits: Vec<Ended>,
    decisions: Vec<usize>,
}

fn put(to: &mut Answer, s: &mut State, v: Val) {
    to.value(v, &mut s.texts, &s.cuts);
}
fn put_args(to: &mut Answer, s: &mut State, args: &[Arg]) {
    to.many(args, |to, arg| match *arg {
        Arg::Constant(v) => {
            to.number(0);
            put(to, s, v);
        }
        Arg::Made(n) => {
            to.number(1);
            to.number(n);
        }
    });
}
fn put_call(to: &mut Answer, s: &mut State, op: &str, name: Option<&str>, args: &[Arg], is_spread: bool) {
    to.words(op);
    to.number(name.is_some() as u32);
    to.words(name.unwrap_or(""));
    to.number(is_spread as u32);
    put_args(to, s, args);
}
fn is_value(v: Val) -> bool {
    !matches!(v, Val::Other | Val::Object(_) | Val::Thing(_))
}

impl<'x, 't, 's, 'a, 'h> Slice<'x, 't, 's, 'a, 'h> {
    /// `until`: when the text or the object was handed out. What happens to an object later is not in it.
    fn new(
        at: &'x mut At<'t, 's, 'a>,
        history: &'x History,
        talk: &'x mut Talk,
        patience: &'x mut Patience<'h>,
        target: Of,
        until: f64,
    ) -> Result<Self, Fault> {
        talk.say(Say::Begins, |_| {});
        (talk.made, talk.lists) = (0, talk.lists + 1);
        let mut slice = Slice {
            target: at.itself(target),
            at,
            history,
            talk,
            patience,
            until,
            now: 0.0,
            fixed: Table::default(),
            asked: Those::default(),
            moves: Table::default(),
            kept: Those::default(),
            forms: Table::default(),
            is_settled: false,
            done: Table::default(),
            objects: Table::default(),
            nodes: Ordered::default(),
            result: Arg::Constant(Val::Undefined),
            limits: Vec::new(),
            decisions: Vec::new(),
        };
        slice.find_moved()?;
        let events = slice.settle()?;
        // Everything in the order in which it happened. What has no time of its own comes right before its first use.
        let nodes: Vec<Of> = slice.nodes.iter().map(|(of, _)| of).collect();
        let timed = nodes.into_iter().filter_map(|of| Some((slice.time(of)?, Needed::Node(of))));
        let mut timed: Vec<(f64, Needed)> = timed.chain(events).collect();
        timed.sort_by(|(a, _), (b, _)| a.total_cmp(b));
        // A call that changes an object and whose value is needed is both. Done twice it would change it twice.
        let changes = timed.iter().filter_map(|(_, needed)| match needed {
            Needed::Event(id, at) => match slice.events(*id)[*at].what {
                Happened::Called(call) => Some(Of::walk(call)),
                _ => None,
            },
            _ => None,
        });
        let changes: Those<Of> = changes.collect();
        for (time, needed) in timed {
            slice.now = time;
            match needed {
                Needed::Node(of) if changes.contains(&of) => {}
                Needed::Node(of) => {
                    slice.line(of)?;
                }
                Needed::Event(id, at) => slice.happens(id, at)?,
                Needed::Birth(id) if slice.maker(id).is_some_and(|of| changes.contains(&of)) => {}
                Needed::Birth(id) => {
                    slice.object(id, None)?;
                }
            }
        }
        slice.result = slice.line(slice.target)?;
        slice.find_limits()?;
        slice.find_decisions()?;
        Ok(slice)
    }

    // ---- What is known of a node
    fn v(&self, of: Of) -> Val {
        self.at.v(of)
    }
    fn args_of(&self, of: Of) -> Vec<Of> {
        self.at.args(of).into_iter().map(|of| self.at.itself(of)).collect()
    }
    fn time(&self, of: Of) -> Option<f64> {
        self.history.time_of(of)
    }
    fn is_object(&self, of: Of) -> bool {
        is_object(self.at.s, self.v(of))
    }
    /// The object that stands for a node, if it is one
    fn object_of(&self, of: Of) -> Option<Holder> {
        self.at.id(self.v(of)).filter(|_| self.is_object(of))
    }
    fn is_code(&self, of: Of) -> bool {
        self.at.s.is_code(self.v(of))
    }
    fn maker(&self, id: Holder) -> Option<Of> {
        self.history.makers.get(&id).map(|n| Of::walk(*n))
    }
    fn events(&self, id: Holder) -> &'x [super::history::Event] {
        self.history.events.get(id).map_or(&[], |all| all)
    }
    fn has_callee(&self, of: Of) -> bool {
        self.at.in_walk(of).and_then(|n| self.at.s.nodes.call(n)).is_some_and(|call| call.callee != NONE)
    }
    fn target_of(&mut self, call: Of) -> Option<Rc<super::at::Target>> {
        let n = self.at.in_walk(call)?;
        Some(self.at.target(n))
    }
    fn given(&self, target: &super::at::Target) -> Vec<Of> {
        let given = target.as_given.as_ref().unwrap_or(&target.given);
        given.iter().map(|of| self.at.itself(*of)).collect()
    }
    /// What a call works with, without the functions among that
    fn inputs_of(&mut self, call: Of) -> Vec<Of> {
        let Some(target) = self.target_of(call) else { return Vec::new() };
        let receiver = target.receiver.map(|of| self.at.itself(of));
        receiver.into_iter().chain(self.given(&target)).filter(|of| !self.is_code(*of)).collect()
    }
    fn names(&mut self, of: Of) -> Vec<Name> {
        let from = self.at.sources(of);
        self.at.t.store.sets.of(from).map(|(name, _)| name).collect()
    }

    // ---- What is needed
    /// taint/ follows what was written, and not that an input can decide where. So a read from such an object counts as
    /// open, and with it whatever was made of it.
    fn is_moved(&self, of: Of) -> bool {
        let Some(node) = self.at.node(of).filter(|node| node.op == Op::Cell && !self.moves.is_empty()) else {
            return false;
        };
        let since = self.at.s.id_of(self.v(Of::walk(node.args[0]))).and_then(|id| self.moves.get(&id));
        since.zip(self.time(of)).is_some_and(|(since, time)| time > *since)
    }
    fn is_fixed(&mut self, of: Of) -> Result<bool, Fault> {
        let mut stack = vec![of];
        while let Some(&top) = stack.last() {
            self.patience.spend()?;
            if self.fixed.contains_key(&top) {
                stack.pop();
                continue;
            }
            if self.at.sources(top) != Set::EMPTY || self.is_moved(top) {
                self.fixed.insert(top, false);
                continue;
            }
            let mut from = Vec::new();
            if !self.moves.is_empty() {
                from = self.args_of(top);
                let before = self.at.node(top).and_then(|node| At::some(node.from)).filter(|_| self.is_cell(top));
                from.extend(before.into_iter().chain(self.at.by(top)).map(|of| self.at.itself(of)));
            }
            let open = from.iter().filter(|of| !self.fixed.contains_key(of) && !self.asked.contains(of));
            let open: Vec<Of> = open.copied().collect();
            if !open.is_empty() {
                self.asked.insert(top);
                stack.extend(open);
                continue;
            }
            self.asked.remove(&top);
            let is = from.iter().all(|of| self.fixed.get(of).copied().unwrap_or(true));
            self.fixed.insert(top, is);
        }
        Ok(self.fixed.get(&of).copied().unwrap_or(true))
    }
    fn is_cell(&self, of: Of) -> bool {
        self.at.op(of) == Some(Op::Cell)
    }
    fn find_moved(&mut self) -> Result<(), Fault> {
        let all = self.history.events.iter();
        let mut all: Vec<_> = all.flat_map(|(id, list)| list.iter().map(move |event| (id, *event))).collect();
        all.sort_by(|(_, a), (_, b)| a.time.total_cmp(&b.time));
        // A function that nobody knows may have changed something or not: the walk sees that by the values.
        let mut written = Those::default();
        for (id, event) in all {
            self.patience.spend()?;
            let is_new = written.insert(id);
            let moves = match event.what {
                Happened::Unknown(_) => false,
                Happened::Wrote { key, .. } => {
                    !self.moves.contains_key(&id) && !self.is_fixed(self.at.itself(Of::walk(key)))?
                }
                Happened::Called(call) => {
                    // fill() on a new list moves nothing that anybody had put there.
                    let mut is_first = is_new;
                    for of in if is_new { self.inputs_of(Of::walk(call)) } else { Vec::new() } {
                        is_first = is_first && (self.is_object(of) || self.is_fixed(of)?);
                    }
                    !self.moves.contains_key(&id) && !is_first
                }
            };
            if moves {
                let same = self.history.memory.get(&id).map_or(vec![id], |shown| shown.all.clone());
                for one in same {
                    self.moves.entry(one).or_insert(event.time);
                }
            }
        }
        Ok(())
    }
    /// Which objects stay decides about the formulas, and those about the objects.
    fn settle(&mut self) -> Result<Vec<(f64, Needed)>, Fault> {
        loop {
            let before = self.kept.len();
            let events = self.collect()?;
            self.is_settled = self.kept.len() == before;
            if self.is_settled {
                return Ok(events);
            }
        }
    }
    fn collect(&mut self) -> Result<Vec<(f64, Needed)>, Fault> {
        self.nodes = Ordered::default();
        let mut until: Table<Holder, f64> = Table::default(); // Up to when the events of an object are needed
        let mut events = Vec::new();
        let mut births = Those::default();
        // Each with the moment at which it was used: an object holds what was written into it until then.
        let mut open = vec![(self.target, self.until)];
        while let Some((of, used)) = open.pop() {
            self.patience.spend()?;
            if self.nodes.has(of) {
                continue;
            }
            if let Some(id) = self.object_of(of) {
                self.need(id, used, &mut until, &mut events, &mut births, &mut open)?;
                continue;
            }
            if self.at.is_const(of) || self.is_fixed(of)? {
                continue;
            }
            self.nodes.set(of, ());
            if self.nodes.len() > LONGEST {
                return Err(Fault::TooMuch("more than 200000 calculations made this"));
            }
            let time = self.time(of).unwrap_or(used);
            let args = match self.form(of)? {
                Form::Input(_) => Vec::new(),
                Form::Same(of) => vec![of],
                Form::Does(does) => does.args.clone(),
            };
            open.extend(args.into_iter().map(|of| (of, time)));
        }
        Ok(events)
    }
    /// An object, with all that is inside of it. They can lie in each other as deep as a script likes, so this keeps
    /// its own stack.
    fn need(
        &mut self,
        id: Holder,
        time: f64,
        until: &mut Table<Holder, f64>,
        events: &mut Vec<(f64, Needed)>,
        births: &mut Those<Holder>,
        open: &mut Vec<(Of, f64)>,
    ) -> Result<(), Fault> {
        struct Inside {
            id: Holder,
            time: f64,
            from: f64,
            shown: Option<Rc<Shown>>,
            other: usize,
            event: usize,
            /// The object in this event is looked through already.
            is_entered: bool,
        }
        let mut stack: Vec<Inside> = Vec::new();
        let mut next = Some((id, time));
        loop {
            if let Some((id, time)) = next.take() {
                self.patience.spend()?;
                self.kept.insert(id);
                let from = until.get(&id).copied().unwrap_or(-1.0);
                if time > from {
                    until.insert(id, time);
                    let maker = self.maker(id);
                    let born = maker.and_then(|of| self.time(of)).unwrap_or(time);
                    let form = match maker {
                        Some(maker) => self.maker_form(maker, id),
                        None => None,
                    };
                    if let Some(form) = form {
                        open.extend(form.args.iter().map(|of| (*of, born)));
                        // What is made of another object is made when that one held what it held then.
                        if form.args.iter().any(|of| self.is_object(*of)) && births.insert(id) {
                            events.push((born, Needed::Birth(id)));
                        }
                    }
                    let shown = self.history.memory.get(&id).cloned();
                    stack.push(Inside { id, time, from, shown, other: 0, event: 0, is_entered: false });
                }
            }
            let Some(top) = stack.last_mut() else { return Ok(()) };
            if let Some(other) = top.shown.as_ref().and_then(|shown| shown.all.get(top.other)) {
                top.other += 1;
                next = Some((*other, top.time));
                continue;
            }
            let (id, from, place) = (top.id, top.from, top.event);
            let all = self.history.events.get(id).map_or(&[][..], |all| all);
            let Some(event) = all.get(place).filter(|event| event.time <= top.time) else {
                stack.pop();
                continue;
            };
            if let Happened::Wrote { node, .. } = event.what {
                // An object inside is read when this one is, with everything that was written into it until then.
                let v = self.at.v(Of::walk(node));
                if !top.is_entered && is_object(self.at.s, v) {
                    top.is_entered = true;
                    next = self.at.id(v).map(|inner| (inner, top.time));
                    continue;
                }
            }
            (top.event, top.is_entered) = (place + 1, false);
            if event.time <= from {
                continue;
            }
            let used = match event.what {
                Happened::Unknown(_) => continue,
                Happened::Called(call) => self.inputs_of(Of::walk(call)),
                Happened::Wrote { key, node } => [key, node].map(|n| self.at.itself(Of::walk(n))).to_vec(),
            };
            events.push((event.time, Needed::Event(id, place)));
            open.extend(used.into_iter().map(|of| (of, event.time)));
        }
    }

    // ---- How a value is calculated
    fn form(&mut self, of: Of) -> Result<Form, Fault> {
        // While it is not known yet which objects stay, the same value can still get another form.
        if !self.is_settled {
            return self.new_form(of);
        }
        if let Some(form) = self.forms.get(&of) {
            return Ok(form.clone());
        }
        let form = self.new_form(of)?;
        self.forms.insert(of, form.clone());
        Ok(form)
    }
    fn new_form(&mut self, of: Of) -> Result<Form, Fault> {
        let own = self.at.name_told(of);
        let Some(n) = self.at.in_walk(of) else { return Ok(Form::Input(own)) };
        let node = *self.at.s.nodes.get(n);
        if node.op == Op::Cell {
            return self.form_of_read(of, own);
        }
        if own.is_some() {
            return Ok(Form::Input(own));
        }
        Ok(match node.op {
            Op::Given => {
                let by = self.at.by(of);
                let opaque = by.filter(|by| self.at.own(*by) == Some(What::Made(Label::Text)));
                let from = opaque.and_then(|by| self.at.args(by).first().copied());
                let from = from.and_then(|opaque| self.args_of(opaque).last().copied());
                match from.filter(|from| is_value(self.v(*from))) {
                    Some(from) => Does::new("String", vec![from]).into(),
                    None => self.same_as(by, of).unwrap_or(Form::Input(None)),
                }
            }
            Op::Call if self.is_call(of) => self.call_form(of).map_or(Form::Input(None), Form::from),
            op if op == Op::TypeOf || op.is_calculation() => Does::new(op.name(), self.args_of(of)).into(),
            _ => Form::Input(None),
        })
    }
    fn form_of_read(&mut self, of: Of, own: Option<Name>) -> Result<Form, Fault> {
        let Some(node) = self.at.node(of).copied().filter(|node| !node.args.contains(&NONE)) else {
            return Ok(Form::Input(own));
        };
        let [object, key] = node.args.map(|n| self.at.itself(Of::walk(n)));
        let item = Does::new("item", vec![object, key]);
        if node.is(CHAR) {
            return Ok(Does { op: "method", name: Some("charCodeAt".into()), ..item }.into());
        }
        let id = self.object_of(object);
        if is_text(self.v(object)) || self.must_stay(of, id, key)? {
            return Ok(item.into());
        }
        if node.from != NONE {
            return Ok(Form::Same(self.at.itself(Of::walk(node.from))));
        }
        let key = self.v(key);
        let is_value = matches!(key, Val::Text(_)) && self.at.units_of(key) == super::at::units("value");
        if let Some((list, place)) = id.filter(|_| is_value).and_then(|id| self.history.round_of(id)) {
            let place = self.at.s.constant(Val::Number(place as f64));
            return Ok(Does::new("item", vec![self.at.itself(Of::walk(list)), Of::walk(place)]).into());
        }
        if own.is_some() {
            return Ok(Form::Input(own));
        }
        let by = self.at.by(of);
        if let Some(same) = self.same_as(by, of) {
            return Ok(same);
        }
        Ok(if id.is_some_and(|id| self.can_stay(id)) { item.into() } else { Form::Input(None) })
    }
    /// What a value was made of, if that is the same value
    fn same_as(&mut self, by: Option<Of>, of: Of) -> Option<Form> {
        let by = by.filter(|by| !matches!(self.at.own(*by), Some(What::Made(_))))?;
        let (a, b) = (self.v(by), self.v(of));
        (is_value(a) && self.at.is_same(a, b)).then(|| Form::Same(self.at.itself(by)))
    }
    /// Whether it can be done again: a function that gives the same for the same
    fn is_call(&mut self, of: Of) -> bool {
        if !self.has_callee(of) {
            return false;
        }
        let is_whole = self.at.in_walk(of).is_some_and(|n| !self.at.s.nodes.args(n).contains(&NONE));
        let Some(target) = self.target_of(of).filter(|_| is_whole) else { return false };
        if !self.at.is_native(target.code) || target.given.iter().any(|of| self.is_code(*of)) {
            return false;
        }
        let (name, on) = (&*target.name, self.at.v_of(target.receiver));
        if is_text(on) || matches!(on, Val::Number(_)) {
            return is_of_values(name);
        }
        let s = &*self.at.s;
        if is_encoder(s, name, on) {
            return matches!(target.given[..], [text] if is_text(self.v(text)));
        }
        if is_object(s, on) && (is_of_list(name) || is_changing(name)) {
            return s.what(on) != Some(Class::Object) || self.history.is_bytes(s, on);
        }
        is_owned_by_language(s, on, name) || is_alone(name)
    }
    fn call_form(&mut self, of: Of) -> Option<Does> {
        let target = self.target_of(of)?;
        let (given, on) = (self.given(&target), self.at.v_of(target.receiver));
        let (s, name) = (&*self.at.s, &*target.name);
        if is_encoder(s, name, on) {
            return Some(Does::new("encode", given));
        }
        let is_plain = is_object(s, on) && (s.what(on) != Some(Class::Object) || self.history.is_bytes(s, on));
        let is_spread = target.ends_in_list();
        if is_text(on) || matches!(on, Val::Number(_)) || is_plain {
            let args = target.receiver.iter().map(|of| self.at.itself(*of)).chain(given).collect();
            return Some(Does { op: "method", name: Some(name.into()), args, is_spread });
        }
        let owner = owner_of(s, on, name);
        let is_owned = is_owned_by_language(s, on, name);
        let name = if is_owned { format!("{owner}.{name}") } else { name.into() };
        Some(Does { op: "function", name: Some(name), args: given, is_spread })
    }
    /// How an object was made, if that can be done again
    fn maker_form(&mut self, maker: Of, id: Holder) -> Option<Does> {
        match self.at.op(maker) {
            Some(Op::Spread) => return Some(Does::new("spread", self.args_of(maker))),
            Some(Op::Cell) => return Some(Does::new("item", self.args_of(maker))),
            _ if !self.has_callee(maker) => return None,
            _ => {}
        }
        // Array(3) that the script fills itself is a list like any other. Its length counts only when it is used whole.
        let is_filled = self.events(id).first().is_some_and(|event| matches!(event.what, Happened::Wrote { .. }));
        let word = self.at.call_name(maker);
        if word == "Array" && is_filled {
            return None;
        }
        if word != "new" {
            return if self.is_call(maker) { self.call_form(maker) } else { None };
        }
        let n = self.at.in_walk(maker)?;
        let callee = self.at.s.nodes.call(n)?.callee;
        let name = self.at.s.about(self.at.s.v(callee)).to_string();
        let args = self.args_of(maker);
        if !is_class(&name) || args.iter().any(|of| self.is_code(*of)) {
            return None;
        }
        Some(Does { op: "new", name: Some(name), args, is_spread: false })
    }
    /// An object can be done again if everything that happened to it is understood.
    fn can_stay(&mut self, id: Holder) -> bool {
        if let Some(maker) = self.maker(id).filter(|of| self.has_callee(*of)) {
            let is_new = matches!(self.at.call_name(maker), "new" | "fresh");
            if !is_new && !self.is_call(maker) {
                let name = self.at.call_name(maker);
                return name == "map" || (name == "from" && self.history.sizes.contains_key(&id));
            }
        }
        let until = self.until;
        let before = self.events(id).iter().filter(|event| event.time < until);
        for event in before {
            match event.what {
                Happened::Unknown(_) => return false,
                Happened::Called(call) if !self.is_call(Of::walk(call)) => return false,
                _ => {}
            }
        }
        true
    }
    /// The value that was written there is only the right one for the recorded input if an input chose the place.
    fn must_stay(&mut self, of: Of, id: Option<Holder>, key: Of) -> Result<bool, Fault> {
        let Some(id) = id else { return Ok(false) };
        Ok(self.can_stay(id) && (!self.is_fixed(key)? || self.is_moved(of)))
    }

    // ---- Doing it again
    /// What stands for a node. Chains are as long as their loop, so this keeps its own stack.
    fn line(&mut self, of: Of) -> Result<Arg, Fault> {
        let mut stack = vec![of];
        while let Some(&top) = stack.last() {
            self.patience.spend()?;
            if self.done.contains_key(&top) {
                stack.pop();
                continue;
            }
            let v = self.v(top);
            if let Some(id) = self.object_of(top) {
                let made = self.object(id, Some(v))?;
                self.done.insert(top, Arg::Made(made));
                continue;
            }
            if is_value(v) && (self.at.is_const(top) || self.is_fixed(top)?) {
                self.done.insert(top, Arg::Constant(self.beginning(v)));
                continue;
            }
            let form = self.form(top)?;
            let args = match &form {
                Form::Input(_) => &[][..],
                Form::Same(of) => std::slice::from_ref(of),
                Form::Does(does) => &does.args,
            };
            let open = args.iter().rev().filter(|of| !self.done.contains_key(of) && !self.is_object(**of));
            let open: Vec<Of> = open.copied().collect();
            if !open.is_empty() {
                stack.extend(open);
                continue;
            }
            let made = self.make(top, v, &form)?;
            self.done.insert(top, made);
        }
        Ok(self.done[&of])
    }
    /// Of a long text the steps only hold the beginning.
    fn beginning(&self, v: Val) -> Val {
        match v {
            Val::Cut(n) => Val::Text(self.at.s.cuts[n as usize].beginning),
            _ => v,
        }
    }
    fn argument(&mut self, of: Of) -> Result<Arg, Fault> {
        match self.object_of(of) {
            Some(id) => self.object(id, Some(self.v(of))).map(Arg::Made),
            None => self.line(of),
        }
    }
    fn arguments(&mut self, all: &[Of]) -> Result<Vec<Arg>, Fault> {
        all.iter().map(|of| self.argument(*of)).collect()
    }
    fn make(&mut self, of: Of, v: Val, form: &Form) -> Result<Arg, Fault> {
        let does = match form {
            Form::Input(name) => return self.input(of, v, *name),
            Form::Same(of) => return self.argument(*of),
            Form::Does(does) => does,
        };
        let args = self.arguments(&does.args)?;
        let (now, own) = (self.now, self.time(of).unwrap_or(self.now));
        let s = &mut *self.at.s;
        let mut said = self.talk.say(Say::Line, |to| {
            put_call(to, s, does.op, does.name.as_deref(), &args, does.is_spread);
            put(to, s, v);
            to.real(now);
            to.real(own);
        });
        while said > 1 {
            said = self.written(said - 2);
        }
        if said == 0 {
            return self.input(of, v, None);
        }
        Ok(Arg::Made(self.talk.next()))
    }
    /// Tells the keys that were written into an object, and hears again what came of the last calculation.
    fn written(&mut self, object: u32) -> u32 {
        let id = self.objects.iter().find(|(_, n)| **n == object).map(|(id, _)| *id);
        let all = id.map_or(&[][..], |id| self.events(id));
        let keys: Vec<Val> = all.iter().map(|event| self.key_of(event.what)).collect();
        let s = &mut *self.at.s;
        self.talk.say(Say::Written, |to| {
            to.number(object);
            to.many(keys, |to, key| put(to, s, key));
        })
    }
    fn key_of(&self, what: Happened) -> Val {
        match what {
            Happened::Wrote { key, .. } => self.v(self.at.itself(Of::walk(key))),
            _ => Val::Undefined,
        }
    }
    fn input(&mut self, of: Of, v: Val, name: Option<Name>) -> Result<Arg, Fault> {
        let from = self.names(of);
        let time = self.time(of).unwrap_or(self.now);
        let is_call = self.at.op(of) == Some(Op::Call);
        let v = match v {
            Val::Object(_) => Val::Text(self.at.s.texts.add_str(&self.at.s.about(v).to_string())),
            _ => self.beginning(v),
        };
        let (s, sets) = (&mut *self.at.s, &self.at.t.store.sets);
        let said = self.talk.say(Say::Input, |to| {
            to.number(name.is_some() as u32);
            to.text(name.map_or(&[], |name| sets.text(name)));
            put(to, s, v);
            to.many(from, |to, name| to.text(sets.text(name)));
            to.real(time);
            to.number(is_call as u32);
        });
        self.talk.made = self.talk.made.max(said + 1);
        Ok(Arg::Made(said))
    }

    // ---- Objects
    /// `v`: the object as it was met, or nothing if it is only known by its number.
    fn object(&mut self, id: Holder, v: Option<Val>) -> Result<u32, Fault> {
        if let Some(made) = self.objects.get(&id) {
            return Ok(*made);
        }
        let maker = self.maker(id);
        let v = v.or_else(|| maker.map(|of| self.v(of)));
        let memory = self.history.memory.get(&id).map_or(0, |shown| shown.number);
        let now = self.now;
        if let Some(form) = maker.and_then(|maker| self.maker_form(maker, id)) {
            let args = self.arguments(&form.args)?;
            let s = &mut *self.at.s;
            let said = self.talk.say(Say::Object, |to| {
                to.number(1);
                put_call(to, s, form.op, form.name.as_deref(), &args, form.is_spread);
                to.number(memory);
                to.real(now);
            });
            if said != 0 {
                return Ok(self.is_made(id));
            }
        }
        let first = self.literal(id)?;
        let size = self.history.sizes.get(&id).copied().unwrap_or(0);
        let s = &mut *self.at.s;
        let is_typed = v.is_some_and(|v| s.what(v) == Some(Class::Typed));
        let kind = v.filter(|_| is_typed).map(|v| s.about(v).to_string());
        let is_list = v.is_none_or(|v| s.what(v) == Some(Class::Array));
        self.talk.say(Say::Object, |to| {
            to.number(0);
            to.many(first, |to, (key, v)| {
                put(to, s, key);
                put(to, s, v);
            });
            to.number(is_list as u32);
            to.number(kind.is_some() as u32);
            to.words(kind.as_deref().unwrap_or(""));
            to.number(size as u32);
            to.number(id);
            to.number(memory);
            to.real(now);
        });
        Ok(self.is_made(id))
    }
    fn is_made(&mut self, id: Holder) -> u32 {
        let made = self.talk.next();
        self.objects.insert(id, made);
        made
    }
    /// What an object held before the script wrote into it, as far as it was read
    fn literal(&mut self, id: Holder) -> Result<Vec<(Val, Val)>, Fault> {
        let Some(seen) = self.history.seen.get(&id) else { return Ok(Vec::new()) };
        let mut written = Those::<MapKey>::default();
        for event in self.events(id).iter().filter(|event| matches!(event.what, Happened::Wrote { .. })) {
            let key = self.key_of(event.what);
            written.insert(self.at.map_key(key));
        }
        let mut first = Vec::new();
        for (name, (key, node)) in seen.iter() {
            self.patience.spend()?;
            let of = self.at.itself(Of::walk(*node));
            let v = self.v(of);
            let is_length = self.at.s.is_length(*key);
            if !is_length
                && is_value(v)
                && !matches!(v, Val::Undefined)
                && !written.contains(&name)
                && self.is_fixed(of)?
            {
                first.push((*key, v));
            }
        }
        Ok(first)
    }
    fn happens(&mut self, id: Holder, place: usize) -> Result<(), Fault> {
        let object = Arg::Made(self.object(id, None)?);
        let now = self.now;
        match self.events(id)[place].what {
            Happened::Unknown(_) => {}
            Happened::Called(call) => {
                let of = Of::walk(call);
                let Some(target) = self.target_of(of) else { return Ok(()) };
                let given = self.given(&target);
                let args: Vec<Arg> = [object].into_iter().chain(self.arguments(&given)?).collect();
                let v = self.v(of);
                let s = &mut *self.at.s;
                let said = self.talk.say(Say::Changes, |to| {
                    put_call(to, s, "method", Some(&target.name), &args, target.ends_in_list());
                    put(to, s, v);
                    to.real(now);
                });
                // Otherwise what is read from the object afterwards is not what it was, and becomes an input.
                let made = (said != 0).then(|| self.talk.next());
                // What splice() gives is a new list.
                let new = self.object_of(of).filter(|new| *new != id && self.maker(*new) == Some(of));
                if let (Some(made), Some(new)) = (made, new) {
                    self.objects.insert(new, made);
                }
                if let Some(made) = made.filter(|_| said == 1) {
                    self.done.insert(of, Arg::Made(made));
                } else if self.nodes.has(of) {
                    // Nothing is tried a second time on an object that may be changed by now.
                    let input = self.input(of, v, None)?;
                    self.done.insert(of, input);
                }
            }
            Happened::Wrote { key, node } => {
                let [key, node] = [key, node].map(|n| self.at.itself(Of::walk(n)));
                let args = [object, self.argument(key)?, self.argument(node)?];
                let s = &mut *self.at.s;
                let said = self.talk.say(Say::Stores, |to| {
                    put_args(to, s, &args);
                    to.real(now);
                });
                if said != 0 {
                    self.talk.next();
                }
            }
        }
        Ok(())
    }

    // ---- Loops and branches
    /// What ended the loops of the script, where it depends on an input and the calculations need it anyway. It is not
    /// one of the lines.
    fn find_limits(&mut self) -> Result<(), Fault> {
        let history = self.history;
        'bounds: for (place, bound) in history.bounds.iter().enumerate() {
            for ask in &bound.all {
                self.patience.spend()?;
                if !self.is_fixed(self.at.itself(Of::walk(ask.counter)))? {
                    continue 'bounds;
                }
            }
            let (form, limit) = match bound.limit {
                Limit::Length(list) => {
                    let length = self.at.text(super::at::units("length"));
                    let length = Of::walk(self.at.s.constant(length));
                    (Does::new("item", vec![self.at.itself(Of::walk(list)), length]).into(), None)
                }
                Limit::Value(n) => {
                    let of = self.at.itself(Of::walk(n));
                    (self.form(of)?, Some(self.v(of)))
                }
            };
            let args = match &form {
                Form::Input(_) => continue,
                Form::Same(of) => vec![*of],
                Form::Does(does) => does.args.clone(),
            };
            let mut is_open = false;
            for of in &args {
                if let Some(id) = self.object_of(*of) {
                    is_open = true;
                    if !self.objects.contains_key(&id) {
                        continue 'bounds;
                    }
                    continue;
                }
                let from = of.in_walk().map_or(*of, |n| self.at.itself(Of::walk(plain(self.at.s, n))));
                let is_here = self.nodes.has(from);
                if !is_here && !self.is_fixed(*of)? {
                    continue 'bounds;
                }
                is_open = is_open || !self.is_fixed(*of)?;
            }
            if !is_open {
                continue;
            }
            let args = self.arguments(&args)?;
            let Form::Does(does) = form else { continue };
            let [.., before, last] = &bound.all[..] else { continue };
            let s = &mut *self.at.s;
            let said = self.talk.say(Say::Ends, |to| {
                put_call(to, s, does.op, does.name.as_deref(), &args, false);
                to.words(Op::Two(bound.op).name());
                to.real(last.count);
                to.number(last.answer as u32);
                to.number(before.answer as u32);
                to.number(limit.is_none() as u32);
                put(to, s, limit.unwrap_or(Val::Undefined));
            });
            if said != 0 {
                self.limits.push(Ended { bound: place, line: self.talk.next() });
            }
        }
        Ok(())
    }
    /// Branches that an input decided before the text was there. They are taken here as they were.
    fn find_decisions(&mut self) -> Result<(), Fault> {
        let own = self.time(self.target).filter(|_| !self.is_object(self.target));
        let until = own.unwrap_or(self.until);
        let history = self.history;
        for (n, decision) in history.decisions.iter().enumerate() {
            if decision.time < until && !self.is_fixed(self.at.itself(Of::walk(decision.node)))? {
                self.decisions.push(n);
            }
        }
        Ok(())
    }
}
fn is_owned_by_language(s: &State, on: Val, name: &str) -> bool {
    let owner = owner_of(s, on, name);
    (owner == "Math" && is_of_math(name)) || is_owned(owner, name)
}

/// What one list of calculations gave
struct Cut {
    /// Which of the lists that the host has
    list: u32,
    target: Of,
    result: Arg,
    limits: Vec<Ended>,
    decisions: Vec<usize>,
}
/// The question: what all begin with, and how long the trace is. The host is asked which of the texts that were handed
/// out are those it looks for. Where it ends the walk, what was handed out until then counts. `sliceFrom` of
/// src/core.js reads the answer.
pub fn slice(question: &[u8], host: &dyn Host) -> Result<Vec<u8>, Fault> {
    let bytes = &mut Bytes::new(question);
    let Known { code, constants, in_source, mut texts, mut shared } = known(bytes)?;
    let size = size_of_steps(bytes)?;
    let (Some(asks), Some(does)) = (host.asker(), host.doer()) else {
        return Err(Fault::Refused("a calculation that only JavaScript can do again"));
    };
    let long = LongTexts::new(&constants, in_source, &shared, &mut texts);
    let settings = Settings::default();
    let mut state = State::new(&code, &settings, &mut shared, texts, long);
    let mut taint = Taint::new(&mut state, super::at::MOST_OPEN, Wanted::default(), None, host.finder());
    taint.history = Some(Box::new(History::new(asks, &code)));
    let mut walk = Walk::new(state, taint, host, size);
    match walk.run() {
        Err(Fault::Stopped) | Ok(()) => {}
        Err(fault) => return Err(fault),
    }
    let Walk { state: mut s, eyes: mut taint, .. } = walk;
    let Some(history) = taint.history.take() else { return Err(Fault::Refused("a walk without its history")) };
    let (odd, steps) = (s.odd, s.steps);
    let mut talk = Talk { does, made: 0, lists: 0 };
    let mut patience = Patience { host, size, steps, left: 1 };
    let mut at = taint.with(&mut s);
    let chosen = choose(&mut at, &history, &mut talk, &mut patience);
    let mut to = Answer::default();
    if let Err(Fault::TooMuch(_)) = chosen {
        to.number(TOO_LONG);
        return Ok(to.whole());
    }
    let chosen = chosen?;
    to.number(chosen.is_some() as u32);
    if let Some((cut, found)) = chosen {
        to.long(odd);
        to.long(steps);
        written(&mut to, &mut at, &history, &cut, found);
    }
    left_for_the_next(&mut to, s.shared, &s.keys)?;
    Ok(to.whole())
}
/// The last one first, and before all those that left the script
fn last_first<'f, T>(all: impl DoubleEndedIterator<Item = &'f T>, to: impl Fn(&T) -> &[u16]) -> Vec<&'f T> {
    let mut all: Vec<&T> = all.rev().collect();
    all.sort_by_key(|one| !is_way_out(to(one)));
    all
}
/// What was handed out as text, or as bytes. Bytes that are not the ones that are looked for are taken too when they
/// are as many: a part of them came from somewhere else. Of equal bytes nobody can tell which they are.
fn choose(
    at: &mut At,
    history: &History,
    talk: &mut Talk,
    patience: &mut Patience,
) -> Result<Option<(Cut, Result<usize, Vec<u16>>)>, Fault> {
    let found = &history.found;
    let chosen = talk.say(Say::Chooses, |to| to.many(found, |to, one| to.text(&one.to))) as usize;
    let place = |one: &super::history::Found| found.iter().position(|other| std::ptr::eq(other, one));
    let text = match chosen {
        0 => last_first(found.iter().filter(|one| one.is_made), |one| &one.to).first().and_then(|one| place(one)),
        n => Some(n - 1),
    };
    let mut cut = |of: Of, time: f64, talk: &mut Talk| -> Result<Cut, Fault> {
        let slice = Slice::new(at, history, talk, patience, of, time)?;
        let Slice { target, result, limits, decisions, .. } = slice;
        Ok(Cut { list: talk.lists - 1, target, result, limits, decisions })
    };
    if let Some((n, one)) = text.and_then(|n| Some((n, found.get(n)?))) {
        return Ok(Some((cut(one.of, one.time, talk)?, Ok(n))));
    }
    // The same buffer at the same time is one, and the last that was told of it counts.
    let mut all: Ordered<(Holder, u64), (&[u16], Of, f64)> = Ordered::default();
    for one in last_first(history.bytes.iter(), |one| &one.to) {
        all.set((one.id, one.time.to_bits()), (&one.to, one.of, one.time));
    }
    let mut nearly = None;
    for (_, (to, of, time)) in all.iter().take(MOST_BYTES) {
        let one = cut(*of, *time, talk)?;
        let said = match one.result {
            Arg::Made(n) => talk.say(Say::Shows, |to| to.number(n)),
            Arg::Constant(_) => 0,
        };
        match said {
            1 => return Ok(Some((one, Err(to.to_vec())))),
            2 if nearly.is_none() => nearly = Some((one, Err(to.to_vec()))),
            _ => {}
        }
    }
    match found.first() {
        Some(constant) => Ok(Some((cut(constant.of, constant.time, talk)?, Ok(0)))),
        None => Ok(nearly),
    }
}
fn written(to: &mut Answer, at: &mut At, history: &History, cut: &Cut, found: Result<usize, Vec<u16>>) {
    let mut told = Told::default();
    to.number(cut.list);
    put_args(to, at.s, &[cut.result]);
    to.number(found.is_ok() as u32);
    match found {
        Ok(n) => {
            to.text(&history.found[n].to);
            pieces(to, &history.found[n].pieces, &mut told);
        }
        Err(name) => to.text(&name),
    }
    // A limit names decisions that are among the others, and some that are not.
    let places: Table<usize, u32> = cut.decisions.iter().enumerate().map(|(n, place)| (*place, n as u32)).collect();
    to.many(&cut.decisions, |to, n| {
        let Decision { node, answer, code, at: offset, time } = history.decisions[*n];
        to.number(at.s.code.functions[code as usize].number);
        to.number(offset);
        to.number(answer as u32);
        to.real(time);
        let from = at.sources(Of::walk(node));
        to.number(told.number(from));
    });
    to.many(&cut.limits, |to, Ended { bound, line }| {
        let Bound { op, all, .. } = &history.bounds[*bound];
        to.words(Op::Two(*op).name());
        to.number(*line);
        to.many(all, |to, ask| {
            to.real(ask.time);
            to.real(ask.count);
            to.number(ask.answer as u32);
            to.number(ask.decision.and_then(|n| places.get(&n).copied()).unwrap_or(NOBODY));
        });
    });
    let from = at.sources(cut.target);
    to.number(told.number(from));
    told.written(to, &at.t.store.sets);
}
