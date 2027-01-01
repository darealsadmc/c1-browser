//! What C1 shows of a program: its code, its rows, its opcodes, its graph and what it is for, and what a second recording
//! says of the formulas.
//!
//! c1-compare shown FILE, for test/core-shown.test.js: every line is a lift with a second recording, `others`, the runs
//! that are asked for, `tops`, and how the steps followed each other, `followed`.

use crate::lifts::{self, of};
use crate::program::{script_in, scripts};
use crate::{read_to, Json, Told, DEEPEST};
use c1_core::decompile::program::{decompile, Program};
use c1_core::explain::{explain, Explained};
use c1_core::formula::Formulas;
use c1_core::lifted::{Id, Lifted};
use c1_core::view::blocks::{self, blocks_of, Followed};
use c1_core::view::out::{Out, Record};
use c1_core::view::purpose::{self, purpose_of, Around};
use c1_core::view::{code, listing, opcodes, shapes, verdicts};

fn followed_in(line: &Json) -> Vec<Followed> {
    let mut all = Vec::new();
    for one in of(line, "followed") {
        if let Some([Json::Number(from), Json::Number(to), n]) = one.list() {
            all.push(Followed { from: *from, to: *to, n: n.count().unwrap_or(0) as u64 });
        }
    }
    all
}
fn around_in(line: &Json) -> Around {
    let is_sure = |one: &Json| matches!(one, Json::Bool(true));
    let all = |one: &Json| one.list().unwrap_or(&[]).iter().map(is_sure).collect();
    match of(line, "around") {
        [sent, kept, ended] => Around { sent: all(sent), kept: all(kept), has_ended: is_sure(ended) },
        _ => Around::default(),
    }
}
/// `program`: the code of a run, by its place
fn shown(
    all: &mut Formulas,
    line: &Json,
    (lifted, others): (&Lifted, &[Lifted]),
    mut program: impl FnMut(&mut Formulas, &Explained, usize) -> Program,
) -> Out {
    let explained = explain(all, lifted);
    let tested = verdicts::test(all, &explained, lifted, others);
    let tested = verdicts::told(all, &explained, lifted, others, &tested);
    let followed = followed_in(line);
    let mut runs = Vec::new();
    for run in of(line, "tops").iter().filter_map(Json::count) {
        let run = run as usize;
        let program = program(all, &explained, run);
        let rows = listing::rows(all, lifted, &explained, &program);
        let first = lifted.steps.iter().find(|step| step.run == run).map(|step| step.pc);
        #[allow(clippy::float_cmp, reason = "it is an address")]
        let entry = rows.iter().find(|row| Some(row.pc) == first).map(|row| row.id.clone());
        let graph = blocks::told(&blocks_of(&rows, entry.as_deref(), &followed));
        let purpose = purpose::told(&purpose_of(all, lifted, &program.algorithms, || around_in(line)));
        let opcodes = opcodes::rows(all, lifted, &explained, &program, &rows, None);
        let rows = listing::told(all, &rows);
        let script = code::script(all, lifted, &program);
        let code = code::told(all, lifted, &program);
        let run = Record::default().with("code", code).with("script", script).with("rows", rows).with("graph", graph);
        runs.push(run.with("opcodes", opcodes).with("purpose", purpose));
    }
    let shapes = shapes::told(all, lifted, &explained);
    Record::default().with("tested", tested).with("runs", Out::list(runs)).with("shapes", shapes).into()
}
pub fn told_all(all: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let lifted = lifts::lifted(all, &line)?;
    let others = of(&line, "others").iter().map(|json| lifts::lifted(all, json)).collect::<Told<Vec<_>>>()?;
    let scripts = scripts(&line);
    let mut function = |all: &mut Formulas, place: Id| script_in(&scripts, &all.written(place));
    let program =
        |all: &mut Formulas, explained: &_, run| decompile(all, &lifted, explained, (run, &[]), &mut function);
    println!("{}", shown(all, &line, (&lifted, &others), program).json());
    Ok(())
}
