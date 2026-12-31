//! c1-compare written FILE: all instructions of a program, also those that no step reached, and the lists that only the
//! interpreter uses, for test/core-written.test.js. Every line is a lift.

use crate::nodes::{end_told, gone, list, sorted, ways_of};
use crate::{lifts, read_to, told, Program, Told, DEEPEST};
use c1_core::decompile::blocks::blocks_of;
use c1_core::decompile::names::{self, names_for, needs_of, Is, Naming};
use c1_core::decompile::own::own_lists;
use c1_core::decompile::turns::Helpers;
use c1_core::decompile::written::written_of;
use c1_core::explain::explain;
use c1_core::flow::places::Places;
use c1_core::flow::Function;
use c1_core::formula::text::quoted;
use c1_core::formula::{Formulas, F};
use c1_core::instructions::block::{About, End, Go, Written};
use c1_core::instructions::functions::address_lists;
use c1_core::instructions::guests::AllGuests;
use c1_core::instructions::scopes::name_scopes;
use c1_core::instructions::{instructions_of, Instructions, Node};
use c1_core::lifted::{Id, Lifted};
use std::collections::{HashMap, HashSet};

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
        let unexplained = b.unexplained.as_ref().map(|(_, went)| gone(all, lifted.start, went));
        each.push(list([id, b.count.to_string(), ways, unexplained.unwrap_or("null".into())]));
    }
    let own = own_lists(all, &written);
    let own: Vec<_> = own.into_iter().map(|f| told(all, f)).collect();
    let unseen = made.order.len() - steps;
    let (each, own) = (list(each), sorted(own));
    let names = named(all, &lifted, &mut made, written, &fixed, &guests.shared);
    println!("{{\"written\":{each},\"own\":{own},\"unseen\":{unseen},{names}}}");
    Ok(())
}

/// What two functions call the same places, and what each finds there when it begins
fn named(
    all: &mut Formulas,
    lifted: &Lifted,
    made: &mut Instructions,
    mut written: Vec<Written>,
    fixed: &[F],
    shared: &HashSet<Id>,
) -> String {
    name_scopes(all, &mut written, &mut made.fixed);
    let own = own_lists(all, &written);
    let mut formulas = Vec::new();
    let (mut targets, mut live) = (HashSet::new(), HashSet::new());
    for w in written.iter().flat_map(|b| &b.ways) {
        let returned = if let End::Returns { f, .. } = w.end { Some(f) } else { None };
        formulas.extend(w.conditions.iter().map(|(f, _)| *f).chain(w.calls.iter().copied()));
        formulas.extend(w.effects.iter().flat_map(|e| [e.to, e.f]).chain(returned));
        targets.extend(w.effects.iter().map(|e| e.to));
        for (f, _) in &w.conditions {
            live.extend(all.walk(*f));
        }
    }
    let registers = made.fixed.registers().clone();
    let program = lifted.runs[made.fixed.starts[0].run].memory;
    let variables = &lifted.variables;
    let about = names::About { own: &own, shared, written: &targets, program, fixed, variables, registers: &registers };
    let mut naming = Naming::default();
    let mut both = Vec::new();
    let mut needs = String::new();
    for _ in 0..2 {
        let start = &made.fixed.starts[0];
        let names = names_for(all, &formulas, &mut naming, &about, |all, f| start.value(all, lifted, f));
        let quoted_name = |name: &str| quoted(&name.encode_utf16().collect::<Vec<_>>());
        let one = names.values().map(|n| {
            let is = match n.is {
                Is::Own => "own",
                Is::List => "list",
                Is::Variable => "variable",
                Is::Function => "function",
            };
            format!("[{},{},\"{is}\",{}]", told(all, n.f), quoted_name(&n.name), n.is_one)
        });
        both.push(sorted(one.collect::<Vec<_>>()));
        needs = list(needs_of(all, &formulas, &names, &live, &targets).iter().map(|n| {
            let is = if n.is_list { "list" } else { "value" };
            format!("[{},{},\"{is}\",{}]", quoted_name(&n.name), told(all, n.f), n.is_live)
        }));
    }
    let opcodes: HashMap<_, _> = made.nodes.iter().map(|(id, n)| (*id, n.opcode)).collect();
    let mut places = Places::new(all, own, shared.clone(), Box::new(|_, _, _| false));
    let mut helpers = Helpers { next: Some(0) };
    let (known, blocks) = blocks_of(&mut places, &mut helpers, written, lifted.start, |id| opcodes[id], &mut 0);
    drop(places);
    let unnamed = known.iter().filter(|b| b.unexplained.is_some()).count();
    let nothing = all.word("");
    let blocks = Program::told(all, &[Function { id: nothing, entry: nothing, blocks }]);
    format!("\"names\":{},\"needs\":{needs},\"unnamed\":{unnamed},\"blocks\":{blocks}", list(both))
}
