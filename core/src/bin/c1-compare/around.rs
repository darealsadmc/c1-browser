//! What the code around a VM sent of what the VM gave it. A line names the two files of a trace as in whole.rs, and can
//! have under `sends` the names that count as sending. With `stops` the walk is stopped at once. The answer is the one
//! of src/sent-by-caller.js, or null where the trace has no VM.

use crate::whole::files_of;
use crate::{read_to, Told, DEEPEST};
use c1_core::formula::Formulas;
use c1_core::ir::json::Json;
use c1_core::taint::around::{is_sent, sent_around};
use c1_core::walk::host::Host;
use c1_core::walk::whole::Whole;

struct Stops<'a>(&'a [u8]);
impl Host for Stops<'_> {
    fn read(&self, at: usize, to: &mut [u8]) {
        Host::read(&self.0, at, to);
    }
    fn goes_on(&self, _: u32, _: usize, _: u64) -> bool {
        false
    }
}
pub fn told_all(_: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let (question, steps) = files_of(&line)?;
    let steps = steps.as_slice();
    let found = Whole::of(&question, &steps).and_then(|mut whole| whole.lift(1)).map_err(|why| why.to_string())?;
    let Some((_, lifted)) = found else { return Ok(println!("null")) };
    let names = line.get("sends").and_then(Json::list);
    let sends = |to: &str| names.map_or_else(|| is_sent(to), |all| all.iter().any(|one| one.text() == Some(to)));
    let stops = Stops(steps);
    let host: &dyn Host = if line.get("stops").is_some() { &stops } else { &steps };
    let around = sent_around(&question, host, &lifted, &sends).map_err(|why| why.to_string())?;
    println!("{}", around.told("it was stopped").json());
    Ok(())
}
