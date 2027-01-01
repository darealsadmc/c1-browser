//! What something is given to: names, entries, and lists and objects of them.

use super::*;

impl Parser<'_> {
    pub(super) fn binding(&mut self) -> Read<Id> {
        let start = self.token.start;
        if self.eat("[")? {
            let mut all = Vec::new();
            while !self.eat("]")? {
                if self.eat(",")? {
                    all.push((Field::elements, NONE));
                    continue;
                }
                let is_rest = self.sees("...");
                all.push((
                    Field::elements,
                    if is_rest { self.rest_of_binding()? } else { self.binding_with_default()? },
                ));
                if !self.sees("]") {
                    if is_rest {
                        return self.unexpected();
                    }
                    self.expect(",")?;
                }
            }
            return Ok(self.node(Kind::ArrayPattern, start, &all));
        }
        if self.sees("{") {
            return self.object(true, None);
        }
        self.identifier()
    }
    pub(super) fn rest_of_binding(&mut self) -> Read<Id> {
        let start = self.token.start;
        self.next()?;
        let argument = self.binding()?;
        Ok(self.node(Kind::RestElement, start, &[(Field::argument, argument)]))
    }
    pub(super) fn binding_with_default(&mut self) -> Read<Id> {
        let start = self.token.start;
        let left = self.binding()?;
        self.with_default(start, left)
    }
    pub(super) fn with_default(&mut self, start: u32, left: Id) -> Read<Id> {
        if !self.eat("=")? {
            return Ok(left);
        }
        let right = self.assign(false, None)?;
        Ok(self.node(Kind::AssignmentPattern, start, &[(Field::left, left), (Field::right, right)]))
    }
    /// Takes an expression for a pattern. `is_binding`: it declares what is in it, as a parameter does.
    pub(super) fn to_pattern(&mut self, id: Id, is_binding: bool, open: Option<&Open>) -> Read<()> {
        let Node { kind, is: flags, start, what, .. } = *self.at(id);
        let is_wrong = "nothing can be given to this";
        if flags & is::IN_BRACKETS != 0 && (is_binding || !matches!(kind, Kind::Identifier | Kind::MemberExpression)) {
            return wrong(start, is_wrong);
        }
        match kind {
            Kind::Identifier => {
                if self.may_await() && Words::known(self.word_of(id)) == "await" {
                    return wrong(start, "`await` is no name here");
                }
            }
            Kind::ObjectPattern | Kind::ArrayPattern | Kind::AssignmentPattern | Kind::RestElement => {}
            Kind::ObjectExpression => {
                if let Some(open) = open {
                    self.check_open_pattern(open, true)?;
                }
                self.nodes[id as usize].kind = Kind::ObjectPattern;
                for (_, part) in self.parts_of(id) {
                    if self.is(part, Kind::SpreadElement) {
                        self.to_pattern(part, is_binding, None)?;
                        let argument = self.part(part, Field::argument);
                        if matches!(self.at(argument).kind, Kind::ObjectPattern | Kind::ArrayPattern) {
                            return wrong(self.at(argument).start, is_wrong);
                        }
                        continue;
                    }
                    if self.at(part).what != What::Sign("init") || self.at(part).is & is::METHOD != 0 {
                        return wrong(self.at(self.part(part, Field::key)).start, "a pattern has no methods");
                    }
                    self.to_pattern(self.part(part, Field::value), is_binding, None)?;
                }
            }
            Kind::ArrayExpression => {
                if let Some(open) = open {
                    self.check_open_pattern(open, true)?;
                }
                self.nodes[id as usize].kind = Kind::ArrayPattern;
                for (_, part) in self.parts_of(id) {
                    if part != NONE {
                        self.to_pattern(part, is_binding, None)?;
                    }
                }
            }
            Kind::SpreadElement => {
                self.nodes[id as usize].kind = Kind::RestElement;
                let argument = self.part(id, Field::argument);
                self.to_pattern(argument, is_binding, None)?;
                if self.is(argument, Kind::AssignmentPattern) {
                    return wrong(self.at(argument).start, "a rest has no other value");
                }
            }
            Kind::AssignmentExpression => {
                if what != What::Sign("=") {
                    return wrong(start, is_wrong);
                }
                let node = &mut self.nodes[id as usize];
                (node.kind, node.what) = (Kind::AssignmentPattern, What::Nothing);
                self.to_pattern(self.part(id, Field::left), is_binding, None)?;
            }
            Kind::MemberExpression if !is_binding => {}
            _ => return wrong(start, is_wrong),
        }
        Ok(())
    }
    /// The faults that only a pattern has
    pub(super) fn check_open_pattern(&self, open: &Open, is_assign: bool) -> Read<()> {
        if open.comma != NOWHERE {
            return wrong(open.comma, "nothing can stand behind a rest");
        }
        let at = if is_assign { open.assign } else { open.bind };
        if at != NOWHERE {
            wrong(at, "a pattern can not stand in brackets")
        } else {
            Ok(())
        }
    }
    /// The faults that only an expression has
    pub(super) fn check_open(&self, open: &Open) -> Read<()> {
        let at = open.shorthand.min(open.proto);
        if at != NOWHERE {
            wrong(at, "this can only stand in a pattern")
        } else {
            Ok(())
        }
    }
    pub(super) fn is_open(open: &Open) -> bool {
        open.shorthand != NOWHERE || open.proto != NOWHERE
    }

    /// Whether something can be given to it: a name, or an entry of an object
    pub(super) fn check_target(&mut self, id: Id, bind: Bind, seen: &mut Option<HashSet<Word>>) -> Read<()> {
        let Node { kind, start, is: flags, .. } = *self.at(id);
        match kind {
            Kind::Identifier => {
                let word = self.word_of(id);
                let is = Words::known(word);
                let is_taken = matches!(is, "eval" | "arguments") || Words::is_reserved_when_strict(word);
                if self.inside.is_strict && is_taken {
                    return wrong(start, "strict code can not give this a value");
                }
                if bind == Bind::Lexical && is == "let" {
                    return wrong(start, "`let` can not be declared like this");
                }
                if bind != Bind::No {
                    if seen.as_mut().is_some_and(|seen| !seen.insert(word)) {
                        return wrong(start, "a parameter is there twice");
                    }
                    if !self.declared.declare(word, bind) {
                        return wrong(start, "this name is declared already");
                    }
                }
                Ok(())
            }
            Kind::MemberExpression if bind == Bind::No && flags & is::OPTIONAL == 0 => Ok(()),
            _ => wrong(start, "nothing can be given to this"),
        }
    }
    pub(super) fn check_pattern(&mut self, id: Id, bind: Bind, seen: &mut Option<HashSet<Word>>) -> Read<()> {
        match self.at(id).kind {
            Kind::ObjectPattern | Kind::ArrayPattern => {
                for (_, part) in self.parts_of(id) {
                    if part != NONE {
                        self.check_pattern(part, bind, seen)?;
                    }
                }
                Ok(())
            }
            Kind::Property => self.check_pattern(self.part(id, Field::value), bind, seen),
            Kind::AssignmentPattern => self.check_pattern(self.part(id, Field::left), bind, seen),
            Kind::RestElement => self.check_pattern(self.part(id, Field::argument), bind, seen),
            _ => self.check_target(id, bind, seen),
        }
    }
}
