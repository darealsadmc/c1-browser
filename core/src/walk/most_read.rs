//! What a script read most by number: when no VM was found, this is where its program would have to be. The same as
//! `mostRead` of src/most-read.js, in the way of its `mostReadFollowed`.

use super::code::Does;
use super::dispatch::Trace;
use super::eyes::Eyes;
use super::node::N;
use super::place::{Holder, Key};
use super::state::{Settings, State};
use super::words::What;
use crate::fault::Fault;
use crate::value::Val;
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};

const MOST: usize = 3; // That are named
const FEW: u64 = 100; // Reads that say nothing
const FEW_ADDRESSES: usize = 10;
const SHOWN: usize = 20; // Letters of a text
/// These give a piece of a text, by its number.
const TAKES: [&str; 7] = ["charCodeAt", "codePointAt", "charAt", "at", "slice", "substring", "substr"];

/// A list or a text that was read by number
#[derive(Clone)]
pub enum Thing {
    /// With how it begins
    Text {
        length: u64,
        beginning: Vec<u16>,
    },
    List(u32),
    /// A typed array, as the trace describes it
    Typed(u32, String),
}
#[derive(Clone)]
pub struct Read {
    pub of: Thing,
    pub reads: u64,
    /// At so many different ones
    pub addresses: usize,
}

#[derive(PartialEq, Eq, Hash, Clone, Copy)]
enum Id {
    Object(Holder),
    Text(Key),
}
struct Counted {
    v: Val,
    reads: u64,
    addresses: HashSet<u64>,
}
#[derive(Default)]
struct Things {
    all: Vec<Counted>,
    by_id: HashMap<Id, usize>,
}
impl Things {
    fn add(&mut self, s: &mut State, v: Val, at: Val) {
        let Val::Number(at) = at else { return };
        if at.fract() != 0.0 {
            return; // Also NaN and what has no end
        }
        let id = match v {
            Val::Text(_) => s.key(v).map(Id::Text),
            Val::Cut(_) => s.id_of(v).map(Id::Object),
            _ if matches!(s.what(v), Some(What::Array | What::Typed)) => s.id_of(v).map(Id::Object),
            _ => None,
        };
        let Some(id) = id else { return };
        let n = *self.by_id.entry(id).or_insert(self.all.len());
        if n == self.all.len() {
            self.all.push(Counted { v, reads: 0, addresses: HashSet::new() });
        }
        let one = &mut self.all[n];
        one.reads += 1;
        one.addresses.insert((at + 0.0).to_bits()); // -0 is 0
    }
    fn most(mut self, s: &mut State) -> Vec<Read> {
        self.all.retain(|one| one.reads >= FEW && one.addresses.len() >= FEW_ADDRESSES);
        self.all.sort_by_key(|one| Reverse(one.reads));
        self.all.truncate(MOST);
        let read = |one: Counted| Read { of: thing(s, one.v), reads: one.reads, addresses: one.addresses.len() };
        self.all.into_iter().map(read).collect()
    }
}
fn thing(s: &mut State, v: Val) -> Thing {
    let (length, text) = match v {
        Val::Text(n) => (s.texts.length(n) as u64, n),
        Val::Cut(n) => (s.cuts[n as usize].length, s.cuts[n as usize].beginning),
        _ => {
            let id = s.id_of(v).unwrap_or_default();
            let is_typed = s.what(v) == Some(What::Typed);
            return if is_typed { Thing::Typed(id, s.about(v).to_string()) } else { Thing::List(id) };
        }
    };
    Thing::Text { length, beginning: s.texts.units(text).iter().take(SHOWN).copied().collect() }
}

fn is_read_by_script(s: &State) -> bool {
    let Some((f, i)) = s.top().and_then(|f| Some((f, f.last?))) else { return false };
    let is_pop = |n: u32| {
        let register = s.function(f).register(&i, n).ok().and_then(|slot| f.register(slot));
        register.is_some_and(|register| s.about(s.v(register.node)) == "pop")
    };
    // `list.pop()` or `pop.call(list)`
    matches!(i.does, Does::Keyed) || is_pop(0) || is_pop(1)
}

impl Eyes for Things {
    fn load(&mut self, s: &mut State, _: N, object: N, key: N) {
        // Functions of the language read lists as well, and nobody gave them a number for that: `list.map(f)`. Only
        // pop() gives a program its next number, from the end.
        let is_list = s.id_of(s.v(object)).is_some() && !matches!(s.v(object), Val::Cut(_));
        if !is_list || is_read_by_script(s) {
            self.add(s, s.v(object), s.v(key));
        }
    }
    /// A built-in function that takes a piece out of a text: `text.slice(n, n + 2)`, also as
    /// `slice.call(text, n, n + 2)`
    fn call(&mut self, s: &mut State, node: N) {
        let Some(call) = s.nodes.call(node) else { return };
        let given = |n: usize| call.args.get(n).map_or(Val::Undefined, |one| s.v(*one));
        let name = s.words.text(call.name);
        let is_borrowed = name == "call" && matches!(given(0), Val::Object(_) | Val::Cut(_));
        let (name, text, at) =
            if is_borrowed { (s.about(given(0)), given(1), given(2)) } else { (name, given(0), given(1)) };
        if TAKES.contains(&name) && matches!(text, Val::Text(_) | Val::Cut(_)) {
            self.add(s, text, if matches!(at, Val::Undefined) { Val::Number(0.0) } else { at });
        }
    }
    fn head(&mut self, s: &mut State, _: u32) {
        s.cut_round();
    }
}

/// The most read one first. Where somebody stopped it, what was read until then counts.
pub(super) fn most_read(trace: &mut Trace) -> Result<Vec<Read>, Fault> {
    let look = |things: &mut Things, s: &mut State, _| std::mem::take(things).most(s);
    trace.walk(&Settings::default(), Things::default(), u64::MAX, |_| {}, look)
}
