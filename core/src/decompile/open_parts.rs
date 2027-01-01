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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::decompile::names::{Is, Name};
    use crate::formula::Item;
    use crate::value::Val;

    struct Made {
        all: Formulas,
        names: Names,
    }
    impl Made {
        /// Only the list `o1` has a name.
        fn new() -> Self {
            let mut made = Made { all: Formulas::new(), names: Names::new() };
            let list = made.object("o1");
            made.names.insert(list, Name { name: "r".into(), is: Is::List, f: list, is_one: false, nth: 0 });
            made
        }
        fn object(&mut self, name: &str) -> F {
            let name = Val::Text(self.all.word(name));
            self.all.make("object", &[Item::Value(name)])
        }
        fn at(&mut self, kind: &str, n: f64) -> F {
            self.all.make(kind, &[Item::Value(Val::Number(n))])
        }
        fn two(&mut self, kind: &str, a: F, b: F) -> F {
            self.all.make(kind, &[Item::Formula(a), Item::Formula(b)])
        }
        fn says(&mut self, formulas: &[F]) -> String {
            open_parts(&mut self.all, formulas, &self.names).join(" ")
        }
    }

    #[test]
    fn a_read_of_the_program_that_is_left_is_open_with_the_cell_it_takes() {
        let mut made = Made::new();
        let one = made.all.number(1.0);
        let (first, third, list) = (made.at("op", 0.0), made.at("op", 2.0), made.object("o1"));
        let read = made.two("cell", first, one);
        let more = made.two("+", read, one);
        assert_eq!(made.says(&[more, read]), "op0[1]");
        let more = made.two("+", third, one);
        assert_eq!(made.says(&[more]), "op2");
        // It says which cell of another list is taken, so that list is not a part of the program.
        let taken = made.two("cell", list, read);
        assert_eq!(made.says(&[taken]), "op0[1]");
    }
    #[test]
    fn an_object_is_open_as_long_as_nothing_names_it_and_an_address_never_is() {
        let mut made = Made::new();
        let three = made.all.number(3.0);
        for (name, says) in [("o1", ""), ("o#125", "o#125")] {
            let list = made.object(name);
            let read = made.two("cell", list, three);
            assert_eq!(made.says(&[read]), says);
        }
        let (pc, list) = (made.at("pc", 2.0), made.object("o1"));
        let more = made.two("+", pc, list);
        assert_eq!(made.says(&[more]), "");
    }
}
