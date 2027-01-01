//! Functions, methods and arrow functions.

use super::*;

impl Parser<'_> {
    pub(super) fn may_yield(&self) -> bool {
        self.inside.is_generator
    }
    pub(super) fn may_await(&self) -> bool {
        self.inside.is_async
    }
    pub(super) fn awaits(&mut self, at: u32) -> Read<()> {
        if self.awaited == NOWHERE {
            self.awaited = at;
        }
        Ok(())
    }
    /// Behind `function`
    pub(super) fn function(&mut self, start: u32, made: Made) -> Read<Id> {
        let at = self.token.start;
        let is_generator = self.eat("*")?;
        if (is_generator || made.is_async) && made.is_hanging {
            return wrong(at, "such a function can not stand here");
        }
        let is_function = Inside { is_generator, is_async: made.is_async, ..Inside::default() };
        let inside = Inside { is_strict: self.inside.is_strict, has_target: true, may_return: true, ..is_function };
        let mut id = NONE;
        if made.is_statement {
            if !(made.may_lack_name && !self.is_name()) {
                id = self.identifier()?;
                let is_strict = self.inside.is_strict || is_generator || made.is_async;
                let bind = if !is_strict {
                    Bind::Function
                } else if self.declared.are_functions_vars() {
                    Bind::Var
                } else {
                    Bind::Lexical
                };
                if !made.is_hanging {
                    self.check_target(id, bind, &mut None)?;
                }
            }
        }
        let was = self.enters(inside);
        if !made.is_statement && self.is_name() {
            id = self.identifier()?;
        }
        self.declared.open(Scope::Function);
        let params = self.params(false)?;
        let body = self.body_of_function(id, &params, false, false)?;
        self.leaves(was);
        let kind = if made.is_statement { Kind::FunctionDeclaration } else { Kind::FunctionExpression };
        Ok(self.function_node(kind, start, id, params, body, is_generator, made.is_async))
    }
    #[allow(clippy::too_many_arguments)]
    pub(super) fn function_node(
        &mut self,
        kind: Kind,
        start: u32,
        id: Id,
        params: Vec<Id>,
        body: Id,
        is_generator: bool,
        is_async: bool,
    ) -> Id {
        let mut parts = vec![(Field::id, id)];
        parts.extend(params.into_iter().map(|param| (Field::params, param)));
        parts.push((Field::body, body));
        let node = self.node(kind, start, &parts);
        let is_generator = if is_generator { is::GENERATOR } else { 0 };
        self.mark(node, is_generator | if is_async { is::ASYNC } else { 0 })
    }
    pub(super) fn enters(&mut self, inside: Inside) -> (Inside, [u32; 3], Vec<Label>) {
        let places = [self.yielded, self.awaited, self.named_await];
        (self.yielded, self.awaited, self.named_await) = (NOWHERE, NOWHERE, NOWHERE);
        (std::mem::replace(&mut self.inside, inside), places, std::mem::take(&mut self.labels))
    }
    pub(super) fn leaves(&mut self, (inside, [yielded, awaited, named_await], labels): (Inside, [u32; 3], Vec<Label>)) {
        self.inside = inside;
        self.labels = labels;
        (self.yielded, self.awaited, self.named_await) = (yielded, awaited, named_await);
    }
    pub(super) fn params(&mut self, is_setter: bool) -> Read<Vec<Id>> {
        self.expect("(")?;
        let mut params = Vec::new();
        while !self.eat(")")? {
            if !params.is_empty() {
                self.expect(",")?;
                if self.eat(")")? {
                    break;
                }
            }
            if self.sees("...") {
                params.push(self.rest_of_binding()?);
                if is_setter || !self.sees(")") {
                    return self.unexpected();
                }
                continue;
            }
            params.push(self.binding_with_default()?);
        }
        self.check_waits()?;
        Ok(params)
    }
    /// No `yield` and `await` in what a function takes
    pub(super) fn check_waits(&self) -> Read<()> {
        let at = self.yielded.min(self.awaited);
        if at != NOWHERE {
            wrong(at, "a parameter can not wait")
        } else {
            Ok(())
        }
    }
    /// Its scope is open already and is closed here.
    pub(super) fn body_of_function(&mut self, id: Id, params: &[Id], is_arrow: bool, is_method: bool) -> Read<Id> {
        let was_strict = self.inside.is_strict;
        let is_plain = params.iter().all(|param| self.is(*param, Kind::Identifier));
        (self.yielded, self.awaited, self.named_await) = (NOWHERE, NOWHERE, NOWHERE);
        let start = self.token.start;
        if !self.sees("{") {
            return self.unexpected();
        }
        let asks = !was_strict && self.asks_for_strict(self.token.end);
        let says = asks || (was_strict && self.asks_for_strict(self.token.end));
        if says && !is_plain {
            return wrong(start, "`use strict` can not stand in a function with such parameters");
        }
        self.inside.is_strict |= asks;
        let may_repeat = !self.inside.is_strict && !is_arrow && !is_method && is_plain;
        self.check_params(params, may_repeat)?;
        if self.inside.is_strict && id != NONE {
            self.check_target(id, Bind::Outside, &mut None)?;
        }
        self.expect("{")?;
        let (mut body, mut may_direct) = (Vec::new(), true);
        while !self.sees("}") {
            body.push((Field::body, self.statement_or_directive(None, false, &mut may_direct)?));
        }
        // What follows is no part of it, and need not be strict.
        self.inside.is_strict = was_strict;
        self.next()?;
        self.declared.close();
        Ok(self.node(Kind::BlockStatement, start, &body))
    }
    pub(super) fn check_params(&mut self, params: &[Id], may_repeat: bool) -> Read<()> {
        let mut seen = if may_repeat { None } else { Some(HashSet::new()) };
        for param in params {
            self.check_pattern(*param, Bind::Var, &mut seen)?;
        }
        Ok(())
    }
    /// A method, behind its name
    pub(super) fn method(&mut self, is_generator: bool, is_async: bool, is_setter: bool, may_super: bool) -> Read<Id> {
        let start = self.token.start;
        let is_strict = self.inside.is_strict;
        let kind = Inside { is_generator, is_async, ..Inside::default() };
        let was = self.enters(Inside { is_strict, may_super, has_target: true, may_return: true, ..kind });
        self.declared.open(Scope::Function);
        let params = self.params(is_setter)?;
        let body = self.body_of_function(NONE, &params, false, true)?;
        self.leaves(was);
        Ok(self.function_node(Kind::FunctionExpression, start, NONE, params, body, is_generator, is_async))
    }
    /// Behind `=>`. `params` are expressions still.
    pub(super) fn arrow_function(&mut self, start: u32, params: Vec<Id>, is_async: bool, no_in: bool) -> Read<Id> {
        let inside = Inside { is_generator: false, is_async, may_return: true, ..self.inside };
        let was = self.enters(inside);
        self.declared.open(Scope::Function);
        for param in &params {
            self.to_pattern(*param, true, None)?;
        }
        let is_block = self.sees("{");
        let body = if is_block {
            self.body_of_function(NONE, &params, true, false)?
        } else {
            self.check_params(&params, false)?;
            let body = self.assign(no_in, None)?;
            self.declared.close();
            body
        };
        self.leaves(was);
        let id = self.function_node(Kind::ArrowFunctionExpression, start, NONE, params, body, false, is_async);
        Ok(if is_block { id } else { self.mark(id, is::EXPRESSION) })
    }
}
