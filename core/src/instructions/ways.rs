//! What lay around a run of a function when it began, and by which way an object is reached from one that has a name.
//! The same as `wayTo`, `isSetUp`, `isOfInterpreter` and `memoryAt` in src/guests.js.

use super::beginning::{in_time, Beginning};
use super::fixed::id_of;
use super::guests::AllGuests;
use crate::formula::Formulas;
use crate::lifted::{is_it, Id, Key, Place, Stretch};
use crate::value::{number_of_text, Val};
use std::collections::{HashMap, HashSet};

/// Entries on the way to an object
const MOST_AROUND: usize = 3;

/// The way from an object that has a name to another one
#[derive(Clone, Debug, PartialEq)]
pub struct Way {
    pub text: String,
    /// The place that the object lies in
    pub last: Place,
}
/// `.name`, `[3]` or `["a b"]`
pub fn entry_of(all: &mut Formulas, key: Key) -> String {
    let name = match key {
        Key::Index(n) => return format!("[{n}]"),
        Key::Name(name) => name,
    };
    let text = all.written(name);
    let is_letter = |c: char| c.is_alphabetic() || c == '$' || c == '_';
    if text.starts_with(is_letter) && text.chars().all(|c| is_letter(c) || c.is_alphanumeric()) {
        format!(".{text}")
    } else if !text.is_empty() && text.bytes().all(|c| c.is_ascii_digit()) {
        format!("[{text}]")
    } else {
        format!("[{}]", crate::formula::text::quoted(all.texts.units(name)))
    }
}
/// What a comparison makes of a value: any object can have a `length`.
fn number_of(all: &mut Formulas, v: Val) -> f64 {
    match all.settled(v) {
        Val::Number(n) => n,
        Val::Bool(is) => f64::from(u8::from(is)),
        Val::Null => 0.0,
        Val::Text(text) => number_of_text(&all.written(text)),
        _ => f64::NAN,
    }
}
/// The only way to an object from some that have a name. Nothing if there is none, or more than one
pub fn way_to(all: &mut Formulas, id: u32, roots: &[(String, u32)], cells: &HashMap<Place, Val>) -> Option<Way> {
    let length = Key::Name(all.word("length"));
    let mut inside: HashMap<u32, Vec<(Key, u32)>> = HashMap::new();
    for (place, v) in cells {
        let (Place::Entry(holder, key), Some(v)) = (place, id_of(*v)) else { continue };
        // Behind the end of a list nothing lies.
        let end = cells.get(&Place::Entry(*holder, length)).map_or(f64::NAN, |v| number_of(all, *v));
        let is_behind = matches!(key, Key::Index(n) if f64::from(*n) >= end);
        if !is_behind {
            inside.entry(*holder).or_default().push((*key, v));
        }
    }
    let mut seen: HashSet<u32> = roots.iter().map(|(_, root)| *root).collect();
    let mut left = roots.to_vec();
    let mut found = Vec::new();
    for _ in 0..MOST_AROUND {
        let mut next = Vec::new();
        for (text, root) in &left {
            for (key, v) in inside.get(root).into_iter().flatten() {
                let text = format!("{text}{}", entry_of(all, *key));
                if *v == id {
                    found.push(Way { text, last: Place::Entry(*root, *key) });
                } else if !seen.contains(v) {
                    next.push((text, *v));
                }
            }
        }
        seen.extend(next.iter().map(|(_, v)| *v));
        left = next;
    }
    if found.len() == 1 {
        found.pop()
    } else {
        None
    }
}

