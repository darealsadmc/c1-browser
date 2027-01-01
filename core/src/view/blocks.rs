//! The program of a VM as blocks for a drawn graph: instructions that only follow each other stand in one block, and an
//! edge is a way from the last instruction of one to the first of another. The same as src/vm-blocks.js.

use super::listing::Row;
use super::out::{Out, Record};
use crate::value::number_of_text;
use std::collections::{HashMap, HashSet};

/// How often a step at one address was followed by one at the other
#[derive(Clone, Copy, Debug)]
pub struct Followed {
    pub from: f64,
    pub to: f64,
    pub n: u64,
}
pub struct Block {
    /// The id of its first row
    pub key: String,
    /// Places in the rows. None for an address that nobody has read, because nothing went there
    pub rows: Vec<usize>,
    /// How often the first of them ran
    pub count: usize,
}
/// One for all ways between two blocks
pub struct Edge {
    pub from: String,
    pub to: String,
    pub when: String,
    pub ran: bool,
    /// Missing where the code at an address has several versions, because the steps name only the address
    pub n: Option<u64>,
}
pub struct Graph {
    pub entry: Option<String>,
    pub blocks: Vec<Block>,
    pub edges: Vec<Edge>,
}

/// All ways from one row to another
struct Joined {
    to: String,
    when: Vec<String>,
    ran: bool,
    calls: bool,
}
fn joined_ways(row: &Row) -> Vec<Joined> {
    let mut all: Vec<Joined> = Vec::new();
    for next in &row.next {
        let n = all.iter().position(|one| one.to == next.to).unwrap_or_else(|| {
            all.push(Joined { to: next.to.clone(), when: Vec::new(), ran: false, calls: false });
            all.len() - 1
        });
        let one = &mut all[n];
        one.when.push(next.when.clone());
        one.ran |= next.ran;
        one.calls |= next.call.is_some();
    }
    // One that is always taken has no condition.
    for one in all.iter_mut().filter(|one| one.when.iter().any(String::is_empty)) {
        one.when.clear();
    }
    all
}
/// An address, as something to look up
fn place(pc: f64) -> u64 {
    (pc + 0.0).to_bits()
}
/// The address of a row, `12` in `12'1`
fn address_of(id: &str) -> f64 {
    number_of_text(id.split('\'').next().unwrap_or(id))
}
/// Where the steps went and no way of the instruction says so, because it is not explained. The way into a function and
/// back from it is no way of the program: the instruction that calls goes on behind it.
fn add_unsaid(out: &mut [Vec<Joined>], rows: &[Row], followed: &[Followed]) {
    let at: HashMap<u64, usize> = rows.iter().enumerate().map(|(k, row)| (place(row.pc), k)).collect();
    let calls = rows.iter().flat_map(|row| &row.next).filter(|way| way.call.is_some());
    let behind: HashSet<u64> = calls.map(|way| place(address_of(&way.to))).collect();
    let mut said: HashSet<(u64, u64)> = HashSet::new();
    let mut calling: HashSet<u64> = HashSet::new();
    for row in rows {
        said.extend(row.next.iter().map(|way| (place(row.pc), place(address_of(&way.to)))));
        calling.extend(row.next.iter().any(|way| way.call.is_some()).then(|| place(row.pc)));
    }
    for one in followed {
        let (from, to) = (place(one.from), place(one.to));
        let (Some(&k), Some(&next)) = (at.get(&from), at.get(&to)) else { continue };
        let is_back = behind.contains(&to) && rows[k].next.is_empty();
        if !calling.contains(&from) && !said.contains(&(from, to)) && !is_back {
            out[k].push(Joined { to: rows[next].id.clone(), when: Vec::new(), ran: true, calls: false });
        }
    }
}

