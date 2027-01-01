//! c1-compare formulas FILE: works out and writes the formulas of a file, for test/core-formula.test.js. Every line has
//! a formula and the moment at which it is asked about, and gets one with the value and one with the text.
//!
//! c1-compare regexp FILE: what a pattern finds, see searches.rs.
//!
//! c1-compare flow FILE: shortens the programs of a file, one in each line, for test/core-flow.test.js.
//!
//! c1-compare frames FILE: the same for the frames of calls, for test/core-frames.test.js.
//!
//! c1-compare loops FILE: the same for the loops inside of an instruction, see loops.rs.
//!
//! c1-compare explain FILE: the same for the meaning of the opcodes of a lifted VM, see lifts.rs.
//!
//! c1-compare keys FILE: what is known of keys and addresses, see keys.rs.
//!
//! c1-compare lift FILE: lifts the VMs of whole traces, see whole.rs.
//!
//! c1-compare instructions FILE: what each address of a program did, see nodes.rs.
//!
//! c1-compare same-code FILE: which functions are the same, see same_code.rs.
//!
//! c1-compare one-name FILE: the names that a lift has for one object, see one_name.rs.
//!
//! c1-compare written FILE: the instructions with their operands, also those that never ran, see written.rs.
//!
//! c1-compare called FILE: where functions of a program find their values when they begin, see called.rs.
//!
//! c1-compare frame-start FILE: what an interpreter began a program with, see frame_start.rs.
//!
//! c1-compare program FILE: the whole code of a program from its lift, see program.rs. `code`: from the trace on.
//!
//! c1-compare lines FILE: programs as lines of code, see lines.rs.
//!
//! c1-compare taint FILE: where values came from, see taint.rs.
//!
//! c1-compare algorithms FILE: names the known algorithms in the programs of a file, see algorithms.rs.
//!
//! c1-compare before FILE: what variables hold before a run, see before.rs.
//!
//! c1-compare cutting FILE: what the lift remembers between two steps, see cutting.rs.
//!
//! c1-compare in-text FILE: what the text of a script says of its functions, see in_text.rs.
//!
//! c1-compare states FILE: what a VM held at every step, see states.rs.
//!
//! c1-compare trees FILE: reads scripts, see trees.rs.
//!
//! c1-compare trial FILE: what a trial puts into a script, see trial.rs.
//!
//! c1-compare choice FILE: which place of a trace is a VM, see choices.rs.
//!
//! c1-compare more-ways FILE: the ways of more inputs in one program, see choices.rs.
//!
//! c1-compare tried FILE: a whole trial with the answers of its scripts, see tried.rs.
//!
//! c1-compare entry FILE: where another input can go into a script, see entry.rs.
//!
//! c1-compare view FILE: what C1 shows of a VM, see views.rs.
//!
//! c1-compare put FILE: who put the values into objects that a VM found there, see puts.rs.
//!
//! c1-compare around FILE: what the code around a VM sent of what it gave, see around.rs.
//!
//! c1-compare verdict FILE: whether a lift is one of a VM, see verdicts.rs. `left`: what its runs left behind.
//! `script`: its program as a script that runs by itself.
//!
//! What JSON cannot hold is an object with one name: `{"u": 0}` is undefined, `{"n": "-0"}` a number, `{"b": "5"}` a
//! BigInt, `{"o": 3}` an object, `{"x": 0}` a value that the recording did not keep.

mod algorithms;
mod around;
mod before;
mod called;
mod calls;
mod choices;
mod cutting;
mod entry;
mod frame_start;
mod held;
mod in_source;
mod in_text;
mod keys;
mod lifts;
mod lines;
mod loops;
mod nodes;
mod one_name;
mod pops;
mod program;
mod puts;
mod said;
mod same_code;
mod shown;
mod searches;
mod settled;
mod states;
mod taint;
mod trees;
mod tried;
mod trial;
mod verdicts;
mod views;
mod whole;
mod written;

