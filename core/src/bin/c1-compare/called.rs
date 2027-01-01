//! c1-compare called FILE: where the functions of a program find their values when they begin, for
//! test/core-called.test.js. Every line is a lift with the places to ask for, by the runs.

use crate::nodes::{list, value};
use crate::{formula, lifts, read_to, Json, Told, DEEPEST};
use c1_core::decompile::called_with::{Asked, CalledWith, Found};
use c1_core::explain::explain;
use c1_core::formula::kind::Kind;
use c1_core::formula::text::quoted;
use c1_core::formula::{Formulas, Item, F};
use c1_core::instructions::guests::AllGuests;
use c1_core::instructions::instructions_of;
use c1_core::instructions::ways::way_to;
use c1_core::lifted::{Key, Lifted, Place};
use c1_core::value::Val;
use std::collections::HashMap;

fn quote(text: &str) -> String {
    quoted(&text.encode_utf16().collect::<Vec<_>>())
}
fn id_of(v: Val) -> Option<u32> {
    if let Val::Object(id) | Val::Cut(id) = v {
        Some(id)
    } else {
        None
    }
}
fn asked(all: &mut Formulas, line: &Json) -> Told<HashMap<usize, Vec<F>>> {
    let mut found = HashMap::new();
    for one in line.get("asked").and_then(Json::list).unwrap_or(&[]) {
        let Some([run, Json::List(places)]) = one.list() else { return Err("nobody asks for this".into()) };
        let places = places.iter().map(|f| formula(all, f)).collect::<Told<_>>()?;
        found.insert(run.count().ok_or("a run has no number")? as usize, places);
    }
    Ok(found)
}
/// A function around it has a name for every third object.
fn around(_: &mut Formulas, known: &[Found]) -> Option<String> {
    let first = id_of(known[0].v)?;
    (first % 3 == 0 && known.iter().all(|one| id_of(one.v) == Some(first))).then(|| format!("out{first}"))
}

pub fn told_all(all: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let lifted = lifts::lifted(all, &line)?;
    let asked = asked(all, &line)?;
    let guests = AllGuests::new(all, &lifted);
    let mut explained = explain(all, &lifted);
    let mut out = Vec::new();
    for guest in guests.all.iter().filter(|guest| guest.is_inner) {
        let made = instructions_of(all, &lifted, &mut explained, &guest.runs);
        let nothing = Vec::new();
        let places = asked.get(&guest.runs[0]).unwrap_or(&nothing);
        let lists: Vec<(String, F)> =
            places.iter().skip(1).step_by(5).enumerate().map(|(n, f)| (format!("list{n}"), *f)).collect();
        let mut with = CalledWith::new(all, &lifted, &made.fixed.starts, &guests, Box::new(around), &lists);
        let mut found = Vec::new();
        for (n, f) in places.iter().enumerate() {
            let at = all.cell(*f).and_then(|(_, key)| all.as_number(key));
            let name = if n % 5 == 1 { format!("list{}", n / 5) } else { format!("v{n}") };
            let values = with.values_of(all, *f);
            let there = with.places_of(all, *f);
            let text = with.found(all, &values, &name, &Asked { at, places: &there });
            let text = text.map_or("null".into(), |text| quote(&text));
            found.push(format!("[{text},{}]", list(with.uses.iter().map(|name| quote(name)))));
        }
        let taken = with.taken.iter().map(|(k, name)| format!("[{k},{}]", quote(name)));
        let guessed = with.guessed.iter().map(|name| quote(name));
        let (taken, guessed) = (list(taken), list(guessed));
        let mut own = Vec::new();
        for run in &guest.runs {
            let mut names = Vec::new();
            for f in places {
                if let Some(Item::Value(Val::Text(name))) = all.item(*f, 0).filter(|_| all.is(*f, Kind::VAR)) {
                    names.push(guests.is_of_interpreter(all, *run, name).to_string());
                }
            }
            own.push(list(names));
        }
        let ways = ways_in(all, &lifted, &guests, &guest.runs);
        out.push(format!("[{},{taken},{guessed},{},{ways}]", list(found), list(own)));
    }
    println!("{}", list(out));
    Ok(())
}

/// What lay around each run, and the ways from some objects there to all others
fn ways_in(all: &mut Formulas, lifted: &Lifted, guests: &AllGuests, runs: &[usize]) -> String {
    let Some(caller) = &lifted.runs[runs[0]].caller else { return "[]".into() };
    let mut explained = explain(all, lifted);
    let made = instructions_of(all, lifted, &mut explained, &[caller.run]);
    let mut out = Vec::new();
    for run in runs {
        let there = guests.memory_at(*run, &made.fixed.starts[0]);
        let cells = there.cells.iter().filter(|(place, _)| matches!(place, Place::Entry(..)));
        let mut ids: Vec<u32> = cells.filter_map(|(_, v)| id_of(*v)).collect();
        ids.sort_unstable();
        ids.dedup();
        let ends = [("a", ids.first().copied()), ("b", ids.last().copied()), ("c", Some(91002))];
        let roots: Vec<(String, u32)> = ends.into_iter().filter_map(|(name, id)| Some((name.into(), id?))).collect();
        let ways: Vec<String> = ids
            .iter()
            .map(|id| match way_to(all, *id, &roots, &there.cells) {
                Some(way) => format!("[{},{}]", quote(&way.text), there.often.contains(&way.last)),
                None => "null".into(),
            })
            .collect();
        let mut cells = Vec::new();
        for (place, v) in &there.cells {
            let Place::Entry(id, key) = place else { continue };
            let key = match key {
                Key::Index(n) => n.to_string(),
                Key::Name(name) => all.written(*name),
            };
            cells.push(format!("{id}.{key} {}", value(all, Some(*v))));
        }
        // As JavaScript sorts texts
        cells.sort_by_key(|text| text.encode_utf16().collect::<Vec<_>>());
        let ids = list(ids.iter().map(u32::to_string));
        out.push(format!("[{ids},{},{}]", list(ways), list(cells.iter().map(|text| quote(text)))));
    }
    list(out)
}
