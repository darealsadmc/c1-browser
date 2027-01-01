//! Expressions. `no_in`: `in` ends them, as in the head of a loop.

use super::*;

impl Parser<'_> {
    pub(super) fn expression(&mut self, no_in: bool) -> Read<Id> {
        self.sequence(no_in, None)
    }
    pub(super) fn sequence(&mut self, no_in: bool, mut open: Option<&mut Open>) -> Read<Id> {
        let start = self.token.start;
        let first = self.assign(no_in, open.as_deref_mut())?;
        if !self.sees(",") {
            return Ok(first);
        }
        let mut all = vec![(Field::expressions, first)];
        while self.eat(",")? {
            all.push((Field::expressions, self.assign(no_in, open.as_deref_mut())?));
        }
        Ok(self.node(Kind::SequenceExpression, start, &all))
    }
    pub(super) fn assign(&mut self, no_in: bool, open: Option<&mut Open>) -> Read<Id> {
        self.within(|p| p.any_assign(no_in, open))
    }
    pub(super) fn any_assign(&mut self, no_in: bool, open: Option<&mut Open>) -> Read<Id> {
        if self.sees("yield") && self.may_yield() {
            return self.yields(no_in);
        }
        let mut own = Open::default();
        let is_own = open.is_none();
        let open = open.unwrap_or(&mut own);
        let before = *open;
        (open.assign, open.comma, open.proto) = (NOWHERE, NOWHERE, NOWHERE);
        let start = self.token.start;
        if self.sees("(") || self.is_name() {
            (self.arrow, self.arrow_no_in) = (start, no_in);
        }
        let left = self.conditional(no_in, open)?;
        const ASSIGN: [&str; 16] =
            ["=", "+=", "-=", "*=", "/=", "%=", "**=", "<<=", ">>=", ">>>=", "&=", "|=", "^=", "&&=", "||=", "??="];
        let sign = ASSIGN.into_iter().find(|sign| self.sees(sign));
        let Some(sign) = sign else {
            if is_own {
                self.check_open(open)?;
            }
            open.assign = before.assign.min(open.assign);
            open.comma = before.comma.min(open.comma);
            open.proto = before.proto.min(open.proto);
            return Ok(left);
        };
        if sign == "=" {
            self.to_pattern(left, false, Some(open))?;
            self.check_pattern(left, Bind::No, &mut None)?;
        } else {
            self.check_target(left, Bind::No, &mut None)?;
        }
        // What was open inside of the pattern is settled.
        *open = Open {
            shorthand: if open.shorthand != NOWHERE && open.shorthand >= self.at(left).start {
                NOWHERE
            } else {
                open.shorthand
            },
            ..before
        };
        self.next()?;
        let right = self.assign(no_in, None)?;
        let parts = [(Field::left, left), (Field::right, right)];
        Ok(self.signed(Kind::AssignmentExpression, start, sign, &parts))
    }
    pub(super) fn yields(&mut self, no_in: bool) -> Read<Id> {
        let start = self.token.start;
        self.yielded = self.yielded.min(start);
        self.next()?;
        let ends = [")", "]", "}", ",", ";", ":"].iter().any(|sign| self.sees(sign));
        let is_none = self.can_end() || ends || self.sees("in") || self.sees("of");
        let is_all = !self.token.is_after_line && self.sees("*");
        if is_none && !is_all {
            return Ok(self.node(Kind::YieldExpression, start, &[]));
        }
        self.eat("*")?;
        let argument = self.assign(no_in, None)?;
        let id = self.node(Kind::YieldExpression, start, &[(Field::argument, argument)]);
        Ok(if is_all { self.mark(id, is::DELEGATE) } else { id })
    }
    pub(super) fn conditional(&mut self, no_in: bool, open: &mut Open) -> Read<Id> {
        let start = self.token.start;
        let test = self.binary(no_in, open)?;
        if Self::is_open(open) || !self.sees("?") || self.is_arrow_at(test, start) {
            return Ok(test);
        }
        self.next()?;
        let then = self.assign(false, None)?;
        self.expect(":")?;
        let other = self.assign(no_in, None)?;
        let parts = [(Field::test, test), (Field::consequent, then), (Field::alternate, other)];
        Ok(self.node(Kind::ConditionalExpression, start, &parts))
    }
    /// An arrow function without brackets around it. Nothing can follow it.
    pub(super) fn is_arrow_at(&self, id: Id, start: u32) -> bool {
        self.is(id, Kind::ArrowFunctionExpression)
            && self.at(id).start == start
            && self.at(id).is & is::IN_BRACKETS == 0
    }
    /// How strong an operator binds
    pub(super) fn strength(&self, no_in: bool) -> u8 {
        if self.token.is_escaped || !matches!(self.token.kind, Of::Sign | Of::Name) {
            return 0;
        }
        match self.token.is {
            "??" | "||" => 1,
            "&&" => 2,
            "|" => 3,
            "^" => 4,
            "&" => 5,
            "==" | "!=" | "===" | "!==" => 6,
            "in" if no_in => 0,
            "<" | ">" | "<=" | ">=" | "instanceof" | "in" => 7,
            "<<" | ">>" | ">>>" => 8,
            "+" | "-" => 9,
            "*" | "/" | "%" => 10,
            _ => 0,
        }
    }
    pub(super) fn binary(&mut self, no_in: bool, open: &mut Open) -> Read<Id> {
        let start = self.token.start;
        let first = if self.token.kind == Of::Private {
            // `#a in b`
            let id = self.private()?;
            if no_in || !self.sees("in") {
                return self.unexpected();
            }
            id
        } else {
            let first = self.unary(Some(open), false, false)?;
            if Self::is_open(open) || self.is_arrow_at(first, start) {
                return Ok(first);
            }
            first
        };
        // Operands and operators that wait for a weaker one, so that a sum of thousands needs no deep stack
        let mut waiting: Vec<(Id, u32, &'static str, u8)> = Vec::new();
        let (mut right, mut begun) = (first, start);
        loop {
            let strength = self.strength(no_in);
            if self.is(right, Kind::PrivateIdentifier) && (!self.sees("in") || waiting.last().is_some_and(|w| w.3 >= 7))
            {
                return wrong(self.at(right).start, "a private name can only stand before `in`");
            }
            while let Some((left, start, sign, _)) = waiting.pop_if(|(.., own)| *own >= strength) {
                right = self.joined(left, start, sign, right)?;
                begun = start;
            }
            if strength == 0 {
                return Ok(right);
            }
            let sign = self.token.is;
            waiting.push((right, begun, sign, strength));
            self.next()?;
            begun = self.token.start;
            right = if self.token.kind == Of::Private {
                self.private()?
            } else {
                let next = self.unary(None, false, false)?;
                if self.is_arrow_at(next, begun) {
                    return wrong(begun, "an arrow function needs brackets here");
                }
                next
            };
        }
    }
    pub(super) fn joined(&mut self, left: Id, start: u32, sign: &'static str, right: Id) -> Read<Id> {
        let is_logical = matches!(sign, "&&" | "||" | "??");
        let mixes = |p: &Self, id: Id| {
            let of = p.at(id);
            let is_free = of.kind == Kind::LogicalExpression && of.is & is::IN_BRACKETS == 0;
            is_free && (of.what == What::Sign("??")) != (sign == "??")
        };
        if (sign == "??" && (mixes(self, left) || mixes(self, right)))
            || (matches!(sign, "&&" | "||") && (mixes(self, left) || mixes(self, right)))
        {
            return wrong(start, "`??` needs brackets beside `||` and `&&`");
        }
        let kind = if is_logical { Kind::LogicalExpression } else { Kind::BinaryExpression };
        // What was read since then belongs to neither, so its end is that of the right side with its brackets.
        let end = self.last;
        Ok(self.node_to(kind, start, end, What::Sign(sign), &[(Field::left, left), (Field::right, right)]))
    }
    /// `is_signed`: behind `-` or its like, where `**` can not follow. `is_updated`: behind `++`.
    pub(super) fn unary(&mut self, open: Option<&mut Open>, is_signed: bool, is_updated: bool) -> Read<Id> {
        self.within(|p| p.any_unary(open, is_signed, is_updated))
    }
    pub(super) fn any_unary(&mut self, open: Option<&mut Open>, is_signed: bool, is_updated: bool) -> Read<Id> {
        let start = self.token.start;
        let mut own = Open::default();
        let is_own = open.is_none();
        let open = open.unwrap_or(&mut own);
        let mut is_signed = is_signed;
        const SIGNS: [&str; 9] = ["++", "--", "!", "~", "+", "-", "typeof", "void", "delete"];
        let value = if self.sees("await") && self.may_await() {
            is_signed = true;
            self.waits()?
        } else if let Some(sign) = SIGNS.into_iter().find(|sign| self.sees(sign)) {
            self.next()?;
            let is_update = sign == "++" || sign == "--";
            let argument = self.unary(None, true, is_update)?;
            if is_update {
                self.check_target(argument, Bind::No, &mut None)?;
            } else {
                is_signed = true;
                if sign == "delete" && self.inside.is_strict && self.is(argument, Kind::Identifier) {
                    return wrong(start, "strict code can not delete a variable");
                }
                if sign == "delete" && self.is_private_access(argument) {
                    return wrong(start, "a private entry can not be deleted");
                }
            }
            let kind = if is_update { Kind::UpdateExpression } else { Kind::UnaryExpression };
            let id = self.signed(kind, start, sign, &[(Field::argument, argument)]);
            self.mark(id, is::PREFIX)
        } else {
            let mut value = self.access(Some(open), false)?;
            if Self::is_open(open) {
                if is_own {
                    self.check_open(open)?;
                }
                return Ok(value);
            }
            while (self.sees("++") || self.sees("--")) && !self.token.is_after_line {
                let sign = self.token.is;
                self.check_target(value, Bind::No, &mut None)?;
                self.next()?;
                value = self.signed(Kind::UpdateExpression, start, sign, &[(Field::argument, value)]);
            }
            value
        };
        if is_updated || !self.sees("**") || self.is_arrow_at(value, start) {
            return Ok(value);
        }
        if is_signed {
            return wrong(self.last, "`**` needs brackets behind a sign");
        }
        self.next()?;
        let right = self.unary(None, false, false)?;
        let parts = [(Field::left, value), (Field::right, right)];
        Ok(self.signed(Kind::BinaryExpression, start, "**", &parts))
    }
    pub(super) fn is_private_access(&self, id: Id) -> bool {
        match self.at(id).kind {
            Kind::MemberExpression => self.is(self.part(id, Field::property), Kind::PrivateIdentifier),
            Kind::ChainExpression => self.is_private_access(self.part(id, Field::expression)),
            _ => false,
        }
    }
    pub(super) fn waits(&mut self) -> Read<Id> {
        let start = self.token.start;
        self.awaited = self.awaited.min(start);
        self.next()?;
        let argument = self.unary(None, true, false)?;
        Ok(self.node(Kind::AwaitExpression, start, &[(Field::argument, argument)]))
    }
    /// Something with calls and accesses behind it: `a.b(c)[d]`. `is_for`: behind `for await`.
    pub(super) fn access(&mut self, open: Option<&mut Open>, is_for: bool) -> Read<Id> {
        let start = self.token.start;
        let mut own = Open::default();
        let is_own = open.is_none();
        let open = open.unwrap_or(&mut own);
        let first = self.atom(Some(open), is_for)?;
        if self.is_arrow_at(first, start) {
            return Ok(first);
        }
        let value = self.accesses(first, start, false)?;
        if value != first {
            // `{ a: 1 }.b` is no pattern in brackets, and `[(a), b].c` neither.
            (open.assign, open.bind, open.comma) = (NOWHERE, NOWHERE, NOWHERE);
        }
        if is_own {
            self.check_open(open)?;
        }
        Ok(value)
    }
    pub(super) fn accesses(&mut self, first: Id, start: u32, no_calls: bool) -> Read<Id> {
        let may_be_async = self.is(first, Kind::Identifier)
            && Words::known(self.word_of(first)) == "async"
            && self.last == self.at(first).end
            && !self.token.is_after_line
            && self.at(first).end - self.at(first).start == 5
            && self.at(first).is & is::IN_BRACKETS == 0
            && self.arrow == start;
        let (mut value, mut is_chain) = (first, false);
        loop {
            let is_optional = self.sees("?.");
            if is_optional {
                if no_calls {
                    return wrong(self.token.start, "`new` can not be asked for with `?.`");
                }
                is_chain = true;
                self.next()?;
            }
            let flag = if is_optional { is::OPTIONAL } else { 0 };
            if self.eat("[")? {
                let property = self.expression(false)?;
                self.expect("]")?;
                let parts = [(Field::object, value), (Field::property, property)];
                value = self.node(Kind::MemberExpression, start, &parts);
                self.mark(value, flag | is::COMPUTED);
            } else if !no_calls && self.sees("(") {
                let is_async = may_be_async && value == first && !is_optional;
                let places = [self.yielded, self.awaited, self.named_await];
                (self.yielded, self.awaited, self.named_await) = (NOWHERE, NOWHERE, NOWHERE);
                self.next()?;
                let mut open = Open::default();
                let (all, comma) = self.list(")", true, false, &mut open)?;
                if is_async && self.sees("=>") && !self.token.is_after_line {
                    self.check_open_pattern(&open, false)?;
                    self.check_waits()?;
                    if self.named_await != NOWHERE {
                        return wrong(self.named_await, "`await` is no name here");
                    }
                    let _ = comma;
                    [self.yielded, self.awaited, self.named_await] = places;
                    self.next()?;
                    return self.arrow_function(start, all, true, false);
                }
                self.check_open(&open)?;
                self.yielded = self.yielded.min(places[0]);
                self.awaited = self.awaited.min(places[1]);
                self.named_await = self.named_await.min(places[2]);
                let mut parts = vec![(Field::callee, value)];
                parts.extend(all.into_iter().map(|one| (Field::arguments, one)));
                value = self.node(Kind::CallExpression, start, &parts);
                self.mark(value, flag);
            } else if self.sees("`") {
                if is_chain {
                    return wrong(self.token.start, "a template can not follow `?.`");
                }
                let quasi = self.template(true)?;
                let parts = [(Field::tag, value), (Field::quasi, quasi)];
                value = self.node(Kind::TaggedTemplateExpression, start, &parts);
            } else if is_optional || self.eat(".")? {
                let property = if self.token.kind == Of::Private {
                    if self.is(value, Kind::Super) {
                        return self.unexpected();
                    }
                    self.private()?
                } else {
                    self.word()?
                };
                let parts = [(Field::object, value), (Field::property, property)];
                value = self.node(Kind::MemberExpression, start, &parts);
                self.mark(value, flag);
            } else {
                break;
            }
        }
        if is_chain {
            value = self.node(Kind::ChainExpression, start, &[(Field::expression, value)]);
        }
        Ok(value)
    }
    /// What stands between brackets and commas, behind the first bracket. Also where a comma stands behind the last.
    pub(super) fn list(
        &mut self,
        end: &'static str,
        may_spread: bool,
        has_holes: bool,
        open: &mut Open,
    ) -> Read<(Vec<Id>, u32)> {
        let (mut all, mut comma) = (Vec::new(), NOWHERE);
        let mut is_first = true;
        while !self.eat(end)? {
            if !is_first {
                self.expect(",")?;
                if self.sees(end) {
                    comma = self.last - 1;
                    self.next()?;
                    break;
                }
            }
            is_first = false;
            if has_holes && self.sees(",") {
                all.push(NONE);
            } else if may_spread && self.sees("...") {
                let one = self.spread(open)?;
                if self.sees(",") {
                    open.comma = open.comma.min(self.token.start);
                }
                all.push(one);
            } else {
                all.push(self.assign(false, Some(open))?);
            }
        }
        Ok((all, comma))
    }
    pub(super) fn spread(&mut self, open: &mut Open) -> Read<Id> {
        let start = self.token.start;
        self.next()?;
        let argument = self.assign(false, Some(open))?;
        Ok(self.node(Kind::SpreadElement, start, &[(Field::argument, argument)]))
    }
    pub(super) fn literal(&mut self, what: What) -> Read<Id> {
        let start = self.token.start;
        self.next()?;
        Ok(self.node_to(Kind::Literal, start, self.last, what, &[]))
    }
    pub(super) fn atom(&mut self, open: Option<&mut Open>, is_for: bool) -> Read<Id> {
        let start = self.token.start;
        let may_be_arrow = self.arrow == start;
        match self.token.kind {
            Of::Number => return self.literal(What::Number(self.token.number)),
            Of::BigInt => return self.literal(What::BigInt(self.token.word)),
            Of::Text => return self.literal(What::Text(self.token.word)),
            Of::End | Of::Private => return self.unexpected(),
            Of::Name | Of::Sign => {}
        }
        let is = if self.token.is_escaped { "" } else { self.token.is };
        match is {
            "super" => {
                self.next()?;
                if !(self.sees("(") && self.inside.may_super || self.sees(".") || self.sees("[")) {
                    return self.unexpected();
                }
                Ok(self.node(Kind::Super, start, &[]))
            }
            "this" => {
                self.next()?;
                Ok(self.node(Kind::ThisExpression, start, &[]))
            }
            "null" => self.literal(What::Null),
            "true" => self.literal(What::Bool(true)),
            "false" => self.literal(What::Bool(false)),
            "(" => self.brackets(may_be_arrow),
            "[" => {
                self.next()?;
                let mut own = Open::default();
                let is_own = open.is_none();
                let open = open.unwrap_or(&mut own);
                let (all, _) = self.list("]", true, true, open)?;
                if is_own {
                    self.check_open(open)?;
                }
                // A comma at the end makes no entry, but `[,]` has one hole.
                let parts: Parts = all.into_iter().map(|one| (Field::elements, one)).collect();
                Ok(self.node(Kind::ArrayExpression, start, &parts))
            }
            "{" => self.object(false, open),
            "function" => {
                self.next()?;
                self.function(start, Made::default())
            }
            "class" => self.class(start, false, false),
            "new" => self.new_expression(),
            "`" => self.template(false),
            "import" => self.import_expression(is_for),
            "/" | "/=" => {
                let (pattern, flags) = self.lexer.regexp(start)?;
                let end = self.lexer.at as u32;
                self.last = end;
                self.token = self.lexer.next()?;
                Ok(self.node_to(Kind::Literal, start, end, What::RegExp { pattern, flags }, &[]))
            }
            _ if self.is_name() => {
                let is_escaped = self.token.is_escaped;
                let id = self.identifier()?;
                let is_async = is == "async" && !is_escaped;
                if is_async && !self.token.is_after_line && self.sees("function") && !is_for {
                    self.next()?;
                    return self.function(start, Made { is_async: true, ..Made::default() });
                }
                if !may_be_arrow {
                    return Ok(id);
                }
                if self.sees("=>") && !self.token.is_after_line {
                    self.next()?;
                    return self.arrow_function(start, vec![id], false, self.arrow_no_in);
                }
                if is_async && self.is_name() && !self.token.is_after_line && !(self.sees("of") && is_for) {
                    let is_head = self.sees("of") && !self.peek().is_some_and(|next| next.is == "=>");
                    if !is_head && !self.sees("in") && !self.sees("instanceof") {
                        let param = self.identifier()?;
                        if Words::known(self.word_of(param)) == "await" {
                            return wrong(self.at(param).start, "`await` is no name here");
                        }
                        if !self.sees("=>") || self.token.is_after_line {
                            return self.unexpected();
                        }
                        self.next()?;
                        return self.arrow_function(start, vec![param], true, self.arrow_no_in);
                    }
                }
                Ok(id)
            }
            _ => self.unexpected(),
        }
    }
    pub(super) fn brackets(&mut self, may_be_arrow: bool) -> Read<Id> {
        let start = self.token.start;
        self.next()?;
        let begun = self.token.start;
        let places = [self.yielded, self.awaited];
        (self.yielded, self.awaited) = (NOWHERE, NOWHERE);
        let mut open = Open::default();
        let (mut all, mut rest, mut comma) = (Vec::new(), NOWHERE, NOWHERE);
        let mut is_first = true;
        while !self.sees(")") {
            if !is_first {
                self.expect(",")?;
                if self.sees(")") {
                    comma = self.last - 1;
                    break;
                }
            }
            is_first = false;
            if self.sees("...") {
                rest = self.token.start;
                let one = self.rest_of_binding()?;
                // `(...a = 1) => a` is wrong.
                all.push(one);
                if !self.sees(")") {
                    return self.unexpected();
                }
                break;
            }
            all.push(self.assign(false, Some(&mut open))?);
        }
        let end = self.last;
        self.next()?;
        if may_be_arrow && self.sees("=>") && !self.token.is_after_line {
            self.check_open_pattern(&open, false)?;
            self.check_waits()?;
            [self.yielded, self.awaited] = places;
            self.next()?;
            return self.arrow_function(start, all, false, self.arrow_no_in);
        }
        if all.is_empty() || comma != NOWHERE {
            return wrong(self.last - 1, "an expression was expected");
        }
        if rest != NOWHERE {
            return wrong(rest, "`...` can not stand here");
        }
        self.check_open(&open)?;
        self.yielded = self.yielded.min(places[0]);
        self.awaited = self.awaited.min(places[1]);
        let value = if all.len() > 1 {
            let parts: Parts = all.into_iter().map(|one| (Field::expressions, one)).collect();
            self.node_to(Kind::SequenceExpression, begun, end, What::Nothing, &parts)
        } else {
            all[0]
        };
        Ok(self.mark(value, is::IN_BRACKETS))
    }
    pub(super) fn new_expression(&mut self) -> Read<Id> {
        let start = self.token.start;
        let is_escaped = self.token.is_escaped;
        self.next()?;
        if self.sees(".") {
            let end = self.last;
            let word = self.lexer.words.of(&"new".encode_utf16().collect::<Vec<_>>());
            let meta = self.node_to(Kind::Identifier, start, end, What::Name(word), &[]);
            self.next()?;
            if !self.sees("target") || is_escaped {
                return self.unexpected();
            }
            let property = self.word()?;
            if !self.inside.has_target {
                return wrong(start, "`new.target` can only stand in a function");
            }
            return Ok(self.node(Kind::MetaProperty, start, &[(Field::meta, meta), (Field::property, property)]));
        }
        let begun = self.token.start;
        if self.sees("import") && self.peek().is_some_and(|next| next.is == "(") {
            return wrong(begun, "`new` can not be used with `import()`");
        }
        let first = self.atom(None, false)?;
        let callee = self.accesses(first, begun, true)?;
        let mut parts = vec![(Field::callee, callee)];
        if self.eat("(")? {
            let mut open = Open::default();
            let (all, _) = self.list(")", true, false, &mut open)?;
            self.check_open(&open)?;
            parts.extend(all.into_iter().map(|one| (Field::arguments, one)));
        }
        Ok(self.node(Kind::NewExpression, start, &parts))
    }
    pub(super) fn import_expression(&mut self, is_for: bool) -> Read<Id> {
        let start = self.token.start;
        self.next()?;
        if self.sees("(") && !is_for {
            self.next()?;
            let source = self.assign(false, None)?;
            let mut options = NONE;
            if self.eat(",")? && !self.sees(")") {
                options = self.assign(false, None)?;
                self.eat(",")?;
            }
            self.expect(")")?;
            let parts = [(Field::source, source), (Field::options, options)];
            return Ok(self.node(Kind::ImportExpression, start, &parts));
        }
        let end = self.last;
        if !self.sees(".") {
            return self.unexpected();
        }
        let word = self.lexer.words.of(&"import".encode_utf16().collect::<Vec<_>>());
        let meta = self.node_to(Kind::Identifier, start, end, What::Name(word), &[]);
        self.next()?;
        if !self.sees("meta") || !self.is_module {
            return self.unexpected();
        }
        let property = self.word()?;
        Ok(self.node(Kind::MetaProperty, start, &[(Field::meta, meta), (Field::property, property)]))
    }
    /// "`" is what is read. `is_tagged`: a function gets it, which can take escapes that are none.
    pub(super) fn template(&mut self, is_tagged: bool) -> Read<Id> {
        let start = self.token.start;
        let (mut parts, mut from) = (Vec::new(), self.token.end);
        loop {
            let piece = self.lexer.template(from)?;
            if piece.cooked.is_none() && !is_tagged {
                return wrong(from, "an escape that is none");
            }
            let what = What::Template { cooked: piece.cooked, raw: piece.raw };
            let one = self.node_to(Kind::TemplateElement, from, piece.end, what, &[]);
            parts.push((Field::quasis, one));
            self.last = self.lexer.at as u32;
            self.token = self.lexer.next()?;
            if piece.is_last {
                self.mark(one, is::TAIL);
                return Ok(self.node(Kind::TemplateLiteral, start, &parts));
            }
            parts.push((Field::expressions, self.expression(false)?));
            if !self.sees("}") {
                return self.unexpected();
            }
            from = self.token.end;
        }
    }
    pub(super) fn object(&mut self, is_pattern: bool, open: Option<&mut Open>) -> Read<Id> {
        let start = self.token.start;
        self.next()?;
        let mut own = Open::default();
        let is_own = open.is_none();
        let open = open.unwrap_or(&mut own);
        let (mut all, mut has_proto, mut is_first) = (Vec::new(), false, true);
        while !self.eat("}")? {
            if !is_first {
                self.expect(",")?;
                if self.eat("}")? {
                    break;
                }
            }
            is_first = false;
            let one = self.property(is_pattern, open)?;
            all.push((Field::properties, one));
            if !is_pattern && self.is_proto(one) {
                if has_proto {
                    open.proto = open.proto.min(self.at(one).start);
                }
                has_proto = true;
            }
        }
        if is_own && !is_pattern {
            self.check_open(open)?;
        }
        let kind = if is_pattern { Kind::ObjectPattern } else { Kind::ObjectExpression };
        Ok(self.node(kind, start, &all))
    }
    /// `__proto__: a`, which sets what is above the object
    pub(super) fn is_proto(&self, id: Id) -> bool {
        let of = self.at(id);
        if of.kind != Kind::Property
            || of.is & (is::COMPUTED | is::METHOD | is::SHORTHAND) != 0
            || of.what != What::Sign("init")
        {
            return false;
        }
        let (What::Name(word) | What::Text(word)) = self.at(self.part(id, Field::key)).what else { return false };
        Words::known(word) == "__proto__"
    }
    pub(super) fn property(&mut self, is_pattern: bool, open: &mut Open) -> Read<Id> {
        let start = self.token.start;
        if self.sees("...") {
            if is_pattern {
                self.next()?;
                let argument = self.identifier()?;
                if self.sees(",") {
                    return wrong(self.token.start, "nothing can stand behind a rest");
                }
                return Ok(self.node(Kind::RestElement, start, &[(Field::argument, argument)]));
            }
            let id = self.spread(open)?;
            if self.sees(",") {
                open.comma = open.comma.min(self.token.start);
            }
            return Ok(id);
        }
        let mut is_generator = !is_pattern && self.eat("*")?;
        let mut is_async = false;
        let (kind_of_token, is, word, is_escaped) =
            (self.token.kind, self.token.is, self.token.word, self.token.is_escaped);
        let (mut key, mut is_computed) = self.key(false)?;
        let ends = |p: &Self| ["(", ",", "}", ":", "="].iter().any(|sign| p.sees(sign));
        let is_word = kind_of_token == Of::Name && !is_escaped && !is_computed;
        if !is_pattern && !is_generator && is_word && is == "async" && !ends(self) && !self.token.is_after_line {
            is_async = true;
            is_generator = self.eat("*")?;
            (key, is_computed) = self.key(false)?;
        } else if !is_pattern && !is_generator && is_word && matches!(is, "get" | "set") && !ends(self) {
            (key, is_computed) = self.key(false)?;
            let value = self.method(false, false, is == "set", false)?;
            self.check_accessor(is, value)?;
            let id = self.signed(Kind::Property, start, is, &[(Field::key, key), (Field::value, value)]);
            return Ok(if is_computed { self.mark(id, is::COMPUTED) } else { id });
        }
        let mut flags = if is_computed { is::COMPUTED } else { 0 };
        let value = if !is_generator && !is_async && self.eat(":")? {
            if is_pattern {
                self.binding_with_default()?
            } else {
                self.assign(false, Some(open))?
            }
        } else if self.sees("(") && !is_pattern {
            flags |= is::METHOD;
            self.method(is_generator, is_async, false, false)?
        } else if !is_generator && !is_async && kind_of_token == Of::Name && !is_computed {
            flags |= is::SHORTHAND;
            self.check_name(word, start)?;
            // The value is a node of its own, as if the name stood there twice.
            let (end, what) = (self.at(key).end, self.at(key).what);
            let value = self.node_to(Kind::Identifier, start, end, what, &[]);
            if Words::known(word) == "await" {
                self.named_await = self.named_await.min(start);
            }
            if is_pattern {
                self.with_default(start, value)?
            } else if self.sees("=") {
                open.shorthand = open.shorthand.min(self.token.start);
                self.with_default(start, value)?
            } else {
                value
            }
        } else {
            return self.unexpected();
        };
        let id = self.signed(Kind::Property, start, "init", &[(Field::key, key), (Field::value, value)]);
        Ok(self.mark(id, flags))
    }
    /// The name of a property, and whether it stands in brackets
    pub(super) fn key(&mut self, may_be_private: bool) -> Read<(Id, bool)> {
        if self.eat("[")? {
            let key = self.assign(false, None)?;
            self.expect("]")?;
            return Ok((key, true));
        }
        let key = match self.token.kind {
            Of::Number | Of::Text | Of::BigInt => self.atom(None, false)?,
            Of::Private if may_be_private => self.private()?,
            _ => self.word()?,
        };
        Ok((key, false))
    }
    pub(super) fn private(&mut self) -> Read<Id> {
        let (start, word) = (self.token.start, self.token.word);
        self.next()?;
        Ok(self.node_to(Kind::PrivateIdentifier, start, self.last, What::Name(word), &[]))
    }
    /// Any word, also a reserved one, as behind a point
    pub(super) fn word(&mut self) -> Read<Id> {
        if !self.is_name() {
            return self.unexpected();
        }
        let (start, word) = (self.token.start, self.token.word);
        self.next()?;
        Ok(self.node_to(Kind::Identifier, start, self.last, What::Name(word), &[]))
    }
    /// The name of a variable
    pub(super) fn identifier(&mut self) -> Read<Id> {
        let (start, word) = (self.token.start, self.token.word);
        if !self.is_name() {
            return self.unexpected();
        }
        self.check_name(word, start)?;
        if Words::known(word) == "await" && self.named_await == NOWHERE {
            self.named_await = start;
        }
        self.word()
    }
    pub(super) fn check_name(&self, word: Word, at: u32) -> Read<()> {
        let is = Words::known(word);
        let Inside { is_generator, is_async, is_field, is_static, is_strict, .. } = self.inside;
        let is_taken = match is {
            "yield" => is_generator || is_strict,
            "await" => is_async || self.is_module || is_static,
            "arguments" => is_field,
            _ if is_strict => Words::is_reserved_when_strict(word),
            _ => Words::is_reserved(word),
        };
        if is_taken {
            wrong(at, "no variable can have this name here")
        } else {
            Ok(())
        }
    }
}
