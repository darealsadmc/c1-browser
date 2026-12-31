//! What schema/ir/operations.json says. That file is the only list there is.

use super::json::{read, Json};
use std::collections::HashMap;
use std::sync::OnceLock;

const FILE: &str = include_str!("../../../schema/ir/operations.json");

pub struct Operation {
    /// How many arguments it has at least and, if there is an end, at most
    pub least: usize,
    pub most: Option<usize>,
    pub out: usize,
    /// The table says what makes it one without an effect
    pub can_be_calm: bool,
    /// It needs an object without getters and Proxies for that, which a program cannot ask
    pub needs_plain: bool,
    pub throws: bool,
    /// With the values that each can have, if they are listed
    pub marks: Vec<(String, Vec<Json>)>,
    pub needs: Vec<String>, // The marks that are never missing
    /// The ways out of an end of a block, with `?` or `*` behind the name as in the file
    pub ways: Vec<String>,
}
pub struct Operations {
    pub version: (u64, u64),
    pub all: HashMap<String, Operation>,
    pub ends: HashMap<String, Operation>,
}

fn texts(of: &Json, name: &str) -> Vec<String> {
    let all = of.get(name).and_then(Json::list).unwrap_or(&[]);
    all.iter().filter_map(Json::text).map(str::to_owned).collect()
}
fn operation(of: &Json) -> Operation {
    let args = texts(of, "args");
    let optional = texts(of, "optional");
    let marks = texts(of, "flags").into_iter().map(|mark| {
        let values = of.get("marks").and_then(|marks| marks.get(&mark)).and_then(Json::list);
        (mark, values.unwrap_or(&[]).to_vec())
    });
    Operation {
        least: args.iter().filter(|arg| !arg.ends_with(['?', '*'])).count(),
        most: (!args.iter().any(|arg| arg.ends_with('*'))).then_some(args.len()),
        out: of.get("out").and_then(Json::count).unwrap_or(0) as usize,
        can_be_calm: of.get("calm").is_some(),
        needs_plain: of.get("calm").and_then(Json::text) == Some("plain"),
        throws: of.get("throws") == Some(&Json::Bool(true)),
        marks: marks.collect(),
        needs: texts(of, "flags").into_iter().filter(|mark| !optional.contains(mark)).collect(),
        ways: texts(of, "edges"),
    }
}
/// Two numbers, such as "1.0"
pub fn version(text: &str) -> Option<(u64, u64)> {
    let (first, second) = text.split_once('.')?;
    Some((first.parse().ok()?, second.parse().ok()?))
}

impl Operations {
    pub fn get() -> &'static Self {
        static TABLE: OnceLock<Operations> = OnceLock::new();
        TABLE.get_or_init(Self::new)
    }
    fn new() -> Self {
        let file = read(FILE).expect("schema/ir/operations.json is JSON");
        let all = |name| {
            let fields = file.get(name).map(Json::fields).unwrap_or(&[]);
            fields.iter().map(|(name, of)| (name.clone(), operation(of))).collect()
        };
        let version = file.get("version").and_then(Json::text).and_then(version).expect("it has a version");
        Self { version, all: all("operations"), ends: all("ends") }
    }
}
