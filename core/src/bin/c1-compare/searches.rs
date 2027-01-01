//! What a pattern finds, for test/core-regexp.test.js. Every line is `[pattern, flags, text, from]`, and gets the
//! places of its groups or a text that says why it was refused.

use super::Told;
use c1_core::formula::Formulas;
use c1_core::ir::json::{read, Json};
use c1_core::regexp::RegExp;
use std::ops::Range;

pub fn searched(_: &mut Formulas, line: &str) -> Told<()> {
    let line = read(line)?;
    let Some([Json::Text(source), Json::Text(flags), Json::Text(text), from]) = line.list() else {
        return Err("a line is no search".into());
    };
    let from = from.count().ok_or("a search begins at no number")? as usize;
    let found = RegExp::new(&source.units(), flags.as_str().unwrap_or("")).and_then(|of| of.exec(&text.units(), from));
    match found {
        Err(why) => println!("\"{why}\""),
        Ok(None) => println!("null"),
        Ok(Some(all)) => {
            let place = |one: &Option<Range<usize>>| {
                one.as_ref().map_or("null".into(), |place| format!("[{},{}]", place.start, place.end))
            };
            println!("[{}]", all.iter().map(place).collect::<Vec<String>>().join(","));
        }
    }
    Ok(())
}
