//! What C1 shows of a program: its code, its rows, its opcodes, its graph and what it is for, and what a second recording
//! says of the formulas.
//!
//! c1-compare shown FILE, for test/core-shown.test.js: every line is a lift with a second recording, `others`, the runs
//! that are asked for, `tops`, and how the steps followed each other, `followed`.
//!
//! c1-compare like FILE, for test/core-like.test.js: every line names the files of two traces of one VM, as in whole.rs,
//! the second one under `other`. The first line that comes out is the lift of the second one with the names of the first.

use crate::lifts::{self, of};
use crate::program::{script_in, scripts, Trace};
use crate::whole::{files_of, written};
use crate::{read_to, Json, Told, DEEPEST};
use c1_core::decompile::program::{decompile, from_trace, Program};
use c1_core::explain::{explain, Explained};
use c1_core::formula::Formulas;
use c1_core::lifted::{Id, Lifted};
use c1_core::view::blocks::{self, blocks_of, Followed};
use c1_core::view::out::{Out, Record};
use c1_core::view::purpose::{self, purpose_of, Around};
use c1_core::view::{code, inside, listing, opcodes, shapes, verdicts};
use c1_core::walk::whole::Whole;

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
        let inside = inside::told(all, lifted, &explained, &program);
        runs.push(run.with("opcodes", opcodes).with("purpose", purpose).with("inside", inside));
    }
    let shapes = shapes::told(all, lifted, &explained);
    let formulas = inside::formulas(all, lifted, &explained);
    let out = Record::default().with("tested", tested).with("runs", Out::list(runs)).with("shapes", shapes);
    out.with("formulas", formulas).into()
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
pub fn told_like(_: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let other = line.get("other").ok_or("there is no other trace")?;
    let [(question, steps), (other_question, other_steps)] = [files_of(&line)?, files_of(other)?];
    let [trace, other_trace] = [Trace::of(&line, steps), Trace::of(other, other_steps)];
    let fault = |why: c1_core::fault::Fault| why.to_string();
    let mut first = Whole::of(&question, &trace).map_err(fault)?;
    let mut second = Whole::of(&other_question, &other_trace).map_err(fault)?;
    let Some((all, lifted)) = first.lift(1).map_err(fault)? else { return Ok(println!("null")) };
    let (mut all, like) = second.like(&first, 1, all).map_err(fault)?;
    let told = like.as_ref().map_or("null".into(), |like| written(&mut all, like));
    let others: Vec<Lifted> = like.into_iter().collect();
    let program = |all: &mut Formulas, explained: &_, run| from_trace(all, &lifted, explained, (run, &others), &trace);
    println!("{told}\n{}", shown(&mut all, &line, (&lifted, &others), program).json());
    Ok(())
}
