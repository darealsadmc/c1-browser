//! What c1-compare says of the values that variables hold before a run. test/core-states.test.js writes in each line
//! what happens one after the other, `[what, …]`, and gets all names and nodes, in their order, after each of it.

use crate::{read_to, Told, DEEPEST};
use c1_core::formula::Formulas;
use c1_core::ir::json::Json;
use c1_core::walk::place::Place;
use c1_core::walk::values_before::{Name, ValuesBefore};

fn told(all: &ValuesBefore) -> String {
    let name = |name| match name {
        Name::Of(word, key) => format!("n{word}.{key}"),
        Name::Cell(cell) => format!("{}.{}", cell.holder(), cell.key()),
        Name::Register(function, register) => format!("f{function}.r{register}"),
    };
    all.iter().map(|(of, node)| format!("{} {node}", name(of))).collect::<Vec<_>>().join(", ")
}
pub fn told_all(_: &mut Formulas, line: &str) -> Told<()> {
    let json = read_to(line, DEEPEST).map_err(|e| e.to_string())?;
    let mut all = ValuesBefore::default();
    let mut runs_of: Vec<Vec<i64>> = vec![Vec::new(); 8]; // By the number of an object
    let mut out = Vec::new();
    for one in json.list().ok_or("a line is a list")? {
        let one = one.list().ok_or("what happens is a list")?;
        let n = |k: usize| one.get(k).and_then(Json::count).map(|n| n as u32).ok_or(format!("no number at {k}"));
        match one.first().and_then(Json::text).ok_or("nothing happens")? {
            "enter" => all.enter(n(1)?.into(), n(2)?),
            "leave" => all.leave(n(1)?.into(), n(2)?),
            "put" => all.put(n(1)?.into(), n(2)?, Name::Register(n(2)?, n(3)?), n(4)?),
            "set" => all.set(Name::Cell(Place::new(n(1)?, n(2)?)), n(3)?),
            "delete" => all.delete(Name::Cell(Place::new(n(1)?, n(2)?))),
            "uses" => runs_of[n(1)? as usize].push(n(2)?.into()),
            "write" => {
                let (of, key) = (n(1)?, n(2)?);
                let runs = &runs_of[of as usize];
                all.write(Place::new(of, key), Name::Of(of / 2, key), n(3)?, runs, n(4)?.into());
            }
            "begin" => {
                let run = n(1)?.into();
                all.begin(|cell| runs_of[cell.holder() as usize].contains(&run));
            }
            what => return Err(format!("nobody knows what {what} is")),
        }
        out.push(format!("\"{} | {}\"", told(&all), all.nodes().count()));
    }
    println!("[{}]", out.join(","));
    Ok(())
}
