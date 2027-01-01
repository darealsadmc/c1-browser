//! Which names a text declares, for the one question whether a name is declared twice where that is a fault.

use super::lexer::Word;
use std::collections::{HashMap, HashSet};

/// How a name comes into being
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Bind {
    /// No declaration: something is given to a variable that is there.
    No,
    Var,
    /// `let`, `const`, a class
    Lexical,
    /// A function in a block of code that is not strict, or at the top of one
    Function,
    /// The one name behind `catch`
    Caught,
    /// The name of a function or a class, which stands for it in its own scope
    Outside,
}
#[derive(Default)]
struct Scope {
    is_function: bool,
    /// Whether a function in it counts as a `var`
    are_functions_vars: bool,
    var: HashSet<Word>,
    lexical: HashSet<Word>,
    functions: HashSet<Word>,
    caught: Option<Word>,
}
#[derive(Default)]
pub struct Declared {
    scopes: Vec<Scope>,
    /// Exported names and the place of each. They have to be declared at the top.
    pub exported: HashMap<Word, u32>,
    names: HashSet<Word>,
}
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Of {
    Top,
    Function,
    /// The block of a class that runs once
    Static,
    Block,
}
impl Declared {
    pub fn open(&mut self, of: Of) {
        let is_function = of != Of::Block;
        self.scopes.push(Scope {
            is_function,
            are_functions_vars: matches!(of, Of::Top | Of::Function | Of::Static),
            ..Scope::default()
        });
    }
    /// Whether nothing else was exported with this name
    pub fn exports(&mut self, name: Word) -> bool {
        self.names.insert(name)
    }
    pub fn close(&mut self) {
        self.scopes.pop();
    }
    /// At the top of a module a function is no `var`.
    pub fn is_module(&mut self) {
        if let Some(top) = self.scopes.first_mut() {
            top.are_functions_vars = false;
        }
    }
    pub fn are_functions_vars(&self) -> bool {
        self.scopes.last().is_some_and(|scope| scope.are_functions_vars)
    }
    /// Whether the name may be declared there
    pub fn declare(&mut self, name: Word, bind: Bind) -> bool {
        let Some(last) = self.scopes.last_mut() else { return true };
        let is_free = match bind {
            Bind::No | Bind::Outside => return true,
            Bind::Lexical => {
                let is_free =
                    !last.var.contains(&name) && !last.lexical.contains(&name) && !last.functions.contains(&name);
                last.lexical.insert(name);
                is_free
            }
            Bind::Caught => {
                last.caught = Some(name);
                last.lexical.insert(name);
                true
            }
            Bind::Function => {
                let is_free = !last.lexical.contains(&name) && (last.are_functions_vars || !last.var.contains(&name));
                last.functions.insert(name);
                is_free
            }
            Bind::Var => {
                let mut is_free = true;
                for scope in self.scopes.iter_mut().rev() {
                    let is_hidden = scope.lexical.contains(&name) && scope.caught != Some(name);
                    let is_function = !scope.are_functions_vars && scope.functions.contains(&name);
                    if is_hidden || is_function {
                        is_free = false;
                        break;
                    }
                    scope.var.insert(name);
                    if scope.is_function {
                        break;
                    }
                }
                is_free
            }
        };
        if self.scopes.len() == 1 {
            self.exported.remove(&name);
        }
        is_free
    }
    pub fn is_declared_at_top(&self, name: Word) -> bool {
        let is_in = |scope: &Scope| {
            scope.lexical.contains(&name) || scope.var.contains(&name) || scope.functions.contains(&name)
        };
        self.scopes.first().is_some_and(is_in)
    }
}
