//! c1-compare written FILE: all instructions of a program, also those that no step reached, and the lists that only the
//! interpreter uses, for test/core-written.test.js. Every line is a lift.

use crate::nodes::{end_told, list, quoted_spot, sorted, ways_of};
use crate::{lifts, read_to, told, Told, DEEPEST};
use c1_core::decompile::own::own_lists;
use c1_core::decompile::written::written_of;
use c1_core::explain::explain;
use c1_core::formula::{Formulas, F};
use c1_core::instructions::block::{About, End, Go};
use c1_core::instructions::functions::address_lists;
use c1_core::instructions::guests::AllGuests;
use c1_core::instructions::{instructions_of, Node};
use std::collections::HashSet;

pub fn told_all(all: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let lifted = lifts::lifted(all, &line)?;
    let mut explained = explain(all, &lifted);
    let guests = AllGuests::new(all, &lifted);
    let seen = guests.seen_from(all, 0);
    let addresses = address_lists(all, &explained);
    let mut made = instructions_of(all, &lifted, &mut explained, &guests.all[guests.of[0]].runs);
    let operands = &made.explained.operands;
    let is_same = |n: &Node, p: F| n.pointers.iter().any(|(f, v)| *f == p && v.len() == 1 && v[0].is_some());
    let fixed: Vec<F> = made.pointers.iter().copied().filter(|p| made.nodes.values().all(|n| is_same(n, *p))).collect();
    let functions = made.functions(all, &lifted.steps, operands);
    let lists = if functions.is_some() { addresses } else { HashSet::new() };
    let outputs = &lifted.runs[made.fixed.starts[0].run].outputs;
    let about = About { operands, fixed: &fixed, functions: functions.as_ref(), lists: &lists, guests: &seen, outputs };
    let steps = made.order.len();
    let written = written_of(all, &lifted, &mut made, &about);
    let mut each = Vec::new();
    for b in &written {
        let node = end_told(all, lifted.start, &End::Go { to: Go::Node(b.id), call: None });
        let id = node.trim_start_matches("{\"go\":").trim_end_matches(",\"call\":null}").to_owned();
        let ways = ways_of(all, lifted.start, &made.nodes[&b.id].ways, &b.ways);
        let unexplained = b.unexplained.as_ref().map(|(_, went)| list(went.iter().map(|id| quoted_spot(*id))));
        each.push(list([id, b.count.to_string(), ways, unexplained.unwrap_or("null".into())]));
    }
    let own = own_lists(all, &written);
    let own: Vec<_> = own.into_iter().map(|f| told(all, f)).collect();
    let unseen = made.order.len() - steps;
    println!("{{\"written\":{},\"own\":{},\"unseen\":{unseen}}}", list(each), sorted(own));
    Ok(())
}
