//! c1-compare pops FILE: lines that take the end off a list, for test/core-pops.test.js. Every line is a program.

use crate::{read_to, told, Program, Told, DEEPEST};
use c1_core::flow::letters::pushes;
use c1_core::flow::places::Places;
use c1_core::flow::pops::{pops, refills, Pops};
use c1_core::formula::kind::Kind;
use c1_core::formula::{Formulas, Item, F};
use c1_core::value::Val;
use std::collections::HashSet;

pub fn told_all(all: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let mut program = Program::read(all, &line)?;
    let (mut helpers, mut ids, mut kept) = (0, 1_000_000, Vec::new());
    let mut refilled = Vec::new();
    for b in program.functions.iter_mut().flat_map(|one| &mut one.blocks) {
        let mut helper = |all: &mut Formulas| -> F {
            helpers += 1;
            let name = all.word(&format!("t{helpers}"));
            all.make_as(Kind::VAR, &[Item::Value(Val::Text(name))])
        };
        let mut next_id = || {
            ids += 1;
            ids
        };
        b.body = refills(all, &b.body, &mut helper, &mut next_id, &mut |list| kept.push(list));
        refilled.push(Program::told_body(all, &b.body));
    }
    let mut is_safe = Pops::of(all, program.functions.iter().flat_map(|one| &one.blocks));
    let mut popped = Vec::new();
    for b in program.functions.iter_mut().flat_map(|one| &mut one.blocks) {
        let body = pushes(&mut Places::new(all, HashSet::new(), HashSet::new(), Box::new(|_, _, _| false)), &b.body);
        b.body = pops(all, body, &mut is_safe);
        popped.push(Program::told_body(all, &b.body));
    }
    let kept: Vec<_> = kept.into_iter().map(|list| told(all, list)).collect();
    let (refilled, popped) = (refilled.join(","), popped.join(","));
    println!("{{\"refilled\":[{refilled}],\"kept\":[{}],\"popped\":[{popped}]}}", kept.join(","));
    Ok(())
}
