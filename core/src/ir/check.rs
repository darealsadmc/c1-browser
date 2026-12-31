//! Whether the parts of a program fit together: what one line alone does not show of rules 2 to 11 in docs/IR.md.

use super::flow::Flow;
use super::json::Json;
use super::program::{number, Argument, Block, Does, Edge, Fault, Function, Program, Step, Value};
use std::collections::{HashMap, HashSet};

/// All that is wrong, in the order of the file
pub fn check(program: &Program) -> Vec<Fault> {
    let mut faults = Vec::new();
    if !program.functions.contains_key(&program.begins) {
        faults.push(Fault { line: 1, rule: 2, what: format!("f{} is not there", program.begins) });
    }
    for (id, function) in &program.functions {
        let mut checker = Checker::new(program, *id, function);
        checker.run();
        faults.append(&mut checker.faults);
    }
    faults.sort_by(|a, b| (a.line, a.rule, &a.what).cmp(&(b.line, b.rule, &b.what)));
    faults
}

/// Where in a function something stands: a point of the flow, and how many steps of the block are before it.
/// Each block has two points, since an error leaves from the first and everything else from the second.
#[derive(Clone, Copy)]
struct Place {
    point: usize,
    step: usize,
}
struct Checker<'a> {
    program: &'a Program,
    id: u32,
    function: &'a Function,
    blocks: HashMap<u32, usize>,
    made: HashMap<Value, Place>,
    makers: HashMap<Value, &'a Step>,
    /// For each assumption where it is asked, and the condition
    assumed: HashMap<&'a str, Vec<(Place, &'a Argument)>>,
    flow: Flow,
    faults: Vec<Fault>,
}

fn edges(block: &Block) -> impl Iterator<Item = &Edge> {
    block.ways.iter().chain(&block.caught)
}
fn is_yes(of: &Json, name: &str) -> bool {
    of.get(name) == Some(&Json::Bool(true))
}

impl<'a> Checker<'a> {
    fn new(program: &'a Program, id: u32, function: &'a Function) -> Self {
        let blocks: HashMap<u32, usize> = function.blocks.iter().enumerate().map(|(n, block)| (block.id, n)).collect();
        let mut to = vec![Vec::new(); 2 * function.blocks.len().max(1)];
        for (n, block) in function.blocks.iter().enumerate() {
            let target = |edge: &Edge| blocks.get(&edge.to).map(|n| 2 * n);
            to[2 * n].push(2 * n + 1);
            to[2 * n].extend(block.caught.iter().filter_map(target));
            to[2 * n + 1].extend(block.ways.iter().filter_map(target));
        }
        let (made, makers, assumed) = Default::default();
        Self { program, id, function, blocks, made, makers, assumed, flow: Flow::new(&to), faults: Vec::new() }
    }
    fn wrong(&mut self, line: usize, rule: u8, what: String) {
        self.faults.push(Fault { line, rule, what: format!("f{}: {what}", self.id) });
    }
    fn run(&mut self) {
        let function = self.function;
        if function.blocks.is_empty() {
            return self.wrong(function.line, 6, "it has no block".into());
        }
        if self.blocks.len() < function.blocks.len() {
            self.wrong(function.line, 2, "a block is there twice".into());
        }
        if !function.blocks[0].takes.is_empty() {
            self.wrong(function.blocks[0].line, 5, "nobody gives something to the first block".into());
        }
        self.collect();
        for (n, block) in function.blocks.iter().enumerate() {
            self.block(n, block);
        }
        self.evidence();
        self.ways();
    }
    fn makes(&mut self, line: usize, value: Value, place: Place) {
        if self.made.insert(value, place).is_some() {
            self.wrong(line, 2, format!("v{value} is written twice"));
        }
    }
    fn collect(&mut self) {
        let function = self.function;
        for value in function.given() {
            self.makes(function.line, *value, Place { point: 0, step: 0 });
        }
        for (n, block) in function.blocks.iter().enumerate() {
            for value in &block.takes {
                self.makes(block.line, *value, Place { point: 2 * n, step: 0 });
            }
            for (step, one) in block.does.iter().enumerate() {
                // It is there for the steps behind this one
                let place = Place { point: 2 * n + 1, step: step + 1 };
                for value in &one.out {
                    self.makes(block.line, *value, place);
                    self.makers.insert(*value, one);
                }
                if let (true, Some(name)) = (one.name == "assume", one.mark("assumption").and_then(Json::text)) {
                    self.assumed.entry(name).or_default().push((place, &one.args[0]));
                }
            }
        }
    }
    fn is_before(&self, made: Place, used: Place) -> bool {
        if made.point == used.point {
            return made.step <= used.step;
        }
        self.flow.always(made.point, used.point)
    }