use c1_core::flow::carried::{reached, Says};
use c1_core::flow::frames::{open_frames, Address, Found, Makes, Opened, Start};
use c1_core::flow::held::with_held;
use c1_core::flow::letters::pushes;
use c1_core::flow::live::interfaces;
use c1_core::flow::order::join;
use c1_core::flow::places::Places;
use c1_core::flow::structure::{structure, Code, Condition, Label};
use c1_core::flow::{Block, End, Function, Id, Last, Statement};
use c1_core::formula::evaluate::Moment;
use c1_core::formula::text::{quoted, NoNames};
use c1_core::formula::{Formulas, Item, F};
use c1_core::ir::json::{read_to, Json};
use c1_core::value::big::Big;
use c1_core::value::{number_of_text, text_of_number, CutText, Val};
use std::collections::{HashMap, HashSet};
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
                n if n % 3 == 0 => Val::Cut(n),
                n => Val::Object(n),
            },
            _ => return Err("an unknown value".into()),
        },
    }))
}
/// Formulas of real programs lie deeper than an IR may.
const DEEPEST: usize = 100_000;

fn formula(all: &mut Formulas, json: &Json) -> Told<F> {
    let Some([Json::Text(kind), items @ ..]) = json.list() else { return Err("a formula has no name".into()) };
    let items: Vec<Item> = items.iter().map(|one| item(all, one)).collect::<Told<_>>()?;
    Ok(all.make(kind.as_str().unwrap_or(""), &items))
}
fn value(all: &mut Formulas, json: &Json) -> Told<Val> {
    match item(all, json)? {
        Item::Value(v) => Ok(v),
        Item::BigInt(digits) => {
            let text = all.written(digits);
            let ten = Big::of_number(10.0).unwrap_or_default();
            let mut big = Big::default();
            for digit in text.chars().filter_map(|c| c.to_digit(10)) {
                big = big.times(&ten).plus(&Big::of_number(f64::from(digit)).unwrap_or_default());
            }
            Ok(all.texts.big(if text.starts_with('-') { big.negated() } else { big }))
        }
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
        Some(Val::Cut(n)) => format!("object {n}"),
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
        if n < 0.0 {
            None
        } else {
            self.values.get(n as usize).copied()
        }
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
    let line = read_to(line, DEEPEST)?;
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
/// The other way round: a formula as `formula` reads it
fn told(all: &mut Formulas, f: F) -> String {
    let mut out = format!("[{}", quoted(&name_of(all, all.kind(f).0)));
    for one in all.items(f).to_vec() {
        out.push(',');
        out += &part_of(all, one);
    }
    out + "]"
}
fn part_of(all: &mut Formulas, one: Item) -> String {
    match one {
        Item::Formula(part) => told(all, part),
        Item::BigInt(digits) => format!("{{\"b\":{}}}", quoted(all.texts.units(digits))),
        Item::Value(Val::Undefined) => "{\"u\":0}".into(),
        Item::Value(Val::Other) => "{\"x\":0}".into(),
        Item::Value(Val::Object(n)) => format!("{{\"o\":{n}}}"),
        Item::Value(Val::Number(n)) if !n.is_finite() || n == 0.0 && n.is_sign_negative() => {
            format!("{{\"n\":\"{}\"}}", written(all, Some(Val::Number(n))))
        }
        Item::Value(v) => written(all, Some(v)),
    }
}
fn name_of(all: &mut Formulas, text: u32) -> Vec<u16> {
    all.texts.units(text).to_vec()
}
fn list(all: &mut Formulas, formulas: &[F]) -> String {
    let all: Vec<String> = formulas.iter().map(|f| told(all, *f)).collect();
    format!("[{}]", all.join(","))
}

/// A program as test/core-flow.test.js writes it
struct Program {
    functions: Vec<Function>,
    statements: u32,
}
impl Program {
    fn id(all: &mut Formulas, json: Option<&Json>) -> Option<Id> {
        json.and_then(Json::text).map(|text| all.word(text))
    }
    fn made_of(json: &Json) -> Vec<f64> {
        let pcs = json.get("pcs").and_then(Json::list).unwrap_or(&[]);
        pcs.iter().filter_map(|pc| if let Json::Number(n) = pc { Some(*n) } else { None }).collect()
    }
    fn pc(json: &Json) -> f64 {
        if let Some(Json::Number(n)) = json.get("pc") { *n } else { 0.0 }
    }
    fn end(all: &mut Formulas, json: &Json) -> Told<End> {
        if let Some(test) = json.get("test") {
            let side = |name: &str| json.get(name).ok_or("a choice has one side");
            let (yes, no) = (side("yes")?, side("no")?);
            let (yes, no) = (Box::new(Self::end(all, yes)?), Box::new(Self::end(all, no)?));
            return Ok(End::Choice { test: formula(all, test)?, yes, no, made_of: Self::made_of(json) });
        }
        Ok(End::Last(Last {
            go: Self::id(all, json.get("go")),
            is_back: json.get("back").is_some(),
            returns: json.get("returns").map(|f| formula(all, f)).transpose()?,
            is_left: false,
            stop: json.get("stop").and_then(Json::text).map(str::to_owned),
            made_of: Self::made_of(json),
        }))
    }
    fn read(all: &mut Formulas, json: &Json) -> Told<Self> {
        let mut program = Program { functions: Vec::new(), statements: 0 };
        for one in json.get("functions").and_then(Json::list).unwrap_or(&[]) {
            let mut blocks = Vec::new();
            for b in one.get("blocks").and_then(Json::list).unwrap_or(&[]) {
                let mut body = Vec::new();
                for s in b.get("body").and_then(Json::list).unwrap_or(&[]) {
                    program.statements += 1;
                    body.push(Statement {
                        id: program.statements,
                        to: formula(all, s.get("to").ok_or("it writes nowhere")?)?,
                        f: formula(all, s.get("f").ok_or("it writes nothing")?)?,
                        is_kept: s.get("kept").is_some(),
                        is_wild: s.get("wild").is_some(),
                        runs: Self::id(all, s.get("fn")),
                        flag: s.get("flag").map(|f| formula(all, f)).transpose()?,
                        push: None,
                        pc: Self::pc(s),
                        is_popped: s.get("popped").is_some(),
                        made_of: Self::made_of(s),
                    });
                }
                let id = Self::id(all, b.get("id")).ok_or("a block has no name")?;
                let end = Self::end(all, b.get("end").ok_or("a block has no end")?)?;
                blocks.push(Block { id, pc: Self::pc(b), body, end });
            }
            let id = Self::id(all, one.get("id")).ok_or("a function has no name")?;
            let entry = Self::id(all, one.get("entry")).ok_or("a function has no beginning")?;
            program.functions.push(Function { id, entry, blocks });
        }
        Ok(program)
    }
    fn pcs(made_of: &[f64]) -> String {
        if made_of.is_empty() {
            String::new()
        } else {
            format!(",\"pcs\":{}", Self::addresses(made_of))
        }
    }
    fn told_code(all: &mut Formulas, list: &[Code], out: &mut String) {
        out.push('[');
        for (n, one) in list.iter().enumerate() {
            out.push_str(if n > 0 { "," } else { "" });
            match one {
                Code::Plain(s) => *out += &format!("{{\"plain\":{}}}", Self::told_statement(all, s)),
                Code::Choice { test, yes, no, made_of } => {
                    *out += &format!("{{\"test\":{},\"yes\":", told(all, *test));
                    Self::told_code(all, yes, out);
                    out.push_str(",\"no\":");
                    Self::told_code(all, no, out);
                    *out += &format!("{}}}", Self::pcs(made_of));
                }
                Code::Loop { body, label, condition, made_of } => {
                    out.push_str("{\"loop\":");
                    Self::told_code(all, body, out);
                    *out += &format!(",\"label\":{}", quoted(&name_of(all, *label)));
                    *out += &match condition {
                        Condition::None => String::new(),
                        Condition::While(f) => format!(",\"while\":{}", told(all, *f)),
                        Condition::Until(f) => format!(",\"until\":{}", told(all, *f)),
                    };
                    *out += &format!("{}}}", Self::pcs(made_of));
                }
                Code::Block { body, label } => {
                    out.push_str("{\"block\":");
                    Self::told_code(all, body, out);
                    *out += &format!(",\"label\":{}}}", Self::before(all, *label));
                }
                Code::Leave(Label::Before(id)) => *out += &format!("{{\"leave\":{}}}", Self::before(all, *id)),
                Code::Leave(Label::Loop(id)) => *out += &format!("{{\"leave\":{}}}", quoted(&name_of(all, *id))),
                Code::Again(id) => *out += &format!("{{\"again\":{}}}", quoted(&name_of(all, *id))),
                Code::Choose(id) => *out += &format!("{{\"choose\":{}}}", quoted(&name_of(all, *id))),
                Code::End(last) => *out += &Self::told_end(all, &End::Last(last.clone())),
                Code::Cases { entry, cases } => {
                    *out += &format!("{{\"entry\":{},\"cases\":[", quoted(&name_of(all, *entry)));
                    for (n, (id, list)) in cases.iter().enumerate() {
                        let comma = if n > 0 { "," } else { "" };
                        *out += &format!("{comma}{{\"id\":{},\"list\":", quoted(&name_of(all, *id)));
                        Self::told_code(all, list, out);
                        out.push('}');
                    }
                    out.push_str("]}");
                }
            }
        }
        out.push(']');
    }
    /// The label of the block in front of a block
    fn before(all: &mut Formulas, id: Id) -> String {
        let name: Vec<u16> = "to ".encode_utf16().chain(name_of(all, id)).collect();
        quoted(&name)
    }
    fn addresses(made_of: &[f64]) -> String {
        format!("[{}]", made_of.iter().map(|n| text_of_number(*n)).collect::<Vec<_>>().join(","))
    }
    fn told_end(all: &mut Formulas, end: &End) -> String {
        match end {
            End::Choice { test, yes, no, made_of } => {
                let (yes, no) = (Self::told_end(all, yes), Self::told_end(all, no));
                format!("{{\"test\":{},\"yes\":{yes},\"no\":{no}{}}}", told(all, *test), Self::pcs(made_of))
            }
            End::Last(last) => {
                let mut parts = Vec::new();
                parts.extend(last.go.map(|go| format!("\"go\":{}", quoted(&name_of(all, go)))));
                parts.extend(last.is_back.then(|| "\"back\":true".to_owned()));
                parts.extend(last.returns.map(|f| format!("\"returns\":{}", told(all, f))));
                parts.extend(last.stop.as_ref().map(|why| format!("\"stop\":{}", quoted(&why.encode_utf16().collect::<Vec<_>>()))));
                format!("{{{}{}}}", parts.join(","), Self::pcs(&last.made_of))
            }
        }
    }
    /// The address, if there is one: random programs of some tests have none.
    fn at(pc: f64) -> String {
        if pc == 0.0 {
            String::new()
        } else {
            format!(",\"pc\":{}", text_of_number(pc))
        }
    }
    fn told_statement(all: &mut Formulas, s: &Statement) -> String {
        let mut parts = vec![format!("\"to\":{},\"f\":{}", told(all, s.to), told(all, s.f))];
        parts.extend(s.is_kept.then(|| "\"kept\":true".to_owned()));
        parts.extend(s.is_wild.then(|| "\"wild\":true".to_owned()));
        parts.extend(s.runs.map(|id| format!("\"fn\":{}", quoted(&name_of(all, id)))));
        parts.extend(s.flag.map(|f| format!("\"flag\":{}", told(all, f))));
        parts.extend(s.push.map(|f| format!("\"push\":{}", told(all, f))));
        parts.extend(s.is_popped.then(|| "\"popped\":true".to_owned()));
        parts.push(format!("\"pcs\":{}{}", Self::addresses(&s.made_of), Self::at(s.pc)));
        format!("{{{}}}", parts.join(","))
    }
    fn told_body(all: &mut Formulas, body: &[Statement]) -> String {
        let body: Vec<String> = body.iter().map(|s| Self::told_statement(all, s)).collect();
        format!("[{}]", body.join(","))
    }
    fn told(all: &mut Formulas, functions: &[Function]) -> String {
        let mut out = Vec::new();
        for one in functions {
            let mut blocks = Vec::new();
            for b in &one.blocks {
                let (id, body) = (quoted(&name_of(all, b.id)), Self::told_body(all, &b.body));
                let end = Self::told_end(all, &b.end);
                blocks.push(format!("{{\"id\":{id},\"body\":{body},\"end\":{end}{}}}", Self::at(b.pc)));
            }
            out.push(format!("[{}]", blocks.join(",")));
        }
        format!("[{}]", out.join(","))
    }
}

/// What test/flow-programs.js knows of the program that its interpreter reads
struct Reads;
const CODE: [f64; 8] = [3.0, 1.0, 4.0, 1.0, 5.0, 9.0, 2.0, 6.0];
impl Says for Reads {
    fn read(&mut self, all: &mut Formulas, object: Val, key: Val) -> Option<Val> {
        let n = match (object, all.settled(key)) {
            (Val::Object(9), Val::Number(n)) => Some(n as usize).filter(|k| *k as f64 == n)?,
            (Val::Object(9), Val::Text(text)) => (0..CODE.len()).find(|n| all.is_word(text, &n.to_string()))?,
            _ => return None,
        };
        CODE.get(n).map(|n| Val::Number(*n))
    }
    fn variable(&mut self, _: &mut Formulas, _: u32) -> Option<Val> {
        None
    }
    fn object(&mut self, all: &mut Formulas, name: u32) -> Option<Val> {
        Some(Val::Object(9)).filter(|_| all.is_word(name, "code"))
    }
}

fn shortened(all: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let of = |name: &str| line.get(name).and_then(Json::list).unwrap_or(&[]);
    let Program { mut functions, mut statements } = Program::read(all, &line)?;
    let own = of("own").iter().map(|f| formula(all, f)).collect::<Told<HashSet<F>>>()?;
    let shared: HashSet<u32> = of("shared").iter().filter_map(Json::text).map(|name| all.word(name)).collect();
    let same = of("same").iter().map(|f| formula(all, f)).collect::<Told<HashSet<F>>>()?;
    let mut effects = Vec::new();
    for pair in of("effects") {
        let Some([to, f]) = pair.list() else { return Err("an effect is no pair".into()) };
        effects.push((formula(all, to)?, formula(all, f)?));
    }
    let main = all.word("main");
    let mut places = Places::new(all, own, shared, Box::new(move |_, a, b| same.contains(&a) && same.contains(&b)));
    places.see(functions.iter().flat_map(|one| &one.blocks).flat_map(|b| &b.body));
    let mut helpers = 100;
    let order = places.in_order(&effects, &mut |all| {
        helpers += 1;
        let name = all.word(&format!("t{helpers}"));
        all.make("var", &[Item::Value(Val::Text(name))])
    });
    for one in &mut functions {
        one.blocks = join(std::mem::take(&mut one.blocks), one.entry);
    }
    let takes = HashMap::new();
    let mut once = functions.clone();
    places.shorten(&mut once, main, &takes);
    let first = Program::told(places.all, &once);
    let given = of("given").iter().map(|pair| match pair.list() {
        Some([to, f]) => Ok((formula(places.all, to)?, formula(places.all, f)?)),
        _ => Err("what is given is no pair".to_owned()),
    });
    let mut constants = HashMap::new();
    for pair in given.collect::<Told<Vec<_>>>()? {
        if let Some(Item::Value(v)) = places.all.value(pair.1) {
            constants.insert(pair.0, v);
        }
    }
    let mut held = Vec::new();
    for one in once {
        let Some(known) = with_held(places.all, &one.blocks, &constants) else {
            held.push("null".to_owned());
            continue;
        };
        let orders = [(known.is_mixed_first, "\"^*\""), (known.is_multiplied_first, "\"*^\"")];
        let orders: Vec<&str> = orders.into_iter().filter(|(is_there, _)| *is_there).map(|(_, name)| name).collect();
        let blocks = Program::told(places.all, &[Function { blocks: known.blocks, ..one }]);
        held.push(format!("{{\"blocks\":{blocks},\"orders\":[{}]}}", orders.join(",")));
    }
    let held = held.join(",");
    let mut next = || {
        statements += 1;
        statements
    };
    let live = places.shortest(&mut functions, main, &takes, &mut next);
    let faces = interfaces(&mut places, &functions, main);
    let went = places.drop_unseen(&mut functions, Some(&HashSet::new()), &live);
    let last = Program::told(places.all, &functions);
    let evaluated = of("evaluated").iter().filter_map(Json::text).map(|text| places.all.word(text)).collect();
    let mut again = |places: &mut Places, some: &mut [Function]| places.shortest(some, main, &takes, &mut next);
    let begins = places.join_letters(&mut functions, live.clone(), &evaluated, &mut again);
    let joined = Program::told(places.all, &functions);
    let mut pushed = functions.clone();
    for b in pushed.iter_mut().flat_map(|one| &mut one.blocks) {
        b.body = pushes(&mut places, &b.body);
    }
    let pushed = Program::told(places.all, &pushed);
    for one in &mut functions {
        if places.run_loops(&mut one.blocks, &mut next) {
            one.blocks = join(reached(std::mem::take(&mut one.blocks), one.entry), one.entry);
        }
    }
    let run = Program::told(places.all, &functions);
    for one in &mut functions {
        let first = [("r2", 2.0), ("t1", 4.0)].map(|(name, n)| (places.all.word(name), Val::Number(n)));
        let first = if one.id == main { HashMap::from(first) } else { HashMap::new() };
        if places.carry_numbers(&mut one.blocks, one.entry, &mut Reads, first) {
            one.blocks = join(reached(std::mem::take(&mut one.blocks), one.entry), one.entry);
        }
    }
    let all = places.all;
    let order: Vec<String> = order.iter().map(|e| list(all, &[e.to, e.f])).collect();
    let faces: Vec<String> =
        faces.iter().map(|one| format!("[{},{}]", list(all, &one.takes), list(all, &one.gives))).collect();
    let carried = Program::told(all, &functions);
    let mut nested = Vec::new();
    for one in functions {
        let code = structure(all, one.blocks, one.entry, &mut |_, _| None);
        let mut out = String::new();
        Program::told_code(all, &code, &mut out);
        nested.push(out);
    }
    let (order, faces) = (order.join(","), faces.join(","));
    let (live, begins) = (list(all, &live), list(all, &begins));
    print!("{{\"held\":[{held}],\"order\":[{order}],\"first\":{first},\"live\":{live},\"faces\":[{faces}],\"went\":{went},");
    print!("\"last\":{last},\"begins\":{begins},\"joined\":{joined},\"pushed\":{pushed},");
    println!("\"run\":{run},\"carried\":{carried},\"nested\":[{}]}}", nested.join(","));
    Ok(())
}

/// What the interpreter of test/frame-programs.js began with: `variables`, `entries` of its objects, `objects` by their
/// name, `maps`, `inside` with what can be found from an object, and `shared` variables
struct Began {
    variables: HashMap<u32, Found>,
    entries: HashMap<(u32, u32), Found>,
    objects: HashMap<u32, u32>,
    maps: HashSet<u32>,
    inside: HashMap<u32, Vec<u32>>,
    shared: HashSet<u32>,
    /// The text of a number
    texts: HashMap<u64, u32>,
}
impl Began {
    fn found(all: &mut Formulas, json: &Json) -> Told<Found> {
        let is = |name: &str| json.get(name).is_some();
        Ok(Found {
            object: json.get("list").and_then(Json::count).map(|n| n as u32),
            is_taken: is("isTaken"),
            value: json.get("value").map(|v| value(all, v)).transpose()?,
            is_said: is("isSaid"),
            is_sure: is("isSure"),
            is_given: is("isGiven"),
        })
    }
    fn read(all: &mut Formulas, json: &Json) -> Told<Self> {
        let of = |name: &str| json.get(name).and_then(Json::list).unwrap_or(&[]);
        let number = |json: Option<&Json>| json.and_then(Json::count).map(|n| n as u32).ok_or("no number".to_owned());
        let mut began = Began {
            variables: HashMap::new(),
            entries: HashMap::new(),
            objects: HashMap::new(),
            maps: of("maps").iter().map(|n| number(Some(n))).collect::<Told<_>>()?,
            inside: HashMap::new(),
            shared: of("shared").iter().filter_map(Json::text).map(|name| all.word(name)).collect(),
            texts: HashMap::new(),
        };
        for one in of("variables") {
            let name = one.get("name").and_then(Json::text).ok_or("a variable has no name")?;
            let (name, found) = (all.word(name), Self::found(all, one)?);
            began.variables.insert(name, found);
        }
        for one in of("entries") {
            let key = one.get("key").and_then(Json::text).ok_or("an entry has no key")?;
            let (key, found) = (all.word(key), Self::found(all, one)?);
            began.entries.insert((number(one.get("object"))?, key), found);
        }
        for one in of("objects") {
            let name = one.get("name").and_then(Json::text).ok_or("an object has no name")?;
            began.objects.insert(all.word(name), number(one.get("object"))?);
        }
        for one in of("inside") {
            let those = one.get("objects").and_then(Json::list).unwrap_or(&[]);
            let those = those.iter().map(|n| number(Some(n))).collect::<Told<_>>()?;
            began.inside.insert(number(one.get("object"))?, those);
        }
        let keys: Vec<u32> = began.entries.keys().map(|(_, key)| *key).collect();
        for key in keys {
            let text = String::from_utf16_lossy(all.texts.units(key));
            if let Some(n) = text.parse::<f64>().ok().filter(|n| text_of_number(*n) == text) {
                began.texts.insert(n.to_bits(), key);
            }
        }
        Ok(began)
    }
}
impl Start for Began {
    fn variable(&mut self, _: &mut Formulas, name: u32) -> Option<Found> {
        self.variables.get(&name).copied()
    }
    fn entry(&mut self, _: &mut Formulas, object: u32, key: Val) -> Option<Found> {
        let key = match key {
            Val::Text(text) => text,
            Val::Number(n) => *self.texts.get(&n.to_bits())?,
            _ => return None,
        };
        self.entries.get(&(object, key)).copied()
    }
    fn object(&mut self, _: &mut Formulas, name: u32) -> Option<u32> {
        self.objects.get(&name).copied()
    }
    fn reached_from(&mut self, _: &mut Formulas, object: u32) -> Vec<u32> {
        let inside = self.inside.get(&object).into_iter().flatten().copied();
        [object].into_iter().chain(inside).collect()
    }
    fn is_map(&mut self, object: u32) -> bool {
        self.maps.contains(&object)
    }
    fn is_shared(&self, name: u32) -> bool {
        self.shared.contains(&name)
    }
}

fn opened(all: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let Program { functions, mut statements } = Program::read(all, &line)?;
    let mut start = Began::read(all, line.get("start").ok_or("no beginning")?)?;
    let mut helpers = 99;
    let mut helper = |all: &mut Formulas| {
        helpers += 1;
        let name = all.word(&format!("t{helpers}"));
        all.make("var", &[Item::Value(Val::Text(name))])
    };
    let mut id = || {
        statements += 1;
        statements
    };
    let (main, mut work) = (all.word("main"), 0);
    let name = |all: &mut Formulas, id: u32| {
        let text = String::from_utf16_lossy(all.texts.units(id));
        let plain: String = text.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '_' }).collect();
        all.word(&format!("f{plain}"))
    };
    let mut makes = Makes { helper: &mut helper, id: &mut id, name: &name };
    let found = open_frames(all, &functions, main, &mut start, &mut makes, &mut work);
    let Some(Opened { functions, takes, own, begins, taken, addresses }) = found else {
        println!("null");
        return Ok(());
    };
    let mut names = Vec::new();
    for one in &functions {
        let takes = takes.get(&one.id).map_or("null".to_owned(), |takes| list(all, takes));
        names.push(format!("[{},{takes}]", quoted(&name_of(all, one.id))));
    }
    let begins: Vec<String> =
        begins.into_iter().map(|(name, f)| format!("[{},{}]", quoted(&name_of(all, name)), told(all, f))).collect();
    let taken: Vec<String> = taken.iter().map(|text| quoted(&text.encode_utf16().collect::<Vec<u16>>())).collect();
    let mut places = Vec::new();
    for one in addresses {
        places.push(match one {
            Address::Variable(name) => quoted(&name_of(all, name)),
            Address::Entry(object, key) => format!("[{object},{}]", told(all, key)),
        });
    }
    let (bodies, own) = (Program::told(all, &functions), list(all, &own));
    let (names, begins) = (names.join(","), begins.join(","));
    let (taken, places) = (taken.join(","), places.join(","));
    print!("{{\"bodies\":{bodies},\"takes\":[{names}],\"own\":{own},\"begins\":[{begins}],");
    println!("\"taken\":[{taken}],\"addresses\":[{places}]}}");
    Ok(())
}

