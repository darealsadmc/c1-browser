//! Which variable each name of a script stands for.

use super::lexer::{Word, Words};
use super::tree::{is, Field, Id, Kind, Tree, What, NONE};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Made {
    Var,
    Let,
    Const,
    Using,
    AwaitUsing,
    Class,
    Function,
    /// The name of a function or a class that is an expression. Only its own code sees it.
    Name,
    Param,
    Catch,
    Import,
}
impl Made {
    pub fn name(self) -> &'static str {
        match self {
            Made::Var => "var",
            Made::Let => "let",
            Made::Const => "const",
            Made::Using => "using",
            Made::AwaitUsing => "await using",
            Made::Class => "class",
            Made::Function => "function",
            Made::Name => "name",
            Made::Param => "param",
            Made::Catch => "catch",
            Made::Import => "import",
        }
    }
}
pub struct Variable {
    pub name: Word,
    pub made: Made,
    /// Where it lies
    pub scope: ScopeId,
    /// The node that declares it
    pub at: Id,
    /// What it is from the beginning, or `NONE`
    pub init: Id,
    pub declared: Vec<Id>,
    /// Where it is used
    pub refs: Vec<Id>,
    /// The names that give it a value after its declaration
    pub writes: Vec<Id>,
    /// A `var` with the name of the caught error around it. Both have to keep one name, and what is in it depends on
    /// the place, so nothing may be concluded about its value.
    pub is_caught: bool,
}
pub type VariableId = u32;
pub type ScopeId = u32;

#[derive(Default)]
struct Scope {
    /// The node that it belongs to
    node: Id,
    above: Option<ScopeId>,
    /// Whether a `var` in it stays in it
    is_body: bool,
    names: HashMap<Word, VariableId>,
    /// The names in the order in which they were declared
    order: Vec<Word>,
}
/// What a name in the text is
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stands {
    /// No variable: the name of a property, a label, or no name at all
    Not,
    /// For something that no declaration in the script gives
    Outside,
    For(VariableId),
}
pub struct Scopes {
    /// The node above each node
    pub above: Vec<Id>,
    /// Those of all scopes, in the order of the text
    pub variables: Vec<VariableId>,
    /// Names from outside that the script gives a value to, so they may no longer be what they were
    pub assigned: HashSet<Word>,
    /// Whether code that is not here can see the variables: `eval`, `with`
    pub is_open: bool,
    all: Vec<Variable>,
    scopes: Vec<Scope>,
    opened: HashMap<Id, ScopeId>,
    stands: Vec<Stands>,
}

pub fn is_function(kind: Kind) -> bool {
    matches!(kind, Kind::FunctionDeclaration | Kind::FunctionExpression | Kind::ArrowFunctionExpression)
}
/// The names that a pattern such as `{ a, b: [c = 1] }` gives a value to
pub fn targets(tree: &Tree, id: Id) -> Vec<Id> {
    let (mut out, mut left) = (Vec::new(), vec![id]);
    while let Some(id) = left.pop() {
        if id == NONE {
            continue;
        }
        let field = match tree.node(id).kind {
            Kind::Identifier => {
                out.push(id);
                continue;
            }
            Kind::ObjectPattern => Field::properties,
            Kind::ArrayPattern => Field::elements,
            Kind::Property => Field::value,
            Kind::AssignmentPattern => Field::left,
            Kind::RestElement => Field::argument,
            _ => continue,
        };
        let from = left.len();
        left.extend(tree.all(id, field));
        left[from..].reverse();
    }
    out
}
/// Whether a name is only a name of something and stands for no variable
fn is_label(tree: &Tree, id: Id, above: Id) -> bool {
    let is_part = |field| tree.get(above, field) == Some(id);
    match tree.node(above).kind {
        Kind::MemberExpression => is_part(Field::property) && !tree.has(above, is::COMPUTED),
        Kind::Property | Kind::MethodDefinition | Kind::PropertyDefinition => {
            is_part(Field::key) && !tree.has(above, is::COMPUTED)
        }
        Kind::LabeledStatement | Kind::BreakStatement | Kind::ContinueStatement => is_part(Field::label),
        Kind::MetaProperty | Kind::ExportSpecifier | Kind::ExportAllDeclaration | Kind::ImportAttribute => true,
        Kind::ImportSpecifier => !is_part(Field::local),
        _ => false,
    }
}

