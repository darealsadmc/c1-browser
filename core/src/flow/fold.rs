//! Calculates what is known, and names what only its truth matters of.

use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::value::Val;

impl Formulas {
    /// Unrolled loops put formulas into formulas, so each part is done once and then known.
    pub fn fold(&mut self, f: F) -> F {
        let mut open = vec![f];
        while let Some(one) = open.last().copied() {
            if self.folded.contains_key(&one) {
                open.pop();
                continue;
            }
            let left: Vec<F> = self.parts(one).filter(|part| !self.folded.contains_key(part)).collect();
            if !left.is_empty() {
                open.extend(left);
                continue;
            }
            let items: Vec<Item> = self
                .items(one)
                .iter()
                .map(|item| if let Item::Formula(part) = item { Item::Formula(self.folded[part]) } else { *item })
                .collect();
            let made = self.make_as(self.kind(one), &items);
            let done = self.fold_one(made);
            self.folded.insert(one, done);
            self.folded.insert(done, done);
            open.pop();
        }
        self.folded[&f]
    }
    /// The value of a constant, if it is one that can be calculated with here
    fn plain(&self, f: F) -> Option<Val> {
        match self.value(f) {
            Some(Item::Value(v)) if v.is_plain() && !matches!(v, Val::Thing(_)) => Some(v),
            _ => None,
        }
    }
    fn plain_text(&self, f: F) -> Option<Val> {
        self.plain(f).filter(|v| matches!(v, Val::Text(_)))
    }
    fn fold_one(&mut self, f: F) -> F {
        let kind = self.kind(f);
        let (a, b) = (self.part(f, 0), self.part(f, 1));
        if let (Kind::ADD, Some(a), Some(b)) = (kind, a, b) {
            if self.is(a, Kind::ADD) && self.as_number(b).is_some() {
                return self.sum(a, b);
            }
            // (x + 'a') + 'b'
            if let (true, Some(first), Some(last)) = (self.is(a, Kind::ADD), self.part(a, 0), self.part(a, 1)) {
                if self.plain_text(last).is_some() && self.plain_text(b).is_some() {
                    let last = self.sum(last, b);
                    return self.make_as(Kind::ADD, &[Item::Formula(first), Item::Formula(last)]);
                }
            }
        }
        let values: Option<Vec<Val>> = self.parts(f).map(|part| self.plain(part)).collect();
        let v = match (kind, values) {
            (Kind::CALL, _) => self.fold_call(f),
            (Kind::PICK, Some(values)) => self.picked(f, values[0]),
            (Kind::TYPEOF, Some(values)) => {
                let name = self.type_of(values[0]);
                name.map(|name| Val::Text(self.word(name)))
            }
            (Kind::CHAR, Some(values)) => match values[..] {
                [Val::Text(_), Val::Number(_)] => self.call("charCodeAt", Some(values[0]), &values[1..]),
                _ => None,
            },
            (kind, Some(values)) if kind.is_calculation() => self.calculated(kind.name(), &values, &[]),
            _ => None,
        };
        v.map_or(f, |v| self.constant(v))
    }
    fn fold_call(&mut self, f: F) -> Option<Val> {
        let name = self.name(f, 0)?;
        let args: Vec<F> = self.parts(f).skip(usize::from(self.part(f, 1).is_some())).collect();
        let args: Vec<Val> = args.into_iter().map(|arg| self.plain(arg)).collect::<Option<_>>()?;
        let this = self.part(f, 1).and_then(|this| self.plain(this));
        if this.is_none() && name != "fromCharCode" {
            return None;
        }
        self.call(&name, this, &args)
    }

    /// Only whether it is true matters.
    pub fn condition(&self, f: F) -> F {
        let (Some(part), kind) = (self.part(f, 0), self.kind(f)) else { return f };
        if kind == Kind::BOOL || kind == Kind::NUMBER && self.is_yes_or_no(part) {
            return self.condition(part);
        }
        // `x ? 1 : 0` asks for x.
        let [yes, no] = [1, 2].map(|n| self.part(f, n).and_then(|part| self.as_number(part)));
        if kind == Kind::CHOICE && yes == Some(1.0) && no == Some(0.0) { self.condition(part) } else { f }
    }
    pub fn is_yes_or_no(&self, f: F) -> bool {
        match self.kind(f) {
            Kind::NUM => matches!(self.value(f), Some(Item::Value(Val::Bool(_)))),
            Kind::NOT | Kind::BOOL | Kind::IN | Kind::INSTANCEOF => true,
            kind => (Kind::EQUAL.0..=Kind::AT_LEAST.0).contains(&kind.0),
        }
    }
}
