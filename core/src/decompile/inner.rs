//! The code of a function that runs the interpreter again. It stands in the first function, or in the one that made it
//! if it uses something of that one.

use super::called_with::{Asked, CalledWith, Found};
use super::function::{Part, Whole};
use super::heading::declared;
use super::lines::Line;
use super::names::{Is, Name, Naming};
use super::start::{held_at_start, Given, Start, NEVER_READ};
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::instructions::beginning::Beginning;
use crate::instructions::fixed::id_of;
use crate::instructions::ways::way_to;
use crate::lifted::{is_it, Id, Place};
use crate::value::Val;
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};

/// What stands in front of the code of a function
pub struct Head {
    /// The function that it stands in
    pub home: usize,
    args: Vec<String>,
    starts: Vec<String>,
    /// Name -> the names that stand in what it begins with
    uses: HashMap<String, Vec<String>>,
    /// What is done when all of them are there
    later: Vec<String>,
    /// Nobody knows where these come from.
    unclear: Vec<String>,
}
/// What changes while the functions around one are asked
struct Outer<'a> {
    home: usize,
    start: &'a mut Start,
    naming: &'a mut Naming,
    rests: Vec<String>,
}
/// Another function, seen from the runs of this one
struct Seen<'a> {
    whole: &'a Whole<'a>,
    part: &'a Part,
    /// Which run of it a run of this one belongs to
    run_of: &'a dyn Fn(usize) -> Option<usize>,
}

fn name_in(all: &Formulas, f: F) -> Option<Id> {
    match all.item(f, 0) {
        Some(Item::Value(crate::value::Val::Text(name))) if !all.is(f, Kind::CELL) => Some(name),
        _ => None,
    }
}
fn in_order(part: &Part) -> Vec<&Name> {
    let mut names: Vec<&Name> = part.names.values().collect();
    names.sort_by_key(|name| name.nth);
    names
}
impl Seen<'_> {
    /// What each run of this function belongs to
    fn starts(&self, known: &[Found]) -> Option<Vec<&Beginning>> {
        let start_of = |run: usize| self.part.starts.iter().find(|start| Some(start.run) == (self.run_of)(run));
        known.iter().map(|one| start_of(one.run)).collect()
    }
    fn name(&self, all: &mut Formulas, known: &[Found]) -> Option<String> {
        let starts = self.starts(known)?;
        for name in in_order(self.part) {
            let is_shared = name_in(all, name.f).is_some_and(|one| self.whole.guests.shared.contains(&one));
            if name.is != Is::List && !is_shared {
                continue;
            }
            let mut inside = known.iter().zip(&starts);
            let lifted = self.whole.lifted;
            if inside.all(|(one, start)| start.value(all, lifted, name.f).and_then(id_of) == id_of(one.v)) {
                return Some(name.name.clone());
            }
        }
        None
    }
    /// It lies in something that has a name there: `mem.defs[1]`. Also whether that was written more than once
    fn way(&self, all: &mut Formulas, known: &[Found]) -> Option<(String, bool)> {
        let Whole { lifted, guests, .. } = *self.whole;
        let is_new =
            |one: &Found| id_of(one.v).zip(lifted.runs[one.run].newest).is_some_and(|(id, newest)| id > newest);
        if known.iter().any(is_new) {
            return None; // Made by the call
        }
        let lists: Vec<&Name> = in_order(self.part).into_iter().filter(|name| name.is == Is::List).collect();
        let mut found: Option<(String, bool)> = None;
        for (one, start) in known.iter().zip(self.starts(known)?) {
            let around = guests.memory_at(one.run, start);
            let mut roots = Vec::new();
            for name in &lists {
                roots.extend(start.value(all, lifted, name.f).and_then(id_of).map(|id| (name.name.clone(), id)));
            }
            let way = way_to(all, id_of(one.v)?, &roots, &around.cells)?;
            let is_often = around.often.contains(&way.last);
            match &mut found {
                None => found = Some((way.text, is_often)),
                Some((text, _)) if *text != way.text => return None,
                Some((_, often)) => *often |= is_often,
            }
        }
        found
    }
}