fn main() -> ExitCode {
    // What is compared with the JavaScript has its faults. Only a test of a repair asks for the repairs.
    if env::var_os("C1_REPAIRED").is_none() {
        c1_core::repairs::switch_off();
    }
    let mut given = env::args().skip(1);
    let (what, path) = (given.next().unwrap_or_default(), given.next().unwrap_or_default());
    let one = match what.as_str() {
        "formulas" => answer,
        "flow" => shortened,
        "frames" => opened,
        "in-source" => in_source::told_all,
        "loops" => loops::unrolled,
        "explain" => lifts::explained,
        "view" => views::told_all,
        "put" => puts::told_all,
        "around" => around::told_all,
        "before" => before::told_all,
        "calls" => calls::told_all,
        "most-read" => calls::told_most_read,
        "same-handlers" => calls::told_handlers,
        "step-programs" => calls::told_programs,
        "unwatched" => calls::told_unwatched,
        "cutting" => cutting::told,
        "keys" => keys::told,
        "states" => states::told,
        "lift" => whole::told_all,
        "source" => whole::told_source,
        "verdict" => verdicts::told_all,
        "left" => verdicts::told_left,
        "script" => verdicts::told_scripts,
        "in-text" => in_text::told_all,
        "instructions" => nodes::told_all,
        "one-name" => one_name::told_all,
        "regexp" => searches::searched,
        "algorithms" => algorithms::named,
        "pops" => pops::told_all,
        "called" => called::told_all,
        "frame-start" => frame_start::told_all,
        "lines" => lines::told_all,
        "program" => program::told_all,
        "code" => program::told_code,
        "functions" => program::told_functions,
        "said" => said::told_all,
        "same-code" => same_code::told_all,
        "settled" => settled::told_all,
        "taint" => taint::told_all,
        "scope" => trees::told_scopes_of_one,
        "scopes" => trees::told_scopes,
        "tree" => trees::told_one,
        "entry" => entry::told_all,
        "trees" => trees::told_all,
        "trial" => trial::told_all,
        "choice" => choices::told_all,
        "more-ways" => choices::told_wider,
        "tried" => tried::told_all,
        "on-recorded" => tried::told_on_recorded,
        "made-up" => tried::told_made_up,
        "shown" => shown::told_all,
        "like" => shown::told_like,
        "written" => written::told_all,
        _ => {
            eprintln!(
                "c1-compare before|calls|choice|formulas|flow|frames|in-source|in-text|loops|explain|keys|instructions|\
                 lift|more-ways|most-read|on-recorded|one-name|regexp|algorithms|pops|said|same-code|same-handlers|scope|scopes|\
                 settled|source|states|step-programs|taint|tree|trees|trial|tried|unwatched|written FILE"
            );
            return ExitCode::FAILURE;
        }
    };
    let done = fs::read_to_string(&path).map_err(|why| format!("{path}: {why}")).and_then(|text| {
        let work = || {
            let mut all = Formulas::new();
            text.lines().try_for_each(|line| one(&mut all, line))
        };
        c1_core::deep(work).map_err(|why| why.to_string())?
    });
    match done {
        Ok(()) => ExitCode::SUCCESS,
        Err(why) => {
            eprintln!("{why}");
            ExitCode::FAILURE
        }
    }
}
