//! What the functions of a script write that never ran, `neverRan` of src/other-ways.js. V8 compiles no function before
//! it runs, so the recording has no bytecodes of these, and they are read in the text of the script.
//!
//! Not seen: writes with a calculated name, `box[k] = 1`, what `Object.assign` takes out of an object that is not written
//! there, and scripts whose text is missing.

use super::code::Code;
use crate::source::scopes::is_function;
use crate::source::script::Script;
use crate::source::tree::{is, Field, Id, Kind, Tree, What, NONE};
use std::collections::{HashMap, HashSet};

#[derive(Default)]
pub struct NeverRan {
    /// The names of properties
    pub fields: Vec<Vec<u16>>,
    pub globals: Vec<Vec<u16>>,
    /// The numbers of the functions whose variables they write
    pub within: Vec<u32>,
}
/// `scripts`: the number of each script, if it has one, and what was read in its text, if that could be read. Of
/// built-ins that write, all are taken: where they stand is not known.
pub fn of_all(code: &Code, scripts: &[(Option<u32>, Option<Script>)]) -> NeverRan {
    let (mut fields, mut globals, mut within) = (Names::default(), Names::default(), Vec::new());
    let ran: HashSet<u32> = code.functions.iter().map(|function| function.script).collect();
    for (number, script) in scripts {
        let Some(script) = script else { continue };
        let only = if ran.len() == 1 { ran.iter().next().copied() } else { None };
        let number = number.or(only).unwrap_or(0);
        if !ran.contains(&number) {
            continue;
        }
        let of_this = code.functions.iter().filter(|function| function.script == number && function.start > 0);
        let by_end: HashMap<u32, u32> = of_this.map(|function| (function.end, function.number)).collect();
        let Script { tree, scopes, .. } = script;
        let mut silent = Silent::default();
        for id in tree.walk(tree.root) {
            let node = tree.node(id);
            if is_function(node.kind) && !by_end.contains_key(&node.end) && !silent.has(tree, id) {
                silent.0.push((node.start, node.end));
                writes(tree, id, &mut fields);
            }
            if node.kind == Kind::CallExpression {
                given(tree, id).into_iter().for_each(|name| fields.add(name));
            }
        }
        for variable in scopes.variables.iter().map(|id| scopes.variable(*id)) {
            let node = scopes.node(scopes.body(variable.scope));
            if silent.has(tree, node) || !variable.writes.iter().any(|id| silent.has(tree, *id)) {
                continue;
            }
            if node == tree.root {
                globals.add(tree.words.units(variable.name).to_vec());
            } else if let Some(number) = by_end.get(&tree.node(node).end) {
                within.push(*number);
            }
        }
    }
    within.sort_unstable();
    within.dedup();
    NeverRan { fields: fields.all, globals: globals.all, within }
}
/// Each name once
#[derive(Default)]
struct Names {
    all: Vec<Vec<u16>>,
    known: HashSet<Vec<u16>>,
}
impl Names {
    fn add(&mut self, name: Vec<u16>) {
        if self.known.insert(name.clone()) {
            self.all.push(name);
        }
    }
}
/// Where the functions stand that never ran, none of them in another one, in the order of the text
#[derive(Default)]
struct Silent(Vec<(u32, u32)>);
impl Silent {
    fn has(&self, tree: &Tree, id: Id) -> bool {
        let node = tree.node(id);
        let behind = self.0.partition_point(|(start, _)| *start <= node.start);
        behind > 0 && node.end <= self.0[behind - 1].1
    }
}
fn name_of(tree: &Tree, id: Id) -> Option<Vec<u16>> {
    named(tree, tree.get(id, Field::property)?, tree.has(id, is::COMPUTED))
}
fn named(tree: &Tree, key: Id, is_computed: bool) -> Option<Vec<u16>> {
    (tree.is(key, Kind::Literal) || !is_computed).then(|| tree.key_text(key))?
}
/// The properties that a function writes somewhere in its text
fn writes(tree: &Tree, function: Id, fields: &mut Names) {
    for id in tree.walk(function) {
        let target = match tree.node(id).kind {
            Kind::UnaryExpression if matches!(tree.node(id).what, What::Sign("delete")) => Field::argument,
            Kind::UpdateExpression => Field::argument,
            Kind::AssignmentExpression | Kind::ForInStatement | Kind::ForOfStatement => Field::left,
            _ => continue,
        };
        let parts = tree.get(id, target).map(|target| tree.walk(target)).unwrap_or_default();
        let members = parts.into_iter().filter(|part| tree.is(*part, Kind::MemberExpression));
        members.filter_map(|part| name_of(tree, part)).for_each(|name| fields.add(name));
    }
}
/// Names that `Object.assign(box, { a: 1 })` and `Object.defineProperty(box, 'a', …)` write
fn given(tree: &Tree, call: Id) -> Vec<Vec<u16>> {
    let callee = tree.get(call, Field::callee).filter(|callee| tree.is(*callee, Kind::MemberExpression));
    let Some(does) = callee.and_then(|callee| name_of(tree, callee)) else { return Vec::new() };
    let mut given = tree.all(call, Field::arguments);
    let to = given.next();
    match String::from_utf16_lossy(&does).as_str() {
        "defineProperty" => given
            .next()
            .filter(|key| tree.is(*key, Kind::Literal))
            .and_then(|key| tree.key_text(key))
            .into_iter()
            .collect(),
        "assign" if !to.is_some_and(|to| tree.is(to, Kind::ObjectExpression)) => {
            let listed = given.filter(|from| tree.is(*from, Kind::ObjectExpression));
            let properties = listed.flat_map(|from| tree.all(from, Field::properties)).filter(|id| *id != NONE);
            properties.filter_map(|id| named(tree, tree.get(id, Field::key)?, tree.has(id, is::COMPUTED))).collect()
        }
        _ => Vec::new(),
    }
}
