//! Which handler of one VM is which handler of another version of it. Sites number their opcodes anew with every build,
//! but what a handler does stays the same, and the formulas say that. The same as `matchHandlers` of
//! src/same-handlers.js.

use super::out::{Out, Record};
use crate::ir::json::Json;
use std::cmp::Reverse;
use std::collections::{HashMap, HashSet};

const FEWEST: usize = 5; // Handlers two versions of one VM have in common at least
const SHARE: f64 = 0.7; // and their part of the smaller one

/// What a handler does, with numbers in place of names, and the places that these numbers stand for
struct Shape {
    does: String,
    places: Vec<Vec<u16>>,
}
/// Each opcode with what it does, in the order in which JavaScript goes over them
type Shapes = Vec<(Vec<u16>, Shape)>;

/// From `{ "9": { "does": …, "places": […] } }`, as shapes.rs writes it and a book of names keeps it
fn read(json: &Json) -> Option<Shapes> {
    let Json::Object(fields) = json else { return None };
    let text = |one: &Json| if let Json::Text(text) = one { Some(text.units()) } else { None };
    let shape = |(opcode, one): &(String, Json)| {
        let does = String::from_utf16(&text(one.get("does")?)?).ok()?;
        let places = one.get("places")?.list()?.iter().map(text).collect::<Option<_>>()?;
        Some((opcode.encode_utf16().collect(), Shape { does, places }))
    };
    let mut shapes = fields.iter().map(shape).collect::<Option<Shapes>>()?;
    // JavaScript goes over names that are numbers first.
    shapes.sort_by_key(|(opcode, _)| index_of(opcode).map_or((1, 0), |n| (0, n)));
    Some(shapes)
}
fn index_of(name: &[u16]) -> Option<u32> {
    let text = String::from_utf16(name).ok()?;
    text.parse().ok().filter(|n: &u32| *n < u32::MAX && n.to_string() == text)
}

/// Which handlers do the same as one another, each list behind what they do
struct ByDoing<'s> {
    order: Vec<&'s str>,
    all: HashMap<&'s str, Vec<&'s (Vec<u16>, Shape)>>,
}
impl<'s> ByDoing<'s> {
    fn of(shapes: &'s Shapes) -> Self {
        let mut one = ByDoing { order: Vec::new(), all: HashMap::new() };
        for handler in shapes {
            let list = one.all.entry(&handler.1.does).or_default();
            if list.is_empty() {
                one.order.push(&handler.1.does);
            }
            list.push(handler);
        }
        one
    }
    fn of_one(&self, does: &str) -> &[&'s (Vec<u16>, Shape)] {
        self.all.get(does).map_or(&[], |list| list)
    }
}
/// Where the new version keeps what the old one kept elsewhere, by what most handlers say. Only pairs that hold in both
/// directions. A book that somebody changed can have fewer places on one side.
type Moved<'s> = HashMap<&'s [u16], Option<&'s [u16]>>;
fn moved_places<'s>(pairs: &[(&'s Shape, &'s Shape)]) -> Moved<'s> {
    let mut votes: Vec<((&[u16], Option<&[u16]>), usize)> = Vec::new();
    let mut at = HashMap::new();
    for (a, b) in pairs {
        for (n, from) in a.places.iter().enumerate() {
            let pair = (&from[..], b.places.get(n).map(|to| &to[..]));
            let n = *at.entry(pair).or_insert(votes.len());
            if n == votes.len() {
                votes.push((pair, 0));
            }
            votes[n].1 += 1;
        }
    }
    votes.sort_by_key(|(_, count)| Reverse(*count));
    let (mut there, mut taken) = (Moved::new(), HashSet::new());
    for ((from, to), _) in votes {
        if !there.contains_key(from) && !taken.contains(&to) {
            there.insert(from, to);
            taken.insert(to);
        }
    }
    there
}
/// Which opcode of `next` does what an opcode of `old` did: `{ isSame, common, handlers }`, with pairs of an opcode of
/// `old` and `{ opcode }` or `{ why }`. `why` says what is missing when it is not sure. Nothing if one of them is no list
/// of shapes.
pub fn match_handlers(old: &Json, next: &Json) -> Option<Out> {
    let (old, next) = (read(old)?, read(next)?);
    let (before, after) = (ByDoing::of(&old), ByDoing::of(&next));
    let common: Vec<&str> = before.order.iter().copied().filter(|does| after.all.contains_key(does)).collect();
    let fewer = before.order.len().min(after.order.len());
    let is_same = common.len() >= FEWEST && common.len() as f64 >= SHARE * fewer as f64;
    let alone = common.iter().filter_map(|does| match (before.of_one(does), after.of_one(does)) {
        ([(_, a)], [(_, b)]) => Some((a, b)),
        _ => None,
    });
    let moved = moved_places(&alone.collect::<Vec<_>>());
    let mut handlers = Vec::new();
    for does in &before.order {
        let (list, those) = (before.of_one(does), after.of_one(does));
        for (opcode, Shape { places, .. }) in list {
            let fits = |found: &Shape| {
                places.iter().enumerate().all(|(n, place)| {
                    let to = moved.get(&place[..]).copied().flatten();
                    to.is_some() && to == found.places.get(n).map(|place| &place[..])
                })
            };
            let found = match those.first() {
                _ if !is_same => Err("the two are not versions of one VM"),
                None => Err("no handler here does the same"),
                _ if list.len() > 1 || those.len() > 1 => Err("several handlers do the same"),
                Some((_, shape)) if !fits(shape) => Err("it does the same with another part of the VM"),
                Some((opcode, _)) => Ok(opcode.clone()),
            };
            let found = match found {
                Ok(opcode) => Record::default().with("opcode", opcode),
                Err(why) => Record::default().with("why", why),
            };
            handlers.push(Out::List(vec![opcode.clone().into(), found.into()]));
        }
    }
    let told = Record::default().with("isSame", is_same).with("common", common.len());
    Some(told.with("handlers", Out::List(handlers)).into())
}
