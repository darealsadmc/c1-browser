//! How a VM is written down for a person: values, and the program as rows. The same as listingRows() and valueText() in
//! src/vm-listing.js. All texts can hold what a page wrote.

use super::opcodes::{self, Shown};
use super::out::{Out, Record};
use crate::decompile::blocks::block_to;
use crate::decompile::listing::Told;
use crate::decompile::names::Is;
use crate::decompile::program::Program;
use crate::explain::Explained;
use crate::formula::kind::Kind;
use crate::formula::text::{number_text, quoted, wide_negative};
use crate::formula::{Formulas, Item, F};
use crate::lifted::{Ends, Id, Lifted};
use crate::value::Val;
use std::collections::{HashMap, HashSet};

const LONG: usize = 60;

/// Where a row goes on. `to` is the id of a row.
pub struct Next {
    pub to: String,
    /// A function that it calls before
    pub call: Option<String>,
    pub when: String,
    pub ran: bool,
}
pub struct Row {
    /// The address, with its version if the code there changed
    pub id: String,
    pub pc: f64,
    pub opcode: Id,
    /// By the letters that the rows of the opcodes use
    pub operands: String,
    /// The same as what they stand for
    pub given: Vec<String>,
    pub does: String,
    /// The same without the conditions, if all ways do the same
    pub short: String,
    pub count: usize,
    pub is_explained: bool,
    /// What was not worked out, see src/open-parts.js
    pub open: Vec<String>,
    pub next: Vec<Next>,
}
impl Row {
    /// It is explained and has nothing open.
    pub fn is_read(&self) -> bool {
        self.is_explained && self.open.is_empty()
    }
}

/// Not more than `LONG` units, and no half of a letter
fn cut(text: String) -> String {
    let mut units = 0;
    for (at, letter) in text.char_indices() {
        units += letter.len_utf16();
        if units > LONG {
            return format!("{}...", &text[..at]);
        }
    }
    text
}
pub fn value_text(all: &mut Formulas, lifted: &Lifted, v: Option<Val>) -> String {
    match v.map(|v| all.settled(v)) {
        None | Some(Val::Other | Val::Thing(_)) => "?".into(),
        Some(Val::Text(text)) => cut(quoted(all.texts.units(text))),
        Some(Val::Cut(id)) => {
            let known = lifted.cuts.iter().find(|one| one.id == u64::from(id)).map(|one| one.beginning);
            known.map_or("?".into(), |text| cut(quoted(all.texts.units(text))))
        }
        Some(Val::Object(id)) => {
            let Some(kind) = lifted.kinds.get(&id) else { return "?".into() };
            let text = format!("{} {}", all.written(kind.what), all.written(kind.about));
            format!("<{}>", text.trim())
        }
        Some(v) => {
            let text = all.texts.text_of(v);
            cut(all.written(text))
        }
    }
}

// ---- What an instruction does
fn way_of(w: &Told, when: &str) -> String {
    let mut parts = Vec::new();
    if !when.is_empty() {
        parts.push(format!("when {when}:"));
    }
    parts.extend(w.calls.iter().map(|call| format!("{call};")));
    parts.extend([w.does.clone()].into_iter().chain(w.go.clone()).filter(|text| !text.is_empty()));
    if !w.ran {
        parts.push("(never ran)".into());
    }
    parts.join(" ")
}
fn all_ways(ways: &[Told]) -> String {
    ways.iter().map(|w| way_of(w, &w.when)).collect::<Vec<_>>().join(" | ")
}
/// Without the conditions if every way that ran does the same, as with a check of the interpreter that never failed.
fn short_of(ways: &[Told]) -> String {
    let own: HashSet<String> = ways.iter().map(|w| way_of(w, "")).collect();
    match own.into_iter().next() {
        Some(one) if ways.iter().all(|w| w.ran && way_of(w, "") == one) => one,
        _ => all_ways(ways),
    }
}

/// What an operand is for
#[derive(Clone, Copy, PartialEq)]
enum Use {
    /// The place in a list
    Cell,
    /// Where it goes on
    Address,
}
fn letter_of(all: &Formulas, f: F) -> Option<Id> {
    match all.item(f, 0) {
        Some(Item::Value(Val::Text(letter))) if all.is(f, Kind::OPERAND) => Some(letter),
        _ => None,
    }
}
fn uses_of(all: &Formulas, ways: &[Shown]) -> HashMap<Id, Use> {
    let mut out = HashMap::new();
    for w in ways {
        let mut formulas: Vec<F> = w.conditions.iter().map(|(f, _)| *f).collect();
        formulas.extend(w.effects.iter().map(|e| e.f).chain(w.calls.iter().copied()));
        formulas.extend(if let Ends::Returns(f) = w.ends { Some(f) } else { None });
        // The place that is written to is one as well.
        for (object, key) in w.effects.iter().filter_map(|e| e.target) {
            formulas.extend([object, key]);
            out.extend(letter_of(all, key).map(|letter| (letter, Use::Cell)));
        }
        for g in formulas.into_iter().flat_map(|f| all.within(f)) {
            let letter = all.cell(g).and_then(|(_, key)| letter_of(all, key));
            out.extend(letter.map(|letter| (letter, Use::Cell)));
        }
        out.extend(w.next.and_then(|next| letter_of(all, next)).map(|letter| (letter, Use::Address)));
    }
    out
}
/// The number that picked the handler is no operand for a person.
fn is_opcode(all: &Formulas, f: F) -> bool {
    all.is(f, Kind::OPCODE) && all.items(f).is_empty() || all.is(f, Kind::OP) && all.offset(f) == Some(0.0)
}
/// Whether a word stands in the code by itself
fn has_word(code: &str, word: &str) -> bool {
    let is_word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    code.match_indices(word).any(|(at, _)| {
        let before = code[..at].chars().next_back();
        !before.is_some_and(|c| is_word(c) || c == '$') && !code[at + word.len()..].starts_with(is_word)
    })
}

