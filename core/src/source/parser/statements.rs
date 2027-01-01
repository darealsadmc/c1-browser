//! Statements. `behind`: what the statement stands behind if it is not in a list, such as `if`.

use super::*;

impl Parser<'_> {
    pub(super) fn statement_or_directive(
        &mut self,
        behind: Option<&'static str>,
        is_top: bool,
        may_direct: &mut bool,
    ) -> Read<Id> {
        let is_text = *may_direct && self.token.kind == Of::Text;
        let start = self.token.start;
        let id = self.statement(behind, is_top)?;
        let is_directive = is_text && self.is(id, Kind::ExpressionStatement) && {
            let expression = self.part(id, Field::expression);
            let of = self.at(expression);
            matches!(of.what, What::Text(_)) && of.start == start && of.is & is::IN_BRACKETS == 0
        };
        *may_direct = is_directive;
        Ok(if is_directive { self.mark(id, is::DIRECTIVE) } else { id })
    }
    pub(super) fn is_let(&mut self, behind: Option<&'static str>) -> bool {
        if !self.sees("let") {
            return false;
        }
        let Some(next) = self.peek() else { return false };
        match next.is {
            "[" => return true,
            "{" => return behind.is_none(),
            _ if behind.is_some() => return next.is_escaped,
            "in" | "instanceof" => return next.is_escaped,
            _ => {}
        }
        next.kind == Of::Name
    }
    pub(super) fn is_async_function(&mut self) -> bool {
        self.sees("async")
            && self.peek().is_some_and(|next| next.is == "function" && !next.is_escaped && !next.is_after_line)
    }
    /// `using a = …` and `await using a = …`. `is_for`: in the head of a loop, where `using of` is a name.
    pub(super) fn using(&mut self, is_for: bool) -> Option<&'static str> {
        let at = self.lexer.at;
        let mut is_after_line = false;
        let kind = if self.sees("await") && self.may_await() {
            let next = self.lexer.next().ok().filter(|next| next.is == "using" && !next.is_escaped);
            is_after_line = next.is_none_or(|next| next.is_after_line);
            next.map(|_| "await using")
        } else {
            self.sees("using").then_some("using")
        };
        let next = self.lexer.next().ok();
        let has_value = is_for && self.lexer.next().is_ok_and(|after| after.is == "=");
        self.lexer.at = at;
        let next = next.filter(|next| next.kind == Of::Name && !next.is_after_line && !is_after_line)?;
        let is_other = !next.is_escaped && matches!(next.is, "in" | "instanceof");
        let is_of = is_for && !has_value && next.is == "of" && kind == Some("using") && !next.is_escaped;
        kind.filter(|_| !is_other && !is_of)
    }
    pub(super) fn statement(&mut self, behind: Option<&'static str>, is_top: bool) -> Read<Id> {
        self.within(|p| p.any_statement(behind, is_top))
    }
    pub(super) fn any_statement(&mut self, behind: Option<&'static str>, is_top: bool) -> Read<Id> {
        let start = self.token.start;
        let is_plain = matches!(self.token.kind, Of::Name | Of::Sign) && !self.token.is_escaped;
        match if is_plain { self.token.is } else { "" } {
            "break" | "continue" => return self.jump(start),
            "debugger" => {
                self.next()?;
                self.semicolon()?;
                return Ok(self.node(Kind::DebuggerStatement, start, &[]));
            }
            "do" => {
                self.next()?;
                let body = self.body_of_loop("do")?;
                self.expect("while")?;
                let test = self.in_brackets()?;
                self.eat(";")?;
                return Ok(self.node(Kind::DoWhileStatement, start, &[(Field::body, body), (Field::test, test)]));
            }
            "for" => return self.for_statement(start),
            "function" => {
                if behind.is_some_and(|behind| self.inside.is_strict || !matches!(behind, "if" | "label")) {
                    return self.unexpected();
                }
                self.next()?;
                let made = Made { is_statement: true, is_hanging: behind.is_some(), ..Made::default() };
                return self.function(start, made);
            }
            "class" => {
                return if behind.is_some() { self.unexpected() } else { self.class(start, true, false) };
            }
            "if" => {
                self.next()?;
                let test = self.in_brackets()?;
                let then = self.statement(Some("if"), false)?;
                let other = if self.eat("else")? { self.statement(Some("if"), false)? } else { NONE };
                let parts = [(Field::test, test), (Field::consequent, then), (Field::alternate, other)];
                return Ok(self.node(Kind::IfStatement, start, &parts));
            }
            "return" => {
                if !self.inside.may_return {
                    return wrong(start, "`return` can only stand in a function");
                }
                self.next()?;
                let argument = if self.eat(";")? || self.can_end() {
                    NONE
                } else {
                    let argument = self.expression(false)?;
                    self.semicolon()?;
                    argument
                };
                return Ok(self.node(Kind::ReturnStatement, start, &[(Field::argument, argument)]));
            }
            "switch" => return self.switch(start),
            "throw" => {
                self.next()?;
                if self.token.is_after_line {
                    return wrong(self.last, "`throw` needs what it throws in the same line");
                }
                let argument = self.expression(false)?;
                self.semicolon()?;
                return Ok(self.node(Kind::ThrowStatement, start, &[(Field::argument, argument)]));
            }
            "try" => return self.try_statement(start),
            "const" | "var" => {
                let kind = self.token.is;
                if behind.is_some() && kind != "var" {
                    return self.unexpected();
                }
                return self.variables(start, kind);
            }
            "while" => {
                self.next()?;
                let test = self.in_brackets()?;
                let body = self.body_of_loop("while")?;
                return Ok(self.node(Kind::WhileStatement, start, &[(Field::test, test), (Field::body, body)]));
            }
            "with" => {
                if self.inside.is_strict {
                    return wrong(start, "strict code has no `with`");
                }
                self.next()?;
                let object = self.in_brackets()?;
                let body = self.statement(Some("with"), false)?;
                return Ok(self.node(Kind::WithStatement, start, &[(Field::object, object), (Field::body, body)]));
            }
            "{" => return self.block(true),
            ";" => {
                self.next()?;
                return Ok(self.node(Kind::EmptyStatement, start, &[]));
            }
            "export" => return self.export(start, is_top),
            "import" => {
                // `import(…)` and `import.meta` are expressions.
                if !self.peek().is_some_and(|next| next.is == "(" || next.is == ".") {
                    return self.import(start, is_top);
                }
            }
            "let" if self.is_let(behind) => {
                return if behind.is_some() { self.unexpected() } else { self.variables(start, "let") };
            }
            _ => {}
        }
        if self.is_async_function() {
            if behind.is_some() {
                return self.unexpected();
            }
            self.next()?;
            self.next()?;
            return self.function(start, Made { is_statement: true, is_async: true, ..Made::default() });
        }
        if let Some(kind) = self.using(false) {
            if behind.is_some() {
                return wrong(start, "`using` can not stand here");
            }
            if kind == "await using" {
                self.awaits(start)?;
                self.next()?;
            }
            return self.variables(start, kind);
        }
        let is_name = self.is_name();
        let expression = self.expression(false)?;
        if is_name && self.is(expression, Kind::Identifier) && self.at(expression).is == 0 && self.sees(":") {
            return self.labeled(start, expression, behind);
        }
        self.semicolon()?;
        Ok(self.node(Kind::ExpressionStatement, start, &[(Field::expression, expression)]))
    }
    pub(super) fn jump(&mut self, start: u32) -> Read<Id> {
        let is_break = self.token.is == "break";
        self.next()?;
        let label = if self.eat(";")? || self.can_end() {
            NONE
        } else if self.is_name() {
            let label = self.identifier()?;
            self.semicolon()?;
            label
        } else {
            return self.unexpected();
        };
        let word = if label == NONE { None } else { Some(self.word_of(label)) };
        let fits = self.labels.iter().any(|one| match (*one, word) {
            (Label::Loop, None) => true,
            (Label::Switch, None) => is_break,
            (Label::Named { word, is_loop, .. }, Some(asked)) => word == asked && (is_break || is_loop),
            _ => false,
        });
        if !fits {
            return wrong(start, "there is nothing that this could leave");
        }
        let kind = if is_break { Kind::BreakStatement } else { Kind::ContinueStatement };
        Ok(self.node(kind, start, &[(Field::label, label)]))
    }
    pub(super) fn in_brackets(&mut self) -> Read<Id> {
        self.expect("(")?;
        let test = self.expression(false)?;
        self.expect(")")?;
        Ok(test)
    }
    pub(super) fn body_of_loop(&mut self, behind: &'static str) -> Read<Id> {
        self.labels.push(Label::Loop);
        let body = self.statement(Some(behind), false)?;
        self.labels.pop();
        Ok(body)
    }
    pub(super) fn labeled(&mut self, start: u32, label: Id, behind: Option<&'static str>) -> Read<Id> {
        let word = self.word_of(label);
        if self.labels.iter().any(|one| matches!(one, Label::Named { word: other, .. } if *other == word)) {
            return wrong(start, "this label is there already");
        }
        self.next()?;
        let is_loop = matches!(self.token.is, "for" | "while" | "do") && !self.token.is_escaped;
        // Several labels can stand before one loop.
        let at = self.token.start;
        for one in self.labels.iter_mut().rev() {
            match one {
                Label::Named { at: other, is_loop: of, .. } if *other == start => (*other, *of) = (at, is_loop),
                _ => break,
            }
        }
        self.labels.push(Label::Named { word, is_loop, at });
        let behind = match behind {
            None | Some("label") => "label",
            Some(_) => "label in another",
        };
        let body = self.statement(Some(behind), false)?;
        self.labels.pop();
        Ok(self.node(Kind::LabeledStatement, start, &[(Field::label, label), (Field::body, body)]))
    }
    pub(super) fn block(&mut self, is_own: bool) -> Read<Id> {
        let start = self.token.start;
        self.expect("{")?;
        if is_own {
            self.declared.open(Scope::Block);
        }
        let mut body = Vec::new();
        while !self.sees("}") {
            body.push((Field::body, self.statement(None, false)?));
        }
        self.next()?;
        if is_own {
            self.declared.close();
        }
        Ok(self.node(Kind::BlockStatement, start, &body))
    }
    pub(super) fn switch(&mut self, start: u32) -> Read<Id> {
        self.next()?;
        let mut parts = vec![(Field::discriminant, self.in_brackets()?)];
        self.expect("{")?;
        self.labels.push(Label::Switch);
        self.declared.open(Scope::Block);
        let mut has_default = false;
        while !self.eat("}")? {
            let start = self.token.start;
            let mut one = Vec::new();
            if self.eat("case")? {
                one.push((Field::test, self.expression(false)?));
            } else {
                if has_default {
                    return wrong(start, "a second `default`");
                }
                self.expect("default")?;
                has_default = true;
            }
            self.expect(":")?;
            while !(self.sees("case") || self.sees("default") || self.sees("}")) {
                one.push((Field::consequent, self.statement(None, false)?));
            }
            parts.push((Field::cases, self.node(Kind::SwitchCase, start, &one)));
        }
        self.declared.close();
        self.labels.pop();
        Ok(self.node(Kind::SwitchStatement, start, &parts))
    }
    pub(super) fn try_statement(&mut self, start: u32) -> Read<Id> {
        self.next()?;
        let block = self.block(true)?;
        let begun = self.token.start;
        let mut handler = NONE;
        if self.eat("catch")? {
            self.declared.open(Scope::Block);
            let mut param = NONE;
            if self.eat("(")? {
                param = self.binding()?;
                let is_name = self.is(param, Kind::Identifier);
                self.check_pattern(param, if is_name { Bind::Caught } else { Bind::Lexical }, &mut None)?;
                self.expect(")")?;
            }
            let body = self.block(false)?;
            self.declared.close();
            handler = self.node(Kind::CatchClause, begun, &[(Field::param, param), (Field::body, body)]);
        }
        let finalizer = if self.eat("finally")? { self.block(true)? } else { NONE };
        if handler == NONE && finalizer == NONE {
            return wrong(start, "a `try` needs `catch` or `finally`");
        }
        let parts = [(Field::block, block), (Field::handler, handler), (Field::finalizer, finalizer)];
        Ok(self.node(Kind::TryStatement, start, &parts))
    }
    pub(super) fn variables(&mut self, start: u32, kind: &'static str) -> Read<Id> {
        self.next()?;
        let all = self.declarators(false, kind)?;
        self.semicolon()?;
        Ok(self.signed(Kind::VariableDeclaration, start, kind, &all))
    }
    pub(super) fn declarators(&mut self, is_for: bool, kind: &'static str) -> Read<Parts> {
        let mut all = Vec::new();
        loop {
            let start = self.token.start;
            let is_using = kind.ends_with("using");
            let id = if is_using { self.identifier()? } else { self.binding()? };
            self.check_pattern(id, if kind == "var" { Bind::Var } else { Bind::Lexical }, &mut None)?;
            let is_head = is_for && (self.sees("in") || self.sees("of"));
            let init = if self.eat("=")? {
                self.assign(is_for, None)?
            } else if !is_head && (kind == "const" || is_using || !self.is(id, Kind::Identifier)) {
                return wrong(self.last, "this declaration needs a value");
            } else {
                NONE
            };
            let one = self.node(Kind::VariableDeclarator, start, &[(Field::id, id), (Field::init, init)]);
            all.push((Field::declarations, one));
            if !self.eat(",")? {
                return Ok(all);
            }
        }
    }
    pub(super) fn for_statement(&mut self, start: u32) -> Read<Id> {
        self.next()?;
        let await_at = self.token.start;
        let is_await = self.may_await() && self.eat("await")?;
        self.labels.push(Label::Loop);
        self.declared.open(Scope::Block);
        self.expect("(")?;
        let out = self.head_of_for(start, is_await, await_at);
        self.declared.close();
        self.labels.pop();
        out
    }
    pub(super) fn head_of_for(&mut self, start: u32, is_await: bool, await_at: u32) -> Read<Id> {
        let begun = self.token.start;
        if self.eat(";")? {
            return if is_await { wrong(await_at, "`for await` needs `of`") } else { self.counting(start, NONE) };
        }
        let kind = if self.sees("var") || self.sees("const") {
            Some(self.token.is)
        } else if self.is_let(None) {
            Some("let")
        } else {
            self.using(true)
        };
        if let Some(kind) = kind {
            self.next()?;
            if kind == "await using" {
                self.next()?;
            }
            let all = self.declarators(true, kind)?;
            let count = all.len();
            let init = self.signed(Kind::VariableDeclaration, begun, kind, &all);
            if count == 1 && (self.sees("in") || self.sees("of")) {
                if kind.ends_with("using") && self.sees("in") {
                    return self.unexpected();
                }
                return self.each(start, init, is_await, await_at);
            }
            if is_await {
                return wrong(await_at, "`for await` needs `of`");
            }
            self.expect(";")?;
            return self.counting(start, init);
        }
        let begins_with_let = self.sees("let");
        let is_escaped = self.token.is_escaped;
        let mut open = Open::default();
        let init = if is_await { self.access(Some(&mut open), true)? } else { self.sequence(true, Some(&mut open))? };
        if self.sees("in") || self.sees("of") {
            let is_of = self.sees("of");
            let is_async = self.is(init, Kind::Identifier) && Words::known(self.word_of(init)) == "async";
            if is_of && begins_with_let {
                return wrong(begun, "the head of `for … of` can not begin with `let`");
            }
            if is_of && !is_await && is_async && !is_escaped && self.at(init).is & is::IN_BRACKETS == 0 {
                return self.unexpected();
            }
            self.to_pattern(init, false, Some(&open))?;
            self.check_pattern(init, Bind::No, &mut None)?;
            return self.each(start, init, is_await, await_at);
        }
        self.check_open(&open)?;
        if is_await {
            return wrong(await_at, "`for await` needs `of`");
        }
        self.expect(";")?;
        self.counting(start, init)
    }
    pub(super) fn counting(&mut self, start: u32, init: Id) -> Read<Id> {
        let test = if self.sees(";") { NONE } else { self.expression(false)? };
        self.expect(";")?;
        let update = if self.sees(")") { NONE } else { self.expression(false)? };
        self.expect(")")?;
        let body = self.statement(Some("for"), false)?;
        let parts = [(Field::init, init), (Field::test, test), (Field::update, update), (Field::body, body)];
        Ok(self.node(Kind::ForStatement, start, &parts))
    }
    pub(super) fn each(&mut self, start: u32, left: Id, is_await: bool, await_at: u32) -> Read<Id> {
        let is_in = self.sees("in");
        if is_in && is_await {
            return wrong(await_at, "`for await` needs `of`");
        }
        self.next()?;
        if self.is(left, Kind::VariableDeclaration) {
            let one = self.part(left, Field::declarations);
            let is_plain = self.is(self.part(one, Field::id), Kind::Identifier);
            let is_var = self.at(left).what == What::Sign("var");
            // `for (var a = 1 in b)` is allowed for old pages.
            if self.part(one, Field::init) != NONE && !(is_in && !self.inside.is_strict && is_var && is_plain) {
                return wrong(self.at(left).start, "a variable has a value in the head of such a loop");
            }
        }
        let right = if is_in { self.expression(false)? } else { self.assign(false, None)? };
        self.expect(")")?;
        let body = self.statement(Some("for"), false)?;
        let kind = if is_in { Kind::ForInStatement } else { Kind::ForOfStatement };
        let id = self.node(kind, start, &[(Field::left, left), (Field::right, right), (Field::body, body)]);
        Ok(if is_await { self.mark(id, is::AWAIT) } else { id })
    }
}
