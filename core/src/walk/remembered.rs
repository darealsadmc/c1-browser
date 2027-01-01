//! Programs that are decoded entry by entry when they are read for the first time, and remembered:
//!
//!   if (seen[i]) return D[i];
//!   seen[i] = 1;
//!   return (D[i] = C[i] ^ key(i));
//!
//! The same instruction then comes out of two lists, out of C in the first round of a loop and out of D in all others.
//! An entry of D was made of C at the same address, so it is read as that once more, with the address of now.

use super::counted::counted_from;
use super::decoders::{is_identical, Ordered};
use super::formula::{is_whole, number};
use super::node::{Node, Op, N, NONE};
use super::place::{Holder, Key, Place, Set, Table};
use super::state::State;
use super::words::What;
use crate::value::Val;

const MOST: usize = 400; // Nodes of what one entry was made of
const PATIENCE: usize = 32; // Numbers that are picked between a write and the one that was read there

fn is_index(v: Val) -> bool {
    is_whole(v) && number(v).is_some_and(|x| x >= 0.0)
}
/// Numbers that lie in a list or a text
pub(super) fn is_memory(s: &State, node: N) -> bool {
    let node = s.nodes.get(node);
    node.op == Op::Cell && is_memory_at(s, s.v(node.args[0]), s.v(node.args[1]))
}
/// The same for the place `holder[key]`
pub(super) fn is_memory_at(s: &State, holder: Val, key: Val) -> bool {
    is_index(key)
        && (matches!(holder, Val::Text(_)) || (s.id_of(holder).is_some() && s.what(holder) != Some(What::Scope)))
}
// What a typed array keeps as a number of its own kind
fn before_kept(s: &State, mut node: N) -> N {
    while matches!(
        s.nodes.get(node).op,
        Op::I8 | Op::U8 | Op::Clamped | Op::I16 | Op::U16 | Op::I32 | Op::U32 | Op::F32
    ) {
        node = s.nodes.arg(node, 0);
    }
    node
}
fn is_constant(s: &State, node: N) -> bool {
    s.nodes.get(before_kept(s, node)).op == Op::Const
}
/// What a number was read from: a list, or a text by what it says
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub(super) enum Program {
    List(Holder),
    Text(Key),
}
fn program_of(s: &mut State, entry: N) -> Option<Program> {
    let v = s.v(s.nodes.arg(entry, 0));
    match v {
        Val::Text(_) => s.key(v).map(Program::Text),
        _ => s.id_of(v).map(Program::List),
    }
}

// What was written into the place that this reads, just before
fn from_of(s: &State, node: N) -> N {
    let node = s.nodes.get(node);
    if node.op == Op::Cell {
        node.from
    } else {
        NONE
    }
}
fn is_const(s: &State, node: N) -> bool {
    node != NONE && s.nodes.get(node).op == Op::Const
}

// Which parts of two addresses stand for one another: `40 - i` and `40 - n` do as a whole, and so do i and n.
fn pairs_of(s: &mut State, before: N, now: N) -> Vec<(N, N)> {
    let mut pairs = Vec::new();
    let (mut a, mut b) = (before, now);
    while a != NONE && b != NONE && !is_const(s, a) {
        pairs.push((a, b));
        let before = [from_of(s, a), from_of(s, b)];
        if !before.contains(&NONE) {
            [a, b] = before; // Written to memory and read again on the way
            continue;
        }
        let (op, count) = (s.nodes.get(a).op, s.nodes.args(a).len());
        if op != s.nodes.get(b).op || count != s.nodes.args(b).len() || op == Op::Cell {
            break;
        }
        let Some(moving) = (0..count).find(|k| !is_const(s, s.nodes.arg(a, *k))) else { break };
        let mut is_rest = true;
        for k in (0..count).filter(|k| *k != moving) {
            let [one, other] = [s.nodes.arg(a, k), s.nodes.arg(b, k)];
            is_rest &= is_const(s, one) && is_const(s, other) && is_identical(s, s.v(one), s.v(other));
        }
        if !is_rest {
            break;
        }
        (a, b) = (s.nodes.arg(a, moving), s.nodes.arg(b, moving));
    }
    pairs
}
// The same for one address: each part of it that is more than a constant, the outermost first.
fn parts_of(s: &State, key: N) -> Vec<N> {
    let mut parts = Vec::new();
    let mut at = key;
    while at != NONE && !is_const(s, at) {
        parts.push(at);
        let from = from_of(s, at);
        if from != NONE {
            at = from;
            continue;
        }
        let mut moving = s.nodes.args(at).iter().filter(|n| !is_const(s, **n));
        match (moving.next(), moving.next()) {
            (Some(n), None) if s.nodes.get(at).op != Op::Cell => at = *n,
            _ => break,
        }
    }
    parts
}
// What the address was counted from in the end: the position of the VM, or an operand that it went to.
fn root_of(s: &State, key: N) -> N {
    parts_of(s, key).last().copied().unwrap_or(NONE)
}
/// The entry of a list that `node` was decoded from at the address `key`.
fn source_of(s: &State, node: N, key: N) -> Option<N> {
    let parts = parts_of(s, key);
    if parts.is_empty() {
        return None;
    }
    let (mut left, mut seen, mut source) = (vec![node], Vec::new(), None);
    while let Some(one) = left.pop() {
        if one == NONE || seen.contains(&one) || parts.contains(&one) {
            continue;
        }
        seen.push(one);
        if seen.len() > MOST {
            return None;
        }
        if is_memory(s, one) && parts_of(s, s.nodes.arg(one, 1)).iter().any(|part| parts.contains(part)) {
            if source.is_some() {
                return None; // Made of two entries
            }
            source = Some(one);
        } else {
            left.extend(s.nodes.args(one));
        }
    }
    source
}
/// The list that a number was read from, and the one that it was decoded from right before
pub(super) fn lists_of(s: &mut State, node: N) -> impl Iterator<Item = Program> {
    let from = from_of(s, node);
    let source = if from == NONE { None } else { source_of(s, from, s.nodes.arg(node, 1)) };
    let source = source.and_then(|source| program_of(s, source));
    program_of(s, node).into_iter().chain(source)
}

