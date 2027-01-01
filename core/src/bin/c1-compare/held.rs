//! What the VM held at every step, as heldOf() of test/whole-lifts.js writes it.

use crate::whole::{list, number, place, value, word};
use c1_core::formula::Formulas;
use c1_core::lifted::VmStates;
use c1_core::value::Val;
use c1_core::walk::vm_states::{How, Write};

fn known(all: &mut Formulas, v: Option<Val>) -> String {
    v.map_or("null".into(), |v| format!("[{}]", value(all, v)))
}
fn write(all: &mut Formulas, one: Option<Write>) -> String {
    let Some(Write { v, step, how, .. }) = one else { return "null".into() };
    let how = match how {
        How::Own => "\"own\"".into(),
        How::Outside => "\"outside\"".into(),
        How::BuiltIn(by) => {
            format!("\"built-in\",{},{}", word(all, by.name), by.code.map_or(-1, i64::from))
        }
    };
    format!("[{step},{},{how}]", known(all, v))
}
pub fn written(all: &mut Formulas, held: &VmStates) -> String {
    let states = &held.states;
    let length = states.len();
    let steps = list((0..length).map(|n| {
        let (pc, kind) = (number(states.address(n)), word(all, states.kind(n)));
        format!("[{pc},{kind},{},{}]", states.run(n), number(states.at(n)))
    }));
    let places = list(states.places().iter().enumerate().map(|(id, one)| {
        let id = id as u32;
        let (key, name) = (word(all, one.name.key), place(all, one.name.name));
        let seen = one.seen.map_or(-1, |step| step as i64);
        let (first, end) = (known(all, states.beginning(id)), known(all, states.end(id)));
        let writer = write(all, states.writer(id, length - 1));
        let history = list(states.history(id).map(|one| write(all, Some(one))));
        format!("[{key},{name},{},{seen},{first},{end},{writer},{history}]", one.run)
    }));
    let asked = list((0..length.min(8)).map(|n| {
        let n = n * length / 8;
        let values = list((0..states.places().len()).map(|id| known(all, states.value(id as u32, n))));
        format!("[{n},{values}]")
    }));
    format!("{{\"steps\":{steps},\"places\":{places},\"asked\":{asked}}}")
}
