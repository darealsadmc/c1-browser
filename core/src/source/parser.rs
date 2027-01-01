//! Turns a text into its tree. One word is known ahead. Where that does not say what follows, as with `(a, b)` before
//! `=>`, the text is read as an expression first and taken for a pattern afterwards.

mod classes;
mod expressions;
mod functions;
mod modules;
mod patterns;
mod statements;

use super::lexer::{wrong, Kind as Of, Lexer, Read, Token, Word, Words, Wrong, NOWHERE};
use super::names::{Bind, Declared, Of as Scope};
use super::tree::{is, Field, Id, Kind, Node, Tree, What, NONE};
use std::collections::{HashMap, HashSet};

/// Parts in each other, counted up to three times for each. It has to fit on the stack that `deep` gives; a page has
/// only the one of its thread.
const DEEPEST: u32 = if cfg!(target_family = "wasm") { 1_000 } else { 100_000 };

type Parts = Vec<(Field, Id)>;

/// Places where a text is right as a pattern and wrong as an expression, or the other way round
#[derive(Clone, Copy)]
struct Open {
    /// `{ a = 1 }`
    shorthand: u32,
    /// `[...a,]`
    comma: u32,
    /// `[(a.b)]`
    assign: u32,
    /// `((a))`
    bind: u32,
    /// `__proto__` twice
    proto: u32,
}
impl Default for Open {
    fn default() -> Self {
        Open { shorthand: NOWHERE, comma: NOWHERE, assign: NOWHERE, bind: NOWHERE, proto: NOWHERE }
    }
}
/// What holds in the function that is read
#[derive(Clone, Copy, Default)]
struct Inside {
    is_generator: bool,
    is_async: bool,
    is_strict: bool,
    may_return: bool,
    /// `new.target` is known. A script may be the body of a function, as `return` at its top shows.
    has_target: bool,
    /// The value of a field of a class, or its static block: no `arguments` there, also not in an arrow function
    is_field: bool,
    /// A static block, where no name can be `await`
    is_static: bool,
    /// A constructor of a class that extends another
    may_super: bool,
}
#[derive(Clone, Copy, PartialEq)]
enum Label {
    Loop,
    Switch,
    Named { word: Word, is_loop: bool, at: u32 },
}
#[derive(Clone, Copy, Default)]
struct Made {
    is_statement: bool,
    is_hanging: bool,
    is_async: bool,
    /// `export default function () {}`
    may_lack_name: bool,
}

struct Parser<'a> {
    lexer: Lexer<'a>,
    token: Token,
    /// Where the one before ended
    last: u32,
    nodes: Vec<Node>,
    parts: Parts,
    inside: Inside,
    declared: Declared,
    labels: Vec<Label>,
    deep: u32,
    /// Where `yield`, `await` or a name `await` stood that a parameter may not have
    yielded: u32,
    awaited: u32,
    named_await: u32,
    /// Where an arrow function could begin
    arrow: u32,
    /// Whether `in` ends the body of an arrow function that begins there
    arrow_no_in: bool,
    is_module: bool,
}

/// The tree of a text. Whether it is a module nobody says: it is read as a script first, where `await` is a name.
pub fn parse(text: &[u16]) -> Read<Tree> {
    parse_as(text, false).or_else(|wrong| parse_as(text, true).map_err(|_| wrong))
}
pub fn parse_as(text: &[u16], is_module: bool) -> Read<Tree> {
    let mut lexer = Lexer::new(text, is_module);
    let token = lexer.next()?;
    let mut parser = Parser {
        lexer,
        token,
        last: 0,
        nodes: Vec::new(),
        parts: Vec::new(),
        inside: Inside {
            is_strict: is_module,
            is_async: is_module,
            has_target: !is_module,
            may_return: true,
            ..Inside::default()
        },
        declared: Declared::default(),
        labels: Vec::new(),
        deep: 0,
        yielded: NOWHERE,
        awaited: NOWHERE,
        named_await: NOWHERE,
        arrow: NOWHERE,
        arrow_no_in: false,
        is_module,
    };
    let root = parser.program()?;
    let Parser { lexer, nodes, parts, .. } = parser;
    Ok(Tree { nodes, parts, root, is_module, words: lexer.words })
}