impl Scopes {
    pub fn of(tree: &Tree) -> Self {
        let mut scopes = Scopes {
            above: vec![NONE; tree.len()],
            variables: Vec::new(),
            assigned: HashSet::new(),
            is_open: false,
            all: Vec::new(),
            scopes: Vec::new(),
            opened: HashMap::new(),
            stands: vec![Stands::Not; tree.len()],
        };
        let order = scopes.declare_all(tree);
        for (id, scope) in &order {
            scopes.find(tree, *id, *scope);
        }
        for (id, _) in &order {
            scopes.write(tree, *id);
        }
        let mut seen = HashSet::new();
        let names = scopes.scopes.iter().flat_map(|scope| scope.order.iter().map(|name| scope.names[name]));
        scopes.variables = names.filter(|variable| seen.insert(*variable)).collect();
        scopes
    }
    pub fn variable(&self, id: VariableId) -> &Variable {
        &self.all[id as usize]
    }
    pub fn stands(&self, id: Id) -> Stands {
        self.stands[id as usize]
    }
    /// The variable that a name stands for, if the script declares it
    pub fn variable_of(&self, id: Id) -> Option<VariableId> {
        match self.stands(id) {
            Stands::For(variable) => Some(variable),
            _ => None,
        }
    }

    /// The scope of the variables that a node declares for what is in it
    pub fn opened_by(&self, id: Id) -> Option<ScopeId> {
        self.opened.get(&id).copied()
    }
    /// The one around it, which the whole script does not have
    pub fn around(&self, scope: ScopeId) -> Option<ScopeId> {
        self.scopes[scope as usize].above
    }
    pub fn node(&self, scope: ScopeId) -> Id {
        self.scopes[scope as usize].node
    }
    /// The variables of a scope in the order in which they were declared
    pub fn names(&self, scope: ScopeId) -> impl Iterator<Item = VariableId> + '_ {
        let scope = &self.scopes[scope as usize];
        scope.order.iter().map(|name| scope.names[name])
    }

    fn open(&mut self, node: Id, above: Option<ScopeId>, is_body: bool) -> ScopeId {
        self.scopes.push(Scope { node, above, is_body, ..Scope::default() });
        let scope = self.scopes.len() as ScopeId - 1;
        self.opened.insert(node, scope);
        scope
    }
    /// The one of the function or script around it, where a `var` lies
    pub fn body(&self, mut scope: ScopeId) -> ScopeId {
        while let Scope { is_body: false, above: Some(above), .. } = self.scopes[scope as usize] {
            scope = above;
        }
        scope
    }
    fn declare(&mut self, tree: &Tree, scope: ScopeId, id: Id, made: Made, at: Id, init: Id) {
        let What::Name(name) = tree.node(id).what else { return };
        let of = scope;
        let scope = &mut self.scopes[scope as usize];
        if let Some(old) = scope.names.get(&name) {
            let old = &mut self.all[*old as usize];
            if init != NONE || made == Made::Function {
                old.writes.push(id);
            }
            old.declared.push(id);
            return;
        }
        scope.names.insert(name, self.all.len() as VariableId);
        scope.order.push(name);
        let (refs, writes) = (Vec::new(), Vec::new());
        self.all.push(Variable { name, made, scope: of, at, init, declared: vec![id], refs, writes, is_caught: false });
    }
    /// `catch (e) { var e = 1; }` declares `e` for the function and gives the value to the caught error.
    fn share_caught(&mut self, scope: ScopeId, name: Word) {
        let body = self.body(scope);
        let mut at = scope;
        while at != body {
            let Scope { names, above, .. } = &self.scopes[at as usize];
            let caught = names.get(&name).copied().filter(|one| self.all[*one as usize].made == Made::Catch);
            if let (Some(caught), Some(variable)) = (caught, self.scopes[body as usize].names.get(&name).copied()) {
                let declared = self.all[caught as usize].declared.clone();
                let one = &mut self.all[variable as usize];
                one.declared.extend(&declared);
                one.writes.extend(&declared);
                (one.is_caught, one.init) = (true, NONE);
                self.scopes[at as usize].names.insert(name, variable);
                return;
            }
            let Some(above) = *above else { return };
            at = above;
        }
    }
    /// Makes the scopes and what is declared in them. All nodes with the scope in which each stands, those above others
    /// first.
    fn declare_all(&mut self, tree: &Tree) -> Vec<(Id, ScopeId)> {
        let program = self.open(tree.root, None, true);
        let (mut order, mut left) = (Vec::new(), vec![(tree.root, NONE, program)]);
        while let Some((id, above, scope)) = left.pop() {
            self.above[id as usize] = above;
            order.push((id, scope));
            let kind = tree.node(id).kind;
            let name = tree.get(id, Field::id).unwrap_or(NONE);
            let mut inner = scope;
            let mut params = None;
            match kind {
                Kind::WithStatement => self.is_open = true,
                _ if is_function(kind) => {
                    if kind == Kind::FunctionDeclaration && name != NONE {
                        self.declare(tree, self.body(scope), name, Made::Function, id, id);
                    }
                    inner = self.open(id, Some(scope), true);
                    if kind == Kind::FunctionExpression && name != NONE {
                        self.declare(tree, inner, name, Made::Name, id, id);
                    }
                    for param in tree.all(id, Field::params) {
                        for one in targets(tree, param) {
                            self.declare(tree, inner, one, Made::Param, id, NONE);
                        }
                    }
                    // A default value sees the parameters and what is outside, never what the body declares.
                    let names = self.scopes[inner as usize].names.clone();
                    self.scopes.push(Scope { node: id, above: Some(scope), is_body: true, names, order: Vec::new() });
                    params = Some(self.scopes.len() as ScopeId - 1);
                }
                Kind::StaticBlock => inner = self.open(id, Some(scope), true),
                Kind::ClassDeclaration | Kind::ClassExpression => {
                    let is_statement = kind == Kind::ClassDeclaration;
                    if is_statement && name != NONE {
                        self.declare(tree, scope, name, Made::Class, id, id);
                    }
                    inner = self.open(id, Some(scope), false);
                    if !is_statement && name != NONE {
                        self.declare(tree, inner, name, Made::Name, id, id);
                    }
                }
                Kind::BlockStatement if above != NONE && is_function(tree.node(above).kind) => {}
                Kind::BlockStatement
                | Kind::ForStatement
                | Kind::ForInStatement
                | Kind::ForOfStatement
                | Kind::SwitchStatement
                | Kind::CatchClause => {
                    inner = self.open(id, Some(scope), false);
                    if let (Kind::CatchClause, Some(param)) = (kind, tree.get(id, Field::param)) {
                        for one in targets(tree, param) {
                            self.declare(tree, inner, one, Made::Catch, id, NONE);
                        }
                    }
                }
                Kind::VariableDeclaration => self.declare_variables(tree, id, scope),
                Kind::ImportSpecifier | Kind::ImportDefaultSpecifier | Kind::ImportNamespaceSpecifier => {
                    let local = tree.get(id, Field::local).unwrap_or(NONE);
                    self.declare(tree, scope, local, Made::Import, id, NONE);
                }
                _ => {}
            }
            let from = left.len();
            let body = tree.get(id, Field::body);
            let scope_of = |part| match params {
                Some(params) if Some(part) != body => params,
                _ => inner,
            };
            left.extend(tree.below(id).map(|part| (part, id, scope_of(part))));
            left[from..].reverse();
        }
        order
    }
    fn declare_variables(&mut self, tree: &Tree, id: Id, scope: ScopeId) {
        let made = match tree.node(id).what {
            What::Sign("var") => Made::Var,
            What::Sign("let") => Made::Let,
            What::Sign("const") => Made::Const,
            What::Sign("using") => Made::Using,
            _ => Made::AwaitUsing,
        };
        let to = if made == Made::Var { self.body(scope) } else { scope };
        for one in tree.all(id, Field::declarations) {
            let pattern = tree.get(one, Field::id).unwrap_or(NONE);
            let init = tree.get(one, Field::init).unwrap_or(NONE);
            for name in targets(tree, pattern) {
                self.declare(tree, to, name, made, one, if name == pattern { init } else { NONE });
                if let (Made::Var, What::Name(name)) = (made, tree.node(name).what) {
                    self.share_caught(scope, name);
                }
            }
        }
    }
    /// Finds what a name stands for that is in a scope.
    fn find(&mut self, tree: &Tree, id: Id, scope: ScopeId) {
        let (Kind::Identifier, What::Name(name)) = (tree.node(id).kind, tree.node(id).what) else { return };
        let above = self.above[id as usize];
        if is_label(tree, id, above) {
            return;
        }
        // The name of a function stands for it outside, whatever the function itself calls so.
        let is_statement = matches!(tree.node(above).kind, Kind::FunctionDeclaration | Kind::ClassDeclaration);
        let is_own = is_statement && tree.get(above, Field::id) == Some(id);
        let mut at = if is_own { self.scopes[scope as usize].above } else { Some(scope) };
        let mut found = None;
        while let (Some(scope), None) = (at, found) {
            let scope = &self.scopes[scope as usize];
            found = scope.names.get(&name).copied();
            at = scope.above;
        }
        self.stands[id as usize] = found.map_or(Stands::Outside, Stands::For);
        match found {
            Some(found) => {
                let variable = &mut self.all[found as usize];
                if !variable.declared.contains(&id) {
                    variable.refs.push(id);
                }
            }
            None => {
                let is_called = tree.is(above, Kind::CallExpression) && tree.get(above, Field::callee) == Some(id);
                self.is_open |= is_called && Words::known(name) == "eval";
            }
        }
    }
    fn write(&mut self, tree: &Tree, id: Id) {
        let to: Vec<Id> = match tree.node(id).kind {
            Kind::AssignmentExpression => tree.get(id, Field::left).into_iter().collect(),
            Kind::UpdateExpression => tree.get(id, Field::argument).into_iter().collect(),
            Kind::ForInStatement | Kind::ForOfStatement => {
                let left = tree.get(id, Field::left).unwrap_or(NONE);
                let is_new = tree.is(left, Kind::VariableDeclaration);
                let ids = tree.all(left, Field::declarations).filter_map(|one| tree.get(one, Field::id));
                if is_new {
                    ids.collect()
                } else {
                    vec![left]
                }
            }
            _ => return,
        };
        for id in to.into_iter().flat_map(|one| targets(tree, one)) {
            match (self.stands(id), tree.node(id).what) {
                (Stands::For(variable), _) => self.all[variable as usize].writes.push(id),
                (Stands::Outside, What::Name(name)) => _ = self.assigned.insert(name),
                _ => {}
            }
        }
    }
    /// The variables that a node uses and that are declared outside of it, and the names nobody declares, each once
    pub fn used_by(&self, tree: &Tree, id: Id) -> (Vec<VariableId>, Vec<Word>) {
        let (mut variables, mut names) = (Vec::new(), Vec::new());
        let (mut seen, mut seen_names) = (HashSet::new(), HashSet::new());
        let (start, end) = (tree.node(id).start, tree.node(id).end);
        for one in tree.walk(id) {
            match (self.stands(one), tree.node(one).what) {
                (Stands::For(variable), _) if seen.insert(variable) => {
                    let is_in = |id: &Id| tree.node(*id).start >= start && tree.node(*id).end <= end;
                    if !self.variable(variable).declared.iter().any(is_in) {
                        variables.push(variable);
                    }
                }
                (Stands::Outside, What::Name(name)) if seen_names.insert(name) => names.push(name),
                _ => {}
            }
        }
        (variables, names)
    }
}
