//! Whole numbers of any size, as BigInt of JavaScript has them.

use super::{is_space, Sign};
use std::cmp::Ordering;

/// As `kMostWords` in engine/v8/steps.cc has it. A longer one is not kept.
const MOST_BITS: u64 = 16384;

/// Lowest digits first, in 32 bits each, and none of the highest is 0. Zero has none and is not below zero.
#[derive(Clone, PartialEq, Eq, Hash, Debug, Default)]
pub struct Big {
    is_below: bool,
    digits: Vec<u32>,
}

fn trimmed(mut digits: Vec<u32>) -> Vec<u32> {
    while digits.last() == Some(&0) {
        digits.pop();
    }
    digits
}
fn compared(a: &[u32], b: &[u32]) -> Ordering {
    a.len().cmp(&b.len()).then_with(|| a.iter().rev().cmp(b.iter().rev()))
}
fn sum(a: &[u32], b: &[u32]) -> Vec<u32> {
    let (long, short) = if a.len() < b.len() { (b, a) } else { (a, b) };
    let mut out = Vec::with_capacity(long.len() + 1);
    let mut more = 0;
    for (n, digit) in long.iter().enumerate() {
        let all = *digit as u64 + short.get(n).map_or(0, |d| *d as u64) + more;
        out.push(all as u32);
        more = all >> 32;
    }
    out.push(more as u32);
    trimmed(out)
}
/// `a` is not the smaller one.
fn difference(a: &[u32], b: &[u32]) -> Vec<u32> {
    let mut less = 0;
    let digits = a.iter().enumerate().map(|(n, digit)| {
        let all = *digit as i64 - b.get(n).map_or(0, |d| *d as i64) - less;
        less = (all < 0) as i64;
        all as u32
    });
    trimmed(digits.collect())
}
fn product(a: &[u32], b: &[u32]) -> Vec<u32> {
    let mut out = vec![0u32; a.len() + b.len()];
    for (n, x) in a.iter().enumerate() {
        let mut more = 0;
        for (k, y) in b.iter().enumerate() {
            let all = *x as u64 * *y as u64 + out[n + k] as u64 + more;
            out[n + k] = all as u32;
            more = all >> 32;
        }
        out[n + b.len()] = more as u32;
    }
    trimmed(out)
}
fn divided_by_one(a: &[u32], by: u32) -> (Vec<u32>, u32) {
    let mut left = 0;
    let mut out = vec![0; a.len()];
    for (n, digit) in a.iter().enumerate().rev() {
        let all = left << 32 | *digit as u64;
        out[n] = (all / by as u64) as u32;
        left = all % by as u64;
    }
    (trimmed(out), left as u32)
}
/// How often `b` goes into `a`, and what is left. `b` is not 0. By hand, digit by digit: "Algorithm D" of Knuth.
fn divided(a: &[u32], b: &[u32]) -> (Vec<u32>, Vec<u32>) {
    if compared(a, b) == Ordering::Less {
        return (Vec::new(), a.to_vec());
    }
    if let [by] = b {
        let (out, left) = divided_by_one(a, *by);
        return (out, trimmed(vec![left]));
    }
    // With the highest bit of `b` set, a guess from its first two digits is too large by 1 at most.
    let shift = b[b.len() - 1].leading_zeros() as usize;
    let b = shifted_left(b, shift);
    let mut left = shifted_left(a, shift);
    left.resize(a.len() + 1, 0);
    let (count, high, next) = (b.len(), b[b.len() - 1] as u64, b[b.len() - 2] as u64);
    let mut out = vec![0; left.len() - count];
    for at in (0..out.len()).rev() {
        let top = (left[at + count] as u64) << 32 | left[at + count - 1] as u64;
        let (mut guess, mut rest) = (top / high, top % high);
        while guess >> 32 != 0 || guess * next > (rest << 32 | left[at + count - 2] as u64) {
            guess -= 1;
            rest += high;
            if rest >> 32 != 0 {
                break;
            }
        }
        let (mut less, mut more) = (0i64, 0u64);
        for (n, digit) in b.iter().enumerate() {
            let taken = guess * *digit as u64 + more;
            more = taken >> 32;
            let all = left[at + n] as i64 - (taken as u32) as i64 - less;
            left[at + n] = all as u32;
            less = (all < 0) as i64;
        }
        let all = left[at + count] as i64 - more as i64 - less;
        left[at + count] = all as u32;
        if all < 0 {
            guess -= 1;
            let mut more = 0;
            for (n, digit) in b.iter().enumerate() {
                let all = left[at + n] as u64 + *digit as u64 + more;
                left[at + n] = all as u32;
                more = all >> 32;
            }
            left[at + count] = left[at + count].wrapping_add(more as u32);
        }
        out[at] = guess as u32;
    }
    (trimmed(out), shifted_right(&trimmed(left), shift).0)
}
fn shifted_left(a: &[u32], by: usize) -> Vec<u32> {
    let (whole, bits) = (by / 32, by % 32);
    let mut out = vec![0; whole];
    let mut more = 0;
    for digit in a {
        let all = (*digit as u64) << bits | more;
        out.push(all as u32);
        more = all >> 32;
    }
    out.push(more as u32);
    trimmed(out)
}
/// Also whether a bit was lost.
fn shifted_right(a: &[u32], by: usize) -> (Vec<u32>, bool) {
    let (whole, bits) = (by / 32, by % 32);
    let (lost, kept) = a.split_at(whole.min(a.len()));
    let at = |n: usize| kept.get(n).map_or(0, |d| *d as u64);
    let digits = (0..kept.len()).map(|n| ((at(n + 1) << 32 | at(n)) >> bits) as u32);
    let is_lost = lost.iter().any(|d| *d != 0) || at(0) & ((1 << bits) - 1) != 0;
    (trimmed(digits.collect()), is_lost)
}

