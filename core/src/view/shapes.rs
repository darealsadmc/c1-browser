//! What each handler does, as a text that is the same in another version of the VM: `shapesOf` of
//! src/same-handlers.js. The names that people gave handlers hang on these texts, which lie in the store, so each has to
//! stay the same letter for letter.

use super::opcodes::{is_open, table, Shown};
use crate::explain::Explained;
use crate::formula::kind::Kind;
use crate::formula::text::quoted;
use crate::formula::{Formulas, Item, F};
use crate::lifted::{Ends, Id, Key, Kind as Made, Lifted, Place};
use crate::value::{text_of_number, Val};
use std::collections::HashMap;

/// Names of places and objects say where the interpreter keeps something, and another build has it elsewhere. Operands
/// are named in the order they were met. All of them become numbers here, in the order of the formulas.
#[derive(Default)]
struct Numbers {
    seen: Vec<(Kind, Vec<u16>)>,
}
impl Numbers {
    fn of(&mut self, kind: Kind, name: Vec<u16>) -> usize {
        let mut alike = self.seen.iter().filter(|(one, _)| *one == kind);
        alike.position(|(_, known)| *known == name).unwrap_or_else(|| {
            let n = self.seen.iter().filter(|(one, _)| *one == kind).count();
            self.seen.push((kind, name));
            n
        })
    }
    /// Places and objects as the VM calls them, in the order of their numbers
    fn places(&self) -> String {
        let named = self.seen.iter().filter(|(kind, _)| *kind != Kind::OPERAND);
        list(named.map(|(kind, name)| {
            let mut units: Vec<u16> = format!("{} ", kind.name()).encode_utf16().collect();
            units.extend(name);
            quoted(&units)
        }))
    }
}

fn list(all: impl IntoIterator<Item = String>) -> String {
    format!("[{}]", all.into_iter().collect::<Vec<_>>().join(","))
}
fn units_of(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}

struct Shaper<'a> {
    all: &'a mut Formulas,
    kinds: &'a HashMap<u32, Made>,
    start: Id,
    numbers: Numbers,
}
impl Shaper<'_> {
    /// What `String` gives for it
    fn spelled(&mut self, v: Val) -> Vec<u16> {
        match v {
            Val::Text(text) => self.all.texts.units(text).to_vec(),
            Val::Number(n) => units_of(&text_of_number(n)),
            Val::Bool(is) => units_of(&is.to_string()),
            Val::Null => units_of("null"),
            Val::BigInt(n) => units_of(&self.all.texts.big_of(n).text()),
            _ => units_of("undefined"),
        }
    }
    fn value(&mut self, v: Val) -> String {
        match v {
            Val::Null => "null".into(),
            Val::Number(n) if n == 0.0 && n.is_sign_negative() => "\"-0\"".into(),
            Val::Number(n) if !n.is_finite() => "null".into(),
            Val::Number(_) | Val::Bool(_) => String::from_utf16_lossy(&self.spelled(v)),
            Val::Text(text) => quoted(self.all.texts.units(text)),
            Val::BigInt(n) => format!("\"bigint {}\"", self.all.texts.big_of(n).text()),
            Val::Object(id) => self.object(id),
            Val::Undefined | Val::Other | Val::Cut(_) | Val::Thing(_) => "\"undefined undefined\"".into(),
        }
    }
    fn object(&mut self, id: u32) -> String {
        let Some(kind) = self.kinds.get(&id) else { return format!("{{\"id\":{id}}}") };
        let (what, about) = (self.value(Val::Text(kind.what)), self.value(Val::Text(kind.about)));
        format!("{{\"id\":{id},\"what\":{what},\"about\":{about}}}")
    }
    fn item(&mut self, item: Item) -> String {
        match item {
            Item::Formula(f) => self.formula(f),
            Item::Value(v) => self.value(v),
            Item::BigInt(digits) => format!("\"bigint {}\"", self.all.written(digits)),
        }
    }
    fn named(&mut self, kind: Kind, name: Vec<u16>) -> String {
        format!("[\"{}\",{}]", kind.name(), self.numbers.of(kind, name))
    }
    fn formula(&mut self, f: F) -> String {
        let (kind, items) = (self.all.kind(f), self.all.items(f).to_vec());
        if let (Kind::VAR | Kind::OBJECT | Kind::OPERAND, [Item::Value(name)]) = (kind, &items[..]) {
            let name = self.spelled(*name);
            return self.named(kind, name);
        }
        let mut out = vec![quoted(&units_of(kind.name()))];
        // `num` of src/formula.js writes the name of what JSON has no word for behind it.
        if let (Kind::NUM, [Item::Value(v)]) = (kind, &items[..]) {
            out.push(self.value(*v));
            let is_plain = !matches!(v, Val::Number(n) if !n.is_finite() || (*n == 0.0 && n.is_sign_negative()));
            if matches!(v, Val::Undefined) || !is_plain {
                let name = if matches!(v, Val::Number(0.0)) { units_of("-0") } else { self.spelled(*v) };
                out.extend(["null".into(), quoted(&name)]);
            }
            return list(out);
        }
        for item in items {
            out.push(self.item(item));
        }
        list(out)
    }
    fn place(&mut self, place: Place) -> String {
        let name = match place {
            Place::Variable(name) | Place::Named(name) => self.all.texts.units(name).to_vec(),
            Place::Entry(id, key) => {
                let key = match key {
                    Key::Index(n) => units_of(&n.to_string()),
                    Key::Name(name) => self.all.texts.units(name).to_vec(),
                };
                [units_of(&format!("{id}.")), key].concat()
            }
        };
        self.named(Kind::VAR, name)
    }
    /// A way without how often it ran and what the places are called
    fn way(&mut self, w: &Shown) -> String {
        let mut asked = Vec::new();
        for (f, answer) in w.chosen.iter().chain(&w.conditions).chain(&w.assumes) {
            asked.push(list([self.formula(*f), answer.to_string()]));
        }
        let calls: Vec<String> = w.calls.iter().map(|f| self.formula(*f)).collect();
        let mut effects = Vec::new();
        for e in &w.effects {
            let to = match e.target {
                Some((object, key)) => list(["\"cell\"".into(), self.formula(object), self.formula(key)]),
                None => self.place(e.place),
            };
            effects.push(list([to, self.formula(e.f)]));
        }
        let next = w.next.map_or("null".into(), |f| self.formula(f));
        let ends = match w.ends {
            Ends::Returns(f) => format!("{{\"returns\":{}}}", self.formula(f)),
            Ends::Loop(name) => self.value(Val::Text(name)),
            Ends::Open => "null".into(),
        };
        let at = if w.at == self.start { "0" } else { "1" };
        list([at.into(), list(asked), list(calls), list(effects), next, ends])
    }
}

