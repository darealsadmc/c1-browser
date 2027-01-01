//! The script of a recording with another input in it: a few words are put into the function that takes the input, into
//! the loop of the interpreter and in front of what that function gives. Nothing else of the script changes. The same
//! as src/trial-source.js, and src/count-steps.js, which ends a run after a number of steps.

use crate::repairs;
use crate::source::lexer::{Word, Words};
use crate::source::parse;
use crate::source::scopes::is_function;
use crate::source::tree::{is, Field, Id, Kind, Tree, What, NONE};
use std::collections::HashSet;

pub const KEY: &str = "$c1trial";

/// A text that is put into a script
pub struct Put {
    pub at: u32,
    pub text: String,
}
fn put(at: u32, text: impl Into<String>) -> Put {
    Put { at, text: text.into() }
}
/// At one place, what stands first in the list stands first.
pub fn insert(code: &[u16], put: &[Put]) -> Vec<u16> {
    let closes = |n: usize| matches!(put[n].text.as_str(), ")" | "}");
    let mut order: Vec<usize> = (0..put.len()).collect();
    // Inner ones end first: they were found later, so what closes at one place goes in the other order.
    order.sort_by_key(|n| (put[*n].at, !closes(*n), if closes(*n) { -(*n as i64) } else { *n as i64 }));
    let (mut out, mut from) = (Vec::with_capacity(code.len() + put.len() * 16), 0);
    for n in order {
        let at = put[n].at as usize;
        out.extend_from_slice(&code[from..at]);
        out.extend(put[n].text.encode_utf16());
        from = at;
    }
    out.extend_from_slice(&code[from..]);
    out
}

fn is_loop(kind: Kind) -> bool {
    use Kind::{DoWhileStatement, ForInStatement, ForOfStatement, ForStatement, WhileStatement};
    matches!(kind, ForStatement | ForInStatement | ForOfStatement | WhileStatement | DoWhileStatement)
}
fn body_of(tree: &Tree, id: Id) -> Id {
    tree.get(id, Field::body).unwrap_or(NONE)
}
/// Where the first statement of a block can stand: "use strict" has to stay in front.
fn beginning_of(tree: &Tree, block: Id) -> u32 {
    let directives = tree.all(block, Field::body).filter(|one| tree.has(*one, is::DIRECTIVE));
    directives.last().map_or(tree.node(block).start + 1, |one| tree.node(one).end)
}
/// `text`, which opens a bracket, in front of what `x => y` gives. The end of `x => (x)` is behind its bracket.
fn around(tree: &Tree, code: &[u16], id: Id, text: &str) -> [Put; 2] {
    [put(behind_arrow(tree, code, id), text), put(tree.node(id).end, ")")]
}
// Behind the arrow, because `x => (y)` has a bracket that is in no node
fn behind_arrow(tree: &Tree, code: &[u16], id: Id) -> u32 {
    let last = tree.all(id, Field::params).last();
    let mut at = last.map_or(tree.node(id).start, |param| tree.node(param).end) as usize;
    let starts = |at: usize, text: &str| {
        code[at..].iter().copied().zip(text.encode_utf16()).filter(|(a, b)| a == b).count() == text.len()
    };
    let find = |at: usize, text: &str| (at..code.len()).find(|at| starts(*at, text)).unwrap_or(code.len());
    let end = tree.node(body_of(tree, id)).start as usize;
    while at < end {
        if starts(at, "/*") {
            at = find(at + 2, "*/") + 2;
        } else if starts(at, "//") {
            at = (at..code.len()).find(|at| matches!(code[*at], 10 | 13 | 0x2028 | 0x2029)).unwrap_or(end) + 1;
        } else if starts(at, "=>") {
            return at as u32 + 2;
        } else {
            at += 1;
        }
    }
    end as u32
}

/// Puts `step`, an expression such as `$k()`, at the beginning of every function and every round of a loop, so that a
/// run can be ended after a number of steps. Steps are the same on every computer; time is not. Lines stay where they
/// were. `more` stands behind the steps of the same place. Nothing for a script that imports or exports.
pub fn with_steps(tree: &Tree, code: &[u16], step: &str, more: Vec<Put>) -> Option<Vec<u16>> {
    let mut all = Vec::new();
    for id in tree.walk(tree.root) {
        let node = tree.node(id);
        if node.kind.name().starts_with("Import") || node.kind.name().starts_with("Export") {
            return None;
        }
        if !is_function(node.kind) && !is_loop(node.kind) {
            continue;
        }
        let body = body_of(tree, id);
        if tree.is(body, Kind::BlockStatement) {
            all.push(put(beginning_of(tree, body), format!(";{step};")));
        } else if is_function(node.kind) {
            all.extend(around(tree, code, id, &format!("({step},")));
        } else {
            all.extend([put(tree.node(body).start, format!("{{{step};")), put(tree.node(body).end, "}")]);
        }
    }
    all.extend(more);
    Some(insert(code, &all))
}

