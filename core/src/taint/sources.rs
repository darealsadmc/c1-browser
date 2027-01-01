//! `sources` of src/taint.js: the sources of a node are those of all that it was made of. A chain is as long as a loop
//! of the program, so this keeps its own stack. Objects can hold what was made of them, so nodes can form a circle: all
//! that are in one are finished together, or one of them would lack what came later.

use super::sets::{Input, Name, Set};
use super::store::{Of, Store, What};
use std::collections::{BTreeSet, HashMap};

/// Whoever knows what a node was made of
pub trait Graph {
    fn store(&mut self) -> &mut Store;
    /// The sources of a piece of a text, where they are known letter by letter
    fn letter(&mut self, of: Of) -> Option<Set>;
    fn inputs(&mut self, of: Of) -> Vec<(Of, Input)>;
    /// The place where the browser told it, if this is one. It is asked each time that the sources are joined.
    fn told(&mut self, of: Of) -> Option<Name>;
    /// So many nodes may wait for their sources at the same time.
    fn most(&self) -> usize;
    /// There were more. What they get then, beside what is known of them: that others may be missing
    fn stopped(&mut self) -> Name;
}

/// A node until its sources are known
struct Entry {
    of: Of,
    inputs: Vec<(Of, Input)>,
    at: usize,
    /// The first open one that it reaches, itself or one before it
    low: usize,
}

pub fn sources(graph: &mut impl Graph, of: Of) -> Set {
    if let Some(known) = graph.store().known(of) {
        return known;
    }
    // Those that are no more on the stack come after the one that they wait for.
    let mut members: Vec<Entry> = Vec::new();
    let mut open: HashMap<Of, usize> = HashMap::new();
    let mut stack: Vec<usize> = Vec::new();
    let mut next = Some(of);
    loop {
        if let Some(of) = next.take() {
            if let Some(inputs) = entered(graph, of) {
                let n = members.len();
                open.insert(of, n);
                stack.push(n);
                members.push(Entry { of, inputs, at: 0, low: n });
            }
        }
        let Some(&n) = stack.last() else { break };
        if members.len() > graph.most() {
            stop(graph, &members);
            break;
        }
        let top = &mut members[n];
        if let Some((input, _)) = top.inputs.get(top.at) {
            top.at += 1;
            if graph.store().known(*input).is_some() {
                continue;
            }
            match open.get(input) {
                Some(met) => top.low = top.low.min(*met),
                None => next = Some(*input),
            }
            continue;
        }
        stack.pop();
        let low = top.low;
        if low < n {
            if let Some(&before) = stack.last() {
                members[before].low = members[before].low.min(low);
            }
            continue;
        }
        let circle = &members[n..];
        close(graph, circle, &open, n);
        for one in circle {
            open.remove(&one.of);
        }
        members.truncate(n);
    }
    graph.store().known(of).unwrap_or(Set::EMPTY)
}
/// What it waits for, or nothing if its sources are known now
fn entered(graph: &mut impl Graph, of: Of) -> Option<Vec<(Of, Input)>> {
    if let Some(letter) = graph.letter(of) {
        graph.store().know(of, letter);
        return None;
    }
    let inputs = graph.inputs(of);
    if !inputs.iter().all(|(input, _)| graph.store().known(*input).is_some()) {
        return Some(inputs);
    }
    let set = join(graph, of, &inputs);
    graph.store().know(of, set);
    None
}
fn join(graph: &mut impl Graph, of: Of, inputs: &[(Of, Input)]) -> Set {
    let own = graph.told(of);
    let store = graph.store();
    let sure = match store.get(of).map(|own| own.what) {
        Some(What::Fixed(set)) => return set,
        Some(What::Maybe(sure)) => sure,
        _ => Set::EMPTY,
    };
    let sets: Vec<_> = inputs.iter().map(|(input, how)| (store.known(*input).unwrap_or(Set::EMPTY), *how)).collect();
    store.sets.joined(own, &sets, sure)
}
/// Goes round until nothing changes, always in the order in which they were met. Who has no input that changed gives the
/// same as before and is passed over: a source goes one step at a time through a circle as long as a loop.
fn close(graph: &mut impl Graph, circle: &[Entry], open: &HashMap<Of, usize>, first: usize) {
    if let [Entry { of, inputs, .. }] = circle {
        let set = join(graph, *of, inputs);
        graph.store().know(*of, set);
        return;
    }
    let mut users = vec![Vec::new(); circle.len()];
    for (n, one) in circle.iter().enumerate() {
        for met in one.inputs.iter().filter_map(|(input, _)| open.get(input)) {
            users[met - first].push(n);
        }
    }
    let mut left: BTreeSet<usize> = (0..circle.len()).collect();
    let mut from = 0;
    while let Some(n) = left.range(from..).next().or_else(|| left.first()).copied() {
        left.remove(&n);
        from = n + 1;
        let Entry { of, inputs, .. } = &circle[n];
        let set = join(graph, *of, inputs);
        let store = graph.store();
        if !store.sets.is_same(set, store.known(*of).unwrap_or(Set::EMPTY)) {
            left.extend(&users[n]);
        }
        graph.store().know(*of, set);
    }
}
/// Better an answer that says that it is not whole than one that takes all memory
fn stop(graph: &mut impl Graph, members: &[Entry]) {
    let name = graph.stopped();
    let store = graph.store();
    let inputs = members.iter().flat_map(|one| &one.inputs);
    let known: Vec<_> = inputs.filter_map(|(input, _)| store.known(*input)).map(|set| (set, Input::Value)).collect();
    let all = store.sets.joined(Some(name), &known, Set::EMPTY);
    for one in members {
        store.know(one.of, all);
    }
}
