//! What a formula gives at one moment of a trace.

use super::{Formulas, Item, F};
use crate::value::{int32, CutText, Sign, Val, SIGNS};
use std::collections::HashMap;

/// The moment. Nothing always means that it is not known.
pub trait Moment {
    fn read(&mut self, all: &mut Formulas, object: Val, key: Val) -> Option<Val>;
    fn variable(&mut self, all: &mut Formulas, name: u32) -> Option<Val>;
    fn object(&mut self, all: &mut Formulas, name: u32) -> Option<Val>;
    /// What only the recording knows
    fn known(&self, f: F) -> Option<Val>;
    fn result(&self, n: f64) -> Option<Val>;
    fn is_code(&self, object: Val) -> bool;
    /// The texts of which only the beginning is known
    fn cuts(&self) -> &[CutText];
    fn program(&self) -> Val;
    fn pc(&self) -> f64;
    fn next(&self) -> Option<f64>;
    fn here(&self) -> Option<f64>;
    fn opcode(&self) -> Option<Val>;
    fn threw(&self) -> Option<Val>;
}

const ONES: [&str; 14] =
    ["neg", "not", "!", "bool", "number", "text", "i8", "u8", "i16", "u16", "i32", "u32", "clamped", "f32"];
fn is_calculation(kind: &str) -> bool {
    matches!(kind, "imul" | "!=" | "!==" | "f64") || ONES.contains(&kind) || SIGNS.iter().any(|(name, _)| *name == kind)
}

