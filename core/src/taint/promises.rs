//! What a promise is settled with, as src/taint-promises.js says it. A value goes into it in one function and comes out
//! in another one that V8 starts by itself, after `await` or in a callback of then(), and nothing in the trace connects
//! the two. So it is noted here which value every promise got. Whoever asks believes it when it is the value that came
//! out.

use super::ordered::Ordered;
use super::store::Of;
use crate::value::Val;
use crate::walk::place::{Holder, Key, Set, Table};
use std::rc::Rc;

/// Numbers of V8's intrinsics, the first operand of InvokeIntrinsic
pub mod intrinsic {
    pub const AWAIT: i64 = 0;
    pub const ENTER: i64 = 1;
    pub const REJECT: i64 = 2;
    pub const RESOLVE: i64 = 3;
}
/// Promises that are settled with a promise
const LONGEST: usize = 1000;

/// What this part has to know of a value
pub trait Values {
    fn v(&self, of: Of) -> Val;
    fn is_same(&mut self, a: Val, b: Val) -> bool;
    /// The number of an object
    fn object(&self, v: Val) -> Option<Holder>;
    /// Whether it can be a promise: an object that the trace says nothing about
    fn is_promise(&self, v: Val) -> bool;
    /// The class Promise itself
    fn is_class(&self, v: Val) -> bool;
    /// Which function of the script it is. The number says the same of its code everywhere.
    fn function(&self, v: Val) -> Option<u32>;
}

/// Where it is noted what a promise is settled with
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub struct State(u32);
#[derive(Clone, PartialEq, Debug, Default)]
pub enum With {
    #[default]
    Unknown,
    /// all() of these, by their places
    Entries(Vec<(Key, Of)>),
    /// race() or any() of these, or one of several callbacks gave it
    Some(Vec<Of>),
    /// allSettled() of these, which gives a list of objects that hold what came out
    Parts(Vec<Of>),
    /// The call of the browser that gave it
    Maker(Of),
}
#[derive(Default)]
struct Settled {
    /// The value or promise it is settled with. It counts before all else.
    node: Option<Of>,
    with: With,
}

#[derive(Clone)]
struct Waits {
    nodes: Rc<[Of]>,
    code: u32,
}
/// A callback that did not run yet or runs now: the promises it can hang on, and those it can settle
#[derive(Clone, Debug)]
pub struct Reaction {
    pub nodes: Rc<[Of]>,
    pub states: Rc<[State]>,
}
/// A function that was called, and what with
pub struct Call<'a> {
    pub name: &'a str,
    pub receiver: Option<Of>,
    pub given: &'a [Of],
}
#[derive(Clone, PartialEq, Debug)]
pub enum Found<'a> {
    /// A value that is no promise is itself.
    Node(Of),
    /// No single value is known.
    With(&'a With),
    /// Too many promises in one another
    Nothing,
}

#[derive(Default)]
pub struct Promises {
    all: Vec<Settled>,
    of_promise: Table<Holder, State>,
    /// Functions that settle a promise
    resolvers: Table<Holder, State>,
    /// The generators of async functions, in the order in which they began to wait
    waiting: Ordered<Holder, Waits>,
    reactions: Table<u32, Vec<Reaction>>,
}
impl Promises {
    fn add(&mut self, node: Option<Of>, with: With) -> State {
        self.all.push(Settled { node, with });
        State(self.all.len() as u32 - 1)
    }
    fn of(&mut self, state: State) -> &mut Settled {
        &mut self.all[state.0 as usize]
    }
    /// A call gave this object, which can be a promise.
    pub fn gave(&mut self, v: Val, maker: Of, values: &impl Values) {
        let Some(id) = values.object(v).filter(|_| values.is_promise(v)) else { return };
        if !self.of_promise.contains_key(&id) {
            let state = self.add(None, With::Maker(maker));
            self.of_promise.insert(id, state);
        }
    }
    fn settle(&mut self, v: Val, node: Option<Of>, with: With, values: &impl Values) -> Option<State> {
        let id = values.object(v)?;
        // Promise.resolve() of a promise gives the same one.
        if node.and_then(|node| values.object(values.v(node))) == Some(id) {
            return None;
        }
        let state = self.add(node, with);
        self.of_promise.insert(id, state);
        Some(state)
    }
    /// `new Promise(run)`: `run` gets two functions, before anybody has the promise. `state` belongs to the call and is
    /// the same for all three.
    pub fn resolver(&mut self, state: &mut Option<State>, v: Val, values: &impl Values) {
        if let Some(id) = values.object(v) {
            let state = *state.get_or_insert_with(|| self.add(None, With::Unknown));
            self.resolvers.insert(id, state);
        }
    }
    pub fn made(&mut self, state: Option<State>, v: Val, values: &impl Values) {
        let Some(id) = values.object(v) else { return };
        let state = state.unwrap_or_else(|| self.add(None, With::Unknown));
        // One that is settled with itself never is.
        let node = self.of(state).node;
        if node.and_then(|node| values.object(values.v(node))) != Some(id) {
            self.of_promise.insert(id, state);
        }
    }
    /// True when this function settles a promise. The first time counts.
    pub fn resolves(&mut self, function: Holder, node: Option<Of>) -> bool {
        let Some(state) = self.resolvers.get(&function).copied() else { return false };
        let state = self.of(state);
        state.node = state.node.or(node);
        true
    }