/// The rows of the program that was printed
pub fn rows(all: &mut Formulas, lifted: &Lifted, explained: &Explained, program: &Program) -> Vec<Row> {
    let table = opcodes::table(all, explained);
    let uses: HashMap<Id, HashMap<Id, Use>> = table.iter().map(|o| (o.opcode, uses_of(all, &o.ways))).collect();
    let letters: HashMap<Id, &[(F, Id)]> = table.iter().map(|o| (o.opcode, &o.letters[..])).collect();
    let mut own: Vec<_> = program.names.values().filter(|name| name.is == Is::Own).collect();
    own.sort_by_key(|name| name.nth);
    let mut rows = Vec::new();
    for row in &program.listing {
        let names = letters.get(&row.opcode).copied().unwrap_or(&[]);
        let is_explained = row.goes.is_none();
        let mut open: Vec<String> = Vec::new();
        for text in row.ways.iter().flat_map(|w| &w.open) {
            if !open.contains(text) {
                open.push(text.clone());
            }
        }
        let mut goes = Vec::new();
        for go in row.goes.iter().flatten() {
            let block = block_to(all, lifted.start, go);
            goes.push(all.written(block));
        }
        let does = if is_explained {
            all_ways(&row.ways)
        } else {
            let to = if goes.is_empty() { "the end".into() } else { goes.join(" or ") };
            format!("not explained -> {to}")
        };
        let (mut operands, mut given) = (Vec::new(), Vec::new());
        for (f, v) in &row.operands {
            let Some((_, letter)) = names.iter().find(|(one, _)| one == f) else { continue };
            let text = value_text(all, lifted, *v);
            operands.push(format!("{}={text}", all.written(*letter)));
            if is_opcode(all, *f) || text == "?" {
                continue;
            }
            given.push(match uses.get(&row.opcode).and_then(|uses| uses.get(letter)) {
                Some(Use::Address) => format!("-> {text}"),
                None => match v {
                    Some(Val::Number(n)) => wide_negative(*n).unwrap_or_else(|| number_text(*n)),
                    _ => text,
                },
                Some(Use::Cell) => {
                    let plain = v.filter(|v| v.is_plain()).map(|v| all.texts.text_of(v));
                    let plain = plain.map(|plain| all.written(plain));
                    let mut named = own.iter().filter_map(|name| Some(name.name.clone() + plain.as_ref()?));
                    named.find(|name| has_word(&does, name)).unwrap_or_else(|| format!("[{text}]"))
                }
            });
        }
        let next = if is_explained {
            let to = |w: &Told| {
                let (call, when) = (w.call.map(|call| call.to_string()), w.when.clone());
                Some(Next { to: w.to.clone()?, call, when, ran: w.ran })
            };
            row.ways.iter().filter_map(to).collect()
        } else {
            goes.into_iter().map(|to| Next { to, call: None, when: String::new(), ran: true }).collect()
        };
        rows.push(Row {
            id: row.name.clone(),
            pc: row.pc,
            opcode: row.opcode,
            operands: operands.join(" "),
            given,
            short: if is_explained { short_of(&row.ways) } else { does.clone() },
            does,
            count: row.count,
            is_explained,
            open,
            next,
        });
    }
    rows
}

pub fn told(all: &mut Formulas, rows: &[Row]) -> Out {
    let texts = |all: &[String]| Out::list(all.iter().map(|one| &one[..]));
    let mut out = Vec::new();
    for row in rows {
        let next = row.next.iter().map(|next| {
            let out = Record::default().with("to", &next.to[..]).with_some("call", next.call.as_deref());
            out.with("when", &next.when[..]).with("ran", next.ran)
        });
        let about = Record::default()
            .with("id", &row.id[..])
            .with("pc", row.pc)
            .with("opcode", all.written(row.opcode))
            .with("operands", &row.operands[..])
            .with("given", texts(&row.given))
            .with("does", &row.does[..])
            .with("short", &row.short[..])
            .with("count", row.count)
            .with("explained", row.is_explained)
            .with("open", texts(&row.open))
            .with("isRead", row.is_read())
            .with("next", Out::list(next));
        out.push(about);
    }
    Out::list(out)
}
