//! A file of the IR, read into functions and blocks. What has the wrong form is refused here, and `check` asks whether
//! the parts fit together.

use super::json::{read, Json, Text};
use super::operations::{version, Operation, Operations};
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, Read as _};

/// What is wrong, in which line, and which rule of docs/IR.md says so
#[derive(Clone, Debug, PartialEq)]
pub struct Fault {
    pub line: usize,
    pub rule: u8,
    pub what: String,
}
type Read<T> = Result<T, (u8, String)>;
fn wrong<T>(rule: u8, what: impl Into<String>) -> Read<T> {
    Err((rule, what.into()))
}

/// Rule 12: the most that is read, in bytes
pub struct Limits {
    pub file: u64,
    pub line: u64,
}
impl Default for Limits {
    fn default() -> Self {
        Self { file: 256 << 20, line: 4 << 20 }
    }
}

/// The number of a value in its function
pub type Value = u32;
#[derive(Clone, Debug, PartialEq)]
pub enum Argument {
    Value(Value),
    Number(f64),
    Text(Text),
    BigInt(String),
    Boolean(bool),
    Null,
    Undefined,
    Symbol(String),
    /// An object of the language, and the assumption that nobody has replaced it
    Global(String, String),
    Hole,
    Spread(Value),
}
#[derive(Clone, Copy)]
pub enum Does {
    Known(&'static Operation),
    /// From a later version, or with a mark from one. It counts as something that can do anything.
    Unknown,
}
pub struct Step {
    pub does: Does,
    pub name: String,
    pub out: Vec<Value>,
    pub args: Vec<Argument>,
    pub marks: Vec<(String, Json)>,
    pub calm: Option<String>,
    pub sure: Option<String>,
}
impl Step {
    pub fn mark(&self, name: &str) -> Option<&Json> {
        self.marks.iter().find(|(mark, _)| mark == name).map(|(_, value)| value)
    }
}
pub struct Edge {
    /// As the evidence names it, without its block: `to`, `yes`, `cases/0`, `caught`
    pub name: String,
    pub to: u32,
    pub gives: Vec<Argument>,
    /// What a case of a `switch` asks for
    pub is: Option<Json>,
}
pub struct Block {
    pub line: usize,
    pub id: u32,
    pub takes: Vec<Value>,
    pub caught: Option<Edge>,
    pub does: Vec<Step>,
    pub end: Step,
    pub ways: Vec<Edge>,
}
#[derive(Default)]
pub struct Evidence {
    pub line: usize,
    pub state: Option<String>,
    pub values: HashMap<String, Json>,
    pub ways: HashMap<String, u64>,
    pub assumes: HashMap<String, Json>,
}
pub struct Function {
    pub line: usize,
    pub kind: String,
    pub name: Text,
    pub length: u64,
    pub is_strict: bool,
    pub receives: Vec<Value>,
    pub this: Option<Value>,
    pub itself: Option<Value>,
    pub new_target: Option<Value>,
    pub captures: Vec<Value>,
    pub blocks: Vec<Block>,
    pub evidence: Evidence,
}
impl Function {
    /// The values that are there before its first block
    pub fn given(&self) -> impl Iterator<Item = &Value> {
        let more = [&self.this, &self.itself, &self.new_target].into_iter().flatten();
        self.receives.iter().chain(more).chain(&self.captures)
    }
}
pub struct Program {
    pub is_whole: bool,
    pub missing: Vec<String>,
    pub begins: u32,
    pub inputs: HashSet<String>,
    pub functions: HashMap<u32, Function>,
}

const KINDS: [&str; 9] =
    ["script", "module", "plain", "arrow", "method", "class", "generator", "async", "async generator"];
const INPUTS: [&str; 9] =
    ["argument", "browser", "clock", "random", "network", "storage", "message", "person", "unknown"];
const STATES: [&str; 5] = ["checked", "fits", "differs", "open", "none"];
const SYMBOLS: [&str; 15] = [
    "asyncDispose",
    "asyncIterator",
    "dispose",
    "hasInstance",
    "isConcatSpreadable",
    "iterator",
    "match",
    "matchAll",
    "replace",
    "search",
    "species",
    "split",
    "toPrimitive",
    "toStringTag",
    "unscopables",
];

/// The number behind the letter of a name. "v07" is none, so that each thing has one name only.
pub fn number(name: &str, letter: char) -> Option<u32> {
    let digits = name.strip_prefix(letter)?;
    let is_plain = digits == "0" || !digits.starts_with('0') && digits.bytes().all(|byte| byte.is_ascii_digit());
    digits.parse().ok().filter(|_| is_plain)
}
fn named(of: &Json, field: &str, letter: char) -> Read<u32> {
    let name = of.get(field).and_then(Json::text).and_then(|name| number(name, letter));
    name.ok_or_else(|| (2, format!("`{field}` is no name with {letter}")))
}
fn values(of: &Json, field: &str) -> Read<Vec<Value>> {
    let all = of.get(field).and_then(Json::list).ok_or_else(|| (3, format!("`{field}` is no list")))?;
    let one = |value: &Json| value.text().and_then(|name| number(name, 'v'));
    let one = |value| one(value).ok_or_else(|| (2, format!("`{field}` holds something that is no value")));
    all.iter().map(one).collect()
}
fn one_of(of: &Json, field: &str, all: &[&str]) -> Read<String> {
    match of.get(field).and_then(Json::text).filter(|text| all.contains(text)) {
        Some(text) => Ok(text.to_owned()),
        None => wrong(3, format!("`{field}` has to be one of: {}", all.join(", "))),
    }
}

struct Reader {
    operations: &'static Operations,
    /// It was written by a later version, so what is not known here is no fault
    is_newer: bool,
}

pub fn program(file: impl BufRead, limits: &Limits) -> Result<Program, Fault> {
    let mut file = file.take(limits.file + 1);
    let mut read_bytes = 0;
    let mut reader = Reader { operations: Operations::get(), is_newer: false };
    let mut program: Option<Program> = None;
    let mut line = Vec::new();
    let mut last = None;
    for at in 1.. {
        let fault = |(rule, what)| Fault { line: at, rule, what };
        line.clear();
        let length = (&mut file).take(limits.line + 1).read_until(b'\n', &mut line);
        let length = length.map_err(|why| fault((12, why.to_string())))? as u64;
        read_bytes += length;
        if length > limits.line || read_bytes > limits.file {
            return Err(fault((12, "the file or this line is longer than allowed".into())));
        }
        if length == 0 {
            break;
        }
        let text = std::str::from_utf8(&line).map_err(|_| fault((12, "this is no UTF-8".into())))?;
        let json = read(text).map_err(|why| fault((12, why)))?;
        match &mut program {
            None => program = Some(reader.header(&json).map_err(fault)?),
            Some(program) => reader.line(program, &json, at, &mut last).map_err(fault)?,
        }
    }
    program.ok_or(Fault { line: 1, rule: 1, what: "the file is empty".into() })
}

impl Reader {
    /// Nothing else may be there, so that a field with a wrong name is noticed
    fn only(&self, of: &Json, names: &[&str]) -> Read<()> {
        match of.fields().iter().find(|(name, _)| !names.contains(&name.as_str())) {
            Some((name, _)) if !self.is_newer => wrong(3, format!("`{name}` is not known here")),
            _ => Ok(()),
        }
    }
    fn header(&mut self, json: &Json) -> Read<Program> {
        let given = json.get("c1ir").and_then(Json::text).and_then(version);
        let Some(given) = given else { return wrong(1, "the first line has to begin with the version, `c1ir`") };
        if given.0 != self.operations.version.0 {
            return wrong(1, format!("version {}.{} is not known", given.0, given.1));
        }
        self.is_newer = given > self.operations.version;
        self.only(json, &["c1ir", "language", "begins", "scripts", "recordings", "whole", "missing"])?;
        if json.get("language").and_then(Json::text) != Some("js") {
            return wrong(1, "the language has to be js");
        }
        let missing = json.get("missing").and_then(Json::list).unwrap_or(&[]).iter();
        let missing: Option<Vec<String>> = missing.map(|what| what.text().map(str::to_owned)).collect();
        let (Some(missing), Some(Json::Bool(is_whole))) = (missing, json.get("whole")) else {
            return wrong(10, "`whole` is a yes or no, and `missing` a list of texts");
        };
        if *is_whole != missing.is_empty() {
            return wrong(10, "either it is `whole`, or `missing` says what is not there");
        }
        let begins = named(json, "begins", 'f')?;
        let (inputs, functions) = (HashSet::new(), HashMap::new());
        Ok(Program { is_whole: *is_whole, missing, begins, inputs, functions })
    }
    fn line(&self, program: &mut Program, json: &Json, at: usize, last: &mut Option<u32>) -> Read<()> {
        match json.fields().first().map(|(name, _)| name.as_str()) {
            Some("input") => {
                self.only(json, &["input", "kind", "what"])?;
                let name = format!("i{}", named(json, "input", 'i')?);
                one_of(json, "kind", &INPUTS)?;
                if json.get("what").and_then(Json::text).is_none() {
                    return wrong(3, "`what` says what came in");
                }
                if !program.inputs.insert(name) {
                    return wrong(2, "this input is there twice");
                }
            }
            Some("function") => {
                let id = named(json, "function", 'f')?;
                if program.functions.insert(id, self.function(json, at)?).is_some() {
                    return wrong(2, "this function is there twice");
                }
                *last = Some(id);
            }
            Some("block") => {
                let of = named(json, "of", 'f')?;
                let function = program.functions.get_mut(&of).filter(|_| *last == Some(of));
                let Some(function) = function else { return wrong(2, "a block stands behind its function") };
                function.blocks.push(self.block(json, at)?);
            }
            Some("evidence") => {
                let of = named(json, "evidence", 'f')?;
                let Some(function) = program.functions.get_mut(&of) else {
                    return wrong(2, format!("f{of} does not stand before its evidence"));
                };
                self.evidence(&mut function.evidence, json, at)?;
            }
            Some("origin" | "machine") => {}
            _ if self.is_newer => {}
            _ => return wrong(3, "nobody knows this kind of line"),
        }
        Ok(())
    }
    fn function(&self, json: &Json, line: usize) -> Read<Function> {
        let names = ["function", "kind", "name", "length", "strict", "receives", "this", "itself", "new_target"];
        self.only(json, &[&names[..], &["captures"]].concat())?;
        let one = |name| match json.get(name) {
            None | Some(Json::Null) => Ok(None),
            Some(_) => named(json, name, 'v').map(Some),
        };
        let (name, length, strict) = (json.get("name"), json.get("length"), json.get("strict"));
        let (Some(Json::Text(name)), Some(length), Some(Json::Bool(is_strict))) =
            (name, length.and_then(Json::count), strict)
        else {
            return wrong(3, "a function has a `name`, a `length`, and `strict` as a yes or no");
        };
        Ok(Function {
            line,
            kind: one_of(json, "kind", &KINDS)?,
            name: name.clone(),
            length,
            is_strict: *is_strict,
            receives: values(json, "receives")?,
            this: one("this")?,
            itself: one("itself")?,
            new_target: one("new_target")?,
            captures: values(json, "captures")?,
            blocks: Vec::new(),
            evidence: Evidence::default(),
        })
    }
    fn block(&self, json: &Json, line: usize) -> Read<Block> {
        self.only(json, &["block", "of", "takes", "caught", "does", "end"])?;
        let steps = json.get("does").and_then(Json::list).ok_or((3, "`does` is no list".to_owned()))?;
        let does = steps.iter().enumerate().map(|(n, step)| {
            let read = self.step(step, false);
            read.map_err(|(rule, what)| (rule, format!("step {n}: {what}")))
        });
        let end = json.get("end").ok_or((6, "a block has one `end`".to_owned()))?;
        let caught = json.get("caught").filter(|caught| **caught != Json::Null);
        Ok(Block {
            line,
            id: named(json, "block", 'b')?,
            takes: values(json, "takes")?,
            caught: caught.map(|caught| self.edge(caught, "caught".into())).transpose()?,
            does: does.collect::<Read<_>>()?,
            end: self.step(end, true).map_err(|(rule, what)| (rule, format!("end: {what}")))?,
            ways: self.ways(end)?,
        })
    }
    fn edge(&self, json: &Json, name: String) -> Read<Edge> {
        self.only(json, &["to", "gives", "is"])?;
        let gives = json.get("gives").and_then(Json::list).ok_or((3, "`gives` is no list".to_owned()))?;
        let gives = gives.iter().map(|one| self.argument(one)).collect::<Read<_>>()?;
        Ok(Edge { name, to: named(json, "to", 'b')?, gives, is: json.get("is").cloned() })
    }
    /// The ways out of a block, as the table has them for its end
    fn ways(&self, end: &Json) -> Read<Vec<Edge>> {
        let operation = end.get("op").and_then(Json::text).and_then(|name| self.operations.ends.get(name));
        let Some(operation) = operation else { return wrong(6, "a block ends in one of the ends of the table") };
        let mut out = Vec::new();
        for way in &operation.ways {
            let name = way.trim_end_matches(['?', '*']);
            match end.get(name) {
                Some(Json::List(all)) if way.ends_with('*') => {
                    for (n, one) in all.iter().enumerate() {
                        // What a case asks for is a number or a text, and none is there twice
                        let is = one.get("is");
                        let is_new = !all[..n].iter().any(|before| before.get("is") == is);
                        if !is_new || !matches!(is, Some(Json::Number(_) | Json::Text(_))) {
                            return wrong(3, format!("end: case {n} needs a number or a text of its own in `is`"));
                        }
                        out.push(self.edge(one, format!("{name}/{n}"))?);
                    }
                }
                Some(one) if !way.ends_with('*') => out.push(self.edge(one, name.to_owned())?),
                None if way.ends_with('?') => {}
                _ => return wrong(6, format!("end: the way `{name}` is missing")),
            }
        }
        Ok(out)
    }
    fn step(&self, json: &Json, is_end: bool) -> Read<Step> {
        let Some(name) = json.get("op").and_then(Json::text) else { return wrong(3, "`op` is missing") };
        let table = if is_end { &self.operations.ends } else { &self.operations.all };
        let args = json.get("args").and_then(Json::list).ok_or((3, format!("{name}: `args` is no list")))?;
        let reason = |mark: &str| json.get(mark).map(|_| named(json, mark, 'a').map(|n| format!("a{n}"))).transpose();
        let mut step = Step {
            does: Does::Unknown,
            name: name.to_owned(),
            out: match json.get("v") {
                None => Vec::new(),
                Some(Json::List(_)) => values(json, "v")?,
                Some(_) => vec![named(json, "v", 'v')?],
            },
            args: args.iter().map(|one| self.argument(one)).collect::<Read<_>>()?,
            marks: Vec::new(),
            calm: reason("calm")?,
            sure: reason("sure")?,
        };
        let Some(operation) = table.get(name) else {
            return match (is_end, self.is_newer) {
                (true, _) => wrong(6, format!("{name} is no end of a block")),
                (false, true) => Ok(step),
                (false, false) => wrong(3, format!("{name} is no operation")),
            };
        };
        step.does = Does::Known(operation);
        let ways = |name: &str| operation.ways.iter().any(|way| way.trim_end_matches(['?', '*']) == name);
        for (mark, value) in json.fields() {
            if ["v", "op", "args", "calm", "sure"].contains(&mark.as_str()) || is_end && ways(mark) {
                continue;
            }
            match operation.marks.iter().find(|(name, _)| name == mark) {
                Some((_, allowed)) if allowed.is_empty() || allowed.contains(value) => {
                    step.marks.push((mark.clone(), value.clone()));
                }
                None | Some(_) if self.is_newer => step.does = Does::Unknown,
                None => return wrong(3, format!("{name} has no mark `{mark}`")),
                Some(_) => return wrong(3, format!("{name}: `{mark}` has a value that is not in the table")),
            }
        }
        if let Does::Known(operation) = step.does {
            Self::fits(&step, operation)?;
        }
        Ok(step)
    }
    /// Rules 3 and 11: whether a step has what the table asks for
    fn fits(step: &Step, operation: &Operation) -> Read<()> {
        let (name, count) = (&step.name, step.args.len());
        if count < operation.least || operation.most.is_some_and(|most| count > most) {
            return wrong(3, format!("{name} does not take {count} arguments"));
        }
        if step.out.len() != operation.out {
            return wrong(3, format!("{name} gives {} values and not {}", operation.out, step.out.len()));
        }
        if let Some(mark) = operation.needs.iter().find(|mark| step.mark(mark).is_none()) {
            return wrong(3, format!("{name} needs the mark `{mark}`"));
        }
        if step.calm.is_some() && !operation.can_be_calm {
            return wrong(7, format!("{name} cannot be `calm`"));
        }
        if step.sure.is_some() && !operation.throws {
            return wrong(7, format!("{name} throws nothing, so there is nothing to be `sure` of"));
        }
        for (n, one) in step.args.iter().enumerate() {
            let is_right = match one {
                Argument::Hole => name == "array",
                Argument::Spread(_) => n >= 2 && n + 1 == count && (name == "call" || name == "construct"),
                _ => true,
            };
            if !is_right {
                return wrong(11, format!("{name}: argument {n} cannot be a hole or a spread"));
            }
        }
        Ok(())
    }
    fn argument(&self, json: &Json) -> Read<Argument> {
        if let Some(value) = json.text() {
            let value = number(value, 'v').ok_or_else(|| (2, format!("{value:?} is no name of a value")));
            return value.map(Argument::Value);
        }
        let [(kind, value), rest @ ..] = json.fields() else { return wrong(3, "an argument is a value or a constant") };
        if !rest.is_empty() && !(kind == "global" && rest.len() == 1) {
            return wrong(3, "a constant has one field");
        }
        let text = value.text();
        let is_marker = value.count() == Some(0);
        let argument = match (kind.as_str(), value) {
            // JSON has a -0 of its own, which many readers lose
            ("number", Json::Number(n)) if *n != 0.0 || n.is_sign_positive() => Some(Argument::Number(*n)),
            ("number", _) => match text {
                Some("NaN") => Some(f64::NAN),
                Some("Infinity") => Some(f64::INFINITY),
                Some("-Infinity") => Some(f64::NEG_INFINITY),
                Some("-0") => Some(-0.0),
                _ => None,
            }
            .map(Argument::Number),
            ("text", Json::Text(text)) => Some(Argument::Text(text.clone())),
            ("bigint", _) => text.filter(|text| is_whole(text)).map(|text| Argument::BigInt(text.to_owned())),
            ("boolean", Json::Bool(is)) => Some(Argument::Boolean(*is)),
            ("null", _) if is_marker => Some(Argument::Null),
            ("undefined", _) if is_marker => Some(Argument::Undefined),
            ("hole", _) if is_marker => Some(Argument::Hole),
            ("symbol", _) => text.filter(|text| SYMBOLS.contains(text)).map(|text| Argument::Symbol(text.to_owned())),
            ("spread", _) => text.and_then(|name| number(name, 'v')).map(Argument::Spread),
            ("global", _) => match (text, named(json, "sure", 'a')) {
                (Some(text), Ok(sure)) => Some(Argument::Global(text.to_owned(), format!("a{sure}"))),
                _ => return wrong(7, "a `global` names in `sure` why nobody has replaced it"),
            },
            _ => None,
        };
        argument.ok_or_else(|| (3, format!("this is no constant of the kind `{kind}`")))
    }
    /// A long one can stand in several lines, which add up.
    fn evidence(&self, to: &mut Evidence, json: &Json, line: usize) -> Read<()> {
        self.only(json, &["evidence", "state", "ran", "values", "ways", "assumes"])?;
        if to.line == 0 {
            to.line = line;
        }
        if json.get("state").is_some() && to.state.replace(one_of(json, "state", &STATES)?).is_some() {
            return wrong(2, "`state` is there twice");
        }
        let fields = |name| json.get(name).map(Json::fields).unwrap_or(&[]).iter();
        for (name, of) in fields("values") {
            if to.values.insert(name.clone(), of.clone()).is_some() {
                return wrong(2, format!("the evidence of {name} is there twice"));
            }
        }
        for (name, count) in fields("ways") {
            let Some(count) = count.count() else { return wrong(8, format!("{name} has no count")) };
            if to.ways.insert(name.clone(), count).is_some() {
                return wrong(2, format!("{name} is counted twice"));
            }
        }
        for (name, why) in fields("assumes") {
            let is_new = number(name, 'a').is_some() && to.assumes.insert(name.clone(), why.clone()).is_none();
            if !is_new || why.get("why").and_then(Json::text).is_none() {
                return wrong(7, format!("{name} needs a name of its own, and a `why`"));
            }
            one_of(why, "kind", &["proved", "seen", "said"])?;
        }
        Ok(())
    }
}
fn is_whole(text: &str) -> bool {
    let digits = text.strip_prefix('-').unwrap_or(text);
    let is_plain = !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit());
    is_plain && (!digits.starts_with('0') || text == "0")
}