impl Formulas {
    /// `Some(Val::Other)` is a value that the recording did not keep, nothing one that cannot be worked out.
    pub fn evaluate(&mut self, f: F, at: &mut impl Moment) -> Option<Val> {
        let mut done: HashMap<F, Option<Val>> = HashMap::new();
        for one in self.within(f) {
            let v = self.one(one, &done, at);
            done.insert(one, v);
        }
        done[&f]
    }
    fn one(&mut self, f: F, done: &HashMap<F, Option<Val>>, at: &mut impl Moment) -> Option<Val> {
        let kind = self.kind(f);
        let of = |item: Option<Item>| match item {
            Some(Item::Formula(part)) => done[&part],
            _ => None,
        };
        // Whatever is written there and is no formula
        let written = match self.item(f, 0) {
            Some(Item::Value(v)) => Some(v),
            _ => None,
        };
        let number = if let Some(Val::Number(n)) = written { n } else { f64::NAN };
        let first = of(self.item(f, 0));
        match kind.as_str() {
            "num" => return written,
            "op" => return at.read(self, at.program(), Val::Number(at.pc() + number)),
            "next" => return at.next().and_then(|next| at.read(self, at.program(), Val::Number(next + number))),
            "at" => return at.here().and_then(|here| at.read(self, at.program(), Val::Number(here + number))),
            "pc" => return Some(Val::Number(at.pc() + number)),
            "here" => return at.here().map(|here| Val::Number(here + number)),
            "to" => return at.next().map(Val::Number),
            "opcode" => return at.opcode(),
            "var" | "object" => {
                let Some(Val::Text(name)) = written else { return None };
                return if kind == "var" { at.variable(self, name) } else { at.object(self, name) };
            }
            "result" => return at.result(number),
            "threw" => return at.threw(),
            "given" | "new" | "fresh" | "closure" | "list" | "copy" | "rest" | "regexp" | "iterator" | "names"
            | "spread" | "global" | "guest" => return None,
            "invoke" | "in" | "instanceof" => return at.known(f),
            "typeof" => {
                let v = first.filter(|v| !v.is_other())?;
                let name = match v {
                    Val::Cut(_) => "string",
                    Val::Object(_) if at.is_code(v) => "function",
                    Val::Object(_) => "object",
                    Val::Undefined => "undefined",
                    Val::Null => "object",
                    Val::Bool(_) => "boolean",
                    Val::Number(_) => "number",
                    Val::Text(_) => "string",
                    Val::Thing(_) | Val::Other => return None,
                };
                return Some(Val::Text(self.word(name)));
            }
            "isObject" => return first.map(|v| Val::Bool(matches!(v, Val::Object(_)))),
            "pick" => {
                let key = Item::Value(self.settled(first?)).key();
                let items = self.items(f).to_vec();
                for pair in items[1..].chunks(2) {
                    let [Item::Formula(name), Item::Formula(gives)] = pair else { return None };
                    if self.value(*name).is_some_and(|name| name.key() == key) {
                        return if let Some(Item::Value(v)) = self.item(*gives, 0) { Some(v) } else { None };
                    }
                }
                return None;
            }
            "call" => {
                if let Some(v) = at.known(f) {
                    return Some(v);
                }
                let name = self.name(f, 0)?;
                let args: Option<Vec<Val>> = self.items(f)[2..].iter().map(|item| of(Some(*item))).collect();
                return self.call(&name, of(self.item(f, 1)), &args.filter(|args| !args.iter().any(|v| v.is_other()))?);
            }
            _ => {}
        }
        let values: Option<Vec<Val>> = self.items(f).iter().map(|item| of(Some(*item))).collect();
        let values = values.filter(|all| !all.iter().any(|v| v.is_other()))?;
        if kind == "cell" || kind == "char" {
            let [object, key] = values[..] else { return None };
            return self.cell(f, kind == "char", object, key, at);
        }
        // Which number or text an object gives is only in the recording.
        let is_asked = is_calculation(&kind) && values.iter().any(|v| v.is_ref());
        self.calculated(&kind, &values, at.cuts()).or_else(|| at.known(f).filter(|_| is_asked))
    }
    fn cell(&mut self, f: F, is_letter: bool, object: Val, key: Val, at: &mut impl Moment) -> Option<Val> {
        // `object[[]]`: only the browser knows what the key is as a text.
        if key.is_ref() || matches!(key, Val::Thing(_)) {
            return at.known(f);
        }
        let Val::Text(text) = object else { return at.read(self, object, key) };
        if is_letter {
            return self.call("charCodeAt", Some(object), &[key]);
        }
        match key {
            Val::Number(n) if n >= 0.0 && n.fract() == 0.0 && n < self.texts.length(text) as f64 => {
                self.call("charAt", Some(object), &[key])
            }
            Val::Number(_) => Some(Val::Undefined),
            // A method of a text is one of the browser's functions, which only the recording knows.
            Val::Text(name) if self.written(name) == "length" => Some(Val::Number(self.texts.length(text) as f64)),
            _ => at.known(f),
        }
    }
    /// A calculation with values that are known, and nothing where an object would have to become a number or a text
    fn calculated(&mut self, kind: &str, values: &[Val], cuts: &[CutText]) -> Option<Val> {
        let has_ref = values.iter().any(|v| v.is_ref());
        if let [a, b] = *values {
            let (sign, is_not) = match kind {
                "!==" => (Sign::Same, true),
                "!=" => (Sign::Equal, true),
                "imul" => {
                    return (!has_ref).then(|| {
                        let [a, b] = [a, b].map(|v| int32(self.texts.number_of(v)));
                        Val::Number(a.wrapping_mul(b).into())
                    })
                }
                _ => (SIGNS.iter().find(|(name, _)| *name == kind)?.1, false),
            };
            if has_ref && !matches!(sign, Sign::Same | Sign::Equal) {
                return None;
            }
            return match self.texts.two(sign, a, b, cuts) {
                Val::Other => None,
                Val::Bool(is) if is_not => Some(Val::Bool(!is)),
                v => Some(v),
            };
        }
        let [v] = *values else { return None };
        if kind == "!" {
            return Some(Val::Bool(!v.is_ref() && !self.texts.truth(v)));
        }
        if has_ref || matches!(v, Val::Thing(_)) {
            return None;
        }
        if kind == "bool" {
            return Some(Val::Bool(self.texts.truth(v)));
        }
        if kind == "text" {
            return Some(Val::Text(self.texts.text_of(v)));
        }
        let n = self.texts.number_of(v);
        let bits = int32(n);
        Some(Val::Number(match kind {
            "neg" => -n,
            "not" => (!bits).into(),
            "number" | "f64" => n,
            "i8" => (bits as i8).into(),
            "u8" => (bits as u8).into(),
            "i16" => (bits as i16).into(),
            "u16" => (bits as u16).into(),
            "i32" => bits.into(),
            "u32" => (bits as u32).into(),
            "f32" => f64::from(n as f32),
            // The nearest, and the even one of two that are equally near
            "clamped" => if n.is_nan() { 0.0 } else { n.clamp(0.0, 255.0).round_ties_even() + 0.0 },
            _ => return None,
        }))
    }
}
