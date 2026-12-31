//! Formulas and statements as code, with the names of `names_for`. The same as printer() and mayStop() in
//! src/decompile.js, and inLines() in src/letters-together.js.

use super::names::{own_name, Is, Names};
use crate::flow::{Id, Statement};
use crate::formula::kind::Kind;
use crate::formula::text::{self, quoted};
use crate::formula::{Formulas, Item, F};
use crate::value::{text_of_number, Val};
use std::collections::HashMap;

/// What `catch` calls it
const ERROR: &str = "error";
/// These work out a new value from the old one of a place: `x += 1`.
const SHORT: [Kind; 11] = [
    Kind::ADD,
    Kind::SUBTRACT,
    Kind::MULTIPLY,
    Kind::DIVIDE,
    Kind::REMAINDER,
    Kind::OR,
    Kind::XOR,
    Kind::AND,
    Kind::LEFT,
    Kind::RIGHT,
    Kind::UNSIGNED,
];
/// Functions of the language that call the one they get until it is over, and never again
const AT_ONCE: &str =
    " forEach getOrInsertComputed map flatMap filter find findIndex findLast findLastIndex some every \
    reduce reduceRight sort toSorted from groupBy replace replaceAll ";
/// What ends the code where nobody knows how it goes on
const STOPS: [&str; 3] = ["stopped(", "unexplained(", "missing("];

pub fn calls_at_once(name: &str) -> bool {
    !name.is_empty() && !name.contains(' ') && AT_ONCE.contains(&format!(" {name} "))
}
/// What the code calls a function of the program: `f12` for the one that begins at 12
pub fn function_name(all: &mut Formulas, id: Id) -> String {
    let id = all.written(id);
    let plain = id.chars().flat_map(|c| {
        let is_word = c.is_ascii_alphanumeric() || c == '_';
        // A letter that takes two units is two of them.
        std::iter::repeat_n(if is_word { c } else { '_' }, if is_word { 1 } else { c.len_utf16() })
    });
    format!("f{}", plain.collect::<String>())
}

pub struct Printer<'a> {
    names: &'a Names,
    variables: HashMap<String, &'a str>,
    objects: HashMap<String, &'a str>,
}
impl text::Names for Printer<'_> {
    fn variable(&self, name: &str) -> Option<String> {
        self.variables.get(name).map(|name| (*name).to_owned())
    }
    fn object(&self, name: &str) -> Option<String> {
        self.objects.get(name).map(|name| (*name).to_owned())
    }
    fn cell(&self, all: &Formulas, f: F) -> Option<String> {
        let (list, key) = all.cell(f)?;
        let name = self.names.get(&list).filter(|name| name.is == Is::Own)?;
        Some(own_name(name, all.as_number(key)?))
    }
}
/// Types of numbers as what the language has for them
fn written(all: &mut Formulas, f: F) -> F {
    all.change(f, |all, g| {
        let steps: &[(Kind, f64)] = match all.kind(g) {
            Kind::U32 => &[(Kind::UNSIGNED, 0.0)],
            Kind::I32 => &[(Kind::OR, 0.0)],
            Kind::U8 => &[(Kind::AND, 255.0)],
            Kind::U16 => &[(Kind::AND, 65535.0)],
            Kind::I8 => &[(Kind::LEFT, 24.0), (Kind::RIGHT, 24.0)],
            Kind::I16 => &[(Kind::LEFT, 16.0), (Kind::RIGHT, 16.0)],
            Kind::F64 => &[],
            _ => return g,
        };
        let Some(part) = all.part(g, 0) else { return g };
        if steps.is_empty() {
            return all.make_as(Kind::NUMBER, &[Item::Formula(part)]);
        }
        steps.iter().fold(part, |part, (kind, n)| {
            let n = all.number(*n);
            all.make_as(*kind, &[Item::Formula(part), Item::Formula(n)])
        })
    })
}
fn is_word(letter: char) -> bool {
    letter.is_ascii_alphanumeric() || letter == '_'
}
/// Whether the code calls something that ends it. A method with such a name is another one.
fn says_stop(code: &str) -> bool {
    STOPS.iter().any(|name| {
        let mut found = code.match_indices(name).map(|(at, _)| code[..at].chars().next_back());
        found.any(|before| before.is_none_or(|c| !is_word(c) && c != '.' && c != '$'))
    })
}
/// Whether the program can come to a way that nobody recorded while it works this out. That is no error of its own,
/// and no `catch` of it may take it for one.
fn may_stop(all: &mut Formulas, f: F, code: &str) -> bool {
    says_stop(code)
        || all.walk(f).into_iter().any(|g| match all.kind(g) {
            Kind::INVOKE | Kind::GUEST => true,
            Kind::NEW => all.part(g, 0).is_none_or(|made| !all.is(made, Kind::GLOBAL)),
            Kind::CALL => all.name(g, 0).is_none_or(|name| {
                calls_at_once(&name) || matches!(name.as_str(), "apply" | "call" | "next" | "get []" | "set []")
            }),
            _ => false,
        })
}
/// A statement that begins with `{` would be a block, and `function` would declare one.
fn alone(code: String) -> String {
    let begins = |word: &str| code.strip_prefix(word).is_some_and(|rest| !rest.starts_with(is_word));
    if code.starts_with('{') || begins("function") || begins("class") {
        format!("({code})")
    } else {
        code
    }
}

