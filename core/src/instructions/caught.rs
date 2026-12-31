//! Errors that a handler catches: every way that came past an operation which failed once says that it did not fail
//! there. The same as withErrors() in src/instructions.js.

use super::block::{End, Way};
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::value::Val;
use std::cmp::Ordering;
use std::collections::HashSet;

/// The call that a formula speaks of: what it gave, or whether it failed. None for something that failed and is no step
fn step_in(all: &Formulas, f: F) -> Option<usize> {
    match all.item(f, 0) {
        Some(Item::Value(Val::Number(n))) if matches!(all.kind(f), Kind::RESULT | Kind::THREW) && n >= 0.0 => {
            Some(n as usize)
        }
        _ => None,
    }
}

/// A way whose calls have other numbers. `kept`: a formula that is the call of that number from now on
pub fn renumbered(
    all: &mut Formulas,
    mut way: Way,
    number_of: impl Fn(usize) -> usize,
    kept: Option<(F, usize)>,
) -> Way {
    let number = |n: usize| Item::Value(Val::Number(n as f64));
    let renumber = |all: &mut Formulas, f: F| {
        let f = all.change(f, |all, g| match step_in(all, g) {
            Some(n) => all.make_as(all.kind(g), &[number(number_of(n))]),
            None => g,
        });
        let Some((step, k)) = kept else { return f };
        all.change(f, |all, g| if g == step { all.make_as(Kind::RESULT, &[number(k)]) } else { g })
    };
    for (f, _) in &mut way.conditions {
        *f = renumber(all, *f);
    }
    for e in &mut way.effects {
        // The place itself is no read of it.
        let items: Vec<Item> = all.items(e.to).to_vec();
        let items: Vec<Item> = items
            .into_iter()
            .map(|item| if let Item::Formula(g) = item { Item::Formula(renumber(all, g)) } else { item })
            .collect();
        e.to = all.make_as(all.kind(e.to), &items);
        e.f = renumber(all, e.f);
        e.since = number_of(e.since);
    }
    let mut end = &mut way.end;
    loop {
        match end {
            End::Choice { test, no, .. } => {
                *test = renumber(all, *test);
                end = no;
            }
            End::Returns { f, .. } => {
                *f = renumber(all, *f);
                break;
            }
            _ => break,
        }
    }
    for f in &mut way.calls {
        *f = renumber(all, *f);
    }
    for calls in [&mut way.cuts, &mut way.moves, &mut way.tried] {
        *calls = calls.iter().map(|n| number_of(*n)).collect::<HashSet<_>>();
    }
    way
}

fn failed_at(all: &Formulas, way: &Way) -> Option<usize> {
    way.conditions.iter().position(|(f, _)| all.is(*f, Kind::THREW))
}

/// An operation that is no call, such as `object[key]`, becomes a step of the ways that came past it too.
pub fn with_errors(all: &mut Formulas, mut ways: Vec<Way>) -> Vec<Way> {
    let mut failed: Vec<(Option<usize>, String, usize)> = Vec::new(); // The step, where it stands in the code, the way
    for (n, way) in ways.iter().enumerate() {
        let Some(at) = failed_at(all, way) else { continue };
        let step = step_in(all, way.conditions[at].0);
        let path = all.written(way.path);
        let site = path.split(' ').find(|part| part.ends_with("!true")).unwrap_or("");
        failed.push((step, site.to_owned(), n));
    }
    failed.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| in_order(&a.1, &b.1)));
    for (_, _, n) in failed {
        let one = ways[n].clone();
        let Some(at) = failed_at(all, &one) else { continue };
        let question = one.conditions[at].0;
        let k = step_in(all, question);
        let step = k.and_then(|k| one.calls.get(k).copied());
        let tried = k.zip(step).filter(|(k, _)| one.tried.contains(k));
        let before = k.unwrap_or(0);
        for (m, way) in ways.iter_mut().enumerate() {
            if m == n {
                // What was written before an operation that is no call says nothing to it: it can stand first.
                for e in way.effects.iter_mut().filter(|e| tried.is_some_and(|(k, _)| e.since == k)) {
                    e.since += 1;
                }
                continue;
            }
            let is_step = k.and_then(|k| way.calls.get(k).copied()) == step;
            if way.calls.get(..before) != one.calls.get(..before)
                || one.conditions[..at].iter().any(|a| way.conditions.iter().any(|b| is_opposite(all, *a, *b)))
                || way.conditions.iter().any(|(f, answer)| {
                    let failed = step_in(all, *f);
                    *answer && all.is(*f, Kind::THREW) && (failed < k || (failed == k && is_step))
                })
            {
                continue;
            }
            match tried {
                Some((k, step)) if !(way.tried.contains(&k) && is_step) => *way = with_step(all, way.clone(), k, step),
                _ if !is_step => continue,
                _ => {}
            }
            way.conditions.push((question, false));
        }
    }
    ways
}

fn with_step(all: &mut Formulas, way: Way, k: usize, step: F) -> Way {
    // Behind a call the same formula can stand for something else.
    let kept = (way.calls.len() <= k).then_some((step, k));
    let mut way = renumbered(all, way, |n| if n >= k { n + 1 } else { n }, kept);
    way.calls.insert(k.min(way.calls.len()), step);
    way.tried.insert(k);
    way
}

/// Whether two answers cannot both be true: whoever is 7 is not 9.
fn is_opposite(all: &Formulas, (f, answer): (F, bool), (g, other): (F, bool)) -> bool {
    if f == g {
        return answer != other;
    }
    let number = |h: F| {
        let is_asked = matches!(all.kind(h), Kind::SAME | Kind::EQUAL);
        all.part(h, 1).filter(|by| is_asked && all.as_number(*by).is_some())
    };
    let (Some(a), Some(b)) = (number(f), number(g)) else { return false };
    if all.part(f, 0) != all.part(g, 0) || !(answer || other) {
        return false;
    }
    (a == b) != (answer && other)
}

/// Places in the code in their order: `3:44` is before `3:443`, and `3:9` before both.
fn in_order(a: &str, b: &str) -> Ordering {
    let parts = |text: &str| -> Vec<(u64, char)> {
        let mut parts = Vec::new();
        let mut number = None;
        for letter in text.chars() {
            if let Some(digit) = letter.to_digit(10) {
                number = Some(number.unwrap_or(0_u64).saturating_mul(10).saturating_add(digit.into()));
                continue;
            }
            parts.extend(number.take().map(|n| (n + 1, '\0')));
            parts.push((0, letter));
        }
        parts.extend(number.map(|n| (n + 1, '\0')));
        parts
    };
    parts(a).cmp(&parts(b))
}

#[cfg(test)]
mod tests {
    use super::in_order;
    use std::cmp::Ordering::{Equal, Greater, Less};

    #[test]
    fn places_in_the_code_are_in_order() {
        assert_eq!(in_order("3:44!true", "3:443!true"), Less);
        assert_eq!(in_order("3:100!true", "3:9!true"), Greater);
        assert_eq!(in_order("", "3:9!true"), Less);
        assert_eq!(in_order("12:7!true", "12:7!true"), Equal);
    }
}