    // ---- Async functions
    pub fn waits(&mut self, generator: Val, node: Of, code: u32, values: &impl Values) {
        if let Some(id) = values.object(generator) {
            self.waiting.set(id, Waits { nodes: Rc::new([node]), code });
        }
    }
    /// It ends. `out` is its own promise.
    pub fn ends(&mut self, out: Val, node: Option<Of>, values: &impl Values) {
        self.settle(out, node, With::Unknown, values);
    }
    /// Whether `v` can be what comes out of this promise. Nobody knows that of one that the browser settles.
    fn fits(&self, node: Of, v: Val, values: &mut impl Values) -> bool {
        let Found::Node(out) = self.settled(node, values) else { return true };
        let own = values.v(out);
        own.is_other() || values.is_promise(own) || values.is_same(own, v)
    }
    fn fitting(&self, nodes: &Rc<[Of]>, v: Val, values: &mut impl Values) -> Rc<[Of]> {
        let those: Rc<[Of]> = nodes.iter().copied().filter(|node| self.fits(*node, v, values)).collect();
        if those.is_empty() {
            nodes.clone()
        } else {
            those
        }
    }
    /// Which of these generators can be the one that goes on with this value. When there are several, nothing tells them
    /// apart, and from now on each of them waits for whatever one of them waited for.
    pub fn runs_with(&mut self, generators: &[Holder], v: Val, values: &mut impl Values) -> Vec<Holder> {
        let mut those = Vec::new();
        for id in generators {
            let Some(waits) = self.waiting.get(*id).cloned() else { continue };
            if waits.nodes.iter().any(|node| self.fits(*node, v, values)) {
                those.push((*id, waits));
            }
        }
        if those.len() > 1 {
            let nodes = once_each(those.iter().flat_map(|(_, waits)| waits.nodes.iter().copied()));
            for (id, Waits { code, .. }) in &those {
                self.waiting.set(*id, Waits { nodes: nodes.clone(), code: *code });
            }
        }
        those.into_iter().map(|(id, _)| id).collect()
    }
    /// What the function that goes on can have waited for
    pub fn goes_on(&mut self, generator: Option<Val>, code: u32, v: Val, values: &mut impl Values) -> Rc<[Of]> {
        let all: Vec<_> = self.waiting.iter().filter(|(_, waits)| waits.code == code).map(|(id, _)| id).collect();
        let own = generator.and_then(|generator| values.object(generator)).filter(|id| all.contains(id));
        let id = own.or_else(|| self.runs_with(&all, v, values).first().copied());
        let Some(id) = id else { return Rc::new([]) };
        let nodes = self.waiting.get(id).map_or_else(|| Rc::new([]) as Rc<[Of]>, |waits| waits.nodes.clone());
        self.waiting.delete(id);
        self.fitting(&nodes, v, values)
    }

