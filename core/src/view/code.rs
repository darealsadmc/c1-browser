//! The code of a run with all that C1 says about it: what decompile() of src/decompile.js gives, without formulas. `listing`
//! has the instructions without what they do, which listing.rs says. `inner`: see `script`.

use super::listing::value_text;
use super::opcodes::told_opcode;
use super::out::{Out, Record};
use crate::decompile::program::Program;
use crate::flow::algorithms::Algorithm;
use crate::formula::Formulas;
use crate::lifted::Lifted;
use crate::trial::entry::Taken;
use crate::value::Val;
use crate::verdict::peel::{self, peeled, Asked, Peeled};
use std::collections::HashMap;

/// Known hashes and ciphers, as the verbs list them
pub fn algorithm(one: &Algorithm) -> Record {
    let changed = one.changed.iter().map(|one| {
        let out = Record::default().with_some("entry", one.entry);
        out.with("expected", &one.expected[..]).with("is", &one.is[..])
    });
    let texts = |all: &[String]| Out::list(all.iter().map(|one| &one[..]));
    let unknown = Some(&one.not_compared).filter(|all| !all.is_empty());
    Record::default()
        .with("name", &one.name[..])
        .with("sure", one.sure.text())
        .with("found", texts(&one.found))
        .with("missing", texts(&one.missing))
        .with("changed", Out::list(changed))
        .with_some("compared", one.compared.as_deref())
        .with_some("notCompared", unknown.map(|all| texts(all)))
        .with_some("pc", one.pc)
}
/// The program as a script that starts it, which is how C1 looks into a VM whose program is a VM: `scriptOf` of
/// src/peel.js. `unknown`: what the recording does not hold of it
pub fn script(all: &mut Formulas, lifted: &Lifted, program: &Program) -> Record {
    let Taken { params, cells, .. } = program.taken(all, lifted);
    let params: Vec<(String, Val)> = params.into_iter().map(|one| (one.name, one.value)).collect();
    let of = peel::Program { code: &program.bare(), params: &params, cells: &cells };
    let Peeled { mut lines, call, unknown, .. } = peeled(all, lifted, &of, Asked::Unseen);
    lines.push(call);
    Record::default().with("source", lines.join("\n")).with("unknown", Out::list(unknown))
}
/// `value` of a parameter is what valueText() says of it: no JSON has the values of a script.
pub fn told(all: &mut Formulas, lifted: &Lifted, program: &Program) -> Out {
    let places = |all: &[f64]| Out::list(all.iter().copied());
    let lines = program.lines.iter().map(|line| {
        let made_of = Some(&line.made_of).filter(|all| !all.is_empty());
        Record::default()
            .with("text", &line.text[..])
            .with_some("pc", line.pc)
            .with_some("pcs", made_of.map(|all| places(all)))
            .with_some("about", line.is_left_out.then_some("leftOut"))
    });
    let lines = Out::list(lines);
    let mut params = Vec::new();
    for one in &program.params {
        params.push(Record::default().with("name", &one.name[..]).with("value", value_text(all, lifted, one.value)));
    }
    let (mut listing, mut opcodes) = (Vec::new(), HashMap::new());
    for row in &program.listing {
        let opcode = opcodes.entry(row.opcode).or_insert_with(|| told_opcode(all, &[lifted], row.opcode)).clone();
        let about = Record::default().with("id", &row.name[..]).with("pc", row.pc).with("opcode", opcode);
        listing.push(about.with("count", row.count).with("explained", row.goes.is_none()));
    }
    let inner = program.is_interpreter.then(|| script(all, lifted, program));
    let missing = Out::list(program.missing.iter().map(|id| all.written(*id)));
    // One for each check
    let left_out = program.left_out.iter();
    let left_out = left_out.map(|(check, of)| Record::default().with("text", &check[..]).with("pcs", places(of)));
    Record::default()
        .with("code", program.code())
        .with("lines", lines)
        .with("isInterpreter", program.is_interpreter)
        .with("algorithms", Out::list(program.algorithms.iter().map(algorithm)))
        .with("params", Out::list(params))
        .with("missing", missing)
        .with("assumed", Out::list(program.assumed.iter().map(|one| &one[..])))
        .with("rests", Out::list(program.rests.iter().map(|one| &one[..])))
        .with("leftOut", Out::list(left_out))
        .with("functions", program.functions)
        .with("listing", Out::list(listing))
        .with_some("inner", inner)
        .into()
}