fn digits_of(text: &str, base: u32) -> Option<Vec<u32>> {
    let mut out: Vec<u32> = Vec::new();
    for c in text.chars() {
        let mut more = u64::from(c.to_digit(base)?);
        for digit in &mut out {
            let all = u64::from(*digit) * u64::from(base) + more;
            *digit = all as u32;
            more = all >> 32;
        }
        if more > 0 {
            out.push(more as u32);
        }
    }
    Some(out)
}
impl Big {
    pub fn new(is_below: bool, digits: Vec<u32>) -> Self {
        let digits = trimmed(digits);
        Big { is_below: is_below && !digits.is_empty(), digits }
    }
    pub fn one() -> Self {
        Big::new(false, vec![1])
    }
    /// A number without a fraction
    pub fn of_number(x: f64) -> Option<Self> {
        if !x.is_finite() || x.fract() != 0.0 {
            return None;
        }
        let bits = x.to_bits();
        let exponent = (bits >> 52 & 0x7ff) as i64;
        let digits = bits & ((1 << 52) - 1) | ((exponent > 0) as u64) << 52;
        let digits = [digits as u32, (digits >> 32) as u32];
        let by = exponent - 1075;
        let digits = if by >= 0 { shifted_left(&digits, by as usize) } else { shifted_right(&digits, -by as usize).0 };
        Some(Big::new(x < 0.0, digits))
    }
    /// Beside what `BigInt(text)` gives, None where that is an error
    pub fn order_of_text(&self, text: &str) -> Option<Ordering> {
        let text = text.trim_matches(is_space);
        let base = match text.get(..2) {
            Some("0x" | "0X") => 16,
            Some("0o" | "0O") => 8,
            Some("0b" | "0B") => 2,
            _ => 10,
        };
        if text.is_empty() {
            return Some(self.order(&Big::default()));
        }
        let (is_below, digits) = match text.strip_prefix(['+', '-']) {
            _ if base != 10 => (false, &text[2..]),
            Some(rest) => (text.starts_with('-'), rest),
            None => (false, text),
        };
        if digits.is_empty() {
            return None;
        }
        if !digits.chars().all(|c| c.is_digit(base)) {
            return None;
        }
        let digits = digits.trim_start_matches('0');
        if digits.len() as u64 > self.bits() + 1 {
            return Some(if is_below { Ordering::Greater } else { Ordering::Less });
            // A long one takes time to read
        }
        Some(self.order(&Big::new(is_below, digits_of(digits, base)?)))
    }
    pub fn is_zero(&self) -> bool {
        self.digits.is_empty()
    }
    /// How many bits it has, without its sign
    pub fn bits(&self) -> u64 {
        self.digits.last().map_or(0, |d| self.digits.len() as u64 * 32 - d.leading_zeros() as u64)
    }
    /// Whether it lies between -2^bits and 2^bits - 1
    pub fn fits(&self, bits: u64) -> bool {
        self.bits() <= bits || (self.is_below && self.not().bits() <= bits)
    }
    pub fn is_kept(&self) -> bool {
        self.fits(MOST_BITS)
    }
    /// As a small number, if it is one
    pub fn small(&self) -> Option<i64> {
        let size = match self.digits[..] {
            [] => 0,
            [low] => low as i64,
            [low, high] if high < 1 << 31 => (high as i64) << 32 | low as i64,
            _ => return None,
        };
        Some(if self.is_below { -size } else { size })
    }
    pub fn is_below(&self) -> bool {
        self.is_below
    }
    pub fn negated(&self) -> Self {
        Big::new(!self.is_below, self.digits.clone())
    }
    pub fn plus(&self, other: &Self) -> Self {
        if self.is_below == other.is_below {
            return Big::new(self.is_below, sum(&self.digits, &other.digits));
        }
        if compared(&self.digits, &other.digits) == Ordering::Less {
            Big::new(other.is_below, difference(&other.digits, &self.digits))
        } else {
            Big::new(self.is_below, difference(&self.digits, &other.digits))
        }
    }
    pub fn minus(&self, other: &Self) -> Self {
        self.plus(&other.negated())
    }
    pub fn times(&self, other: &Self) -> Self {
        Big::new(self.is_below != other.is_below, product(&self.digits, &other.digits))
    }
    /// `a / b` and `a % b`, or None for `a / 0n`
    pub fn divided(&self, by: &Self) -> Option<(Self, Self)> {
        if by.is_zero() {
            return None;
        }
        let (often, left) = divided(&self.digits, &by.digits);
        Some((Big::new(self.is_below != by.is_below, often), Big::new(self.is_below, left)))
    }
    pub fn power(&self, mut by: u64) -> Self {
        let (mut out, mut square) = (Big::one(), self.clone());
        while by > 0 {
            if by & 1 == 1 {
                out = out.times(&square);
            }
            by >>= 1;
            if by > 0 {
                square = square.times(&square);
            }
        }
        out
    }
    pub fn left(&self, by: usize) -> Self {
        Big::new(self.is_below, shifted_left(&self.digits, by))
    }
    /// Down to the next whole number, also below zero
    pub fn right(&self, by: usize) -> Self {
        let (digits, is_lost) = shifted_right(&self.digits, by);
        let out = Big::new(self.is_below, digits);
        if self.is_below && is_lost {
            out.minus(&Big::one())
        } else {
            out
        }
    }
    pub fn not(&self) -> Self {
        self.negated().minus(&Big::one())
    }
    /// Digit by digit, where one below zero has endless ones in front
    pub fn bitwise(&self, other: &Self, does: impl Fn(u32, u32) -> u32) -> Self {
        let count = self.digits.len().max(other.digits.len()) + 1;
        let (a, b) = (self.in_twos(count), other.in_twos(count));
        let digits: Vec<u32> = a.iter().zip(&b).map(|(a, b)| does(*a, *b)).collect();
        if digits[count - 1] >> 31 == 0 {
            return Big::new(false, digits);
        }
        Big::new(false, digits.iter().map(|d| !d).collect()).not()
    }
    fn in_twos(&self, count: usize) -> Vec<u32> {
        let mut digits = if self.is_below { self.not().digits } else { self.digits.clone() };
        digits.resize(count, 0);
        if self.is_below {
            digits.iter_mut().for_each(|d| *d = !*d);
        }
        digits
    }
    pub fn order(&self, other: &Self) -> Ordering {
        match (self.is_below, other.is_below) {
            (false, false) => compared(&self.digits, &other.digits),
            (true, true) => compared(&other.digits, &self.digits),
            (is_below, _) => {
                if is_below {
                    Ordering::Less
                } else {
                    Ordering::Greater
                }
            }
        }
    }
    /// `a << by`, or `a >> -by`. None for one that is too long.
    fn shifted(&self, by: &Self, is_right: bool) -> Option<Self> {
        let bits = by.small().map(i64::unsigned_abs);
        if by.is_below == is_right {
            return Some(self.left(bits.filter(|bits| *bits <= MOST_BITS)? as usize));
        }
        let all = self.bits() + 1; // Behind that nothing of it is left.
        Some(self.right(bits.unwrap_or(all).min(all) as usize))
    }
    /// A calculation as V8 does it. None where that is an error, or too long for a trace.
    pub fn calculated(&self, sign: Sign, by: &Self) -> Option<Self> {
        let out = match sign {
            Sign::Add => self.plus(by),
            Sign::Subtract => self.minus(by),
            Sign::Multiply => self.times(by),
            Sign::Divide => self.divided(by)?.0,
            Sign::Remainder => self.divided(by)?.1,
            Sign::Power => {
                let by = by.small().filter(|n| (0..=MOST_BITS as i64).contains(n))? as u64;
                if self.bits().saturating_sub(1) * by > MOST_BITS {
                    return None; // Before anybody works it out
                }
                self.power(by)
            }
            Sign::Or => self.bitwise(by, |a, b| a | b),
            Sign::Xor => self.bitwise(by, |a, b| a ^ b),
            Sign::And => self.bitwise(by, |a, b| a & b),
            Sign::Left => self.shifted(by, false)?,
            Sign::Right => self.shifted(by, true)?,
            _ => return None,
        };
        Some(out).filter(Big::is_kept)
    }
    /// Beside a number, None for NaN
    pub fn order_of_number(&self, x: f64) -> Option<Ordering> {
        if x.is_nan() {
            return None;
        }
        if x.is_infinite() {
            return Some(if x > 0.0 { Ordering::Less } else { Ordering::Greater });
        }
        let whole = Big::of_number(x.floor())?;
        // One that is the whole part of a number with a fraction lies below it.
        Some(self.order(&whole).then(if x.fract() == 0.0 { Ordering::Equal } else { Ordering::Less }))
    }
    /// What a script writes before the `n`, such as `0xff`
    pub fn of_literal(text: &str) -> Option<Self> {
        let base = match text.get(..2) {
            Some("0x" | "0X") => 16,
            Some("0o" | "0O") => 8,
            Some("0b" | "0B") => 2,
            _ => 10,
        };
        Some(Big::new(false, digits_of(if base == 10 { text } else { &text[2..] }, base)?))
    }
    pub fn text(&self) -> String {
        const PIECE: u32 = 1_000_000_000;
        let mut pieces = Vec::new();
        let mut left = self.digits.clone();
        while !left.is_empty() {
            let (rest, piece) = divided_by_one(&left, PIECE);
            left = rest;
            pieces.push(piece);
        }
        let Some(first) = pieces.pop() else { return "0".into() };
        let rest: String = pieces.iter().rev().map(|piece| format!("{piece:09}")).collect();
        format!("{}{first}{rest}", if self.is_below { "-" } else { "" })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Digits of all sizes, with many that are 0 or full: there a guess of a division is wrong most often.
    fn some(count: usize, state: &mut u64) -> Big {
        let mut next = || {
            *state = state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (*state >> 32) as u32
        };
        let digits = (0..count).map(|_| match next() % 4 {
            0 => 0,
            1 => u32::MAX,
            2 => 1 << 31,
            _ => next(),
        });
        let digits = digits.collect();
        Big::new(next() % 2 == 0, digits)
    }
    #[test]
    fn a_division_and_what_is_left_give_the_whole() {
        let mut state = 1u64;
        for n in 0..20_000 {
            let (a, b) = (some(n % 9, &mut state), some(n / 9 % 6, &mut state));
            let Some((often, left)) = a.divided(&b) else {
                assert!(b.is_zero());
                continue;
            };
            assert_eq!(often.times(&b).plus(&left), a, "{} / {}", a.text(), b.text());
            assert!(
                compared(&left.digits, &b.digits) == Ordering::Less && (left.is_zero() || left.is_below == a.is_below)
            );
        }
    }
    #[test]
    fn small_ones_are_as_those_of_the_machine() {
        let mut state = 5u64;
        let big = |x: i128| Big::new(x < 0, [0, 32, 64, 96].map(|by| (x.unsigned_abs() >> by) as u32).to_vec());
        for _ in 0..20_000 {
            state = state.wrapping_mul(6364136223846793005u64).wrapping_add(1442695040888963407);
            let (x, y) = ((state as i32 >> (state >> 59)) as i128, (state as i64 >> 33) as i128);
            let (a, b) = (big(x), big(y));
            assert_eq!(a.plus(&b), big(x + y));
            assert_eq!(a.minus(&b), big(x - y));
            assert_eq!(a.times(&b), big(x * y));
            assert_eq!(a.bitwise(&b, |a, b| a & b), big(x & y));
            assert_eq!(a.bitwise(&b, |a, b| a ^ b), big(x ^ y));
            assert_eq!(a.not(), big(!x));
            assert_eq!(a.right(7), big(x >> 7));
            assert_eq!(a.order(&b), x.cmp(&y));
            assert_eq!(
                a.order_of_number(y as f64 + 0.5),
                Some(if x <= y { Ordering::Less } else { Ordering::Greater })
            );
            assert_eq!(a.text(), x.to_string());
            assert_eq!(a.order_of_text(&y.to_string()), Some(x.cmp(&y)));
        }
    }
    #[test]
    fn a_text_is_read_as_javascript_reads_it() {
        let five = Big::new(false, vec![5]);
        for text in ["5", " +5\n", "0x5", "0b101", "0o5", "0005"] {
            assert_eq!(five.order_of_text(text), Some(Ordering::Equal), "{text}");
        }
        for text in ["5n", "-0x5", "0x", "+", "- 5", "5.0", "1e1", "5_0"] {
            assert_eq!(five.order_of_text(text), None, "{text}");
        }
        assert_eq!(five.order_of_text(""), Some(Ordering::Greater));
        assert_eq!(five.order_of_text(&"9".repeat(1 << 20)), Some(Ordering::Less));
        assert_eq!(five.order_of_text(&format!("-{}", "9".repeat(1 << 20))), Some(Ordering::Greater));
    }
}
