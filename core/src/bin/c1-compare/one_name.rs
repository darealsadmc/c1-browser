//! What c1-compare says of the one name of each object: test/core-one-name.test.js writes a lift in each line, with the
//! places of what each run left behind, and gets the names and the lift with them.

use crate::lifts::{lifted, of, pair, place};
use crate::{formula, name_of, read_to, told, Told, DEEPEST};
use c1_core::formula::text::quoted;
use c1_core::formula::{Formulas, F};
use c1_core::lifted::{Ends, Key, Place, Stretch};
use c1_core::value::Val;
use c1_core::walk::one_name::{give_one_name, name_outputs};

fn told_place(all: &mut Formulas, place: Place) -> String {
    let units = match place {
        Place::Variable(name) | Place::Named(name) => name_of(all, name),
        Place::Entry(id, Key::Index(n)) => format!("{id}.{n}").encode_utf16().collect(),
        Place::Entry(id, Key::Name(name)) => format!("{id}.").encode_utf16().chain(name_of(all, name)).collect(),
    };
    quoted(&units)
}
/// A value as test/told-lifts.js writes it
fn told_value(all: &mut Formulas, v: Val) -> String {
    match v {
        Val::Object(id) => format!("{{\"o\":{id}}}"),
        Val::Cut(id) => format!("{{\"c\":{id}}}"),
        v => {
            let f = all.constant(v);
            let text = told(all, f); // ["num",v]
            text[7..text.len() - 1].to_owned()
        }
    }
}
fn list(items: Vec<String>) -> String {
    format!("[{}]", items.join(","))
}
fn stretch(all: &mut Formulas, s: &Stretch) -> String {
    let conditions = s.conditions.iter().map(|(f, answer)| format!("[{},{answer}]", told(all, *f))).collect();
    let aliases = s.aliases.iter().map(|one| told(all, one.f)).collect();
    let calls = s.calls.iter().map(|one| told(all, one.f)).collect();
    let mut effects = Vec::new();
    for e in &s.effects {
        let target = e.target.map_or("null".into(), |(object, key)| list(vec![told(all, object), told(all, key)]));
        effects.push(list(vec![told_place(all, e.place), target, told(all, e.f), told_value(all, e.v)]));
    }
    let maybe = |all: &mut Formulas, f: Option<F>| f.map_or("null".into(), |f| told(all, f));
    let returns = if let Ends::Returns(f) = s.ends { Some(f) } else { None };
    let last = [s.next, s.here, returns].map(|f| maybe(all, f)).to_vec();
    let mut reads = Vec::new();
    for place in &s.read_order {
        reads.push(list(vec![told_place(all, *place), told_value(all, s.reads[place])]));
    }
    let mut known: Vec<String> = s.known.iter().map(|(f, v)| list(vec![told(all, *f), told_value(all, *v)])).collect();
    known.sort();
    let parts = [conditions, aliases, effects, calls, last, reads, known];
    list(parts.into_iter().map(list).collect())
}
pub fn told_all(all: &mut Formulas, line: &str) -> Told<()> {
    let json = read_to(line, DEEPEST)?;
    let mut lift = lifted(all, &json)?;
    let names = give_one_name(all, &mut lift.steps);
    let names = names.iter().map(|(name, home)| list([*name, *home].map(|id| quoted(&name_of(all, id))).to_vec()));
    let names = list(names.collect());
    let steps = lift.steps.iter().map(|step| list(step.stretches.iter().map(|s| stretch(all, s)).collect())).collect();
    let mut runs = Vec::new();
    for (run, left) in of(&json, "left").iter().enumerate() {
        let mut outputs = Vec::new();
        for one in left.list().ok_or("what is left is a list")? {
            let (at, f) = pair(one)?;
            outputs.push((place(all, at, false)?, formula(all, f)?));
        }
        name_outputs(all, &lift.steps, run, &mut outputs);
        runs.push(list(outputs.iter().map(|(_, f)| told(all, *f)).collect()));
    }
    println!("[{names},{},{}]", list(steps), list(runs));
    Ok(())
}
