//! c1-compare functions FILE: the text of each function of a script, for test/core-functions.test.js.

use crate::entry::list;
use crate::{read_to, Json, Told, DEEPEST};
use c1_core::decompile::of_script::{is_closed, text_of};
use c1_core::formula::text::quoted;
use c1_core::formula::Formulas;

/// Functions of a script, `[source, [start, end][]]` in each line: the text of each, and whether it is closed
pub fn told_all(_: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let Some([Json::Text(source), Json::List(places)]) = line.list() else { return Err("a source and places".into()) };
    let source = source.units();
    let mut all = Vec::new();
    for place in places {
        let Some([start, end]) = place.list() else { return Err("a place has a beginning and an end".into()) };
        let at = |one: &Json| one.count().ok_or("a place is a number");
        let text = text_of(&source, at(start)? as usize, at(end)? as usize);
        all.push(text.map_or("null".into(), |text| format!("[{},{}]", quoted(&text), is_closed(&text))));
    }
    println!("{}", list(all));
    Ok(())
}