/// `entry`: the id of the row where it begins
pub fn blocks_of(rows: &[Row], entry: Option<&str>, followed: &[Followed]) -> Graph {
    let often: HashMap<(u64, u64), u64> =
        followed.iter().map(|one| ((place(one.from), place(one.to)), one.n)).collect();
    let at: HashMap<&str, usize> = rows.iter().enumerate().map(|(k, row)| (row.id.as_str(), k)).collect();
    let mut versions: HashMap<u64, usize> = HashMap::new();
    rows.iter().for_each(|row| *versions.entry(place(row.pc)).or_default() += 1);
    let mut out: Vec<Vec<Joined>> = rows.iter().map(joined_ways).collect();
    add_unsaid(&mut out, rows, followed);
    let mut into: HashMap<&str, usize> = HashMap::new(); // How many instructions go there
    out.iter().flatten().for_each(|way| *into.entry(&way.to).or_default() += 1);

    // An instruction goes on in its block if there is one way to the next, and nothing else goes there.
    let follows = |k: usize| {
        let [way] = &out[k][..] else { return None };
        let next = *at.get(way.to.as_str())?;
        let is_apart = next == k || into[way.to.as_str()] > 1 || Some(way.to.as_str()) == entry;
        (!is_apart && (rows[k].count > 0) == (rows[next].count > 0)).then_some(next)
    };
    let inside: HashSet<usize> = (0..rows.len()).filter_map(follows).collect();
    let (mut blocks, mut done) = (Vec::new(), HashSet::new());
    // Those that something else goes into first, then circles that nothing else goes into
    for first in (0..rows.len()).filter(|k| !inside.contains(k)).chain(0..rows.len()) {
        let (mut list, mut next) = (Vec::new(), Some(first));
        while let Some(k) = next.filter(|k| done.insert(*k)) {
            list.push(k);
            next = follows(k);
        }
        if !list.is_empty() {
            blocks.push(Block { key: rows[first].id.clone(), rows: list, count: rows[first].count });
        }
    }
    let mut edges = Vec::new();
    for block in &blocks {
        let Some(&last) = block.rows.last() else { continue };
        let from = place(rows[last].pc);
        for way in &out[last] {
            let next = at.get(way.to.as_str()).map(|k| rows[*k].pc);
            let is_one = versions[&from] == 1 && next.is_none_or(|pc| versions[&place(pc)] == 1);
            let to = place(next.unwrap_or_else(|| number_of_text(&way.to)));
            // The step after a call is the first one of the function.
            let taken = if way.calls { rows[last].count as u64 } else { often.get(&(from, to)).copied().unwrap_or(0) };
            let n = if way.ran { is_one.then_some(taken) } else { Some(0) };
            let (from, to) = (block.key.clone(), way.to.clone());
            edges.push(Edge { from, to, when: way.when.join(" || "), ran: way.ran, n });
        }
    }
    let mut known: HashSet<String> = blocks.iter().map(|block| block.key.clone()).collect();
    for edge in &edges {
        if known.insert(edge.to.clone()) {
            blocks.push(Block { key: edge.to.clone(), rows: Vec::new(), count: 0 });
        }
    }
    let entry = entry.filter(|entry| known.contains(*entry)).map(str::to_owned);
    Graph { entry: entry.or_else(|| blocks.first().map(|block| block.key.clone())), blocks, edges }
}
pub fn told(graph: &Graph) -> Out {
    let blocks = graph.blocks.iter().map(|block| {
        let rows = Out::list(block.rows.iter().copied());
        Record::default().with("key", &block.key[..]).with("rows", rows).with("count", block.count)
    });
    let edges = graph.edges.iter().map(|edge| {
        let out = Record::default().with("from", &edge.from[..]).with("to", &edge.to[..]).with("when", &edge.when[..]);
        out.with("ran", edge.ran).with_some("n", edge.n.map(|n| n as f64))
    });
    let (blocks, edges) = (Out::list(blocks), Out::list(edges));
    Record::default().with_some("entry", graph.entry.as_deref()).with("blocks", blocks).with("edges", edges).into()
}
