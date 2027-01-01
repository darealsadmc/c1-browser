//! A script with all that is read in its text more than once: its tree, its variables and where the functions are that
//! V8 names in a recording.

use super::scopes::{is_function, Scopes, VariableId};
use super::tree::{is, Field, Id, Kind, Tree, What, NONE};
use super::{parse, Read};
use crate::value::{big::Big, is_space, text_of_number};
use std::collections::HashMap;

pub struct Script<'a> {
    pub text: &'a [u16],
    pub tree: Tree,
    pub scopes: Scopes,
    functions: HashMap<u32, Vec<Id>>, // Where one ends -> those that end there
    classes: Vec<Id>,                 // The bodies of classes
}
impl<'a> Script<'a> {
    pub fn of(text: &'a [u16]) -> Read<Self> {
        let tree = parse(text)?;
        let scopes = Scopes::of(&tree);
        let (mut functions, mut classes): (HashMap<u32, Vec<Id>>, _) = (HashMap::new(), Vec::new());
        for id in tree.walk(tree.root) {
            if tree.is(id, Kind::ClassBody) {
                classes.push(id);
            }
            if is_function(tree.node(id).kind) {
                functions.entry(tree.node(id).end).or_default().push(id);
            }
        }
        Ok(Script { text, tree, scopes, functions, classes })
    }
    /// The function that V8 has begin and end there, or the script if that is all of it. For V8 a function begins at
    /// its parameters.
    pub fn at(&self, start: u32, end: u32) -> Option<Id> {
        if start == 0 && end as usize == self.text.len() {
            return Some(self.tree.root);
        }
        let begins = |id: &Id| {
            let node = self.tree.node(*id);
            if node.start > start {
                return false;
            }
            let first = match node.kind {
                _ if node.start == start => return node.kind != Kind::FunctionDeclaration,
                Kind::ArrowFunctionExpression => "async",
                _ => "function",
            };
            // Between the two stand only words, the star and the name, never a bracket.
            let head = String::from_utf16_lossy(&self.text[node.start as usize..start as usize]);
            let is_plain = head.chars().all(|c| c.is_alphanumeric() || c.is_whitespace() || "$_*\u{feff}".contains(c));
            let is_arrow = node.kind == Kind::ArrowFunctionExpression;
            is_plain && head.contains(first) && (!is_arrow || head.trim() == "async")
        };
        self.functions.get(&end)?.iter().copied().find(begins)
    }
    /// The variable that has a function from its declaration on and never anything else: `function f() {}`, and
    /// `const f = () => {}` if nothing writes to it
    pub fn variable_with(&self, function: Id) -> Option<VariableId> {
        let own = self.tree.get(function, Field::id);
        let declared = || {
            let up = self.scopes.above[function as usize];
            let is_it = up != NONE && self.tree.get(up, Field::init) == Some(function);
            self.tree.get(up, Field::id).filter(|_| is_it)
        };
        let variable = self.scopes.variable_of(own.or_else(declared)?)?;
        let about = self.scopes.variable(variable);
        (about.writes.is_empty() && about.declared.len() == 1 && !about.is_caught).then_some(variable)
    }
    /// What V8 runs as one function between the two: a function, the script, or the values of the fields that every
    /// object of a class gets, or those of the class itself with its `static { }`.
    pub fn run_at(&self, start: u32, end: u32) -> Vec<Id> {
        if let Some(id) = self.at(start, end) {
            return vec![id];
        }
        let fields = |class: &Id, is_static: bool| -> Vec<Id> {
            let is_field = |id: &Id| match self.tree.node(*id).kind {
                Kind::StaticBlock => is_static,
                Kind::PropertyDefinition => self.tree.has(*id, is::STATIC) == is_static,
                _ => false,
            };
            self.tree.all(*class, Field::body).filter(is_field).collect()
        };
        let is_it = |all: &Vec<Id>| match (all.first(), all.last()) {
            (Some(first), Some(last)) => {
                // Without the `;` at the end
                let last = self.tree.node(*last);
                let last = last.start as usize..last.end as usize;
                let is_end =
                    |unit: &u16| *unit != u16::from(b';') && !is_space(char::from_u32((*unit).into()).unwrap_or('.'));
                let length = self.text[last.clone()].iter().rposition(is_end).map_or(0, |at| at + 1);
                self.tree.node(*first).start == start
                    && (last.start + length == end as usize || last.end == end as usize)
            }
            _ => false,
        };
        let classes = self.classes.iter().flat_map(|class| [fields(class, false), fields(class, true)]);
        let held = |id: Id| match self.tree.node(id).kind {
            Kind::StaticBlock => self.tree.below(id).collect(),
            _ => self.tree.get(id, Field::value).into_iter().collect::<Vec<Id>>(),
        };
        classes.into_iter().find(is_it).into_iter().flatten().flat_map(held).collect()
    }
}
impl Tree {
    /// The name that a property has by what stands for it in the text: `a`, `'a b'` or `1`
    pub fn key_text(&self, key: Id) -> Option<Vec<u16>> {
        let plain = |text: &str| Some(text.encode_utf16().collect());
        match self.node(key).what {
            What::Name(word) | What::Text(word) => Some(self.words.units(word).to_vec()),
            What::Number(x) => plain(&text_of_number(x)),
            What::BigInt(digits) => plain(&Big::of_literal(&self.words.text(digits))?.text()),
            What::Bool(is) => plain(if is { "true" } else { "false" }),
            What::Null => plain("null"),
            What::RegExp { pattern, flags } => {
                let slash = || b'/'.into();
                let parts = [self.words.units(pattern), &[slash()], self.words.units(flags)].concat();
                Some(std::iter::once(slash()).chain(parts).collect())
            }
            _ => None,
        }
    }
}