/// What the functions around this one call an object
fn around(
    all: &mut Formulas,
    whole: &Whole,
    parts: &[Part],
    n: usize,
    known: &[Found],
    outer: &mut Outer,
) -> Option<String> {
    let guests = whole.guests;
    let above = |run| guests.above(run, parts[0].guest);
    let main = Seen { whole, part: &parts[0], run_of: &above };
    if let Some(name) = main.name(all, known) {
        return Some(name);
    }
    let makers: HashSet<Option<usize>> =
        known.iter().map(|one| guests.maker_of(one.run).map(|run| guests.of[run])).collect();
    let maker = makers.iter().next().copied().flatten().filter(|_| makers.len() == 1);
    let maker = maker.and_then(|guest| (1..parts.len()).find(|k| *k != n && parts[*k].guest == guest));
    let maker_of = |run| guests.maker_of(run);
    let inside = maker.map(|k| (k, Seen { whole, part: &parts[k], run_of: &maker_of }));
    if let Some((k, inside)) = &inside {
        if let Some(name) = inside.name(all, known) {
            outer.home = *k;
            return Some(name);
        }
    }
    let mut way_in = |all: &mut Formulas, seen: &Seen| {
        let (text, is_often) = seen.way(all, known)?;
        if is_often {
            outer.rests.push(format!("{} finding in {text} what it was made with", parts[n].name));
        }
        Some(text)
    };
    if let Some(way) = way_in(all, &main) {
        return Some(way);
    }
    if let Some((k, inside)) = &inside {
        if let Some(way) = way_in(all, inside) {
            outer.home = *k;
            return Some(way);
        }
    }
    // The same object each time, which only this function uses
    let first = known[0];
    let id = id_of(first.v)?;
    if known.iter().any(|one| id_of(one.v) != Some(id)) {
        return None;
    }
    let is_of_interpreter = |all: &mut Formulas| match first.place {
        Some(Place::Variable(name)) => guests.is_of_interpreter(all, first.run, name),
        _ => false,
    };
    if known.len() < 2 && !is_of_interpreter(all) {
        return None;
    }
    let params = &mut outer.start.params;
    let name = match params.iter().find(|given| given.value.and_then(id_of) == Some(id)) {
        Some(given) => given.name.clone(),
        None => {
            let name = format!("mem_{id}");
            params.push(Given { name: name.clone(), value: Some(first.v), f: None });
            name
        }
    };
    outer.naming.taken.insert(name.clone());
    Some(name)
}

