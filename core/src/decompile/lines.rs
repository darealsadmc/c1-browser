//! A program as lines of code. The same as linesOf(), write() and what they call in src/decompile.js.

use super::name_order::in_order_of_name;
use super::names::{Is, Names};
use super::printer::{function_name, Printer};
use crate::flow::letters::pushes;
use crate::flow::live::interfaces;
use crate::flow::places::Places;
use crate::flow::pops::{pops, Pops};
use crate::flow::structure::{structure, Code, Condition, Label};
use crate::flow::{Block, Function, Id, Statement};
use crate::formula::kind::Kind;
use crate::formula::text::quoted;
use crate::formula::{Formulas, Item, F};
use crate::value::Val;
use std::collections::{HashMap, HashSet};

/// Levels that are moved in: the space of thousands would be most of the text.
const MOST_SPACE: usize = 100;

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Line {
    pub text: String,
    /// The address that it belongs to
    pub pc: Option<f64>,
    /// The addresses of every instruction it was made of. An instruction whose value stands in several lines is in
    /// each of them, and one that only jumps, or that nothing uses, is in none.
    pub made_of: Vec<f64>,
    /// It stands for the list of the checks that were left out.
    pub is_left_out: bool,
}
impl Line {
    pub fn of(text: impl Into<String>) -> Self {
        Self { text: text.into(), ..Self::default() }
    }
}

/// The names of known algorithms behind the line where the first of their constants is used, and which lines never ran.
/// `found`: what it is called, how sure that is and the address. `unseen`: the addresses that no step came to.
pub fn marked(lines: &mut [Line], found: &[(&str, &str, Option<f64>)], unseen: &HashSet<u64>) {
    let is_unseen = |line: &Line| line.pc.is_some_and(|pc| unseen.contains(&(pc + 0.0).to_bits()));
    let mut notes: Vec<Vec<String>> =
        lines.iter().map(|line| if is_unseen(line) { vec!["never ran".into()] } else { Vec::new() }).collect();
    for (name, sure, pc) in found {
        let at = lines.iter().position(|line| pc.is_some() && line.pc == *pc).unwrap_or(0);
        if let Some(notes) = notes.get_mut(at) {
            notes.push(format!("{name} ({sure})"));
        }
    }
    for (line, notes) in lines.iter_mut().zip(notes).filter(|(_, notes)| !notes.is_empty()) {
        line.text = format!("{} // {}", line.text, notes.join("; "));
    }
}

