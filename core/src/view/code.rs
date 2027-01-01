//! The code of a run with all that C1 says about it: what decompile() of src/decompile.js gives, without formulas. `listing`
//! has the instructions without what they do, which listing.rs says. `inner`: see `script`.

use super::listing::value_text;
use super::opcodes::told_opcode;
use super::out::{Out, Record};
use crate::decompile::program::Program;
use crate::flow::algorithms::Algorithm;
use crate::formula::Formulas;
use crate::lifted::{Key, Lifted, Place};
use crate::trial::entry::Taken;
use crate::value::Val;
use crate::verdict::peel::{self, peeled, Asked, Peeled};
use crate::walk::came_in::Told;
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
    script_of(all, lifted, program).0
}
/// The same with `params`: what each parameter got, as the script writes it in `js`, and for an object its number,
/// `what` it is and something `about` it. `key`: which entry it was, if it lay in a list. `cells`: the same of what lay
/// in the objects that it began with, by the number of the object and the name there
pub fn with_params(all: &mut Formulas, lifted: &Lifted, program: &Program) -> Out {
    let (script, params, cells) = script_of(all, lifted, program);
    script.with("params", params).with("cells", cells).into()
}
fn script_of(all: &mut Formulas, lifted: &Lifted, program: &Program) -> (Record, Out, Out) {
    let Taken { params, cells, .. } = program.taken(all, lifted);
    let keys = params.iter().map(|one| match one.place {
        Some(Place::Entry(_, Key::Index(n))) => Some(n as usize),
        _ => None,
    });
    let keys: Vec<Option<usize>> = keys.collect();
    let params: Vec<(String, Val)> = params.into_iter().map(|one| (one.name, one.value)).collect();
    let of = peel::Program { code: &program.bare(), params: &params, cells: &cells };
    let Peeled { mut lines, call, args, unknown, .. } = peeled(all, lifted, &of, Asked::Unseen);
    lines.push(call);
    let about = params.iter().zip(keys).zip(args).map(|(((name, v), key), js)| {
        let out = Record::default().with("name", &name[..]).with("js", js).with_some("key", key);
        with_kind(out, all, lifted, *v)
    });
    let about = Out::list(about.collect::<Vec<_>>());
    let mut held = Vec::new();
    for (place, v) in cells {
        let Place::Entry(of, key) = place else { continue };
        let key = match key {
            Key::Index(n) => n.to_string(),
            Key::Name(name) => all.written(name),
        };
        let out = Record::default().with("of", of as usize).with("key", key);
        let js = match Told::in_lift(all, v) {
            Told::Plain(v) => Some(v.literal()),
            _ => None,
        };
        held.push(with_kind(out.with_some("js", js), all, lifted, v));
    }
    (Record::default().with("source", lines.join("\n")).with("unknown", Out::list(unknown)), about, Out::list(held))
}
// For an object its number, and what it is
fn with_kind(out: Record, all: &mut Formulas, lifted: &Lifted, v: Val) -> Record {
    let Val::Object(id) = all.settled(v) else { return out };
    let kind = lifted.kinds.get(&id);
    let (what, about) = kind.map(|kind| (all.written(kind.what), all.written(kind.about))).unzip();
    out.with("id", id as usize).with_some("what", what).with_some("about", about)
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
