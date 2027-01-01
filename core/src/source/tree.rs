//! The tree of a script. Its parts have the names that ESTree gives them, so what was written for the parser of today
//! can be read beside it.

use super::lexer::{Word, Words};

pub type Id = u32;
pub const NONE: Id = u32::MAX;

macro_rules! named {
    ($(#[$about:meta])* $name:ident { $($one:ident),* $(,)? }) => {
        $(#[$about])*
        #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
        pub enum $name { $($one),* }
        impl $name {
            pub fn name(self) -> &'static str {
                match self { $($name::$one => stringify!($one)),* }
            }
        }
    };
}
named!(Kind {
    ArrayExpression,
    ArrayPattern,
    ArrowFunctionExpression,
    AssignmentExpression,
    AssignmentPattern,
    AwaitExpression,
    BinaryExpression,
    BlockStatement,
    BreakStatement,
    CallExpression,
    CatchClause,
    ChainExpression,
    ClassBody,
    ClassDeclaration,
    ClassExpression,
    ConditionalExpression,
    ContinueStatement,
    DebuggerStatement,
    DoWhileStatement,
    EmptyStatement,
    ExportAllDeclaration,
    ExportDefaultDeclaration,
    ExportNamedDeclaration,
    ExportSpecifier,
    ExpressionStatement,
    ForInStatement,
    ForOfStatement,
    ForStatement,
    FunctionDeclaration,
    FunctionExpression,
    Identifier,
    IfStatement,
    ImportAttribute,
    ImportDeclaration,
    ImportDefaultSpecifier,
    ImportExpression,
    ImportNamespaceSpecifier,
    ImportSpecifier,
    LabeledStatement,
    Literal,
    LogicalExpression,
    MemberExpression,
    MetaProperty,
    MethodDefinition,
    NewExpression,
    ObjectExpression,
    ObjectPattern,
    PrivateIdentifier,
    Program,
    Property,
    PropertyDefinition,
    RestElement,
    ReturnStatement,
    SequenceExpression,
    SpreadElement,
    StaticBlock,
    Super,
    SwitchCase,
    SwitchStatement,
    TaggedTemplateExpression,
    TemplateElement,
    TemplateLiteral,
    ThisExpression,
    ThrowStatement,
    TryStatement,
    UnaryExpression,
    UpdateExpression,
    VariableDeclaration,
    VariableDeclarator,
    WhileStatement,
    WithStatement,
    YieldExpression,
});
named!(
    /// What a part is of the one above. In small letters it is the name that ESTree has.
    #[allow(non_camel_case_types)]
    Field {
        alternate,
        argument,
        arguments,
        attributes,
        block,
        body,
        callee,
        cases,
        consequent,
        declaration,
        declarations,
        discriminant,
        elements,
        exported,
        expression,
        expressions,
        finalizer,
        handler,
        id,
        imported,
        init,
        key,
        label,
        left,
        local,
        meta,
        object,
        options,
        param,
        params,
        properties,
        property,
        quasi,
        quasis,
        right,
        source,
        specifiers,
        superClass,
        tag,
        test,
        update,
        value,
    }
);

/// What a node says beside its parts
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum What {
    Nothing,
    /// The name of an identifier
    Name(Word),
    /// An operator, the kind of a declaration such as `let`, or that of a property such as `get`
    Sign(&'static str),
    Number(f64),
    Text(Word),
    BigInt(Word),
    Bool(bool),
    Null,
    RegExp {
        pattern: Word,
        flags: Word,
    },
    Template {
        cooked: Option<Word>,
        raw: Word,
    },
}
/// Whether something holds for a node. Several can.
pub mod is {
    pub const COMPUTED: u16 = 1;
    pub const SHORTHAND: u16 = 2;
    pub const METHOD: u16 = 4;
    pub const STATIC: u16 = 8;
    pub const OPTIONAL: u16 = 16;
    pub const ASYNC: u16 = 32;
    pub const GENERATOR: u16 = 64;
    /// An arrow function without braces
    pub const EXPRESSION: u16 = 128;
    pub const PREFIX: u16 = 256;
    /// `yield*`
    pub const DELEGATE: u16 = 512;
    /// `for await`
    pub const AWAIT: u16 = 1024;
    pub const TAIL: u16 = 2048;
    /// Such as `'use strict'`
    pub const DIRECTIVE: u16 = 4096;
    /// It stands in brackets, which are no part of it.
    pub const IN_BRACKETS: u16 = 8192;
}
#[derive(Clone, Copy, Debug)]
pub struct Node {
    pub kind: Kind,
    pub is: u16,
    /// Letters of the text as JavaScript counts them
    pub start: u32,
    pub end: u32,
    pub what: What,
    pub(super) first: u32,
    pub(super) count: u32,
}
pub struct Tree {
    pub(super) nodes: Vec<Node>,
    /// The parts of all nodes. `NONE` is a hole in a list.
    pub(super) parts: Vec<(Field, Id)>,
    pub root: Id,
    pub is_module: bool,
    pub words: Words,
}
impl Tree {
    pub fn node(&self, id: Id) -> &Node {
        &self.nodes[id as usize]
    }
    pub fn is(&self, id: Id, kind: Kind) -> bool {
        id != NONE && self.node(id).kind == kind
    }
    pub fn has(&self, id: Id, flag: u16) -> bool {
        self.node(id).is & flag != 0
    }
    pub fn len(&self) -> usize {
        self.nodes.len()
    }
    pub fn is_empty(&self) -> bool {
        self.nodes.is_empty()
    }
    /// All parts, in the order of the text, except the key of `{ a }`, which has only its value
    pub fn parts(&self, id: Id) -> &[(Field, Id)] {
        let node = self.node(id);
        &self.parts[node.first as usize..(node.first + node.count) as usize]
    }
    pub fn get(&self, id: Id, field: Field) -> Option<Id> {
        self.parts(id).iter().find(|(of, part)| *of == field && *part != NONE).map(|(_, part)| *part)
    }
    pub fn all(&self, id: Id, field: Field) -> impl Iterator<Item = Id> + '_ {
        self.parts(id).iter().filter(move |(of, _)| *of == field).map(|(_, part)| *part)
    }
    /// The nodes right below one, in the order of the text
    pub fn below(&self, id: Id) -> impl Iterator<Item = Id> + '_ {
        let is_short = self.has(id, is::SHORTHAND);
        let parts = self.parts(id).iter();
        parts.filter(move |(field, part)| *part != NONE && !(is_short && *field == Field::key)).map(|(_, part)| *part)
    }
    /// The node and all that is in it, those above others first
    pub fn walk(&self, id: Id) -> Vec<Id> {
        let (mut out, mut left) = (Vec::new(), vec![id]);
        while let Some(id) = left.pop() {
            out.push(id);
            let from = left.len();
            left.extend(self.below(id));
            left[from..].reverse();
        }
        out
    }
}