/// The name of a field that JavaScript puts in front of all others, by its number
fn index_of(name: &str) -> Option<u32> {
    name.parse().ok().filter(|n: &u32| *n != u32::MAX && n.to_string() == name)
}
/// `opcodes`: all that ran, in the order of `opcodeTable`. `shapes`: for those that are explained what they do, and the
/// places and objects that it names
pub fn told(all: &mut Formulas, lifted: &Lifted, explained: &Explained) -> String {
    let (mut opcodes, mut shapes): (Vec<String>, Vec<(Id, String, String)>) = (Vec::new(), Vec::new());
    for o in table(all, explained) {
        let name = all.written(o.opcode);
        opcodes.push(quoted(all.texts.units(o.opcode)));
        if !o.is_explained || o.ways.is_empty() || o.ways.iter().any(|w| is_open(all, w)) {
            continue;
        }
        // The ways stand in the order they ran, which is another one each time.
        let mut sorted: Vec<(Vec<u16>, &Shown)> = Vec::new();
        for w in &o.ways {
            let alone = Shaper { all, kinds: &lifted.kinds, start: lifted.start, numbers: Numbers::default() }.way(w);
            sorted.push((units_of(&alone), w));
        }
        sorted.sort_by(|(a, _), (b, _)| a.cmp(b));
        let mut shaper = Shaper { all, kinds: &lifted.kinds, start: lifted.start, numbers: Numbers::default() };
        let does: Vec<String> = sorted.iter().map(|(_, w)| shaper.way(w)).collect();
        let places = shaper.numbers.places();
        let does = quoted(&units_of(&does.join("\n")));
        shapes.push((o.opcode, name, format!("{{\"does\":{does},\"places\":{places}}}")));
    }
    shapes.sort_by_key(|(_, name, _)| index_of(name).map_or((1, 0), |n| (0, n)));
    let shapes = shapes.iter().map(|(opcode, _, one)| format!("{}:{one}", quoted(all.texts.units(*opcode))));
    format!("{{\"opcodes\":{},\"shapes\":{{{}}}}}", list(opcodes), shapes.collect::<Vec<_>>().join(","))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn written(make: impl Fn(&mut Formulas) -> Val) -> String {
        let mut all = Formulas::new();
        let (v, start) = (make(&mut all), all.word("0"));
        let f = all.make("num", &[Item::Value(v)]);
        Shaper { all: &mut all, kinds: &HashMap::new(), start, numbers: Numbers::default() }.formula(f)
    }
    /// Names of handlers hang on these texts in the store of each user. None of them may ever change.
    #[test]
    fn a_value_in_a_handler_keeps_its_text_for_ever() {
        for (v, says) in [
            (Val::Number(5.0), r#"["num",5]"#),
            (Val::Number(0.0), r#"["num",0]"#),
            (Val::Number(-0.0), r#"["num","-0",null,"-0"]"#),
            (Val::Number(-1.5), r#"["num",-1.5]"#),
            (Val::Number(1e21), r#"["num",1e+21]"#),
            (Val::Number(f64::NAN), r#"["num",null,null,"NaN"]"#),
            (Val::Number(f64::NEG_INFINITY), r#"["num",null,null,"-Infinity"]"#),
            (Val::Undefined, r#"["num","undefined undefined",null,"undefined"]"#),
            (Val::Null, r#"["num",null]"#),
            (Val::Bool(true), r#"["num",true]"#),
        ] {
            assert_eq!(written(|_| v), says);
        }
        assert_eq!(written(|all| Val::Text(all.word("a\"b"))), r#"["num","a\"b"]"#);
    }
}