    // ---- Callbacks
    /// then(), catch(), finally() and the functions of Promise. False for anything else. `fields`: what an object holds
    pub fn called(
        &mut self,
        call: &Call,
        out: Val,
        values: &impl Values,
        fields: impl FnOnce(Val) -> Vec<(Key, Of)>,
    ) -> bool {
        let Some(receiver) = call.receiver else { return false };
        let of = values.v(receiver);
        if values.object(of).is_none() {
            return false;
        }
        let first = call.given.first().copied();
        let is_object = |of: Option<Of>| of.map(|of| values.v(of)).filter(|v| values.object(*v).is_some());
        if values.is_class(of) {
            let list = || is_object(first).map_or(Vec::new(), fields);
            let nodes = |all: Vec<(Key, Of)>| all.into_iter().map(|(_, of)| of).collect();
            let (node, with) = match call.name {
                "resolve" | "reject" => (first, With::Unknown),
                "all" => (None, With::Entries(list())),
                "allSettled" => (None, With::Parts(nodes(list()))),
                "race" | "any" => (None, With::Some(nodes(list()))),
                _ => return false,
            };
            self.settle(out, node, with, values);
            return true;
        }
        let (then, failed) = match call.name {
            "then" => (is_object(first), is_object(call.given.get(1).copied())),
            "catch" => (None, is_object(first)),
            "finally" => (None, None),
            _ => return false,
        };
        // It passes on what it got, unless a callback gives something else.
        let state = self.settle(out, Some(receiver), With::Unknown, values);
        let state = state.unwrap_or_else(|| self.add(Some(receiver), With::Unknown));
        if let Some(then) = then {
            let resolver = values.object(then).and_then(|id| self.resolvers.get(&id)).copied();
            if let Some(resolver) = resolver {
                self.of(resolver).node.get_or_insert(receiver);
            }
            self.of(state).node = None;
        }
        for callback in [then, failed].into_iter().flatten().filter_map(|v| values.function(v)) {
            let reaction = Reaction { nodes: Rc::new([receiver]), states: Rc::new([state]) };
            self.reactions.entry(callback).or_default().push(reaction);
        }
        true
    }
    /// Whether this function was ever given to a promise
    pub fn has_reactions(&self, function: u32) -> bool {
        self.reactions.contains_key(&function)
    }
    /// The callback that was given `v`. When the same function waits for several promises that can give this value, it
    /// can be the one of any of them.
    pub fn reaction(&mut self, function: u32, v: Val, values: &mut impl Values) -> Option<Reaction> {
        let mut all = std::mem::take(self.reactions.get_mut(&function)?);
        let those: Vec<_> =
            (0..all.len()).filter(|n| all[*n].nodes.iter().any(|node| self.fits(*node, v, values))).collect();
        if those.len() > 1 {
            let nodes = once_each(those.iter().flat_map(|n| all[*n].nodes.iter().copied()));
            let states = once_each(those.iter().flat_map(|n| all[*n].states.iter().copied()));
            for n in &those {
                all[*n] = Reaction { nodes: nodes.clone(), states: states.clone() };
            }
        }
        let one = those.first().map(|n| all.remove(*n));
        self.reactions.insert(function, all);
        one.map(|one| Reaction { nodes: self.fitting(&one.nodes, v, values), states: one.states })
    }
    /// What the callback gave. When it can settle several promises, each can have it.
    pub fn gives(&mut self, reaction: &Reaction, node: Of) {
        if let [state] = *reaction.states {
            self.of(state).node = Some(node);
            return;
        }
        for state in reaction.states.iter() {
            let state = self.of(*state);
            let before = state.node.take();
            match &mut state.with {
                With::Some(some) => some.push(node),
                with => *with = With::Some(before.into_iter().chain([node]).collect()),
            }
        }
    }

    /// What comes out of a promise
    pub fn settled(&self, node: Of, values: &impl Values) -> Found<'_> {
        let mut node = node;
        for _ in 0..LONGEST {
            let state = values.object(values.v(node)).and_then(|id| self.of_promise.get(&id));
            let Some(state) = state else { return Found::Node(node) };
            let state = &self.all[state.0 as usize];
            match state.node {
                Some(next) => node = next,
                None => return Found::With(&state.with),
            }
        }
        Found::Nothing
    }
    /// All nodes that are named here
    pub fn nodes(&self) -> impl Iterator<Item = Of> + '_ {
        let with = |with: &With| match with {
            With::Unknown => Vec::new(),
            With::Entries(all) => all.iter().map(|(_, of)| *of).collect(),
            With::Some(all) | With::Parts(all) => all.clone(),
            With::Maker(of) => vec![*of],
        };
        let settled = self.all.iter().flat_map(move |state| with(&state.with).into_iter().chain(state.node));
        let waiting = self.waiting.iter().flat_map(|(_, waits)| waits.nodes.iter().copied());
        let reactions = self.reactions.values().flatten().flat_map(|one| one.nodes.iter().copied());
        settled.chain(waiting).chain(reactions)
    }
}
fn once_each<T: Copy + Eq + std::hash::Hash>(all: impl Iterator<Item = T>) -> Rc<[T]> {
    let mut seen = Set::default();
    all.filter(|one| seen.insert(*one)).collect()
}
