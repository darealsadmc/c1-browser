//! What c1-compare says of the states of a VM. test/core-states.test.js writes in each line what happened one after the
//! other, `[what, …]`, and gets the answers to every question about every step and place.

use crate::{read_to, value, written, Told, DEEPEST};
use c1_core::formula::text::quoted;
use c1_core::formula::Formulas;
use c1_core::ir::json::Json;
use c1_core::value::Val;
use c1_core::walk::list_changes::Known;
use c1_core::walk::vm_states::{By, How, Owner, Recorder, Spot, States, Write};

struct Line<'a>(&'a [Json]);
impl Line<'_> {
    fn number(&self, n: usize) -> Told<u32> {
        self.0.get(n).and_then(Json::count).map(|n| n as u32).ok_or(format!("no number at {n}"))
    }
    /// `[holder, key]` of an object, `[run, function, register]` of a register
    fn spot(&self, n: usize) -> Told<Spot> {
        let of = Line(self.0.get(n).and_then(Json::list).ok_or("a place is a list")?);
        Ok(match of.0.len() {
            2 => Spot { owner: Owner::Object(of.number(0)?), key: of.number(1)? },
            _ => Spot { owner: Owner::Registers { run: of.number(0)?, function: of.number(1)? }, key: of.number(2)? },
        })
    }
    fn known(&self, all: &mut Formulas, n: usize) -> Told<Known> {
        match self.0.get(n) {
            Some(Json::Text(text)) if text.as_str() == Some("lost") => Ok(None),
            Some(v) => value(all, v).map(Some),
            None => Err("a value is missing".into()),
        }
    }
    fn by(&self, n: usize) -> Told<By> {
        Ok(By { name: self.number(n)?, code: self.number(n + 1).ok() })
    }
}
fn happens(all: &mut Formulas, states: &mut Recorder<Spot>, line: &Line) -> Told<()> {
    let what = line.0.first().and_then(Json::text).ok_or("nothing happens")?;
    let number = |n| line.number(n);
    match what {
        "begin" => {
            let pc = line.known(all, 1)?;
            let pc = if let Some(Val::Number(pc)) = pc { pc } else { f64::NAN };
            states.begin(pc, number(2)?, number(3)?, f64::from(number(4)?));
        }
        "kind" => states.is_kind(number(1)? as usize, number(2)?),
        "read" | "write" => {
            let (spot, run) = (line.spot(1)?, number(2)?);
            let v = line.known(all, 3)?;
            match v {
                Some(v) if what == "read" => states.read(&mut all.texts, spot, spot, run, v),
                _ => states.write(spot, spot, run, v, number(4)? as usize),
            }
        }
        "shorten" => {
            let kept = line.0.get(8).and_then(Json::list).unwrap_or(&[]);
            let is_kept = |n: f64| kept.iter().any(|one| one.count() == Some(n as u64));
            let emptied = |n: f64| (!is_kept(n)).then_some(n as u32);
            let range = [number(2)?, number(3)?].map(f64::from);
            let step = number(5)? as usize;
            states.shorten(number(1)?, range, number(4)?, step, line.by(6)?, emptied);
        }
        "change" => {
            let v = line.known(all, 2)?;
            states.change(line.spot(1)?, v, number(3)? as usize, line.by(4)?);
        }
        "lose" => states.lose(Owner::Object(number(1)?), number(2)? as usize, line.by(3)?),
        _ => return Err(format!("nobody knows what {what} is")),
    }
    Ok(())
}
fn step(n: Option<usize>) -> i64 {
    n.map_or(-1, |n| n as i64)
}
fn known(all: &mut Formulas, v: Known) -> String {
    v.map_or("?".into(), |v| written(all, Some(v)))
}
fn write(all: &mut Formulas, write: Option<Write>) -> String {
    let Some(Write { id, v, step, how }) = write else { return "-".into() };
    let how = match how {
        How::Own => "own".into(),
        How::Outside => "outside".into(),
        How::BuiltIn(By { name, code }) => format!("{name} of {}", code.map_or(-1, i64::from)),
    };
    format!("{id}={} by {step} {how}", known(all, v))
}
fn asked(all: &mut Formulas, states: &mut States<Spot>) -> Vec<String> {
    let ids = 0..states.places().len() as u32;
    let mut out = Vec::new();
    for id in ids.clone() {
        let place = &states.places()[id as usize];
        let (run, seen, spot) = (place.run, step(place.seen), place.spot);
        let is_found = states.id(spot) == Some(id) && states.places_of(spot.owner).contains(&id);
        let history: Vec<String> = states.history(id).map(|one| write(all, Some(one))).collect();
        let (first, end) = (known(all, states.beginning(id)), known(all, states.end(id)));
        let times = states.times_written(id);
        out.push(format!("place {id} {run} {seen} {is_found} {first} {end} {times} {}", history.join(", ")));
    }
    for n in 0..states.len() {
        let (kind, run, next, here) = (states.kind(n), states.run(n), step(states.next(n)), step(states.last_here(n)));
        let address = known(all, Some(Val::Number(states.address(n))));
        let at = step(states.step_at(states.at(n)));
        let own = states.own_writes(n).into_iter().map(|(id, v)| format!("{id}={}", known(all, Some(v))));
        let own = own.collect::<Vec<_>>().join(", ");
        out.push(format!("step {n} {address} {kind} {run} {next} {here} {at} {own}"));
        let to = n + 1 + n % 4;
        out.push(format!("written {:?}", states.written(n, to)));
        for id in ids.clone() {
            let (v, writer, following) = (states.value(id, n), states.writer(id, n), states.following(id, n));
            out.push(format!("{} | {} | {}", known(all, v), write(all, writer), write(all, following)));
        }
    }
    out
}
pub fn told(all: &mut Formulas, line: &str) -> Told<()> {
    let json = read_to(line, DEEPEST).map_err(|e| e.to_string())?;
    let mut states = Recorder::default();
    for one in json.list().ok_or("a line is a list")? {
        happens(all, &mut states, &Line(one.list().ok_or("what happens is a list")?))?;
    }
    let answers = asked(all, &mut states.done());
    let units = |text: &String| quoted(&text.encode_utf16().collect::<Vec<_>>());
    println!("[{}]", answers.iter().map(units).collect::<Vec<_>>().join(","));
    Ok(())
}
