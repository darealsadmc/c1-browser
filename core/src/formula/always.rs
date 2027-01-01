//! Questions that have the same answer whatever they ask about: `(x * x + x) % 2 === 0`. Junk code is full of them, so
//! that a program seems to have ways that it never goes. Here such an answer is proven, by trying every value there is.
//! The same as src/always.js.

use super::evaluate::Moment;
use super::kind::Kind;
use super::{Formulas, Item, F};
use crate::value::{text_of_number, CutText, Val};

/// The largest value that is tried
const MOST: f64 = 65_535.0;

/// The answer that a question has for every value, or nothing if that is not known
pub fn always_says(all: &mut Formulas, f: F) -> Option<bool> {
    let any = all.word("any value");
    let any = all.make_as(Kind::VAR, &[Item::Value(Val::Text(any))]);
    for part in all.walk(f) {
        let Some(most) = mask_of(all, part) else { continue };
        let about = all.change(f, |_, g| if g == part { any } else { g });
        if all.walk(about).into_iter().any(|g| g != any && is_from_outside(all.kind(g))) {
            continue;
        }
        if let Some(answer) = all.answered.get(&(most, about)) {
            return *answer;
        }
        let answer = try_all(all, about, most);
        all.answered.insert((most, about), answer);
        return answer;
    }
    None
}

fn is_from_outside(kind: Kind) -> bool {
    let is_place = matches!(kind, Kind::VAR | Kind::CELL | Kind::CHAR | Kind::OBJECT | Kind::RESULT | Kind::GIVEN);
    let is_made = matches!(kind, Kind::FRESH | Kind::CLOSURE | Kind::THREW | Kind::INVOKE | Kind::NEW);
    let is_read = matches!(kind, Kind::OP | Kind::NEXT | Kind::AT | Kind::OPCODE);
    is_place || is_made || is_read || matches!(kind, Kind::PC | Kind::HERE | Kind::TO)
}
/// `mask` of `a & mask`: a whole number from 0 up to it, whatever `a` is
fn mask_of(all: &Formulas, f: F) -> Option<u32> {
    if !all.is(f, Kind::AND) {
        return None;
    }
    let mask = |n: usize| {
        let mask = all.as_number(all.part(f, n)?)?;
        (mask.fract() == 0.0 && (0.0..=MOST).contains(&mask)).then_some(mask as u32)
    };
    mask(1).or_else(|| mask(0))
}
fn try_all(all: &mut Formulas, f: F, most: u32) -> Option<bool> {
    let mut answer = None;
    for x in (0..=most).filter(|x| x & most == *x) {
        let Some(Val::Bool(v)) = all.evaluate(f, &mut One(x.into())) else { return None };
        if answer.is_some_and(|before| before != v) {
            return None;
        }
        answer = Some(v);
    }
    answer
}

/// A moment at which one value is known and nothing else
struct One(f64);
impl Moment for One {
    fn variable(&mut self, _: &mut Formulas, _: u32) -> Option<Val> {
        Some(Val::Number(self.0))
    }
    fn read(&mut self, _: &mut Formulas, _: Val, _: Val) -> Option<Val> {
        None
    }
    fn object(&mut self, _: &mut Formulas, _: u32) -> Option<Val> {
        None
    }
    fn known(&self, _: F) -> Option<Val> {
        None
    }
    fn result(&self, _: f64) -> Option<Val> {
        None
    }
    fn is_code(&self, _: Val) -> bool {
        false
    }
    fn cuts(&self) -> &[CutText] {
        &[]
    }
    fn program(&self) -> Val {
        Val::Undefined
    }
    fn pc(&self) -> f64 {
        f64::NAN
    }
    fn next(&self) -> Option<f64> {
        None
    }
    fn here(&self) -> Option<f64> {
        None
    }
    fn opcode(&self) -> Option<Val> {
        None
    }
    fn threw(&self) -> Option<Val> {
        None
    }
}

/// Whether two keys name one place of a list. 7 and the text '7' do, and so does NaN, which is not equal to itself.
pub fn is_one_place(all: &mut Formulas, a: Val, b: Val) -> bool {
    if let (Val::Number(a), Val::Number(b)) = (a, b) {
        return a == b || a.is_nan() && b.is_nan();
    }
    let is_text = |v| matches!(v, Val::Text(_) | Val::Number(_));
    let (a, b) = if is_text(a) && is_text(b) { (text_of(all, a), text_of(all, b)) } else { (a, b) };
    Item::Value(a).key() == Item::Value(b).key()
}
fn text_of(all: &mut Formulas, v: Val) -> Val {
    let text = Val::Text(all.text_of_value(v));
    all.settled(text)
}

/// `x + 2 + 1` adds 3 to a number, and to a text its numbers one by one, the last one first here
fn parted(all: &Formulas, f: F) -> (F, f64, Vec<f64>) {
    let (mut rest, mut more, mut joined) = (f, 0.0, Vec::new());
    while all.is(rest, Kind::ADD) {
        let (Some(inner), Some(n)) = (all.part(rest, 0), all.part(rest, 1).and_then(|by| all.as_number(by))) else {
            break;
        };
        more += n;
        joined.push(n);
        rest = inner;
    }
    (rest, more, joined)
}
/// `${x}` names the same place as x.
fn named_by(all: &Formulas, mut f: F) -> F {
    while let Some(inner) = all.part(f, 0).filter(|_| all.is(f, Kind::TEXT)) {
        f = inner;
    }
    f
}
fn is_surely_text(all: &Formulas, f: F) -> bool {
    match all.kind(f) {
        Kind::TEXT => true,
        Kind::NUM => matches!(all.value(f), Some(Item::Value(Val::Text(_)))),
        Kind::ADD => all.parts(f).any(|part| is_surely_text(all, part)),
        _ => false,
    }
}
/// The question whether two keys name one place, as code: 7 and the text '7' do, but `7 === '7'` is false.
pub fn ask_place(all: &mut Formulas, a: F, b: F) -> F {
    let as_text = |all: &mut Formulas, f: F, other: F| {
        if !is_surely_text(all, other) || is_surely_text(all, f) {
            return f;
        }
        match all.value(f) {
            Some(Item::Value(v)) => {
                let text = text_of(all, v);
                all.constant(text)
            }
            _ => all.make_as(Kind::TEXT, &[Item::Formula(f)]),
        }
    };
    let sides = [as_text(all, a, b), as_text(all, b, a)].map(Item::Formula);
    all.make_as(Kind::SAME, &sides)
}
/// Whether two keys of a list are always the same, never, or nothing if it depends on something
pub fn are_same(all: &mut Formulas, a: F, b: F) -> Option<bool> {
    if all.is(a, Kind::NUM) && all.is(b, Kind::NUM) {
        if let (Some(Item::Value(a)), Some(Item::Value(b))) = (all.value(a), all.value(b)) {
            return Some(is_one_place(all, a, b));
        }
        return Some(a == b);
    }
    let (a, b) = (named_by(all, a), named_by(all, b));
    let ((rest, more, joined), (other, by, text)) = (parted(all, a), parted(all, b));
    let is_same = more == by;
    let text_of = |all: &[f64]| all.iter().rev().map(|n| text_of_number(*n)).collect::<String>();
    (rest == other && is_same == (joined == text || text_of(&joined) == text_of(&text))).then_some(is_same)
}
