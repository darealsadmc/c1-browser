//! The order in which the code lists names: `r2` before `r10`, and `a` beside `A`. The same as inOrderOfName() in
//! src/decompile.js, which is `localeCompare` for English with numbers.

use std::cmp::Ordering;

/// What stands in front of the digits, in this order. What is neither here nor a digit or a letter counts for nothing.
const SIGNS: &str = "\t\n\u{b}\u{c}\r _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$";

/// What decides first: signs, then numbers by their value, then letters, whether they are large or not
#[derive(PartialEq, Eq, PartialOrd, Ord)]
enum Weight<'a> {
    Sign(usize),
    /// How many digits it has behind its zeros, and these
    Number(usize, &'a str),
    /// Letters of other languages stand behind these, by their number.
    Letter(char),
}
/// The weights of a text, and which of its letters are large
fn weights(text: &str) -> (Vec<Weight<'_>>, Vec<bool>) {
    let (mut found, mut large) = (Vec::new(), Vec::new());
    let mut left = text;
    while let Some(letter) = left.chars().next() {
        let digits = left.len() - left.trim_start_matches(|c: char| c.is_ascii_digit()).len();
        let (first, rest) = left.split_at(digits.max(letter.len_utf8()));
        left = rest;
        let weight = if digits > 0 {
            let number = first.trim_start_matches('0');
            Weight::Number(number.len(), number)
        } else if let Some(at) = SIGNS.find(letter) {
            Weight::Sign(at)
        } else if letter.is_ascii_control() {
            continue;
        } else {
            Weight::Letter(letter.to_ascii_lowercase())
        };
        found.push(weight);
        large.push(letter.is_ascii_uppercase());
    }
    (found, large)
}

/// `a1` and `a01` are equal: whoever sorts leaves them as they were.
pub fn in_order_of_name(a: &str, b: &str) -> Ordering {
    weights(a).cmp(&weights(b))
}