/// What a plain `break` and `continue` mean
type Inner = Option<Id>;
struct Writer<'a> {
    all: &'a mut Formulas,
    printer: &'a Printer<'a>,
    labels: HashMap<(bool, Id), usize>,
    lines: Vec<Line>,
}
/// Whether it is a loop, and the block that says which one it is
fn key_of(label: Label) -> (bool, Id) {
    match label {
        Label::Before(id) => (false, id),
        Label::Loop(id) => (true, id),
    }
}
fn number_labels(code: &[Code], labels: &mut HashMap<(bool, Id), usize>) {
    for one in code {
        let label = match one {
            Code::Loop { label, .. } => Some(Label::Loop(*label)),
            Code::Block { label, .. } => Some(Label::Before(*label)),
            _ => None,
        };
        if let Some(label) = label {
            let next = labels.len() + 1;
            labels.entry(key_of(label)).or_insert(next);
        }
        let inside: Vec<&Vec<Code>> = match one {
            Code::Choice { yes, no, .. } => vec![yes, no],
            Code::Loop { body, .. } | Code::Block { body, .. } => vec![body],
            Code::Cases { cases, .. } => cases.iter().map(|(_, code)| code).collect(),
            _ => Vec::new(),
        };
        for inner in inside {
            number_labels(inner, labels);
        }
    }
}
impl Writer<'_> {
    fn put(&mut self, depth: usize, text: &str, made_of: &[f64]) {
        let text = format!("{}{text}", "  ".repeat(depth.min(MOST_SPACE)));
        self.lines.push(Line { made_of: made_of.to_vec(), ..Line::of(text) });
    }
    fn name(&self, label: Label) -> String {
        self.labels.get(&key_of(label)).map_or("undefined".into(), |n| format!("L{n}"))
    }
    fn id(&mut self, id: Id) -> String {
        quoted(self.all.texts.units(id))
    }
    /// `inner`: the loop that a plain `break` or `continue` means
    fn write(&mut self, code: &[Code], depth: usize, inner: Inner) {
        for one in code {
            match one {
                Code::Plain(s) => {
                    let from = self.lines.len();
                    for text in self.printer.lines(self.all, s) {
                        self.put(depth, &text, &s.made_of);
                    }
                    self.lines[from..].iter_mut().for_each(|line| line.pc = Some(s.pc));
                }
                Code::End(last) => {
                    if let Some(f) = last.returns {
                        let text = format!("return {};", self.printer.show(self.all, f));
                        self.put(depth, &text, &last.made_of);
                    } else if last.is_back {
                        self.put(depth, "return;", &[]);
                    } else if let Some(why) = &last.stop {
                        let why = quoted(&why.encode_utf16().collect::<Vec<_>>());
                        self.put(depth, &format!("return stopped({why});"), &[]);
                    }
                }
                Code::Leave(label) => {
                    let is_own = matches!(label, Label::Loop(id) if inner == Some(*id));
                    let text = if is_own { "break;".into() } else { format!("break {};", self.name(*label)) };
                    self.put(depth, &text, &[]);
                }
                Code::Again(id) => {
                    let name = self.name(Label::Loop(*id));
                    let text = if inner == Some(*id) { "continue;".into() } else { format!("continue {name};") };
                    self.put(depth, &text, &[]);
                }
                Code::Choose(id) => {
                    let id = self.id(*id);
                    self.put(depth, &format!("at = {id};"), &[]);
                    self.put(depth, "continue;", &[]);
                }
                Code::Cases { entry, cases } => {
                    let entry = self.id(*entry);
                    self.put(depth, &format!("for (let at = {entry}; ; ) {{"), &[]);
                    self.put(depth, "  switch (at) {", &[]);
                    for (id, code) in cases {
                        let id = self.id(*id);
                        self.put(depth, &format!("    case {id}:"), &[]);
                        self.write(code, depth + 3, None);
                    }
                    self.put(depth, "  }", &[]);
                    self.put(depth, "}", &[]);
                }
                Code::Choice { test, yes, no, made_of } => {
                    let test = self.printer.show(self.all, *test);
                    self.put(depth, &format!("if ({test}) {{"), made_of);
                    self.write(yes, depth + 1, inner);
                    self.otherwise(no, depth, inner);
                    self.put(depth, "}", &[]);
                }
                Code::Loop { body, label, condition, made_of } => {
                    self.repeat(body, *label, (condition, made_of), depth);
                }
                Code::Block { body, label } => {
                    let name = self.name(Label::Before(*label));
                    self.put(depth, &format!("{name}: {{"), &[]);
                    self.write(body, depth + 1, inner);
                    self.put(depth, "}", &[]);
                }
            }
        }
    }
    fn otherwise(&mut self, mut no: &[Code], depth: usize, inner: Inner) {
        while !no.is_empty() {
            let [Code::Choice { test, yes, no: other, made_of }] = no else {
                self.put(depth, "} else {", &[]);
                return self.write(no, depth + 1, inner);
            };
            let test = self.printer.show(self.all, *test);
            self.put(depth, &format!("}} else if ({test}) {{"), made_of);
            self.write(yes, depth + 1, inner);
            no = other;
        }
    }
    fn repeat(&mut self, body: &[Code], label: Id, (condition, made_of): (&Condition, &[f64]), depth: usize) {
        let from = self.lines.len();
        let (head, foot, is_until) = match condition {
            Condition::None => ("while (true) {".into(), "}".into(), false),
            Condition::While(f) => (format!("while ({}) {{", self.printer.show(self.all, *f)), "}".into(), false),
            Condition::Until(f) => ("do {".into(), format!("}} while ({});", self.printer.show(self.all, *f)), true),
        };
        let is_while = matches!(condition, Condition::While(_));
        self.put(depth, &head, if is_while { made_of } else { &[] });
        self.write(body, depth + 1, Some(label));
        self.put(depth, &foot, if is_until { made_of } else { &[] });
        let name = self.name(Label::Loop(label));
        let jumps = [format!("break {name};"), format!("continue {name};")];
        if self.lines[from..].iter().any(|line| jumps.iter().any(|jump| line.text.contains(jump))) {
            self.lines[from].text = format!("{}{name}: {head}", "  ".repeat(depth.min(MOST_SPACE)));
        }
    }
}

