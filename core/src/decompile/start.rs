//! What a program finds when it starts: plain values are written down, objects become parameters. The same as
//! startOfMain() in src/decompile.js.

use super::name_order::in_order_of_name;
use super::names::Need;
use crate::formula::kind::Kind;
use crate::formula::text::NoNames;
use crate::formula::{Formulas, Item, F};
use crate::instructions::beginning::Beginning;
use crate::instructions::said::Taken;
use crate::lifted::{Held, Id, Lifted};
use crate::value::Val;
use std::collections::{HashMap, HashSet};

pub(super) const NEVER_READ: &str = "(only code that never ran reads it)";

/// Something that the caller gives to the program
#[derive(Clone, Debug)]
pub struct Given {
    pub name: String,
    /// Nothing if the recording does not say it
    pub value: Option<Val>,
    /// The place of a plain value
    pub f: Option<F>,
}
#[derive(Debug, Default)]
pub struct Start {
    /// Lists and objects
    pub params: Vec<Given>,
    /// Plain values, and behind them what nobody knows
    pub given: Vec<Given>,
    /// The variables that the program declares, `v = 5` or `v`
    pub starts: Vec<String>,
    /// All names that it finds something in
    pub names: HashSet<String>,
}

/// What lay in a place that no instruction which ran has read, as far as the walk saw it
pub(super) fn held_at_start(all: &mut Formulas, f: F, start: &Beginning, lifted: &Lifted) -> Option<Held> {
    let run = &lifted.runs[start.run];
    if let Some(Item::Value(Val::Text(name))) = all.item(f, 0).filter(|_| all.is(f, Kind::VAR)) {
        return run.variables.get(&name).copied();
    }
    let (list, key) = all.cell(f)?;
    let (list, key) = (start.value(all, lifted, list)?, start.value(all, lifted, key)?);
    let (Val::Object(id) | Val::Cut(id)) = list else { return None };
    let list = run.lists.get(&id)?;
    let Val::Number(key) = key else { return None };
    if key < 0.0 || key.fract() != 0.0 {
        return None;
    }
    let behind = Held { v: Val::Undefined, is_said: !list.is_passed };
    list.entries.get(key as usize).copied().unwrap_or(Some(behind))
}

/// `starts`: the runs of the program. `begins`: where a variable that was made of a place found its first value.
/// `taken` gets the places of which nobody knows what they held.
pub fn start_of_main(
    all: &mut Formulas,
    lifted: &Lifted,
    needs: &[Need],
    starts: &[Beginning],
    begins: &HashMap<Id, F>,
    taken: &mut Taken,
) -> Start {
    let mut start = Start { names: needs.iter().map(|need| need.name.clone()).collect(), ..Start::default() };
    let mut unknown = Vec::new();
    for Need { name, f, is_list, is_live } in needs {
        let (name, f) = (name.clone(), *f);
        let values: Vec<Option<Val>> = starts.iter().map(|start| start.value(all, lifted, f)).collect();
        let is_known = |v: &&Option<Val>| !matches!(v, None | Some(Val::Undefined));
        // Of nothing else than null the first run is asked.
        let value = values.iter().find(is_known).filter(|v| !matches!(v, Some(Val::Null))).unwrap_or(&values[0]);
        let mut given = |value, f| start.given.push(Given { name: name.clone(), value, f: Some(f) });
        match *value {
            value if *is_list && *is_live => start.params.push(Given { name, value, f: None }),
            _ if !is_live => start.starts.push(name),
            None => match held_at_start(all, f, &starts[0], lifted) {
                None => unknown.push(Given { name, value: None, f: Some(f) }),
                // A symbol has no text that the code could say.
                Some(held) if !held.is_said || held.v.is_ref() || held.v.is_other() => given(Some(held.v), f),
                Some(Held { v: Val::Undefined, .. }) => start.starts.push(name),
                Some(Held { v, .. }) => {
                    let constant = all.constant(v);
                    let text = all.text(constant, &NoNames).unwrap_or_default();
                    start.starts.push(format!("{name} = {text}"));
                }
            },
            Some(v) if v.is_ref() => start.params.push(Given { name, value: Some(v), f: None }),
            // What it began with came from outside, so it can be another value next time, also where it was nothing.
            value => {
                let variable = all.item(f, 0).filter(|_| all.is(f, Kind::VAR));
                let from = if let Some(Item::Value(Val::Text(name))) = variable { begins.get(&name) } else { None };
                given(value, *from.unwrap_or(&f));
            }
        }
    }
    start.given.sort_by(|a, b| in_order_of_name(&a.name, &b.name));
    for one in &unknown {
        taken.rests_on(format!("{} {NEVER_READ} being given by the caller", one.name));
    }
    // They stand behind the others, so that those keep their places.
    start.given.append(&mut unknown);
    start
}
