//! c1-formula FILE: works out and writes the formulas of a file, for test/core-formula.test.js. Every line has a formula
//! and the moment at which it is asked about, and gets one with the value and one with the text. What JSON cannot hold
//! is an object with one name: `{"u": 0}` is undefined, `{"n": "-0"}` a number, `{"b": "5"}` a BigInt, `{"o": 3}` an
//! object, `{"x": 0}` a value that the recording did not keep.

use c1_core::formula::evaluate::Moment;
use c1_core::formula::text::{quoted, NoNames};
use c1_core::formula::{Formulas, Item, F};
use c1_core::ir::json::{read, Json};
use c1_core::value::{number_of_text, text_of_number, CutText, Val};
use std::collections::HashMap;
use std::process::ExitCode;
use std::{env, fs};

type Told<T> = Result<T, String>;

fn item(all: &mut Formulas, json: &Json) -> Told<Item> {
    Ok(Item::Value(match json {
        Json::Null => Val::Null,
        Json::Bool(is) => Val::Bool(*is),
        Json::Number(n) => Val::Number(*n),
        Json::Text(text) => Val::Text(all.text_of(&text.units())),
        Json::List(_) => return formula(all, json).map(Item::Formula),
        Json::Object(fields) => match fields.first().map(|(name, value)| (name.as_str(), value)) {
            Some(("u", _)) => Val::Undefined,
            Some(("x", _)) => Val::Other,
            Some(("n", value)) => Val::Number(number_of_text(value.text().unwrap_or(""))),
            Some(("b", value)) => return Ok(Item::BigInt(all.word(value.text().unwrap_or("")))),
            Some(("o", value)) => match value.count().ok_or("an object has no number")? as u32 {
                n if n % 3 == 0 => Val::Cut(n / 3),
                n => Val::Object(n),
            },
            _ => return Err("an unknown value".into()),
        },
    }))
}
fn formula(all: &mut Formulas, json: &Json) -> Told<F> {
    let Some([Json::Text(kind), items @ ..]) = json.list() else { return Err("a formula has no name".into()) };
    let items: Vec<Item> = items.iter().map(|one| item(all, one)).collect::<Told<_>>()?;
    Ok(all.make(kind.as_str().unwrap_or(""), &items))
}
fn value(all: &mut Formulas, json: &Json) -> Told<Val> {
    match item(all, json)? {
        Item::Value(v) => Ok(v),
        _ => Err("this is no value".into()),
    }
}
fn written(all: &mut Formulas, v: Option<Val>) -> String {
    match v {
        None => "unknown".into(),
        Some(Val::Text(n)) => quoted(all.texts.units(n)),
        Some(Val::Number(0.0)) if v.is_some_and(|v| matches!(v, Val::Number(n) if n.is_sign_negative())) => "-0".into(),
        Some(Val::Number(n)) => text_of_number(n),
        Some(Val::Bool(is)) => is.to_string(),
        Some(Val::Object(n)) => format!("object {n}"),
        Some(Val::Cut(n)) => format!("object {}", n * 3),
        Some(Val::Undefined) => "undefined".into(),
        Some(Val::Null) => "null".into(),
        Some(v) => format!("{v:?}"),
    }
}

/// Objects 0, 3, 6 … are texts that are not known whole, 1, 4, 7 … functions. A place gives what its number says.
struct At {
    numbers: HashMap<String, f64>,
    values: Vec<Val>,
    known: HashMap<F, Val>,
    opcode: Option<Val>,
    threw: Option<Val>,
    cuts: Vec<CutText>,
}
impl At {
    fn chosen(&self, all: &mut Formulas, what: Val) -> Option<Val> {
        let text = all.texts.text_of(what);
        let sum = all.texts.units(text).iter().fold(7usize, |sum, unit| (sum * 31 + usize::from(*unit)) % 9973);
        self.values.get(sum % (self.values.len() + 1)).copied()
    }
}
impl Moment for At {
    fn read(&mut self, all: &mut Formulas, _: Val, key: Val) -> Option<Val> {
        self.chosen(all, key)
    }
    fn variable(&mut self, all: &mut Formulas, name: u32) -> Option<Val> {
        self.chosen(all, Val::Text(name))
    }
    fn object(&mut self, all: &mut Formulas, name: u32) -> Option<Val> {
        self.chosen(all, Val::Text(name))
    }
    fn known(&self, f: F) -> Option<Val> {
        self.known.get(&f).copied()
    }
    fn result(&self, n: f64) -> Option<Val> {
        if n < 0.0 { None } else { self.values.get(n as usize).copied() }
    }
    fn is_code(&self, object: Val) -> bool {
        matches!(object, Val::Object(n) if n % 3 == 1)
    }
    fn cuts(&self) -> &[CutText] {
        &self.cuts
    }
    fn program(&self) -> Val {
        Val::Object(2)
    }
    fn pc(&self) -> f64 {
        self.numbers["pc"]
    }
    fn next(&self) -> Option<f64> {
        self.numbers.get("next").copied()
    }
    fn here(&self) -> Option<f64> {
        self.numbers.get("here").copied()
    }
    fn opcode(&self) -> Option<Val> {
        self.opcode
    }
    fn threw(&self) -> Option<Val> {
        self.threw
    }
}

fn answer(all: &mut Formulas, line: &str) -> Told<()> {
    let line = read(line)?;
    let f = formula(all, line.get("f").ok_or("no formula")?)?;
    let list = |name: &str| line.get(name).and_then(Json::list).unwrap_or(&[]);
    let beginning = all.word("abc");
    let mut at = At {
        cuts: (0..2).map(|n| CutText { id: n * 3, length: 5000, beginning }).collect(),
        numbers: HashMap::new(),
        values: list("values").iter().map(|one| value(all, one)).collect::<Told<_>>()?,
        known: HashMap::new(),
        opcode: line.get("opcode").map(|one| value(all, one)).transpose()?,
        threw: line.get("threw").map(|one| value(all, one)).transpose()?,
    };
    for name in ["pc", "next", "here"] {
        if let Some(Json::Number(n)) = line.get(name) {
            at.numbers.insert(name.into(), *n);
        }
    }
    for pair in list("known") {
        let Some([one, v]) = pair.list() else { return Err("known is no pair".into()) };
        let (one, v) = (formula(all, one)?, value(all, v)?);
        at.known.insert(one, v);
    }
    let v = all.evaluate(f, &mut at);
    println!("{}", written(all, v));
    println!("{}", all.text(f, &NoNames).unwrap_or_else(|| "too large".into()));
    println!("{} {} {}", all.size(f), all.is_whole(f), all.is_surely_number(f));
    Ok(())
}
fn main() -> ExitCode {
    let path = env::args().nth(1).unwrap_or_default();
    let done = fs::read_to_string(&path).map_err(|why| format!("{path}: {why}")).and_then(|text| {
        let mut all = Formulas::new();
        text.lines().try_for_each(|line| answer(&mut all, line))
    });
    match done {
        Ok(()) => ExitCode::SUCCESS,
        Err(why) => {
            eprintln!("{why}");
            ExitCode::FAILURE
        }
    }
}