/// The variables of a function with parameters: all that it writes to but its parameters and what other runs of the
/// interpreter use as well
pub fn locals_of(all: &Formulas, blocks: &[Block], takes: &[F], shared: &HashSet<Id>) -> Vec<F> {
    let mut found: Vec<F> = Vec::new();
    let written = blocks.iter().flat_map(|b| &b.body).flat_map(|s: &Statement| [Some(s.to), s.flag]).flatten();
    for f in written {
        let name = all.item(f, 0).filter(|_| all.is(f, Kind::VAR));
        let is_own = matches!(name, Some(Item::Value(Val::Text(name))) if !shared.contains(&name));
        if is_own && !takes.contains(&f) && !found.contains(&f) {
            found.push(f);
        }
    }
    found
}
fn sorted(mut names: Vec<String>) -> String {
    names.sort_by(|a, b| in_order_of_name(a, b));
    names.join(", ")
}
fn address_of(all: &mut Formulas, id: Id) -> Option<f64> {
    let text = all.written(id);
    let digits = text.len() - text.trim_start_matches(|c: char| c.is_ascii_digit()).len();
    text[..digits].parse().ok()
}

/// `functions`: the first one is what runs first. `takes`: those that have parameters. It calls itself for each level
/// of the code, so it runs inside `crate::deep`.
pub fn lines_of(
    all: &mut Formulas,
    mut functions: Vec<Function>,
    names: &Names,
    takes: &HashMap<Id, Vec<F>>,
    shared: &HashSet<Id>,
) -> Vec<Line> {
    let printer = Printer::new(all, names);
    let main = functions[0].id;
    let mut places = Places::new(all, HashSet::new(), shared.clone(), Box::new(|_, _, _| false));
    let about = interfaces(&mut places, &functions, main);
    let mut is_safe = Pops::of(places.all, functions.iter().flat_map(|one| &one.blocks));
    let mut lines = Vec::new();
    // Those that are called stand in front.
    while let Some(Function { id, entry, mut blocks }) = functions.pop() {
        for b in &mut blocks {
            let body = pushes(&mut places, &b.body);
            b.body = pops(places.all, body, &mut is_safe);
        }
        let all = &mut *places.all;
        let is_main = id == main;
        let name = function_name(all, id);
        let pc = address_of(all, id);
        let show = |all: &mut Formulas, places: &[F]| -> Vec<String> {
            places.iter().map(|f| printer.show(all, *f)).collect()
        };
        if let Some(args) = takes.get(&id) {
            let locals = locals_of(all, &blocks, args, shared);
            let (args, locals) = (show(all, args).join(", "), show(all, &locals));
            lines.push(Line { pc, ..Line::of(format!("  const {name} = ({args}) => {{")) });
            if !locals.is_empty() {
                lines.push(Line::of(format!("    let {};", sorted(locals))));
            }
        } else if !is_main {
            // Only plain variables and lists as a whole: which entries it uses is not settled here.
            let list = |all: &mut Formulas, places: &[F]| {
                let named = |f: &&F| names.get(*f).is_none_or(|name| name.is != Is::Own);
                let named: Vec<F> = places.iter().filter(named).copied().collect();
                let mut found: Vec<String> = Vec::new();
                for name in show(all, &named) {
                    let is_word = !name.is_empty() && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
                    if is_word && !found.contains(&name) {
                        found.push(name);
                    }
                }
                if found.is_empty() {
                    "nothing".into()
                } else {
                    sorted(found)
                }
            };
            let one = about.iter().find(|one| one.id == id);
            let (takes, gives) = one.map_or((Vec::new(), Vec::new()), |one| (one.takes.clone(), one.gives.clone()));
            let says = format!("takes {}; gives {}", list(all, &takes), list(all, &gives));
            lines.push(Line { pc, ..Line::of(format!("  const {name} = () => {{ // {says}")) });
        }
        let code = structure(all, blocks, entry, &mut |_, _| None);
        let mut labels = HashMap::new();
        number_labels(&code, &mut labels);
        let mut writer = Writer { all, printer: &printer, labels, lines };
        writer.write(&code, if is_main { 1 } else { 2 }, None);
        lines = writer.lines;
        if is_main {
            continue;
        }
        let last = lines.last().map(|line| line.text.as_str());
        if matches!(last, Some("    return;" | "    return undefined;")) {
            lines.pop();
        }
        lines.push(Line::of("  };"));
    }
    lines
}
