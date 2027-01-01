//! How JavaScript writes numbers, for test/core-number-texts.test.js. Every line is a list of numbers, each as the 16
//! hexadecimal digits of its bits, because their text is what is asked for.

use super::Told;
use c1_core::formula::Formulas;
use c1_core::ir::json::{read, Json};
use c1_core::value::text_of_number;

pub fn told_all(_: &mut Formulas, line: &str) -> Told<()> {
    let line = read(line)?;
    let text_of = |one: &Json| {
        let bits = one.text().and_then(|digits| u64::from_str_radix(digits, 16).ok());
        bits.map(|bits| format!("\"{}\"", text_of_number(f64::from_bits(bits)))).ok_or("these are no bits of a number")
    };
    let texts = line.list().ok_or("a line is no list")?.iter().map(text_of).collect::<Result<Vec<_>, _>>()?;
    println!("[{}]", texts.join(","));
    Ok(())
}
