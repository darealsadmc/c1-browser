//! What the text of a script says of its functions: which variables one uses from outside of itself, in which places
//! of which scopes V8 keeps those, and the text of a function that gives this one for their values. The bytecodes of
//! the function have to use exactly these places in the same way, or nothing is said.

use super::code::{Code, Does, Function, Operand, CONTEXT};
use crate::fault::Fault;
use crate::formula::builtin::is_standard;
use crate::source::scopes::{is_function, Made, ScopeId, Stands, VariableId};
use crate::source::tree::{is, Field, Id, Kind, Node, What, NONE};
use crate::source::{lexer::Words, script::Script};
use crate::table::Bytes;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

const MOST_TEXT: usize = 2_000_000; // Letters of a script that is read for this
const FIRST_SLOT: u32 = 2; // Behind the description of a scope and the scope around it
const BOX: &str = "box"; // Holds the variables that such a function changes
const AT_ONCE: &[&str] = &[
    "forEach",
    "getOrInsertComputed",
    "map",
    "flatMap",
    "filter",
    "find",
    "findIndex",
    "findLast",
    "findLastIndex",
    "some",
    "every",
    "reduce",
    "reduceRight",
    "sort",
    "toSorted",
    "from",
    "groupBy",
    "replace",
    "replaceAll",
];

/// A variable that a function uses from outside of itself
pub struct Use {
    pub name: String,
    /// How many scopes are between, from the one that the function was made in
    pub level: i64,
    pub slot: u32,
    pub is_written: bool,
    /// Whether nothing gives it another value after its declaration
    pub is_fixed: bool,
}
pub struct Known {
    pub takes: Vec<Use>,
    /// Whether a function of the language calls it until it is over, and never again
    pub is_at_once: bool,
    /// Whether what it does is spread over several calls, or done by the language without a bytecode for each step
    pub is_whole: bool,
    /// Of the function that gives this one for the values of its variables
    pub text: Vec<u16>,
}
/// What the text of a function says
#[derive(Default)]
pub struct InText {
    pub known: Option<Known>, // None if it has to be left as it is
    /// Whether it does the same wherever it stands
    pub is_closed: bool,
    /// The place in its scope of the variable that has it, if it needs nothing from outside but this variable
    pub home: Option<u32>,
}

/// Of all functions, in their order in `Code`, out of the texts that `writeScripts` in src/core.js writes
pub fn read(bytes: &mut Bytes, code: &Code) -> Result<Rc<[InText]>, Fault> {
    let mut texts = Vec::new();
    for _ in 0..bytes.number()? {
        let number = if bytes.number()? == 1 { Some(bytes.number()?) } else { None };
        texts.push((number, bytes.text()?));
    }
    // Not every text that V8 ran is one that the parser knows.
    let scripts: Vec<_> = texts.iter().map(|(number, text)| (*number, Script::of(text).ok())).collect();
    Ok(of_all(code, &scripts))
}
/// The same with texts that are read already. Each has its number, if it has one.
pub(super) fn of_all(code: &Code, texts: &[(Option<u32>, Option<Script>)]) -> Rc<[InText]> {
    let mut scripts: HashMap<u32, Option<Asked>> = HashMap::new();
    let mut by_start = HashMap::new();
    for (n, function) in code.functions.iter().enumerate() {
        by_start.entry((function.script, function.start)).or_insert(n);
    }
    // One without a number is the script that was run, and so the first. What `eval` made later is not in its text.
    let first = code.functions.iter().map(|function| function.script).min();
    let of = |function: &Function| {
        let asked = scripts.entry(function.script).or_insert_with(|| {
            let is_it = |number: Option<u32>| number.or(first) == Some(function.script);
            Asked::of(texts.iter().find(|(number, _)| is_it(*number))?.1.as_ref()?)
        });
        let Some(asked) = asked else { return InText::default() };
        let Some(node) = asked.at(function.start, function.end) else { return InText::default() };
        // Where a text begins nobody can tell a function from the script.
        let known = if function.start > 0 { asked.known(code, &by_start, function, node) } else { None };
        InText { known, is_closed: asked.is_closed(node), home: asked.home(node) }
    };
    code.functions.iter().map(of).collect()
}