/// Where a function of the recording stands
pub type Span = (u32, u32);
/// What takes the other input, and the interpreter
pub struct Entry {
    pub frame: Span,
    /// How many values the function got, without the one that `this` is
    pub given: usize,
    pub interpreter: Span,
    /// The loops that V8 has in the interpreter, and the one that runs the VM, if it is a loop
    pub heads: Vec<u32>,
    pub head: Option<u32>,
}
/// A function and what stands in it
struct Inside<'a> {
    tree: &'a Tree,
    id: Id,
}
impl Inside<'_> {
    /// The innermost function that the recording can mean with a place
    fn of(tree: &Tree, (start, end): Span) -> Option<Inside<'_>> {
        let fits = |id: &Id| {
            let node = tree.node(*id);
            let begins = || tree.node(body_of(tree, *id)).start;
            is_function(node.kind) && node.end == end && node.start <= start && start <= begins()
        };
        let size = |id: &Id| tree.node(*id).end - tree.node(*id).start;
        let id = tree.walk(tree.root).into_iter().filter(fits).min_by_key(size)?;
        Some(Inside { tree, id })
    }
    fn is_arrow(&self, id: Id) -> bool {
        self.tree.is(id, Kind::ArrowFunctionExpression)
    }
    /// Its nodes without those of the functions in it, but with these functions. `into`: functions to look into all the
    /// same.
    fn own(&self, into: impl Fn(Id) -> bool) -> Vec<Id> {
        let (mut out, mut left) = (Vec::new(), vec![self.id]);
        while let Some(id) = left.pop() {
            out.push(id);
            if id != self.id && is_function(self.tree.node(id).kind) && !into(id) {
                continue;
            }
            let from = left.len();
            left.extend(self.tree.below(id));
            left[from..].reverse();
        }
        out
    }
    /// Whether it asks for its `arguments`. In an arrow function that is the list of the function around it.
    fn uses_list(&self) -> bool {
        let is_list = |id: &Id| {
            let node = self.tree.node(*id);
            let What::Name(name) = node.what else { return false };
            node.kind == Kind::Identifier && Words::known(name) == "arguments"
        };
        !self.is_arrow(self.id) && self.own(|id| self.is_arrow(id)).iter().any(is_list)
    }
    /// The names of its parameters, and nothing for one that takes its value apart
    fn names(&self) -> Vec<Option<Word>> {
        let name = |id: Id| {
            let id = if self.tree.is(id, Kind::AssignmentPattern) { self.tree.get(id, Field::left)? } else { id };
            match self.tree.node(id).what {
                What::Name(name) => Some(name),
                _ => None,
            }
        };
        self.tree.all(self.id, Field::params).map(name).collect()
    }
    fn waits(&self) -> bool {
        self.tree.has(self.id, is::ASYNC | is::GENERATOR)
    }
}

const UNREADABLE: &str = "the script could not be read";
/// The script, and the one in which only the input is changed, or why there is none
pub fn with_entry(code: &[u16], entry: &Entry) -> Result<(Vec<u16>, Vec<u16>), &'static str> {
    let tree = &parse(code).map_err(|_| UNREADABLE)?;
    let (f, g) = Inside::of(tree, entry.frame)
        .zip(Inside::of(tree, entry.interpreter))
        .ok_or("the function that the input goes into does not stand in the script")?;
    if f.waits() || g.waits() {
        return Err("the interpreter waits in the middle");
    }
    let input = taking(code, &f, entry.given)?;
    let bare = insert(code, &input);
    let mut more = input;
    more.extend(watching(code, &g, entry));
    Ok((with_steps(tree, code, &format!("{KEY}.step()"), more).ok_or(UNREADABLE)?, bare))
}
// What takes the other input when the function begins
fn taking(code: &[u16], f: &Inside, given: usize) -> Result<Vec<Put>, &'static str> {
    let tree = f.tree;
    let names = f.names();
    if names.iter().take(given).any(Option::is_none) {
        return Err("the function takes its arguments apart when it begins");
    }
    let taken: HashSet<Word> = f
        .own(|_| false)
        .into_iter()
        .filter(|id| tree.is(*id, Kind::FunctionDeclaration))
        .filter_map(|id| tree.get(id, Field::id))
        .filter_map(|id| if let What::Name(name) = tree.node(id).what { Some(name) } else { None })
        .collect();
    if names.iter().flatten().any(|name| taken.contains(name)) {
        return Err("a function of the same name takes the place of an argument");
    }
    let names: Vec<String> = names.iter().take(given).flatten().map(|name| tree.words.text(*name)).collect();
    let mut gets: Vec<String> =
        names.iter().enumerate().map(|(n, name)| format!("{name} = {KEY}.in({n}, {name})")).collect();
    if f.uses_list() {
        gets.extend((0..given).map(|n| match names.get(n) {
            Some(name) => format!("arguments[{n}] = {name}"),
            None => format!("arguments[{n}] = {KEY}.in({n}, arguments[{n}])"),
        }));
    }
    let body = body_of(tree, f.id);
    if tree.is(body, Kind::BlockStatement) {
        let gets: Vec<String> = gets.iter().map(|one| format!("{one};")).collect();
        // A `'use strict'` in front of it can lack its semicolon.
        let ends = if repairs::are_on() { ";" } else { "" };
        let text = format!("{ends}if ({KEY}.enter()) {{ {} }}", gets.join(" "));
        return Ok(vec![put(beginning_of(tree, body), text)]);
    }
    let gets = if gets.is_empty() { String::new() } else { format!(" && ({})", gets.join(", ")) };
    Ok(around(tree, code, f.id, &format!("({KEY}.enter(){gets},")).into())
}
// What tells of the rounds of the interpreter and of what it gives
fn watching(code: &[u16], g: &Inside, entry: &Entry) -> Vec<Put> {
    let tree = g.tree;
    let block = body_of(tree, g.id);
    if !tree.is(block, Kind::BlockStatement) {
        return around(tree, code, g.id, &format!("{KEY}.gave({KEY}.turn({KEY}.begin()),")).into();
    }
    let own = g.own(|_| false);
    let mut loops: Vec<Id> = own.iter().copied().filter(|id| is_loop(tree.node(*id).kind)).collect();
    loops.sort_by_key(|id| tree.node(*id).start);
    let turn = format!("{KEY}.turn($c1run);");
    let first = if loops.is_empty() { turn.as_str() } else { "" };
    let mut out = vec![put(beginning_of(tree, block), format!("const $c1run = {KEY}.begin();{first}"))];
    // V8 has its loops in the order of the text.
    if entry.heads.len() == loops.len() {
        let at = entry.heads.iter().position(|head| Some(*head) == entry.head);
        loops = at.map(|n| loops[n]).into_iter().collect();
    }
    for body in loops.into_iter().map(|id| body_of(tree, id)) {
        if tree.is(body, Kind::BlockStatement) {
            out.push(put(beginning_of(tree, body), format!(";{turn}")));
        } else {
            out.extend([put(tree.node(body).start, format!("{{{turn}")), put(tree.node(body).end, "}")]);
        }
    }
    let nothing = format!("{KEY}.gave($c1run, void 0)");
    for id in own.into_iter().filter(|id| tree.is(*id, Kind::ReturnStatement)) {
        match tree.get(id, Field::argument).map(|argument| tree.node(argument)) {
            Some(argument) => {
                out.extend([put(argument.start, format!("{KEY}.gave($c1run, (")), put(argument.end, "))")]);
            }
            None => out.push(put(tree.node(id).start + "return".len() as u32, format!(" {nothing}"))),
        }
    }
    out.push(put(tree.node(block).end - 1, format!(";{nothing};")));
    out
}

