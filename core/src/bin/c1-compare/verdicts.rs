//! Whether a lift is one of a VM, for test/core-verdict.test.js. A line has a lift, and `other` with the one of another
//! input.

use crate::{lifts, read_to, Told, DEEPEST};
use c1_core::formula::text::quoted;
use c1_core::formula::Formulas;
use c1_core::value::text_of_number;
use c1_core::verdict::{against, elsewhere_text, signs_of, tie_of, Signs, Tie};

fn text(one: &str) -> String {
    quoted(&one.encode_utf16().collect::<Vec<_>>())
}
fn maybe(one: Option<String>) -> String {
    one.map_or("null".into(), |one| text(&one))
}
fn told(one: &Signs) -> String {
    let why: Vec<String> = one.why.iter().map(|line| text(line)).collect();
    let flags = [one.has_operands, one.is_text, one.is_loose, one.is_one_by_one].map(|is| is.to_string());
    let same = one.same.map_or("null".into(), text_of_number);
    let (verdict, why) = (text(one.verdict.name()), why.join(","));
    format!("[{verdict},[{why}],{same},{},{},{}]", one.back, flags.join(","), one.programs)
}
pub fn told_all(all: &mut Formulas, line: &str) -> Told<()> {
    let json = read_to(line, DEEPEST)?;
    let lifted = lifts::lifted(all, &json)?;
    let other = json.get("other").map(|json| lifts::lifted(all, json)).transpose()?;
    let tie = match tie_of(all, &lifted) {
        Tie::Nothing => "nothing",
        Tie::OneValue => "one value",
        Tie::More => "more",
    };
    let compared = other.map_or("null".into(), |other| told(&signs_of(all, &lifted, Some(&other))));
    let one = against(all, &lifted, lifted.picker.count);
    let shares = [one.work, one.share].map(text_of_number).join(",");
    let words = [one.missing, one.kind.map(str::to_owned), elsewhere_text(one.work)].map(maybe).join(",");
    println!("[{},{compared},{},{shares},{words}]", text(tie), told(&one.signs));
    Ok(())
}
