//! What is known of each of these names: the numbers of the facts, then the arguments that say where it writes, what
//! the function gets that it calls, the row of registers and whether the accumulator is read.

use crate::Told;
use c1_core::ir::json::Json;
use c1_core::taint::names::{gives, places, reads_accumulator, row_of, Facts};

const FACTS: [Facts; 21] = [
    Facts::PASSES,
    Facts::PROMISES,
    Facts::CHANGES,
    Facts::VIEW,
    Facts::CALLS,
    Facts::JOINS,
    Facts::EACH,
    Facts::ASKS,
    Facts::TAKES,
    Facts::WHOLE,
    Facts::FILLS,
    Facts::OBJECTS,
    Facts::ABOUT,
    Facts::BUILDS,
    Facts::DEFINES,
    Facts::MAPS,
    Facts::PLAIN,
    Facts::CIPHERS,
    Facts::HOLDS,
    Facts::SPACES,
    Facts::SHARES,
];

pub fn told(names: &[Json]) -> Told<String> {
    let mut out = Vec::new();
    for name in names {
        let name = name.text().ok_or("a name is a text")?;
        let facts = Facts::of(name);
        let facts: Vec<_> = (0..FACTS.len()).filter(|n| facts.has(FACTS[*n])).collect();
        let gives = gives(name).map(|all| all.iter().map(|one| format!("{one:?}").to_lowercase()).collect::<Vec<_>>());
        let places = places(name).unwrap_or(&[]);
        let row = row_of(name).map_or("null".to_string(), |n| n.to_string());
        let reads = reads_accumulator(name);
        out.push(format!("[{facts:?},{places:?},{:?},{row},{reads}]", gives.unwrap_or_default()));
    }
    Ok(format!("[{}]", out.join(",")))
}
