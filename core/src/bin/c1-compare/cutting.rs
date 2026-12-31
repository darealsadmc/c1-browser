//! What c1-compare says of what the lift remembers between two steps. test/core-cutting.test.js writes in each line
//! what happens one after the other, `[what, …]`, and gets what is known after each of it.

use crate::{read_to, Told, DEEPEST};
use c1_core::formula::Formulas;
use c1_core::ir::json::Json;
use c1_core::walk::before_run::Spot;
use c1_core::walk::cutting::{ends_of, interpreter_among, with_loop_around, Began, EachStep, Handlers, Site};
use c1_core::walk::place::Place;

const PLACES: u32 = 12;
const FUNCTIONS: u32 = 9;

/// Even numbers are registers.
fn spot(n: u32) -> Spot {
    if n % 2 == 0 {
        Spot::Register(n / 4, n)
    } else {
        Spot::Cell(Place::new(n / 4, n))
    }
}
fn number(json: &Json) -> Told<u32> {
    json.count().map(|n| n as u32).ok_or("no number".into())
}
fn many<T>(json: &Json, one: impl Fn(&Json) -> Told<T>) -> Told<Vec<T>> {
    json.list().ok_or("no list")?.iter().map(one).collect()
}
fn pair(json: &Json) -> Told<Site> {
    match json.list() {
        Some([a, b]) => Ok((number(a)?, number(b)?)),
        _ => Err("no pair".into()),
    }
}
fn perhaps<T>(json: &Json, one: impl Fn(&Json) -> Told<T>) -> Told<Option<T>> {
    if matches!(json, Json::Null) {
        Ok(None)
    } else {
        one(json).map(Some)
    }
}
fn digits(all: impl Iterator<Item = bool>) -> String {
    all.map(|is| if is { '1' } else { '0' }).collect()
}

pub fn told(_: &mut Formulas, line: &str) -> Told<()> {
    let json = read_to(line, DEEPEST).map_err(|e| e.to_string())?;
    let (mut each, mut handlers) = (EachStep::<u32>::default(), Handlers::default());
    let mut out = Vec::new();
    for one in json.list().ok_or("a line is a list")? {
        let one = one.list().ok_or("what happens is a list")?;
        let at = |k: usize| one.get(k).ok_or(format!("nothing at {k}"));
        let n = |k: usize| number(at(k)?);
        let is = |k: usize| Ok::<bool, String>(matches!(at(k)?, Json::Bool(true)));
        match one.first().and_then(Json::text).ok_or("nothing happens")? {
            "step" => each.wrote(spot(n(1)?), n(2)?.into()),
            "begins" => each.begins(),
            "round" => each.goes_round(n(1)?, &many(at(2)?, |json| number(json).map(spot))?),
            "add" => handlers.add(n(1)?),
            "found" => handlers.found(n(1)?, Place::new(n(2)?, n(3)?)),
            "wrote" => handlers.wrote(Place::new(n(1)?, n(2)?), n(1)?, is(3)?),
            "among" => {
                let frame = |json: &Json| match json.list() {
                    Some([function, last]) => Ok((number(function)?, perhaps(last, number)?)),
                    _ => Err("no frame".to_string()),
                };
                let loops = many(at(3)?, |json| Ok(ends_of(many(json, pair)?.into_iter())))?;
                let found = interpreter_among(&many(at(1)?, frame)?, &many(at(2)?, pair)?, is(4)?, |function| {
                    loops[function as usize].as_slice()
                });
                out.push(format!("\"{}\"", found.map_or(-1, |n| n as i64)));
                continue;
            }
            "around" => {
                let run = |json: &Json| match json.list() {
                    Some([caller, goes_on]) => Ok(Began {
                        caller: perhaps(caller, number)?.map(u64::from),
                        goes_on: perhaps(goes_on, |json| many(json, pair))?,
                    }),
                    _ => Err("no run".to_string()),
                };
                let passed = many(at(2)?, |json| many(json, pair))?;
                let found = with_loop_around(&many(at(1)?, pair)?, &passed, &many(at(3)?, run)?);
                let text = |all: Vec<Site>| all.iter().map(|(f, o)| format!("{f}:{o}")).collect::<Vec<_>>().join(" ");
                out.push(format!("\"{}\"", found.map_or("none".into(), text)));
                continue;
            }
            what => return Err(format!("nobody knows what {what} is")),
        }
        let spots = || (0..PLACES).map(spot);
        let steps = [
            digits(spots().map(|spot| each.has(spot))),
            digits(spots().map(|spot| each.was_written(spot))),
            digits(spots().map(|spot| each.changes_in_loops(spot))),
        ];
        let picked = digits((0..FUNCTIONS).map(|n| handlers.was_picked(n)));
        let has = digits((0..FUNCTIONS * 4).map(|n| handlers.has(n / FUNCTIONS, n % FUNCTIONS)));
        out.push(format!("\"{} {picked} {has}\"", steps.join(" ")));
    }
    println!("[{}]", out.join(","));
    Ok(())
}