impl Parser<'_> {
    // Words and signs

    fn next(&mut self) -> Read<()> {
        if self.token.old != NOWHERE && self.inside.is_strict {
            return wrong(self.token.old, "strict code has no such numbers and escapes");
        }
        self.last = self.token.end;
        self.token = self.lexer.next()?;
        Ok(())
    }
    /// The word or sign behind the one that is read. Nothing if none can be read there, as in a regular expression.
    fn peek(&mut self) -> Option<Token> {
        let at = self.lexer.at;
        let token = self.lexer.next().ok();
        self.lexer.at = at;
        token
    }
    /// A sign, or a word that was not written with an escape
    fn sees(&self, what: &str) -> bool {
        self.token.is == what && !self.token.is_escaped && matches!(self.token.kind, Of::Name | Of::Sign)
    }
    fn eat(&mut self, what: &str) -> Read<bool> {
        let is_it = self.sees(what);
        if is_it {
            self.next()?;
        }
        Ok(is_it)
    }
    fn expect(&mut self, what: &'static str) -> Read<()> {
        if self.eat(what)? {
            Ok(())
        } else {
            self.unexpected()
        }
    }
    fn unexpected<T>(&self) -> Read<T> {
        wrong(self.token.start, "this is not expected here")
    }
    fn can_end(&self) -> bool {
        self.token.kind == Of::End || self.sees("}") || self.token.is_after_line
    }
    fn semicolon(&mut self) -> Read<()> {
        if self.eat(";")? || self.can_end() {
            Ok(())
        } else {
            self.unexpected()
        }
    }
    fn is_name(&self) -> bool {
        self.token.kind == Of::Name
    }
    fn within<T>(&mut self, read: impl FnOnce(&mut Self) -> Read<T>) -> Read<T> {
        self.deep += 1;
        if self.deep > DEEPEST {
            return wrong(self.token.start, "too many parts lie in each other");
        }
        let out = read(self);
        self.deep -= 1;
        out
    }

    // Nodes

    fn node_to(&mut self, kind: Kind, start: u32, end: u32, what: What, parts: &[(Field, Id)]) -> Id {
        let first = self.parts.len() as u32;
        self.parts.extend(parts.iter().filter(|(field, id)| *id != NONE || *field == Field::elements));
        let count = self.parts.len() as u32 - first;
        self.nodes.push(Node { kind, is: 0, start, end, what, first, count });
        self.nodes.len() as Id - 1
    }
    fn node(&mut self, kind: Kind, start: u32, parts: &[(Field, Id)]) -> Id {
        self.node_to(kind, start, self.last, What::Nothing, parts)
    }
    fn signed(&mut self, kind: Kind, start: u32, sign: &'static str, parts: &[(Field, Id)]) -> Id {
        self.node_to(kind, start, self.last, What::Sign(sign), parts)
    }
    fn mark(&mut self, id: Id, flags: u16) -> Id {
        self.nodes[id as usize].is |= flags;
        id
    }
    fn at(&self, id: Id) -> &Node {
        &self.nodes[id as usize]
    }
    fn is(&self, id: Id, kind: Kind) -> bool {
        self.at(id).kind == kind
    }
    fn part(&self, id: Id, field: Field) -> Id {
        let Node { first, count, .. } = *self.at(id);
        let parts = &self.parts[first as usize..(first + count) as usize];
        parts.iter().find(|(of, _)| *of == field).map_or(NONE, |(_, part)| *part)
    }
    fn parts_of(&self, id: Id) -> Parts {
        let Node { first, count, .. } = *self.at(id);
        self.parts[first as usize..(first + count) as usize].to_vec()
    }
    fn word_of(&self, id: Id) -> Word {
        if let What::Name(word) = self.at(id).what {
            word
        } else {
            0
        }
    }

    // The whole text

    fn program(&mut self) -> Read<Id> {
        self.declared.open(Scope::Top);
        if self.is_module {
            self.declared.is_module();
        }
        self.inside.is_strict |= self.asks_for_strict(0);
        let mut body = Vec::new();
        let mut may_direct = true;
        while self.token.kind != Of::End {
            body.push((Field::body, self.statement_or_directive(None, true, &mut may_direct)?));
        }
        if let Some(at) = self.declared.exported.values().min() {
            return wrong(*at, "this is exported and not declared");
        }
        self.declared.close();
        let end = self.lexer.text.len() as u32;
        Ok(self.node_to(Kind::Program, 0, end, What::Nothing, &body))
    }
    /// Whether the texts that a function or a script begins with say `use strict`. `from`: where it begins.
    fn asks_for_strict(&mut self, from: u32) -> bool {
        let at = self.lexer.at;
        self.lexer.at = from as usize;
        let mut found = false;
        while let Ok(token) = self.lexer.next() {
            if token.kind != Of::Text {
                break;
            }
            let after = self.lexer.at;
            let Ok(next) = self.lexer.next() else { break };
            let goes_on = "( ` . [ + - / * % < > = , ? ^ & | == === != !== >= <= && || ?? ?. ** << >> >>> /= += -= *= \
                %= &= |= ^= <<= >>= >>>= **= &&= ||= ??= in instanceof";
            let is_over = next.is == ";"
                || next.is == "}"
                || next.kind == Of::End
                || (next.is_after_line
                    && (next.is.is_empty() || !goes_on.split_ascii_whitespace().any(|s| s == next.is)));
            if !is_over {
                break;
            }
            let raw = &self.lexer.text[token.start as usize + 1..token.end as usize - 1];
            if raw.iter().copied().eq("use strict".encode_utf16()) {
                found = true;
                break;
            }
            self.lexer.at = if next.is == ";" { self.lexer.at } else { after };
        }
        self.lexer.at = at;
        found
    }
}
impl From<Wrong> for String {
    fn from(wrong: Wrong) -> String {
        format!("{} at {}", wrong.why, wrong.at)
    }
}