/// How the bytecodes of a function use a place outside of it
#[derive(Clone, Copy)]
struct Seen {
    is_constant: bool,
    is_written: bool,
}
type Places = HashMap<(i64, i64), Seen>;
/// `above`: how many scopes are between the function that is asked about and this one, which is in it
fn used_outside(
    code: &Code,
    by_start: &HashMap<(u32, u32), usize>,
    function: &Function,
    names_above: i64,
    out: &mut Places,
) {
    let mut open = 0;
    let mut kept = HashMap::new(); // Register -> how many scopes were open when it got one
    for i in &function.all {
        match i.does {
            Does::PushContext => {
                if let Ok(slot) = function.register(i, 0) {
                    kept.insert(slot, open);
                }
                open += 1;
            }
            Does::PopContext => {
                open = function.register(i, 0).ok().and_then(|slot| kept.get(&slot).copied()).unwrap_or(0)
            }
            Does::Closure => {
                let start = u32::try_from(function.number(i, 0)).ok().and_then(|n| function.inner.get(&n));
                let inner = start.and_then(|start| by_start.get(&(function.script, *start)));
                // One that stands in it begins behind it.
                let inner = inner.map(|n| &code.functions[*n]).filter(|inner| inner.start > function.start);
                if let Some(inner) = inner {
                    used_outside(code, by_start, inner, names_above + open, out);
                }
            }
            _ => {}
        }
        let name = &code.names[i.name as usize];
        let Some(scope) = name.scope else { continue };
        let (from, level, slot) = match (scope.is_current, function.operands(i)) {
            (true, [Operand::Number(slot), ..]) => (Some(open), 0, *slot),
            (false, [Operand::Register(register), Operand::Number(slot), Operand::Number(level), ..]) => {
                (if *register == CONTEXT { Some(open) } else { kept.get(register).copied() }, *level, *slot)
            }
            _ => continue,
        };
        let Some(level) = from.map(|from| level - from - names_above).filter(|level| *level >= 0) else { continue };
        let seen = out.entry((level, slot)).or_insert(Seen { is_constant: true, is_written: false });
        seen.is_constant &= scope.stores || name.text.contains("Immutable");
        seen.is_written |= scope.stores;
    }
}

