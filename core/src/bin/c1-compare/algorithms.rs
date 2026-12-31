//! What c1-compare reads and says of known algorithms: test/core-algorithms.test.js writes a program in each line, with
//! the numbers of its run.

use crate::{formula, name_of, read_to, value, Program, Told, DEEPEST};
use c1_core::flow::algorithms::{algorithms_in, Cell, Numbers, Part};
use c1_core::formula::text::quoted;
use c1_core::formula::Formulas;
use c1_core::ir::json::Json;
use c1_core::value::{text_of_number, Val};

/// `steps`: for each instruction that ran its address and what it wrote, each with whether the program got it
fn numbers_of(steps: &[Json]) -> Told<Numbers> {
    let mut numbers = Numbers::default();
    for step in steps {
        let Some([Json::Number(pc), effects @ ..]) = step.list() else { return Err("a step has no address".into()) };
        let given = effects.iter().filter_map(|one| match one.list() {
            Some([Json::Number(n), Json::Bool(is_given)]) => Some((Val::Number(*n), *is_given)),
            _ => None,
        });
        numbers.step(*pc, given);
    }
    Ok(numbers)
}
pub fn named(all: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let Program { functions, .. } = Program::read(all, &line)?;
    let of = |name: &str| line.get(name).and_then(Json::list).unwrap_or(&[]);
    let (mut numbers, mut given) = (Vec::new(), Vec::new());
    for one in of("functions") {
        numbers.push(one.get("steps").and_then(Json::list).map(numbers_of).transpose()?);
        let mut places = Vec::new();
        for pair in one.get("given").and_then(Json::list).unwrap_or(&[]) {
            let Some([to, v]) = pair.list() else { return Err("what is given is no pair".into()) };
            places.push((formula(all, to)?, value(all, v)?));
        }
        given.push(places);
    }
    let mut cells = Vec::new();
    for cell in of("cells") {
        let Some([id, key, v]) = cell.list() else { return Err("a cell is no list of three".into()) };
        let place = match (id, key) {
            (Json::Number(id), Json::Number(key)) => Some((*id as u64, *key as u64)),
            _ => None,
        };
        cells.push(Cell { place, value: value(all, v)? });
    }
    let parts: Vec<Part> = functions
        .iter()
        .zip(&numbers)
        .zip(&given)
        .map(|((one, numbers), given)| Part { name: one.id, blocks: &one.blocks, numbers: numbers.as_ref(), given })
        .collect();
    let texts = |list: &[String]| {
        let all: Vec<String> = list.iter().map(|text| quoted(&text.encode_utf16().collect::<Vec<_>>())).collect();
        format!("[{}]", all.join(","))
    };
    let mut out = Vec::new();
    for one in algorithms_in(all, &parts, &cells) {
        let mut changed = Vec::new();
        for c in &one.changed {
            let entry = c.entry.map_or("null".into(), |n| n.to_string());
            changed.push(format!("[{entry},{}]", texts(&[c.expected.clone(), c.is.clone()])));
        }
        let place = one.pc.map_or("null".into(), text_of_number);
        let within = one.within.map_or("null".into(), |id| quoted(&name_of(all, id)));
        let object = one.object.map_or("null".into(), |n| n.to_string());
        let compared: Vec<String> = one.compared.into_iter().collect();
        out.push(format!(
            "[{},{},{},[{}],{},{},{place},{within},{object}]",
            texts(&[one.name, one.sure.text().into()]),
            texts(&one.found),
            texts(&one.missing),
            changed.join(","),
            texts(&compared),
            texts(&one.not_compared),
        ));
    }
    println!("[{}]", out.join(","));
    Ok(())
}
