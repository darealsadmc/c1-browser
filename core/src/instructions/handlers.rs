//! A program that puts handlers into other places changes what its own numbers mean: which handler a number leads to is
//! a state then and not a table. An address is only the same instruction if the handlers that are used from there on,
//! before they are replaced, are the same ones. The same as src/handler-state.js.

use crate::lifted::{Id, Step};
use std::collections::{HashMap, HashSet};

/// A run and an address of its program
type At = (usize, u64);
fn at_of(step: &Step) -> At {
    (step.run, step.pc.to_bits())
}

/// The place of a handler -> the handler
pub type Held = HashMap<Id, Id>;

#[derive(Default)]
pub struct HandlerStates {
    /// The places whose handler is used from an address on, in the order in which that was found
    live: HashMap<At, Vec<Id>>,
    /// The handler that was in a place at the beginning, as far as anything shows it
    first: Held,
    /// Places that got a handler while the program ran
    put: HashSet<Id>,
    /// Those that had more than one kind of handler
    several: HashSet<Id>,
    /// Kinds of instructions that put handlers
    putting: HashSet<Id>,
}
impl HandlerStates {
    pub fn of(steps: &[Step]) -> Self {
        let mut all = Self::default();
        let mut contents: HashMap<Id, HashSet<Id>> = HashMap::new(); // Place -> the handlers that were seen in it
        for step in steps {
            if let Some((place, handler)) = step.from.filter(|(place, _)| !contents.contains_key(place)) {
                all.first.insert(place, handler);
            }
            for (place, handler, was) in &step.puts {
                if let Some(was) = was {
                    if !contents.contains_key(place) {
                        all.first.insert(*place, *was);
                    }
                    contents.entry(*place).or_default().insert(*was);
                }
                contents.entry(*place).or_default().insert(*handler);
                all.put.insert(*place);
                all.putting.insert(step.kind);
            }
            if let Some((place, handler)) = step.from {
                contents.entry(place).or_default().insert(handler);
            }
        }
        if !all.put.is_empty() {
            all.several = contents.into_iter().filter(|(_, held)| held.len() > 1).map(|(place, _)| place).collect();
            all.find_live(steps);
        }
        all
    }
    pub fn is_fixed(&self) -> bool {
        self.put.is_empty()
    }
    pub fn puts_any(&self, kind: Id) -> bool {
        self.putting.contains(&kind)
    }
    /// Goes back over the recorded order of the addresses until nothing is added, also into and out of inner runs.
    fn find_live(&mut self, steps: &[Step]) {
        struct About {
            uses: Vec<Id>,
            puts: HashSet<Id>,
            before: Vec<At>,
        }
        let mut about: HashMap<At, About> = HashMap::new();
        let mut left = Vec::new();
        for (n, step) in steps.iter().enumerate() {
            let puts: HashSet<Id> = step.puts.iter().map(|(place, ..)| *place).collect();
            let one = about.entry(at_of(step)).or_insert_with(|| {
                left.push(at_of(step));
                About { uses: Vec::new(), puts: puts.clone(), before: Vec::new() }
            });
            if let Some((place, _)) = step.from.filter(|(place, _)| !one.uses.contains(place)) {
                one.uses.push(place);
            }
            one.puts.retain(|place| puts.contains(place)); // Only what every visit replaces
            if n > 0 && !one.before.contains(&at_of(&steps[n - 1])) {
                one.before.push(at_of(&steps[n - 1]));
            }
        }
        self.live = about.iter().map(|(at, one)| (*at, one.uses.clone())).collect();
        while let Some(at) = left.pop() {
            let used = self.live[&at].clone();
            for earlier in &about[&at].before {
                let live = self.live.entry(*earlier).or_default();
                let count = live.len();
                for place in &used {
                    if !about[earlier].puts.contains(place) && !live.contains(place) {
                        live.push(*place);
                    }
                }
                if live.len() > count {
                    left.push(*earlier);
                }
            }
        }
    }
    /// What the places held before the first step
    pub fn beginning(&self) -> Held {
        self.first.clone()
    }
    /// The places that count at an address. `is_all`: also those that never had more than one kind of handler
    pub fn at(&self, run: usize, pc: f64, is_all: bool) -> Vec<Id> {
        let counts = if is_all { &self.put } else { &self.several };
        let live = self.live.get(&(run, pc.to_bits())).into_iter().flatten();
        live.copied().filter(|place| counts.contains(place)).collect()
    }
}
/// What the places hold behind a step
pub fn pass(held: &mut Held, step: &Step) {
    held.extend(step.puts.iter().map(|(place, handler, _)| (*place, *handler)));
}