/// A script with what is asked of it more than once
struct Asked<'a> {
    script: &'a Script<'a>,
    odd: HashMap<Id, bool>,
    shared: HashMap<ScopeId, Rc<[VariableId]>>,
}
impl<'a> Asked<'a> {
    fn of(script: &'a Script<'a>) -> Option<Self> {
        let is_known = !script.scopes.is_open && script.text.len() <= MOST_TEXT;
        is_known.then(|| Asked { script, odd: HashMap::new(), shared: HashMap::new() })
    }
    /// The function that begins and ends there. `eval('(x) => x + 1')` makes one that is all of a script.
    fn at(&self, start: u32, end: u32) -> Option<Id> {
        let tree = &self.script.tree;
        let node = self.script.at(start, end)?;
        if node != tree.root {
            return Some(node);
        }
        let mut all = tree.all(node, Field::body);
        let only = all.next().filter(|_| all.next().is_none())?;
        let only = tree.get(only, Field::expression)?;
        let Node { kind, start: from, end: to, .. } = *tree.node(only);
        (is_function(kind) && (from, to) == (start, end)).then_some(only)
    }
    fn above(&self, id: Id) -> Id {
        self.script.scopes.above[id as usize]
    }
    /// The nodes above one, the nearest first
    fn all_above(&self, id: Id) -> impl Iterator<Item = Id> + '_ {
        let known = |id: Id| (id != NONE).then_some(id);
        std::iter::successors(known(self.above(id)), move |id| known(self.above(*id)))
    }
    fn kind(&self, id: Id) -> Kind {
        self.script.tree.node(id).kind
    }
    fn is_class(&self, id: Id) -> bool {
        matches!(self.kind(id), Kind::ClassDeclaration | Kind::ClassExpression | Kind::ClassBody)
    }
    /// The function that a node stands in. A class counts as one: its fields and blocks are functions of their own.
    fn around(&self, id: Id) -> Option<Id> {
        self.all_above(id).find(|up| is_function(self.kind(*up)) || self.is_class(*up))
    }
    fn is_in(&self, part: Id, id: Id) -> bool {
        let (part, node) = (self.script.tree.node(part), self.script.tree.node(id));
        node.start >= part.start && node.end <= part.end
    }
    /// The variables of a scope that functions inside of it use, in the order in which V8 gives them their places
    fn shared(&mut self, scope: ScopeId) -> Rc<[VariableId]> {
        if let Some(shared) = self.shared.get(&scope) {
            return shared.clone();
        }
        let node = self.script.scopes.node(scope);
        let own = if is_function(self.kind(node)) { Some(node) } else { self.around(node) };
        let all = self.script.scopes.names(scope).filter(|id| {
            let variable = self.script.scopes.variable(*id);
            let is_inside = |id: &Id| self.around(*id) != own;
            self.kind(node) == Kind::CatchClause || variable.refs.iter().chain(&variable.writes).any(is_inside)
        });
        let (mut params, mut more, mut name) = (Vec::new(), Vec::new(), Vec::new());
        for id in all {
            match self.script.scopes.variable(id).made {
                Made::Param => params.push(id),
                Made::Name => name.push(id),
                _ => more.push(id),
            }
        }
        let shared: Rc<[_]> = params.into_iter().rev().chain(more).chain(name).collect();
        self.shared.insert(scope, shared.clone());
        shared
    }
    /// Whether V8 gives the variables of a function other places than `shared` says: `this` and `arguments` that
    /// functions inside of it share have one too, and values for missing arguments have a scope of their own.
    fn is_odd(&mut self, function: Id) -> bool {
        if let Some(is) = self.odd.get(&function) {
            return *is;
        }
        let is = self.asks_if_odd(function);
        self.odd.insert(function, is);
        is
    }
    fn asks_if_odd(&self, function: Id) -> bool {
        if self.script.tree.all(function, Field::params).any(|id| self.kind(id) != Kind::Identifier) {
            return true;
        }
        self.script.tree.walk(function).into_iter().any(|id| {
            let is_arguments = self.is_named(id, "arguments") && self.script.scopes.variable_of(id).is_none();
            let is_this = matches!(self.kind(id), Kind::ThisExpression | Kind::Super | Kind::MetaProperty);
            if !is_arguments && !is_this {
                return self.is_class(id);
            }
            let direct = self.around(id);
            let mut holder = direct;
            while let Some(arrow) = holder.filter(|id| *id != function && self.is_arrow(*id)) {
                holder = self.around(arrow);
            }
            holder == Some(function) && (is_arguments || direct != holder)
        })
    }
    fn is_arrow(&self, id: Id) -> bool {
        self.kind(id) == Kind::ArrowFunctionExpression
    }
    fn is_named(&self, id: Id, name: &str) -> bool {
        matches!(self.script.tree.node(id).what, What::Name(word) if Words::known(word) == name)
    }
    /// The scopes around a function that hold such variables, the innermost first. None where V8 makes others.
    fn outside(&mut self, function: Id) -> Option<Vec<Rc<[VariableId]>>> {
        let mut out = Vec::new();
        let mut seen = HashSet::from([function]);
        let mut next = self.script.scopes.opened_by(function).and_then(|scope| self.script.scopes.around(scope));
        while let Some(scope) = next {
            next = self.script.scopes.around(scope);
            if next.is_none() {
                break; // Variables of the page
            }
            let node = self.script.scopes.node(scope);
            if !seen.insert(node) {
                continue;
            }
            let shared = self.places_in(scope)?;
            if !shared.is_empty() {
                out.push(shared);
            }
        }
        Some(out)
    }
    /// The same as `shared`, or None where V8 makes other scopes
    fn places_in(&mut self, scope: ScopeId) -> Option<Rc<[VariableId]>> {
        let node = self.script.scopes.node(scope);
        let is_body = is_function(self.kind(node));
        if self.is_class(node) || is_body && self.is_odd(node) {
            return None;
        }
        // Without strict rules, a function in a block has a variable in the function around it as well.
        let has_function = |id: VariableId| self.script.scopes.variable(id).made == Made::Function;
        if !is_body && self.script.scopes.names(scope).any(has_function) {
            return None;
        }
        Some(self.shared(scope))
    }
    /// Whether `this` or `arguments` at this place are those of a function that stands in this one or is it
    fn is_own(&self, function: Id, id: Id) -> bool {
        for up in self.all_above(id) {
            if is_function(self.kind(up)) && !self.is_arrow(up) {
                return true;
            }
            if up == function {
                break;
            }
        }
        false
    }
    /// The variables from outside with the names that stand for them, in the order of the text. None if it uses
    /// something that only its place gives it, or a name that nobody declares.
    fn uses(&self, function: Id) -> Option<Vec<(VariableId, Vec<Id>)>> {
        let mut uses: Vec<(VariableId, Vec<Id>)> = Vec::new();
        for id in self.script.tree.walk(function) {
            match (self.kind(id), self.script.scopes.stands(id)) {
                (Kind::Super, _) => return None,
                (Kind::ThisExpression | Kind::MetaProperty, _) if !self.is_own(function, id) => return None,
                (_, Stands::Outside) if self.is_named(id, "arguments") => {
                    if !self.is_own(function, id) {
                        return None;
                    }
                }
                (_, Stands::Outside) if !self.is_there(id) => return None,
                (_, Stands::For(variable)) => {
                    if self.script.scopes.variable(variable).declared.iter().any(|at| self.is_in(function, *at)) {
                        continue;
                    }
                    match uses.iter_mut().find(|(one, _)| *one == variable) {
                        Some((_, ids)) => ids.push(id),
                        None => uses.push((variable, vec![id])),
                    }
                }
                _ => {}
            }
        }
        Some(uses)
    }
    /// Whether every page has something with this name
    fn is_there(&self, id: Id) -> bool {
        let What::Name(word) = self.script.tree.node(id).what else { return false };
        let name = self.script.tree.words.text(word);
        is_standard(&name) || matches!(name.as_str(), "undefined" | "NaN" | "Infinity")
    }
    /// Whether the function does the same wherever it stands. A method is none for itself, and what `this` is alone,
    /// without an object, hangs on the rules of the script.
    fn is_closed(&self, function: Id) -> bool {
        self.is_closed_but_for(function, None)
    }
    /// The same if it may use one variable from outside
    fn is_closed_but_for(&self, function: Id, variable: Option<VariableId>) -> bool {
        let is_bound = |id: Id| match self.kind(id) {
            Kind::ThisExpression => self.script.tree.get(self.above(id), Field::object) != Some(id),
            Kind::MetaProperty | Kind::PrivateIdentifier => true,
            _ => self.script.scopes.stands(id) == Stands::Outside && self.is_named(id, "arguments"),
        };
        !self.is_method(function)
            && self.uses(function).is_some_and(|uses| uses.iter().all(|(one, _)| Some(*one) == variable))
            && !self.script.tree.walk(function).into_iter().any(is_bound)
    }
    fn home(&mut self, function: Id) -> Option<u32> {
        let variable = self.script.variable_with(function)?;
        if !self.is_closed_but_for(function, Some(variable)) {
            return None;
        }
        let scope = self.script.scopes.variable(variable).scope;
        self.script.scopes.around(scope)?; // Variables of the page have no such place.
        let at = self.places_in(scope)?.iter().position(|one| *one == variable)?;
        Some(FIRST_SLOT + u32::try_from(at).ok()?)
    }
    fn is_method(&self, function: Id) -> bool {
        let node = self.script.tree.node(function);
        node.kind == Kind::FunctionExpression && self.script.text[node.start as usize] == u16::from(b'(')
    }
    fn known(
        &mut self,
        code: &Code,
        by_start: &HashMap<(u32, u32), usize>,
        function: &Function,
        node: Id,
    ) -> Option<Known> {
        let uses = self.uses(node)?;
        let outside = self.outside(node)?;
        let is_at_once = self.is_at_once(node);
        let mut seen = Places::new();
        used_outside(code, by_start, function, 0, &mut seen);
        if seen.len() != uses.len() {
            return None;
        }
        let mut takes = Vec::new();
        for (id, names) in &uses {
            let variable = self.script.scopes.variable(*id);
            let level = outside.iter().position(|shared| shared.contains(id))?; // Else one of the page
            let slot = FIRST_SLOT + outside[level].iter().position(|one| one == id)? as u32;
            let place = seen.get(&(level as i64, slot.into()))?;
            let is_written = names.iter().any(|id| variable.writes.contains(id));
            let is_constant = variable.writes.is_empty() && variable.made != Made::Function;
            if place.is_written != is_written || place.is_constant && !is_constant {
                return None;
            }
            // Called out of the box, it would get the box as its `this`.
            let is_called = |id: &Id| self.script.tree.get(self.above(*id), Field::callee) == Some(*id);
            if !self.is_kept(node, *id, names, is_at_once) || is_written && names.iter().any(is_called) {
                return None;
            }
            let (name, is_fixed) = (self.script.tree.words.text(variable.name), variable.writes.is_empty());
            takes.push(Use { name, level: level as i64, slot, is_written, is_fixed });
        }
        let text = self.text_of(node, &takes, &uses);
        Some(Known { takes, is_at_once, is_whole: self.is_whole(node), text })
    }
    fn is_at_once(&self, function: Id) -> bool {
        let call = self.above(function);
        let callee = self.script.tree.get(call, Field::callee).filter(|callee| *callee != function);
        let Some(callee) = callee.filter(|_| self.kind(call) == Kind::CallExpression) else { return false };
        let name =
            self.script.tree.get(callee, Field::property).filter(|_| !self.script.tree.has(callee, is::COMPUTED));
        let is_such = |name: Id| match self.script.tree.node(name).what {
            What::Name(word) => AT_ONCE.contains(&self.script.tree.words.text(word).as_str()),
            _ => false,
        };
        !self.script.tree.has(function, is::ASYNC | is::GENERATOR) && name.is_some_and(is_such)
    }
    /// A call of such a function stays a call, whoever makes it.
    fn is_whole(&self, function: Id) -> bool {
        self.script.tree.walk(function).into_iter().any(|id| {
            self.kind(id) == Kind::ForInStatement
                || self.is_class(id)
                || is_function(self.kind(id)) && self.script.tree.has(id, is::ASYNC | is::GENERATOR)
        })
    }
    /// Whether the value that a variable has when the function is made is the one it has for the function from then on.
    /// For one that changes it, whether nobody else looks at it before the call is over.
    fn is_kept(&self, function: Id, id: VariableId, names: &[Id], is_at_once: bool) -> bool {
        let variable = self.script.scopes.variable(id);
        let scope = self.script.scopes.node(variable.scope);
        // Functions inside of this one can be kept by somebody.
        let is_only_here = names.iter().all(|id| self.around(*id) == Some(function));
        let call = self.above(function);
        if names.iter().any(|id| variable.writes.contains(id)) {
            let mut up = self.all_above(function).take_while(|up| !is_function(self.kind(*up)));
            // What is there before the loop of an interpreter is a register, or the position.
            let is_before = |up: Id| {
                let is_loop = matches!(
                    self.kind(up),
                    Kind::ForStatement
                        | Kind::ForInStatement
                        | Kind::ForOfStatement
                        | Kind::WhileStatement
                        | Kind::DoWhileStatement
                );
                is_loop && self.script.tree.node(scope).start < self.script.tree.node(up).start
            };
            let is_beside = |id: &Id| !self.is_in(call, *id) && self.around(*id) == self.around(function);
            return is_at_once
                && is_only_here
                && !up.any(is_before)
                && variable.refs.iter().all(|id| self.is_in(function, *id) || is_beside(id));
        }
        if !is_at_once && variable.made == Made::Var {
            return false; // It can get its value later
        }
        if variable.writes.is_empty() {
            return true;
        }
        if is_at_once && is_only_here {
            return !variable.writes.iter().any(|id| self.is_in(call, *id));
        }
        // Each round of a loop has its own `i`, and what changes it changes that of the next one.
        let (update, body) = (self.script.tree.get(scope, Field::update), self.script.tree.get(scope, Field::body));
        let is_in = |part: Option<Id>, id: Id| part.is_some_and(|part| self.is_in(part, id));
        self.kind(scope) == Kind::ForStatement
            && is_in(body, function)
            && variable.writes.iter().all(|id| is_in(update, *id))
    }
    /// The text of a function that gives this one for the values of its variables
    fn text_of(&self, function: Id, takes: &[Use], uses: &[(VariableId, Vec<Id>)]) -> Vec<u16> {
        let words = &self.script.tree.words;
        let names: HashSet<String> = self
            .script
            .tree
            .walk(function)
            .into_iter()
            .filter_map(|id| match self.script.tree.node(id).what {
                What::Name(word) if self.kind(id) == Kind::Identifier => Some(words.text(word)),
                _ => None,
            })
            .collect();
        let numbered = (2..).map(|n| format!("{BOX}{n}"));
        let held = std::iter::once(BOX.to_string()).chain(numbered).find(|name| !names.contains(name));
        let held = held.unwrap_or_default();
        let changed = uses.iter().zip(takes).filter(|(_, one)| one.is_written);
        let mut parts: Vec<Id> = changed.flat_map(|((_, ids), _)| ids.iter().copied()).collect();
        parts.sort_by_key(|id| self.script.tree.node(*id).start);
        let node = self.script.tree.node(function);
        let mut given: Vec<&str> = takes.iter().filter(|one| !one.is_written).map(|one| one.name.as_str()).collect();
        if !parts.is_empty() {
            given.push(&held);
        }
        let mut text: Vec<u16> = format!("({}) => ", given.join(", ")).encode_utf16().collect();
        let (before, after) = self.around_method(function);
        text.extend(before.encode_utf16());
        let mut from = node.start;
        for id in parts {
            let part = self.script.tree.node(id);
            text.extend(&self.script.text[from as usize..part.start as usize]);
            let name = &self.script.text[part.start as usize..part.end as usize];
            if self.is_short(id) {
                text.extend(name);
                text.extend(": ".encode_utf16());
            }
            text.extend(format!("{held}.").encode_utf16());
            text.extend(name);
            from = part.end;
        }
        text.extend(&self.script.text[from as usize..node.end as usize]);
        text.extend(after.encode_utf16());
        text
    }
    /// Whether a name is the key and the value of a property: `{ a }`, or `{ a = 1 }` in a pattern
    fn is_short(&self, id: Id) -> bool {
        let up = self.above(id);
        let is_default = self.kind(up) == Kind::AssignmentPattern && self.script.tree.get(up, Field::left) == Some(id);
        let property = if is_default { self.above(up) } else { up };
        self.kind(property) == Kind::Property && self.script.tree.has(property, is::SHORTHAND)
    }
    /// What stands around the text of a method to have a function of its own. It begins at the parameters, and only an
    /// object makes one that is no constructor. Nothing for any other function.
    fn around_method(&self, function: Id) -> (String, String) {
        if !self.is_method(function) {
            return Default::default();
        }
        let property = self.above(function);
        let key = self.script.tree.get(property, Field::key).filter(|_| !self.script.tree.has(property, is::COMPUTED));
        let name = match key.map(|key| self.script.tree.node(key).what) {
            Some(What::Name(word)) => self.script.tree.words.text(word),
            _ => "method".into(),
        };
        if let What::Sign(kind @ ("get" | "set")) = self.script.tree.node(property).what {
            let before = format!("Object.getOwnPropertyDescriptor({{ {kind} {name}");
            return (before, format!(" }}, '{name}').{kind}"));
        }
        let is_async = if self.script.tree.has(function, is::ASYNC) { "async " } else { "" };
        let star = if self.script.tree.has(function, is::GENERATOR) { "*" } else { "" };
        (format!("({{ {is_async}{star}{name}"), format!(" }}).{name}"))
    }
}
