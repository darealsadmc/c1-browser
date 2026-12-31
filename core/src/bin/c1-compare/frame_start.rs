//! c1-compare frame-start FILE: what an interpreter began a program with, for test/core-frame-start.test.js. Every line
//! is a lift, and what the walk could have seen before its first instruction.

use crate::nodes::{list, value};
use crate::{lifts, read_to, Json, Told, DEEPEST};
use c1_core::decompile::frame_start::{BeforeRun, FrameStart, Passed};
use c1_core::explain::explain;
use c1_core::flow::frames::{Found, Start};
use c1_core::formula::Formulas;
use c1_core::instructions::guests::AllGuests;
use c1_core::instructions::instructions_of;
use c1_core::lifted::{Key, Place};
use c1_core::value::Val;
use std::collections::{HashMap, HashSet};

#[derive(Clone, Copy)]
struct Object {
    is_picked: bool,
    passed: Passed,
    is_set_up: bool,
    is_map: bool,
}
#[derive(Default)]
pub struct Before {
    places: HashMap<Place, HashSet<String>>,
    objects: HashMap<u32, Object>,
    made: HashSet<u32>,
}
impl Before {
    pub fn read(all: &mut Formulas, line: &Json) -> Told<Self> {
        let mut before = Self::default();
        let is = |json: &Json| matches!(json, Json::Bool(true));
        for one in line.get("places").and_then(Json::list).unwrap_or(&[]) {
            let Some([place, Json::List(flags)]) = one.list() else { return Err("this is no place".into()) };
            let flags = flags.iter().filter_map(|flag| Some(flag.text()?.to_owned())).collect();
            before.places.insert(lifts::place_of(all, place)?, flags);
        }
        for one in line.get("objects").and_then(Json::list).unwrap_or(&[]) {
            let Some([id, made, picked, passed, set_up, map]) = one.list() else { return Err("no object".into()) };
            let id = id.count().ok_or("an object has no number")? as u32;
            let passed = match passed.count() {
                Some(1) => Passed::Now,
                Some(2) => Passed::Early,
                _ => Passed::No,
            };
            before.objects.insert(id, Object { is_picked: is(picked), passed, is_set_up: is(set_up), is_map: is(map) });
            if is(made) {
                before.made.insert(id);
            }
        }
        Ok(before)
    }
    fn is(&self, place: Place, flag: &str) -> bool {
        self.places.get(&place).is_some_and(|flags| flags.contains(flag))
    }
}
impl BeforeRun for Before {
    fn is_own(&self, place: Place) -> bool {
        self.is(place, "isOwn")
    }
    fn is_of_code(&self, place: Place) -> bool {
        self.is(place, "isOfCode")
    }
    fn is_said(&self, place: Place) -> bool {
        self.is(place, "isSaid")
    }
    fn is_chosen(&self, place: Place) -> bool {
        self.is(place, "isChosen")
    }
    fn is_fixed(&self, place: Place) -> bool {
        self.is(place, "isFixed")
    }
    fn is_picked(&self, object: u32) -> bool {
        self.objects.get(&object).is_some_and(|one| one.is_picked)
    }
    fn is_passed(&self, object: u32) -> Passed {
        self.objects.get(&object).map_or(Passed::No, |one| one.passed)
    }
    fn is_set_up_with(&self, object: u32) -> bool {
        self.objects.get(&object).is_some_and(|one| one.is_set_up)
    }
    fn is_made(&self, object: u32) -> bool {
        self.made.contains(&object)
    }
    fn is_empty_map(&self, object: u32) -> bool {
        self.objects.get(&object).is_some_and(|one| one.is_map)
    }
    fn finds(&mut self, place: Place, object: u32) -> bool {
        self.is(place, "isLiteral") && self.made.insert(object)
    }
}

fn told(all: &mut Formulas, found: Option<Found>) -> String {
    let Some(found) = found else { return "null".into() };
    let object = found.object.map_or("null".into(), |id| id.to_string());
    let v = value(all, found.value);
    format!("[{object},{},{v},{},{},{}]", found.is_taken, found.is_said, found.is_sure, found.is_given)
}
/// As JavaScript sorts texts
fn in_order<T>(all: &mut [(String, T)]) {
    all.sort_by_key(|(text, _)| text.encode_utf16().collect::<Vec<_>>());
}

pub fn told_all(all: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let lifted = lifts::lifted(all, &line)?;
    let mut before = Before::read(all, &line)?;
    let guests = AllGuests::new(all, &lifted);
    let mut explained = explain(all, &lifted);
    let mut made = instructions_of(all, &lifted, &mut explained, &guests.all[guests.of[0]].runs);
    let begun = &made.fixed.starts[0];
    let mut names = vec![("nothing".to_owned(), all.word("nothing"))];
    let mut entries = Vec::new();
    for place in begun.initial.places.keys() {
        match *place {
            Place::Variable(name) => names.push((all.written(name), name)),
            Place::Entry(id, key) => {
                let (text, v) = match key {
                    Key::Index(n) => (n.to_string(), Val::Number(f64::from(n))),
                    Key::Name(name) => (all.written(name), Val::Text(name)),
                };
                entries.push((format!("{id}.{text}"), (id, v)));
            }
            Place::Named(_) => (),
        }
    }
    let mut things: Vec<(String, u32)> = begun.things.names.iter().map(|name| (all.written(*name), *name)).collect();
    in_order(&mut names);
    in_order(&mut entries);
    in_order(&mut things);
    let objects = line.get("objects").and_then(Json::list).unwrap_or(&[]);
    let objects: Vec<u32> = objects.iter().filter_map(|one| Some(one.list()?.first()?.count()? as u32)).collect();
    let mut start = FrameStart::new(&lifted, begun, &guests, &mut before);
    let mut out = Vec::new();
    let mut each = Vec::new();
    for (_, name) in &names {
        let found = start.variable(all, *name);
        each.push(told(all, found));
    }
    out.push(list(std::mem::take(&mut each)));
    for (_, (id, key)) in &entries {
        let found = start.entry(all, *id, *key);
        each.push(told(all, found));
    }
    out.push(list(std::mem::take(&mut each)));
    for (_, name) in &things {
        each.push(start.object(all, *name).map_or("-1".into(), |id| id.to_string()));
    }
    out.push(list(std::mem::take(&mut each)));
    for id in &objects {
        each.push(list(start.reached_from(all, *id).iter().map(u32::to_string)));
    }
    out.push(list(std::mem::take(&mut each)));
    out.push(list(objects.iter().map(|id| start.is_map(*id).to_string())));
    let mut begins = Vec::new();
    for one in line.get("begins").and_then(Json::list).unwrap_or(&[]) {
        let Some([name, v]) = one.list() else { return Err("nothing begins with this".into()) };
        let (name, v) = (all.word(name.text().ok_or("this is no name")?), lifts::thing(all, v)?);
        begins.push((name, v));
    }
    // The frames gave these variables before anybody asks for the constants.
    let begun = &mut made.fixed.starts[0];
    begins.into_iter().for_each(|(name, v)| begun.begins_with(name, v));
    let mut start = FrameStart::new(&lifted, &made.fixed.starts[0], &guests, &mut before);
    for (_, (id, key)) in &entries {
        let v = start.said_in(all, *id, *key);
        each.push(value(all, v));
    }
    out.push(list(each));
    println!("{}", list(out));
    Ok(())
}
