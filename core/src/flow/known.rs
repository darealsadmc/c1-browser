//! `Math.imul.call(Math, a, b)` is `Math.imul(a, b)`. The same as callDirectly() of src/known-methods.js.

use super::places::Places;
use super::{Block, End};
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::value::Val;

impl Formulas {
    fn direct(&mut self, f: F) -> F {
        let (Some(callee), Some(this)) = (self.part(f, 1), self.part(f, 2)) else { return f };
        let is_borrowed = self.is(f, Kind::CALL) && self.name(f, 0).as_deref() == Some("call");
        let Some((_, method)) = self.cell(callee).filter(|(of, _)| is_borrowed && *of == this) else { return f };
        let args = self.items(f)[3..].to_vec();
        let Some(Item::Value(Val::Text(name))) = self.value(method) else {
            return self.make_as(Kind::INVOKE, &[&[Item::Formula(callee), Item::Formula(this)], &args[..]].concat());
        };
        let is_of_math = self.is(this, Kind::GLOBAL) && self.name(this, 0).as_deref() == Some("Math");
        let is_plain = !args.iter().any(|arg| matches!(arg, Item::Formula(part) if self.is(*part, Kind::SPREAD)));
        if is_of_math && is_plain && args.len() == 2 && self.is_word(name, "imul") {
            return self.make_as(Kind::IMUL, &args);
        }
        self.make_as(Kind::CALL, &[&[Item::Value(Val::Text(name)), Item::Formula(this)], &args[..]].concat())
    }
}
impl Places<'_> {
    /// Writes a method that is called with `.call()` on its own object as what it is. Gives whether there was one.
    pub fn call_directly(&mut self, blocks: &mut [Block]) -> bool {
        let mut is_changed = false;
        let mut direct = |f: &mut F| {
            let before = std::mem::replace(f, self.all.change(*f, Formulas::direct));
            is_changed |= before != *f;
            before != *f
        };
        let mut multiplied = Vec::new();
        for (n, b) in blocks.iter_mut().enumerate() {
            if let End::Last(last) = &mut b.end {
                last.returns.as_mut().map(&mut direct);
            }
            for (k, s) in b.body.iter_mut().enumerate() {
                if direct(&mut s.f) {
                    multiplied.push((n, k));
                }
            }
        }
        for (n, k) in multiplied {
            let s = &mut blocks[n].body[k];
            let is_call = |g: F| matches!(self.all.kind(g), Kind::CALL | Kind::INVOKE);
            // Multiplying does nothing else, unlike a call of which nobody knows what it does. One can stand in there.
            if self.all.is(s.f, Kind::IMUL) && !self.all.within(s.f).into_iter().any(is_call) {
                s.is_kept = false;
            }
        }
        is_changed
    }
}