/// Whether code makes something as large as a value says, such as `new ArrayBuffer(x)`. With another input that can be
/// 4 GB in one call. The V8 test program is refused that (engine/v8/limited.cc), and then nothing is learned from the
/// trial: such code gets small inputs only. A maker that has another name there, or that only an unrecorded way calls,
/// is not found.
pub fn takes_memory(code: &[u16]) -> bool {
    let Ok(tree) = parse(code) else { return true };
    tree.walk(tree.root).into_iter().any(|id| {
        let is_call = matches!(tree.node(id).kind, Kind::CallExpression | Kind::NewExpression);
        is_call && is_large(&tree, code, id)
    })
}
fn is_large(tree: &Tree, code: &[u16], call: Id) -> bool {
    let callee = tree.get(call, Field::callee).unwrap_or(NONE);
    let is_entry = tree.is(callee, Kind::MemberExpression) && !tree.has(callee, is::COMPUTED);
    let name = if is_entry { tree.get(callee, Field::property).unwrap_or(NONE) } else { callee };
    if !tree.is(name, Kind::Identifier) {
        return false;
    }
    let What::Name(name) = tree.node(name).what else { return false };
    let name = tree.words.text(name);
    let is_buffer = matches!(name.as_str(), "ArrayBuffer" | "SharedArrayBuffer" | "Memory")
        || name.strip_suffix("Array").is_some_and(|kind| {
            let kind = kind.strip_suffix("Clamped").unwrap_or(kind);
            let bits = kind.trim_end_matches(|c: char| c.is_ascii_digit());
            bits.len() < kind.len() && matches!(bits, "Uint" | "Int" | "Float" | "BigUint" | "BigInt")
        });
    let is_text = is_entry && matches!(name.as_str(), "repeat" | "padStart" | "padEnd");
    if !is_buffer && !is_text && name != "Array" {
        return false;
    }
    let mut arguments = tree.all(call, Field::arguments);
    let Some(first) = arguments.next() else { return false };
    if name == "Array" && arguments.next().is_some() {
        return false; // These are its entries
    }
    let node = tree.node(first);
    let text = String::from_utf16_lossy(&code[node.start as usize..node.end as usize]);
    let is_short = match text.strip_prefix("0x").or(text.strip_prefix("0X")) {
        Some(digits) => digits.len() <= 5 && digits.chars().all(|c| c.is_ascii_hexdigit()),
        None => text.len() <= 6 && text.chars().all(|c| c.is_ascii_digit()),
    };
    let is_plain = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '$' | '.');
    let is_length = text.strip_suffix(".length").is_some_and(|of| !of.is_empty() && of.chars().all(is_plain));
    !(is_short || is_length || node.kind == Kind::ArrayExpression)
}
