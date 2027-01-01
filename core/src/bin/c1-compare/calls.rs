//! c1-compare calls FILE: places that look like a dispatcher by what they do, as rows and as a text, for
//! test/core-calls.test.js. Each line names two files: `question`, for the whole way, and `steps`.
//!
//! c1-compare same-handlers FILE: which handler of `old` is which one of `next`, for test/core-same-handlers.test.js.

use crate::whole::files_of;
use crate::{read_to, Told, DEEPEST};
use c1_core::formula::Formulas;
use c1_core::view::out::Out;
use c1_core::view::{call_sites, same_handlers};
use c1_core::walk::whole::Whole;

pub fn told_all(_: &mut Formulas, line: &str) -> Told<()> {
    let (question, steps) = files_of(&read_to(line, DEEPEST)?)?;
    let host = &steps.as_slice();
    let mut whole = Whole::of(&question, host).map_err(|why| why.to_string())?;
    let sites = whole.call_sites().map_err(|why| why.to_string())?;
    println!("{}", Out::List(vec![call_sites::told(sites), call_sites::text(sites).into()]).json());
    Ok(())
}
pub fn told_handlers(_: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let (old, next) = (line.get("old").ok_or("no old one")?, line.get("next").ok_or("no next one")?);
    println!("{}", same_handlers::match_handlers(old, next).ok_or("these are no shapes")?.json());
    Ok(())
}
