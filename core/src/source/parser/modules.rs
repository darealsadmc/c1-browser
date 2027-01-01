//! What only a module has: `import` and `export`.

use super::*;

impl Parser<'_> {
    pub(super) fn export(&mut self, start: u32, is_top: bool) -> Read<Id> {
        if !is_top || !self.is_module {
            return self.unexpected();
        }
        self.next()?;
        if self.eat("*")? {
            let exported = if self.eat("as")? { self.name_or_text()? } else { NONE };
            self.exports(exported)?;
            let mut parts = vec![(Field::exported, exported)];
            self.source(&mut parts)?;
            return Ok(self.node(Kind::ExportAllDeclaration, start, &parts));
        }
        let begun = self.token.start;
        if self.sees("default") {
            self.next()?;
            let word = self.lexer.words.of(&"default".encode_utf16().collect::<Vec<_>>());
            self.exports_word(word, begun)?;
            let begun = self.token.start;
            let declaration = if self.sees("function") || self.is_async_function() {
                let is_async = self.eat("async")?;
                self.next()?;
                let made = Made { is_statement: true, is_async, may_lack_name: true, ..Made::default() };
                self.function(begun, made)?
            } else if self.sees("class") {
                self.class(begun, true, true)?
            } else {
                let value = self.assign(false, None)?;
                self.semicolon()?;
                value
            };
            return Ok(self.node(Kind::ExportDefaultDeclaration, start, &[(Field::declaration, declaration)]));
        }
        if !self.sees("{") {
            let fits = ["var", "const", "class", "function"].iter().any(|word| self.sees(word));
            if !(fits || self.is_let(None) || self.is_async_function()) {
                return self.unexpected();
            }
            let declaration = self.statement(None, false)?;
            let mut names = Vec::new();
            if self.is(declaration, Kind::VariableDeclaration) {
                for (_, one) in self.parts_of(declaration) {
                    self.names_in(self.part(one, Field::id), &mut names);
                }
            } else {
                names.push(self.part(declaration, Field::id));
            }
            for name in names {
                self.exports(name)?;
            }
            return Ok(self.node(Kind::ExportNamedDeclaration, start, &[(Field::declaration, declaration)]));
        }
        self.next()?;
        let mut parts = Vec::new();
        let mut locals = Vec::new();
        while !self.eat("}")? {
            if !parts.is_empty() {
                self.expect(",")?;
                if self.eat("}")? {
                    break;
                }
            }
            let start = self.token.start;
            let kind = (self.token.kind, self.token.word);
            let local = self.name_or_text()?;
            let exported = if self.eat("as")? { self.name_or_text()? } else { NONE };
            self.exports(if exported == NONE { local } else { exported })?;
            locals.push((local, kind));
            // Without another name both are the same node in the text.
            let exported = if exported == NONE { local } else { exported };
            let one = self.node(Kind::ExportSpecifier, start, &[(Field::local, local), (Field::exported, exported)]);
            parts.push((Field::specifiers, one));
        }
        if self.sees("from") {
            self.source(&mut parts)?;
        } else {
            for (local, (kind, word)) in locals {
                let at = self.at(local).start;
                if kind != Of::Name || Words::is_reserved_when_strict(word) || Words::known(word) == "await" {
                    return wrong(at, "no variable can have this name");
                }
                if !self.declared.is_declared_at_top(word) {
                    self.declared.exported.entry(word).or_insert(at);
                }
            }
            self.semicolon()?;
        }
        Ok(self.node(Kind::ExportNamedDeclaration, start, &parts))
    }
    pub(super) fn exports(&mut self, name: Id) -> Read<()> {
        if name == NONE {
            return Ok(());
        }
        let (What::Name(word) | What::Text(word)) = self.at(name).what else { return Ok(()) };
        self.exports_word(word, self.at(name).start)
    }
    pub(super) fn exports_word(&mut self, word: Word, at: u32) -> Read<()> {
        if self.declared.exports(word) {
            Ok(())
        } else {
            wrong(at, "this name is exported already")
        }
    }
    /// All names that a pattern gives a value to
    pub(super) fn names_in(&self, id: Id, out: &mut Vec<Id>) {
        match self.at(id).kind {
            Kind::Identifier => out.push(id),
            Kind::Property => self.names_in(self.part(id, Field::value), out),
            Kind::AssignmentPattern => self.names_in(self.part(id, Field::left), out),
            _ => {
                for (_, part) in self.parts_of(id) {
                    if part != NONE {
                        self.names_in(part, out);
                    }
                }
            }
        }
    }
    /// `from "…" with { … }`, and the end of the line
    pub(super) fn source(&mut self, parts: &mut Parts) -> Read<()> {
        self.expect("from")?;
        self.source_text(parts)
    }
    pub(super) fn source_text(&mut self, parts: &mut Parts) -> Read<()> {
        if self.token.kind != Of::Text {
            return self.unexpected();
        }
        parts.push((Field::source, self.atom(None, false)?));
        if self.eat("with")? {
            self.expect("{")?;
            let (mut seen, mut is_first) = (HashSet::new(), true);
            while !self.eat("}")? {
                if !is_first {
                    self.expect(",")?;
                    if self.eat("}")? {
                        break;
                    }
                }
                is_first = false;
                let start = self.token.start;
                let key = if self.token.kind == Of::Text { self.atom(None, false)? } else { self.word()? };
                if let What::Name(word) | What::Text(word) = self.at(key).what {
                    if !seen.insert(word) {
                        return wrong(start, "this is said twice");
                    }
                }
                self.expect(":")?;
                if self.token.kind != Of::Text {
                    return self.unexpected();
                }
                let value = self.atom(None, false)?;
                let one = self.node(Kind::ImportAttribute, start, &[(Field::key, key), (Field::value, value)]);
                parts.push((Field::attributes, one));
            }
        }
        self.semicolon()
    }
    /// A name of an export. It can be a text, but not one with half of a pair.
    pub(super) fn name_or_text(&mut self) -> Read<Id> {
        if self.token.kind != Of::Text {
            return self.word();
        }
        let units = self.lexer.words.units(self.token.word);
        if char::decode_utf16(units.iter().copied()).any(|c| c.is_err()) {
            return wrong(self.token.start, "half of a letter in a name");
        }
        self.atom(None, false)
    }
    pub(super) fn import(&mut self, start: u32, is_top: bool) -> Read<Id> {
        if !is_top || !self.is_module {
            return self.unexpected();
        }
        self.next()?;
        let mut parts = Vec::new();
        if self.token.kind == Of::Text {
            self.source_text(&mut parts)?;
            return Ok(self.node(Kind::ImportDeclaration, start, &parts));
        }
        let mut goes_on = true;
        if self.is_name() {
            let begun = self.token.start;
            let local = self.identifier()?;
            self.check_target(local, Bind::Lexical, &mut None)?;
            let one = self.node(Kind::ImportDefaultSpecifier, begun, &[(Field::local, local)]);
            parts.push((Field::specifiers, one));
            goes_on = self.eat(",")?;
        }
        let begun = self.token.start;
        if goes_on && self.eat("*")? {
            self.expect("as")?;
            let local = self.identifier()?;
            self.check_target(local, Bind::Lexical, &mut None)?;
            let one = self.node(Kind::ImportNamespaceSpecifier, begun, &[(Field::local, local)]);
            parts.push((Field::specifiers, one));
        } else if goes_on {
            self.expect("{")?;
            let mut is_first = true;
            while !self.eat("}")? {
                if !is_first {
                    self.expect(",")?;
                    if self.eat("}")? {
                        break;
                    }
                }
                is_first = false;
                let begun = self.token.start;
                let is_text = self.token.kind == Of::Text;
                let word = self.token.word;
                let imported = self.name_or_text()?;
                let local = if self.eat("as")? {
                    self.identifier()?
                } else if is_text {
                    return self.unexpected();
                } else {
                    self.check_name(word, begun)?;
                    imported
                };
                self.check_target(local, Bind::Lexical, &mut None)?;
                let both = [(Field::imported, imported), (Field::local, local)];
                parts.push((Field::specifiers, self.node(Kind::ImportSpecifier, begun, &both)));
            }
        }
        self.source(&mut parts)?;
        Ok(self.node(Kind::ImportDeclaration, start, &parts))
    }
}