    fn block(&mut self, n: usize, block: &'a Block) {
        let name = format!("b{}", block.id);
        if !self.flow.is_reached(2 * n) {
            return self.wrong(block.line, 6, format!("no way leads to {name}"));
        }
        for (step, one) in block.does.iter().enumerate() {
            let place = Place { point: 2 * n + 1, step };
            self.step(block.line, &format!("{name}, step {step}, {}", one.name), one, place);
        }
        let behind = Place { point: 2 * n + 1, step: block.does.len() };
        self.step(block.line, &format!("{name}, end"), &block.end, behind);
        if block.end.name == "return" && block.end.args.len() != 1 {
            self.wrong(block.line, 3, format!("{name}: in JavaScript one value is returned"));
        }
        if let Some(kind) = block.end.mark("kind").and_then(Json::text) {
            let is_async = self.function.kind.starts_with("async") || self.function.kind == "module";
            let is_right = if kind == "await" { is_async } else { self.function.kind.ends_with("generator") };
            if !is_right || kind == "await" && block.ways.iter().any(|way| way.name == "return") {
                let what = format!("{name}: {kind} is not possible like this in `{}`", self.function.kind);
                self.wrong(block.line, 3, what);
            }
        }
        for edge in edges(block) {
            let place = if edge.name == "caught" { Place { point: 2 * n, step: 0 } } else { behind };
            self.edge(block, &format!("{name}/{}", edge.name), edge, place);
        }
    }
    fn edge(&mut self, block: &Block, name: &str, edge: &Edge, place: Place) {
        for one in &edge.gives {
            self.argument(block.line, name, one, place);
        }
        let Some(to) = self.blocks.get(&edge.to) else {
            return self.wrong(block.line, 2, format!("{name}: b{} is not there", edge.to));
        };
        // An error, and what comes back into a suspend, is there already
        let is_there = usize::from(edge.name == "caught" || block.end.name == "suspend");
        let (gives, takes) = (edge.gives.len() + is_there, self.function.blocks[*to].takes.len());
        if gives != takes {
            self.wrong(block.line, 5, format!("{name} gives {gives} values, and b{} takes {takes}", edge.to));
        }
    }
    fn step(&mut self, line: usize, name: &str, step: &Step, place: Place) {
        for (n, one) in step.args.iter().enumerate() {
            self.argument(line, name, one, place);
            if let Argument::Value(value) = one {
                self.slot(line, name, step, n, *value);
            }
        }
        for (mark, reason) in [("calm", &step.calm), ("sure", &step.sure)] {
            if let Some(reason) = reason {
                let needs_plain = matches!(step.does, Does::Known(operation) if operation.needs_plain);
                let plain = step.args.first().filter(|_| mark == "calm" && needs_plain);
                self.reason(line, name, reason, place, plain);
            }
        }
        if step.name == "assume" {
            let assumption = step.mark("assumption").and_then(Json::text);
            if !assumption.is_some_and(|name| self.function.evidence.assumes.contains_key(name)) {
                self.wrong(line, 7, format!("{name}: `assumption` is not in the evidence"));
            }
        }
        if step.name == "closure" {
            let function = step.mark("function").and_then(Json::text).and_then(|name| number(name, 'f'));
            match function.and_then(|id| self.program.functions.get(&id)) {
                None => self.wrong(line, 2, format!("{name}: this function is not there")),
                Some(one) if one.captures.len() != step.args.len() => {
                    let (gives, takes) = (step.args.len(), one.captures.len());
                    let what = format!("{name} gives {gives} values, and it captures {takes}");
                    self.wrong(line, 5, what);
                }
                Some(_) => {}
            }
        }
    }
    fn argument(&mut self, line: usize, name: &str, one: &Argument, place: Place) {
        match one {
            Argument::Global(_, reason) => self.reason(line, name, reason, place, None),
            Argument::Value(value) | Argument::Spread(value) => {
                match self.made.get(value) {
                    None => self.wrong(line, 2, format!("{name}: v{value} is not there")),
                    Some(made) if !self.is_before(*made, place) => {
                        self.wrong(line, 4, format!("{name}: v{value} is not written on every way that leads here"));
                    }
                    Some(_) => {}
                }
                let is_list = |step: &&Step| step.name == "array" || step.name == "rest_arguments";
                if matches!(one, Argument::Spread(_)) && self.makers.get(value).filter(|step| is_list(step)).is_none() {
                    self.wrong(line, 11, format!("{name}: v{value} is no list that the program built"));
                }
            }
            _ => {}
        }
    }
    /// A slot is no value of JavaScript, so it goes only where the table asks for one.
    fn slot(&mut self, line: usize, name: &str, step: &Step, n: usize, value: Value) {
        let Some(maker) = self.makers.get(&value) else { return }; // Given from outside: see "Open questions"
        let is_slot = maker.name == "slot";
        let is_right = match (step.name.as_str(), n) {
            ("slot_get" | "slot_set", 0) | ("arguments", _) => is_slot,
            ("closure" | "scope" | "unknown" | "check", _) => true,
            _ => !is_slot,
        };
        if !is_right {
            let what = if is_slot { "a slot and no value" } else { "no slot" };
            self.wrong(line, 3, format!("{name}: v{value} is {what}"));
        }
    }
    /// Whether a condition says that something is a text: `typeof of === "string"`. A text has no getters of its own
    /// and is no Proxy, and it is the only thing with fields that a program can ask about in this way.
    fn asks_for_text(&self, condition: &Argument, of: &Argument) -> bool {
        let maker = |one: &Argument, name: &str| match one {
            Argument::Value(value) => self.makers.get(value).filter(|step| step.name == name).copied(),
            _ => None,
        };
        let is_type = |one: &Argument| maker(one, "typeof").is_some_and(|step| step.args[0] == *of);
        let is_string = |one: &Argument| matches!(one, Argument::Text(text) if text.as_str() == Some("string"));
        maker(condition, "same").is_some_and(|same| {
            let [a, b] = [&same.args[0], &same.args[1]];
            is_type(a) && is_string(b) || is_type(b) && is_string(a)
        })
    }
    /// Rule 7. `plain` is what may have no getter and be no Proxy.
    fn reason(&mut self, line: usize, name: &str, reason: &str, place: Place, plain: Option<&Argument>) {
        let Some(why) = self.function.evidence.assumes.get(reason) else {
            return self.wrong(line, 7, format!("{name}: {reason} is not in the evidence"));
        };
        if why.get("kind").and_then(Json::text) == Some("proved") || is_yes(why, "unchecked") {
            return;
        }
        let assumed = self.assumed.get(reason).map_or(&[][..], Vec::as_slice);
        if plain.is_some_and(|of| !assumed.iter().any(|(_, condition)| self.asks_for_text(condition, of))) {
            let what = format!("{name}: a program cannot ask for a Proxy, so {reason} is `unchecked`");
            return self.wrong(line, 7, what);
        }
        if !assumed.iter().any(|(made, _)| self.is_before(*made, place)) {
            self.wrong(line, 7, format!("{name}: no `assume` for {reason} stands before it on every way"));
        }
    }