/// What lay in the places around a run when it began
pub struct Around {
    pub cells: HashMap<Place, Val>,
    /// Places that were written more than once until the end
    pub often: HashSet<Place>,
}
impl AllGuests<'_> {
    /// Whether objects that were there before are set up anew by each of these calls: none finds what another one left
    /// there, as if each had its own. What it finds that no call writes was there when it was made. `known`: runs with
    /// the object in each
    pub fn is_set_up(&self, all: &mut Formulas, known: &[(usize, Val)]) -> bool {
        let is_held = |place: &Place, id: u32| matches!(place, Place::Entry(holder, _) if *holder == id);
        let mut objects: HashMap<usize, u32> = HashMap::new();
        for (n, v) in known {
            let run = &self.lifted.runs[*n];
            let Some(id) = id_of(*v).filter(|id| run.newest.is_some_and(|newest| *id <= newest)) else { return false };
            // The interpreter moves the position on by itself before its first instruction runs.
            if !run.set_up.iter().any(|(place, _)| Some(*place) != run.home && is_held(place, id)) {
                return false;
            }
            objects.insert(*n, id);
        }
        let mut before: HashMap<u32, HashMap<Place, Val>> = objects.values().map(|id| (*id, HashMap::new())).collect();
        let mut own: HashMap<usize, HashMap<Place, Val>> = HashMap::new(); // Run -> what it has there
        let mut changed = HashSet::new(); // Places that any of the runs or its call has written to
                                          // A function that one of these runs made works on what that one has, and so does a block that it runs at once.
        let run_of = |mut run: usize| {
            while !objects.contains_key(&run) {
                let caller = self.lifted.runs[run].caller.as_ref()?;
                run = if caller.callee.is_some() { self.maker_of(run)? } else { caller.run };
            }
            Some(run)
        };
        for n in &self.order {
            let step = &self.lifted.steps[*n];
            let run = run_of(step.run);
            if let Some(run) = run.filter(|run| !own.contains_key(run)) {
                let id = objects[&run];
                let mut mine = before[&id].clone();
                for (place, held) in self.lifted.runs[run].set_up.iter().filter(|(place, _)| is_held(place, id)) {
                    mine.insert(*place, held.v);
                    changed.insert(*place);
                }
                own.insert(run, mine);
            }
            for s in &step.stretches {
                for (place, v) in &s.reads {
                    let Place::Entry(id, _) = place else { continue };
                    if !before.contains_key(id) {
                        continue;
                    }
                    let mine = run.filter(|run| objects[run] == *id);
                    let is_read = match mine {
                        Some(run) if self.lifted.runs[run].home == Some(*place) => true,
                        Some(run) => match own[&run].get(place).copied() {
                            Some(held) => is_it(all.settled(held), all.settled(*v)),
                            None => !changed.contains(place),
                        },
                        None => !changed.contains(place),
                    };
                    if !is_read {
                        return false;
                    }
                }
                for e in &s.effects {
                    let Place::Entry(id, _) = e.place else { continue };
                    let Some(there) = before.get_mut(&id) else { continue };
                    if let Some(run) = run.filter(|run| objects[run] == id) {
                        own.get_mut(&run).map(|mine| mine.insert(e.place, e.v));
                        changed.insert(e.place);
                    } else if own.keys().any(|run| objects[run] == id) {
                        return false;
                    } else {
                        there.insert(e.place, e.v);
                    }
                }
            }
        }
        true
    }
    /// Whether a run found something in a variable that was there before the program began, and that no instruction
    /// writes to: another call finds the same.
    pub fn is_of_interpreter(&self, all: &mut Formulas, run: usize, name: Id) -> bool {
        let Some((_, scope)) = self.lifted.runs[run].scopes.iter().find(|(one, _)| *one == name) else { return false };
        // Counted like the objects
        let scope = all.written(*scope).strip_prefix('c').and_then(|n| n.parse::<u32>().ok());
        let before = self.lifted.runs[self.root(run)].before;
        let is_there = scope.zip(before).is_some_and(|(scope, before)| scope <= before);
        let is_name = |place: Place| matches!(place, Place::Variable(one) | Place::Named(one) if one == name);
        let mut stretches = self.lifted.steps.iter().flat_map(|step| &step.stretches);
        let is_written = |s: &Stretch| {
            s.effects.iter().any(|e| is_name(e.place)) || s.aside.iter().any(|(place, _)| is_name(*place))
        };
        is_there && !stretches.any(is_written)
    }
    /// What lay in the places around a run when it began, as far as another one that is still open had read or written
    /// them. `outer`: what that one began with
    pub fn memory_at(&self, run: usize, outer: &Beginning) -> Around {
        let mut cells = outer.initial.places.clone();
        let mut times: HashMap<Place, usize> = HashMap::new();
        // Instruction that is not over -> which stretch of it the call is in
        let mut open: HashMap<usize, usize> = HashMap::new();
        let mut at = run;
        while let Some(caller) = &self.lifted.runs[at].caller {
            open.extend(caller.step.map(|step| (step, caller.stretch)));
            at = caller.run;
        }
        for n in in_time(self.lifted, &self.order, outer.run) {
            let step = &self.lifted.steps[*n];
            let is_before = step.at < self.lifted.runs[run].time.0;
            for (nth, s) in step.stretches.iter().enumerate() {
                let is_over = is_before && open.get(n).is_none_or(|until| nth < *until);
                let is_now = is_before && open.get(n) == Some(&nth);
                for e in &s.effects {
                    *times.entry(e.place).or_default() += 1;
                    let Place::Entry(id, _) = e.place else { continue };
                    if is_over {
                        cells.insert(e.place, e.v);
                    } else if is_now {
                        // Nobody knows whether the call came before this or behind it.
                        cells.retain(|place, _| !matches!(place, Place::Entry(holder, _) if *holder == id));
                    }
                }
            }
        }
        Around { cells, often: times.into_iter().filter(|(_, n)| *n > 1).map(|(place, _)| place).collect() }
    }
}
