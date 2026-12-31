//! c1-compare keys FILE: what is known of two keys and of an address, for test/core-keys.test.js. Every line has the
//! formulas `f`, `a` and `b`, and gets one with the answers: whether `f` always has one answer, whether `a` and `b` are
//! the same key, what `a` was counted from, which address it keeps, and how to ask whether they are the same key.

use super::{formula, Told, DEEPEST};
use c1_core::formula::always::{are_same, ask_place, Always};
use c1_core::formula::text::NoNames;
use c1_core::formula::times::{kept_address, times_of};
use c1_core::formula::Formulas;
use c1_core::ir::json::read_to;
use c1_core::value::text_of_number;

fn shown<T: std::fmt::Debug>(v: Option<T>) -> String {
    v.map_or("null".into(), |v| format!("{v:?}"))
}
pub fn told(all: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let of = |all: &mut Formulas, name: &str| formula(all, line.get(name).ok_or("a formula is missing")?);
    let (f, a, b) = (of(all, "f")?, of(all, "a")?, of(all, "b")?);
    let says = shown(Always::default().says(all, f));
    let same = shown(are_same(all, a, b));
    let from = times_of(all, a);
    let inner = all.text(from.f, &NoNames).unwrap_or_default();
    let kept = kept_address(all, a).map_or("null".into(), text_of_number);
    let asked = ask_place(all, a, b);
    let asked = all.text(asked, &NoNames).unwrap_or_default();
    println!("{says} {same} {} {} {kept} {inner} {asked}", text_of_number(from.by), text_of_number(from.more));
    Ok(())
}