/// What lies in the lists that remember
pub(super) struct Remembered {
    lists: Set<Holder>,
    entries: Table<Place, (N, N)>, // What was put there, and at which address
}
impl Remembered {
    pub fn new(lists: Set<Holder>) -> Self {
        Remembered { lists, entries: Table::default() }
    }
    pub fn nodes(&self) -> impl Iterator<Item = N> + '_ {
        self.entries.values().flat_map(|(node, key)| [*node, *key])
    }
}
impl State<'_> {
    pub(super) fn remember(&mut self, cell: Place, holder: Holder, key: N, node: N) {
        if !cell.is_some() || !self.remembered.as_ref().is_some_and(|known| known.lists.contains(&holder)) {
            return;
        }
        let is_decoded = source_of(self, node, key).is_some();
        let Some(known) = &mut self.remembered else { return };
        if is_decoded {
            known.entries.insert(cell, (node, key));
        } else {
            known.entries.remove(&cell);
        }
    }
    /// What was put into a place, as if it was decoded now at the address `key`, and the nodes that this made. The
    /// last one of them is the outermost.
    pub(super) fn again(&mut self, cell: Place, key: N) -> Option<(N, Vec<N>)> {
        let (node, before) = *self.remembered.as_ref()?.entries.get(&cell)?;
        let pairs = pairs_of(self, before, key);
        let mut made = Again { pairs, known: Vec::new(), made: Vec::new() };
        Some((made.of(self, node), made.made))
    }
    /// Whether this is a number of a list that remembers, and nothing was decoded at its place by now
    pub(super) fn is_in_the_clear(&self, node: &Node) -> bool {
        let is_one = |known: &Remembered| {
            self.id_of(self.v(node.args[0])).is_some_and(|id| known.lists.contains(&id))
                && !known.entries.contains_key(&node.cell)
        };
        node.op == Op::Cell && number(node.v).is_some() && self.remembered.as_ref().is_some_and(is_one)
    }
    /// Whether one of these calculations gives what was decoded from the number that lay in a place, and remembered
    /// there.
    pub(super) fn is_decoded(&mut self, cell: Place, mut among: impl Iterator<Item = N>) -> bool {
        let Some((node, _)) = self.remembered.as_ref().and_then(|known| known.entries.get(&cell)) else { return false };
        let node = *self.nodes.get(before_kept(self, *node));
        among.any(|n| self.nodes.get(n).op == node.op && self.is_same(self.v(n), node.v))
    }
}
struct Again {
    pairs: Vec<(N, N)>,
    known: Vec<(N, N)>,
    made: Vec<N>,
}
impl Again {
    // An entry has at most MOST nodes, so this is never deeper.
    fn of(&mut self, s: &mut State, node: N) -> N {
        let known = self.pairs.iter().chain(&self.known).find(|(before, _)| *before == node);
        if let Some((_, now)) = known {
            return *now;
        }
        let args = if node == NONE { Vec::new() } else { s.nodes.args(node).to_vec() };
        if args.is_empty() {
            return node;
        }
        let now: Vec<N> = args.iter().map(|arg| self.of(s, *arg)).collect();
        let one = if now == args { node } else { s.nodes.with_args(node, &now) };
        if one != node {
            self.made.push(one);
        }
        self.known.push((node, one));
        one
    }
}

