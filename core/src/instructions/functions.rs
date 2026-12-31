//! Functions of the VM: an instruction that stores the address behind itself and goes away, and one that later takes
//! such an address and goes there. The same as functionsOf() and addressLists() in src/instructions.js.

use super::{Instructions, NodeId, Spot, Visit};
use crate::explain::operands::Operands;
use crate::explain::Explained;
use crate::formula::kind::Kind;
use crate::formula::times::{kept_address, times_of};
use crate::formula::{Formulas, Item, F};
use crate::lifted::Step;
use crate::loops::{To, Way};
use crate::value::Val;
use std::collections::{HashMap, HashSet};

#[derive(Clone, Copy, Debug, Default)]
pub struct Call {
    pub to: Option<Spot>,
    /// The address where the program goes on when the function is through
    pub back: Option<f64>,
}
#[derive(Debug, Default)]
pub struct Functions {
    pub calls: HashMap<NodeId, Call>,
    pub returns: HashSet<NodeId>,
    /// Lists and variables that an address to go back to was taken out of
    pub from: Vec<F>,
}

/// The formula of the address that a way puts into a list
fn stored(all: &Formulas, w: &Way) -> Option<f64> {
    let into_lists = w.effects.iter().filter(|e| matches!(e.to, To::Entry(..)));
    into_lists.filter_map(|e| kept_address(all, e.f)).next()
}

impl Instructions<'_> {
    /// Nothing if calls and returns do not fit together on the recorded run
    pub fn functions(&self, all: &Formulas, steps: &[Step], operands: &Operands) -> Option<Functions> {
        let mut found = Functions::default();
        let (mut stack, mut run): (Vec<(NodeId, f64)>, _) = (Vec::new(), None);
        for Visit { node, way, step, .. } in &self.visits {
            let step = &steps[*step];
            if run != Some(step.run) {
                stack.clear();
                run = Some(step.run);
            }
            let Some(way) = way.map(|n| &self.ways[n].way) else { continue };
            let Some(next) = way.next else { continue };
            if let Some(by) = stored(all, way) {
                stack.push((*node, step.pc + by));
                continue;
            }
            if operands.is(all, next) {
                continue;
            }
            // With anything added to it, the address behind the call was only the same this time. If whole instructions
            // are counted, `back * 4 + 3` is how each address is made.
            let times = times_of(all, next);
            if !matches!(all.kind(times.f), Kind::CELL | Kind::VAR) || (times.by == 1.0 && times.more != 0.0) {
                return None;
            }
            let back = stack.last().map(|(_, address)| address + times.more).filter(|back| Some(*back) == step.next);
            let Some(back) = back else {
                if way.conditions.iter().any(|asked| all.is(asked.f, Kind::THREW)) {
                    continue; // On its way to a handler of errors
                }
                return None;
            };
            let (caller, _) = stack.pop()?;
            if found.calls.get(&caller).is_some_and(|call| call.back != Some(back)) {
                return None;
            }
            found.calls.insert(caller, Call { to: None, back: Some(back) });
            found.returns.insert(*node);
            let from = if all.is(times.f, Kind::CELL) { all.part(times.f, 0)? } else { times.f };
            if !found.from.contains(&from) {
                found.from.push(from);
            }
        }
        if found.calls.is_empty() {
            return None;
        }
        for Visit { node, way, .. } in &self.visits {
            let Some(number) = way.filter(|n| stored(all, &self.ways[*n].way).is_some()) else { continue };
            // Something else than the program chooses the function.
            let next = self.ways[number].way.next?;
            let known = self.nodes.get(node).or_else(|| self.gone.get(node))?;
            let [to] = known.next.get(&number)?[..] else { return None };
            if !operands.is(all, next) || found.returns.contains(node) {
                return None;
            }
            found.calls.entry(*node).or_default().to = Some(to);
        }
        Some(found)
    }
}
/// Lists that hold nothing but such addresses are no memory of the program.
pub fn address_lists(all: &Formulas, explained: &Explained) -> HashSet<F> {
    let mut lists: HashMap<F, bool> = HashMap::new();
    for e in explained.opcodes.iter().flat_map(|o| &o.blocks).flat_map(|(_, ways)| ways).flat_map(|w| &w.effects) {
        let Some((object, key)) = e.target else { continue };
        if matches!(all.item(key, 0), Some(Item::Value(Val::Text(name))) if all.is_word(name, "length")) {
            continue;
        }
        *lists.entry(object).or_insert(true) &= kept_address(all, e.f).is_some();
    }
    lists.into_iter().filter(|(_, is_only)| *is_only).map(|(object, _)| object).collect()
}