impl<'a> Printer<'a> {
    pub fn new(all: &mut Formulas, names: &'a Names) -> Self {
        let mut one = Self { names, variables: HashMap::new(), objects: HashMap::new() };
        for (f, name) in names {
            let Some(own) = all.name(*f, 0) else { continue };
            match all.kind(*f) {
                Kind::VAR => one.variables.insert(own, &name.name),
                Kind::OBJECT => one.objects.insert(own, &name.name),
                _ => None,
            };
        }
        one
    }
    pub fn show(&self, all: &mut Formulas, f: F) -> String {
        self.show_in(all, f, 0)
    }
    /// `outer`: how strongly what stands around it binds, see text.rs
    fn show_in(&self, all: &mut Formulas, f: F, outer: u8) -> String {
        let f = written(all, f);
        all.text_in(f, self, outer).unwrap_or_else(|| "stopped(\"this is too large to be written\")".into())
    }
    pub fn statement(&self, all: &mut Formulas, s: &Statement) -> String {
        if let Some(list) = s.push {
            return format!("{}.push({});", self.show_in(all, list, 20), self.show(all, s.f));
        }
        if let Some(function) = s.runs {
            return format!("{}();", function_name(all, function));
        }
        if let Some((list, key)) = all.cell(s.to) {
            if let Some((kind, key)) = all.accessor_of(key) {
                let (list, key, f) = (self.show(all, list), self.show(all, key), self.show(all, s.f));
                return format!(
                    "Object.defineProperty({list}, {key}, {{ {kind}: {f}, enumerable: true, configurable: true }});"
                );
            }
        }
        let is_unused = all.is(s.to, Kind::UNUSED);
        let gives = self.show(all, s.f);
        let Some(flag) = s.flag else {
            if is_unused {
                return format!("{};", alone(gives));
            }
            let to = self.show(all, s.to);
            return self.short(all, s, &to).unwrap_or_else(|| format!("{};", alone(format!("{to} = {gives}"))));
        };
        let (flag, to) = (self.show(all, flag), if is_unused { None } else { Some(self.show(all, s.to)) });
        let does = to.as_ref().map_or_else(|| gives.clone(), |to| format!("{to} = {gives}"));
        let passes =
            if may_stop(all, s.f, &does) { format!("if ({ERROR}?.isStop) throw {ERROR}; ") } else { String::new() };
        let keeps = to.map_or(String::new(), |to| format!(" {to} = {ERROR};"));
        let is_named = !passes.is_empty() || !keeps.is_empty();
        let head = if is_named { format!("catch ({ERROR})") } else { "catch".into() };
        format!("try {{ {}; {flag} = false; }} {head} {{ {passes}{flag} = true;{keeps} }}", alone(does))
    }
    /// `x += 1`
    fn short(&self, all: &mut Formulas, s: &Statement, to: &str) -> Option<String> {
        let f = written(all, s.f);
        let kind = SHORT.into_iter().find(|kind| all.is(f, *kind))?;
        let (a, b) = (all.part(f, 0).filter(|a| *a == s.to)?, all.part(f, 1)?);
        let less = all.as_number(b).filter(|n| kind == Kind::ADD && *n < 0.0 && !all.has_note(b) && all.is_whole(a));
        Some(match less {
            Some(n) => format!("{to} -= {};", text_of_number(-n)),
            None => format!("{to} {}= {};", kind.name(), self.show(all, b)),
        })
    }
    /// A statement as lines: `x = "a\nb"` stands in as many as the text has.
    pub fn lines(&self, all: &mut Formulas, s: &Statement) -> Vec<String> {
        let is_plain = s.push.is_none() && s.flag.is_none() && !all.is(s.to, Kind::UNUSED) && !all.has_note(s.f);
        let Some(Item::Value(Val::Text(text))) = all.value(s.f).filter(|_| is_plain) else {
            return vec![self.statement(all, s)];
        };
        let parts: Vec<String> =
            all.texts.units(text).split_inclusive(|unit| *unit == u16::from(b'\n')).map(quoted).collect();
        if parts.len() < 2 {
            return vec![self.statement(all, s)];
        }
        let mut lines = vec![format!("{} =", self.show(all, s.to))];
        let last = parts.len() - 1;
        let ends = |n: usize| if n < last { " +" } else { ";" };
        lines.extend(parts.iter().enumerate().map(|(n, part)| format!("  {part}{}", ends(n))));
        lines
    }
}