struct Waiting {
    cell: Place,
    id: Holder,
    key: N,
    node: N,
    root: N,
    left: usize,
}
/// Finds the lists that remember, while a trace is searched for the place that picks code.
#[derive(Default)]
pub(super) struct Memories {
    copies: Table<Holder, Ordered<Program>>, // List -> those that its entries were decoded from
    marked: Ordered<Holder>,                 // Lists that got a constant where the program was read
    others: Set<Holder>,                     // Lists that got something in another place, or something else
    waiting: Vec<Waiting>,                   // Writes at an address that no number was read at yet
    roots: Vec<N>,                           // What the addresses of the last numbers were counted from
}
/// The lists that remember, and those next to them that say what was decoded already
#[derive(Default)]
pub(super) struct Lists {
    pub lists: Ordered<Holder>,
    pub notes: Ordered<Holder>,
}
impl Lists {
    pub fn join(&mut self, other: Lists) {
        other.lists.all.into_iter().for_each(|id| self.lists.add(id));
        other.notes.all.into_iter().for_each(|id| self.notes.add(id));
    }
}
impl Memories {
    pub fn write(&mut self, s: &State, cell: Place, node: N, object: N, key: N) {
        let v = s.v(object);
        let Some(id) = s.id_of(v).filter(|_| s.what(v) != Some(What::Scope) && is_index(s.v(key))) else { return };
        if self.others.contains(&id) {
            return;
        }
        match root_of(s, key) {
            NONE => _ = self.others.insert(id),
            root => self.waiting.push(Waiting { cell, id, key, node, root, left: PATIENCE }),
        }
    }
    /// A number was picked that was read at one of these addresses. Gives the places where an entry was decoded from
    /// what lay there before, so that it still says the same.
    pub fn picked(&mut self, s: &mut State, addresses: impl Iterator<Item = N>) -> Vec<Place> {
        let mut positions = Vec::new();
        let now = addresses.map(|key| {
            positions.push(s.nodes.get(counted_from(&s.nodes, key, true).node).cell);
            root_of(s, key)
        });
        let now: Vec<N> = now.collect();
        self.roots.splice(0..0, now);
        self.roots.truncate(PATIENCE);
        let mut in_place = Vec::new();
        for mut one in std::mem::take(&mut self.waiting) {
            if self.others.contains(&one.id) {
                continue;
            }
            if !self.roots.contains(&one.root) {
                if one.left == 0 {
                    self.others.insert(one.id);
                } else {
                    one.left -= 1;
                    self.waiting.push(one);
                }
                continue;
            }
            let source = source_of(s, one.node, one.key);
            let is_here = source.is_some_and(|source| s.nodes.get(source).cell == one.cell);
            // `code[memory[0]++]` counts up where the program is read, and decodes nothing.
            let counted = counted_from(&s.nodes, before_kept(s, one.node), true).node;
            if is_here && positions.contains(&one.cell) && source == Some(counted) {
                self.others.insert(one.id);
                continue;
            }
            // `C[p + 2] = r[2] * C[p]` writes a new operand. What is decoded in its own place comes from there.
            let program = source.and_then(|source| program_of(s, source));
            match program.filter(|program| is_here || *program != Program::List(one.id)) {
                Some(program) => self.copies.entry(one.id).or_default().add(program),
                None if is_constant(s, one.node) => self.marked.add(one.id),
                None => _ = self.others.insert(one.id),
            }
            if is_here {
                in_place.push(one.cell);
            }
        }
        in_place
    }
    /// For a place whose numbers were read from the lists `read`, if one of them remembers
    pub fn among(&self, read: &Ordered<Program>) -> Option<Lists> {
        let is_one = |id: Holder| {
            let sources = self.copies.get(&id);
            !self.others.contains(&id) && sources.is_some_and(|all| all.all.iter().any(|source| read.has(*source)))
        };
        let mut found = Lists::default();
        for one in &read.all {
            if let Program::List(id) = *one {
                if is_one(id) {
                    found.lists.add(id);
                    found.notes.add(id);
                }
            }
        }
        self.marked.all.iter().filter(|id| !self.others.contains(id)).for_each(|id| found.notes.add(*id));
        (!found.lists.all.is_empty()).then_some(found)
    }
    pub fn nodes(&self) -> impl Iterator<Item = N> + '_ {
        self.waiting.iter().flat_map(|one| [one.key, one.node, one.root]).chain(self.roots.iter().copied())
    }
}
