//! What is still open in the formulas of an instruction although they predict every step: a read of the program that
//! was not worked out, such as `op0[1]`, and an object that nothing names. The same as src/open-parts.js.

use super::names::Names;
use crate::formula::kind::Kind;
use crate::formula::text::NoNames;
use crate::formula::{Formulas, F};
use std::collections::HashMap;

struct Open<'a> {
    names: &'a Names,
    /// Whether a formula is a read of the program, or a cell in one: the whole of `op0[1]` is named
    seen: HashMap<F, bool>,
    out: Vec<String>,
}
impl Open<'_> {
    fn add(&mut self, text: Option<String>) {
        out_once(&mut self.out, text.unwrap_or_else(|| "?".into()));
    }
    fn see(&mut self, all: &mut Formulas, f: F) {
        // Those inside come first, in the order in which they are written.
        let mut left = vec![(f, false)];
        while let Some((f, is_inside_seen)) = left.pop() {
            if self.seen.contains_key(&f) {
                continue;
            }
            let kind = all.kind(f);
            let is_read = matches!(kind, Kind::OP | Kind::NEXT | Kind::AT);
            if is_read || kind == Kind::OBJECT {
                if !is_read && !self.names.contains_key(&f) {
                    let name = all.name(f, 0);
                    self.add(name);
                }
                self.seen.insert(f, is_read);
                continue;
            }
            let parts: Vec<F> = all.parts(f).collect();
            if !is_inside_seen {
                left.push((f, true));
                left.extend(parts.iter().rev().map(|part| (*part, false)));
                continue;
            }
            let read: Vec<F> = parts.into_iter().filter(|part| self.seen[part]).collect();
            let is_in_one = kind == Kind::CELL && all.part(f, 0).is_some_and(|list| read.contains(&list));
            if !is_in_one {
                for part in read {
                    let text = all.text(part, &NoNames);
                    self.add(text);
                }
            }
            self.seen.insert(f, is_in_one);
        }
    }
}
fn out_once(out: &mut Vec<String>, text: String) {
    if !out.contains(&text) {
        out.push(text);
    }
}

pub fn open_parts(all: &mut Formulas, formulas: &[F], names: &Names) -> Vec<String> {
    let mut open = Open { names, seen: HashMap::new(), out: Vec::new() };
    for f in formulas {
        open.see(all, *f);
        if open.seen[f] {
            let text = all.text(*f, &NoNames);
            open.add(text);
        }
    }
    open.out
}