    /// Rule 9, and what is `unchecked` of rule 10
    fn evidence(&mut self) {
        let evidence = &self.function.evidence;
        let line = evidence.line.max(self.function.line);
        if evidence.state.is_none() {
            self.wrong(line, 9, "its evidence has no `state`".into());
        }
        if self.program.is_whole && evidence.assumes.values().any(|why| is_yes(why, "unchecked")) {
            self.wrong(line, 10, "something is `unchecked`, so the header is not `whole`".into());
        }
        for value in self.made.keys().copied().collect::<Vec<_>>() {
            let name = format!("v{value}");
            match evidence.values.get(&name).map(|of| self.holds(of)) {
                None => self.wrong(line, 9, format!("nothing says what {name} holds")),
                Some(Err(why)) => self.wrong(line, 9, format!("{name}: {why}")),
                Some(Ok(())) => {}
            }
        }
        let id = |name: &String| number(name, 'v');
        let is_there = |name: &String| id(name).is_some_and(|value| self.made.contains_key(&value));
        if let Some(name) = evidence.values.keys().find(|name| !is_there(name)).cloned() {
            self.wrong(line, 2, format!("{name} has evidence and is not there"));
        }
    }
    fn holds(&self, of: &Json) -> Result<(), &'static str> {
        let from = of.get("from").map(Json::fields).unwrap_or(&[]);
        let perhaps = of.get("perhaps").and_then(Json::list).unwrap_or(&[]).iter().map(Json::text);
        let names = from.iter().map(|(name, _)| Some(name.as_str())).chain(perhaps.clone());
        let is_there = |name: Option<&str>| name.is_some_and(|name| self.program.inputs.contains(name));
        if !names.into_iter().all(is_there) {
            return Err("an input is not there");
        }
        if !from.iter().all(|(_, how)| matches!(how.text(), Some("value" | "choice"))) {
            return Err("an input is in it as `value` or as `choice`");
        }
        match of.get("holds").and_then(Json::text) {
            Some("fixed") if from.is_empty() && perhaps.count() == 0 => Ok(()),
            Some("fixed") => Err("no input can be in what is fixed"),
            Some("open") if !from.is_empty() => Ok(()),
            Some("open") => Err("`from` has to name an input"),
            Some("unknown") if from.is_empty() && of.get("why").and_then(Json::text).is_some() => Ok(()),
            Some("unknown") => Err("what is unknown has a `why`, and no `from`"),
            _ => Err("`holds` is fixed, open or unknown"),
        }
    }
    /// Rule 8
    fn ways(&mut self) {
        let function = self.function;
        let counts = &function.evidence.ways;
        let line = function.evidence.line.max(function.line);
        let named = function.blocks.iter().flat_map(|block| {
            edges(block).map(move |edge| (format!("b{}/{}", block.id, edge.name), block, edge))
        });
        let named: Vec<_> = named.collect();
        // From the beginning, so that a loop does not stand for itself
        let mut next: HashMap<u32, Vec<u32>> = HashMap::new();
        for (_, block, edge) in named.iter().filter(|(name, ..)| counts.get(name).is_some_and(|n| *n > 0)) {
            next.entry(block.id).or_default().push(edge.to);
        }
        let mut reached = HashSet::new();
        let mut open = vec![function.blocks[0].id];
        while let Some(block) = open.pop() {
            if reached.insert(block) {
                open.extend(next.get(&block).into_iter().flatten());
            }
        }
        for (name, block, edge) in &named {
            let ends_there = self.blocks.get(&edge.to).is_some_and(|n| function.blocks[*n].end.name == "stop");
            match counts.get(name) {
                None => self.wrong(line, 8, format!("{name} has no count")),
                Some(0) if !ends_there && !reached.contains(&edge.to) => {
                    self.wrong(line, 8, format!("{name} never ran, and leads to what nobody has seen"));
                }
                Some(1..) if !reached.contains(&block.id) => {
                    self.wrong(line, 8, format!("{name} ran, and nothing led to b{}", block.id));
                }
                Some(_) => {}
            }
        }
        let names: HashSet<&String> = named.iter().map(|(name, ..)| name).collect();
        if let Some(name) = counts.keys().find(|name| !names.contains(name)) {
            self.wrong(line, 2, format!("{name} is counted and is not there"));
        }
    }
}
