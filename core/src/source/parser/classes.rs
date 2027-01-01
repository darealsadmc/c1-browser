//! Classes and what is in them.

use super::*;

impl Parser<'_> {
    pub(super) fn class(&mut self, start: u32, is_statement: bool, may_lack_name: bool) -> Read<Id> {
        self.next()?;
        let was_strict = std::mem::replace(&mut self.inside.is_strict, true);
        let mut id = NONE;
        if self.is_name() && !self.sees("extends") {
            id = self.identifier()?;
            if is_statement {
                self.check_target(id, Bind::Lexical, &mut None)?;
            } else {
                self.check_target(id, Bind::Outside, &mut None)?;
            }
        } else if is_statement && !may_lack_name {
            return self.unexpected();
        }
        let above = if self.eat("extends")? { self.access(None, false)? } else { NONE };
        let begun = self.token.start;
        self.expect("{")?;
        let mut all = Vec::new();
        let mut has_constructor = false;
        let mut private = HashMap::new();
        while !self.sees("}") {
            if self.eat(";")? {
                continue;
            }
            let one = self.member(above != NONE)?;
            all.push((Field::body, one));
            let key = self.part(one, Field::key);
            if key != NONE && self.is(key, Kind::PrivateIdentifier) {
                let as_what = match self.at(one).what {
                    What::Sign(sign @ ("get" | "set")) => (sign, self.at(one).is & is::STATIC),
                    _ => ("", 0),
                };
                // Only a getter and a setter can share a name, and then nothing else can have it.
                let is_pair = |old: (&str, u16)| !old.0.is_empty() && old.0 != as_what.0 && old.1 == as_what.1;
                let fits = |old| !as_what.0.is_empty() && is_pair(old);
                match private.insert(self.word_of(key), as_what) {
                    Some(old) if !fits(old) => return wrong(self.at(key).start, "this name is declared already"),
                    Some(_) => _ = private.insert(self.word_of(key), ("", 0)),
                    None => {}
                }
            }
            if self.is(one, Kind::MethodDefinition) && self.at(one).what == What::Sign("constructor") {
                if has_constructor {
                    return wrong(self.at(one).start, "a second constructor");
                }
                has_constructor = true;
            }
        }
        self.inside.is_strict = was_strict;
        self.next()?;
        let body = self.node(Kind::ClassBody, begun, &all);
        let kind = if is_statement { Kind::ClassDeclaration } else { Kind::ClassExpression };
        Ok(self.node(kind, start, &[(Field::id, id), (Field::superClass, above), (Field::body, body)]))
    }
    /// Whether the word that is read is a name of its own, as `get` in `get = 1` and `static` in `static() {}`
    pub(super) fn is_own_name(&self) -> bool {
        self.token.kind == Of::End || matches!(self.token.is, "(" | "=" | ";" | "}") && self.token.kind == Of::Sign
    }
    pub(super) fn member(&mut self, is_derived: bool) -> Read<Id> {
        let start = self.token.start;
        let mut key = NONE; // Of a word that turned out to be the name
        let (mut is_static, mut is_async, mut is_generator, mut kind) = (false, false, false, "method");
        if self.sees("static") {
            let word = self.word()?;
            if self.sees("{") {
                return self.static_block(start);
            }
            if self.is_own_name() {
                key = word;
            } else {
                is_static = true;
            }
        }
        if key == NONE && self.sees("async") {
            let word = self.word()?;
            if self.is_own_name() || self.token.is_after_line {
                key = word;
            } else {
                is_async = true;
            }
        }
        if key == NONE && self.eat("*")? {
            is_generator = true;
        }
        if key == NONE && !is_async && !is_generator && (self.sees("get") || self.sees("set")) {
            let is = self.token.is;
            let word = self.word()?;
            // `get` in a line of its own is a field, unless a name follows. `get *a` is a field too.
            if self.is_own_name() || (self.token.is_after_line && self.sees("*")) {
                key = word;
            } else {
                kind = is;
            }
        }
        let mut is_computed = false;
        if key == NONE {
            (key, is_computed) = self.key(true)?;
        }
        let is_named = |p: &Self, name: &str| {
            !is_computed
                && match p.at(key).what {
                    What::Name(word) => p.is(key, Kind::Identifier) && Words::known(word) == name,
                    What::Text(word) => Words::known(word) == name,
                    _ => false,
                }
        };
        let is_private_constructor =
            self.is(key, Kind::PrivateIdentifier) && Words::known(self.word_of(key)) == "constructor";
        if is_private_constructor {
            return wrong(self.at(key).start, "no private name can be `constructor`");
        }
        let flags = if is_static { is::STATIC } else { 0 } | if is_computed { is::COMPUTED } else { 0 };
        if self.sees("(") || kind != "method" || is_async || is_generator {
            let is_constructor = !is_static && is_named(self, "constructor");
            if is_constructor && (kind != "method" || is_generator || is_async) {
                return wrong(self.at(key).start, "a constructor can not be this");
            }
            if is_static && is_named(self, "prototype") {
                return wrong(self.at(key).start, "a class has its `prototype` already");
            }
            let value = self.method(is_generator, is_async, kind == "set", is_constructor && is_derived)?;
            self.check_accessor(kind, value)?;
            let kind = if is_constructor { "constructor" } else { kind };
            let id = self.signed(Kind::MethodDefinition, start, kind, &[(Field::key, key), (Field::value, value)]);
            return Ok(self.mark(id, flags));
        }
        if is_named(self, "constructor") || (is_static && is_named(self, "prototype")) {
            return wrong(self.at(key).start, "no field can have this name");
        }
        let mut value = NONE;
        if self.eat("=")? {
            let inside = Inside { is_strict: true, has_target: true, is_field: true, ..Inside::default() };
            let was = self.enters(inside);
            self.declared.open(Scope::Function);
            value = self.assign(false, None)?;
            self.declared.close();
            self.leaves(was);
        }
        self.semicolon()?;
        let id = self.node(Kind::PropertyDefinition, start, &[(Field::key, key), (Field::value, value)]);
        Ok(self.mark(id, flags))
    }
    pub(super) fn check_accessor(&self, kind: &str, value: Id) -> Read<()> {
        let count = self.parts_of(value).iter().filter(|(field, _)| *field == Field::params).count();
        if (kind == "get" && count != 0) || (kind == "set" && count != 1) {
            return wrong(self.at(value).start, "a getter takes nothing, and a setter one value");
        }
        Ok(())
    }
    pub(super) fn static_block(&mut self, start: u32) -> Read<Id> {
        let inside = Inside { is_strict: true, has_target: true, is_field: true, is_static: true, ..Inside::default() };
        self.next()?;
        let was = self.enters(inside);
        self.declared.open(Scope::Static);
        let mut body = Vec::new();
        while !self.sees("}") {
            body.push((Field::body, self.statement(None, false)?));
        }
        self.declared.close();
        self.leaves(was);
        self.next()?;
        Ok(self.node(Kind::StaticBlock, start, &body))
    }
}