/// Finds where the function with this number has its values from. `start`: what the first function finds, which gets
/// more parameters for it.
pub fn head_of(
    all: &mut Formulas,
    whole: &Whole,
    parts: &mut [Part],
    n: usize,
    start: &mut Start,
    naming: &mut Naming,
) -> Head {
    let Whole { lifted, guests, .. } = *whole;
    let outer = RefCell::new(Outer { home: 0, start, naming, rests: Vec::new() });
    let (mut uses, mut starts, mut unclear) = (HashMap::new(), Vec::new(), Vec::new());
    let mut renamed = Vec::new();
    let part = &parts[n];
    let lists: Vec<(String, F)> =
        part.needs.iter().filter(|need| need.is_list && need.is_live).map(|need| (need.name.clone(), need.f)).collect();
    let ask = |all: &mut Formulas, known: &[Found]| around(all, whole, parts, n, known, &mut outer.borrow_mut());
    let mut with = CalledWith::new(all, lifted, &part.starts, guests, Box::new(ask), &lists);
    for need in &part.needs {
        let (name, place) = (&need.name, need.f);
        if all.is(place, Kind::VAR) && name_in(all, place).is_some_and(|one| guests.shared.contains(&one)) {
            continue;
        }
        if !need.is_live {
            starts.push(name.clone());
            continue;
        }
        let at = all.cell(place).and_then(|(_, key)| all.as_number(key));
        let mut values = with.values_of(all, place);
        let is_unread = values.iter().all(Option::is_none);
        if is_unread {
            let held: Vec<_> = part.starts.iter().map(|one| held_at_start(all, place, one, lifted)).collect();
            values = held.iter().map(|one| one.map(|one| one.v)).collect();
            if held.iter().any(Option::is_none) {
                outer.borrow_mut().rests.push(format!("{name} of {} {NEVER_READ} being undefined", part.name));
            }
        }
        let places = with.places_of(all, place);
        let from = with.found(all, &values, name, &Asked { at, places: &places });
        // An object that nothing leads to. The function is right as long as it does not look into it.
        let is_object = |v: &Option<Val>| v.is_none_or(Val::is_ref);
        let from = from.or_else(|| {
            let is_left = crate::repairs::are_on() && is_unread && values.iter().all(is_object);
            is_left.then(|| "{ __proto__: INTERPRETER } /* only code that never ran reads it */".into())
        });
        if from.is_none() {
            unclear.push(name.clone());
        } else if !with.uses.is_empty() {
            uses.insert(name.clone(), with.uses.clone());
        }
        match from.filter(|from| from != "undefined") {
            // The same list has the same name everywhere.
            Some(from) if need.is_list && outer.borrow().naming.taken.contains(&from) => renamed.push((place, from)),
            Some(from) if from == *name => (),
            Some(from) => starts.push(format!("{name} = {from}")),
            None => starts.push(name.clone()),
        }
    }
    let is_changed = |run: &usize| {
        let run = &lifted.runs[*run];
        !is_it(all.settled(run.gave), all.settled(run.got))
    };
    if part.runs.iter().any(is_changed) {
        unclear.push("the result".into());
    }
    let args = (1..=with.count()).map(|k| with.taken.get(&k).cloned().unwrap_or_else(|| format!("_{k}"))).collect();
    let (guessed, later) = (std::mem::take(&mut with.guessed), std::mem::take(&mut with.later));
    let unsure = std::mem::take(&mut with.unsure);
    drop(with);
    let Outer { home, rests, .. } = outer.into_inner();
    let part = &mut parts[n];
    rests.into_iter().for_each(|check| part.taken.rests_on(check));
    for name in guessed {
        part.taken.rests_on(format!("{name} of {} being what it was called with", part.name));
    }
    for (name, count) in unsure {
        let count = match count {
            Some(1) => "1 argument".into(),
            Some(count) => format!("{count} arguments"),
            None => "as many arguments as in the recording".into(),
        };
        part.taken.rests_on(format!("{} being called with {count}, which {name} is made of", part.name));
    }
    for (place, name) in renamed {
        if let Some(known) = part.names.get_mut(&place) {
            known.name = name;
        }
    }
    Head { home, args, starts, uses, later, unclear }
}

/// The functions that stand in the one with this number, as lines. `heads`: those of all functions but the first
pub fn inside_of(
    all: &mut Formulas,
    whole: &Whole,
    parts: &mut [Part],
    heads: &mut [Option<Head>],
    home: usize,
) -> Vec<Line> {
    let mut out = Vec::new();
    for n in 1..parts.len() {
        if !heads[n].as_ref().is_some_and(|head| head.home == home) {
            continue;
        }
        let Some(head) = heads[n].take() else { continue };
        let pc = Some(whole.lifted.runs[parts[n].runs[0]].entry);
        let text = format!("  const {} = function ({}) {{", parts[n].name, head.args.join(", "));
        out.push(Line { pc, ..Line::of(text) });
        let mut lines: Vec<Line> = declared(head.starts, &head.uses).into_iter().collect();
        lines.extend(head.later.into_iter().map(|text| Line::of(format!("  {text}"))));
        for name in head.unclear {
            lines.push(Line::of(format!("  stopped(\"not known where this comes from: {name}\");")));
        }
        lines.extend(inside_of(all, whole, parts, heads, n));
        lines.extend(parts[n].lines(all, &whole.guests.shared));
        out.extend(lines.into_iter().map(|line| Line { text: format!("  {}", line.text), ..line }));
        out.push(Line::of("  };"));
    }
    out
}
