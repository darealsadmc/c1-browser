//! What c1-compare says of where values came from. test/core-taint.test.js writes in each line what is done one after
//! the other to one part of core/src/taint.

mod bytes;
mod follow;
mod lists;
mod names;
mod parts;
mod promises;
mod sources;

use crate::{read_to, Told, DEEPEST};
use c1_core::formula::Formulas;
use c1_core::ir::json::Json;

pub fn told_all(_: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let done = line.get("do").and_then(Json::list).ok_or("`do` is a list")?;
    let told = match line.get("part").and_then(Json::text) {
        Some("follow") => follow::told(line.get("file").and_then(Json::text).ok_or("`file` is a text")?)?,
        Some("bytes") => bytes::told(done)?,
        Some("lists") => lists::told(done)?,
        Some("names") => names::told(done)?,
        Some("parts") => parts::told(done)?,
        Some("promises") => promises::told(done)?,
        _ => sources::told(&line, done)?,
    };
    println!("{told}");
    Ok(())
}
