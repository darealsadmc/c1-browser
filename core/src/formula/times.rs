//! Where an address of a program was counted from. `C[p + 1]` counts from `p`, and so does `C[p * 4 + 1]`, only that one
//! step of `p` is several places there. The same as `timesOf` and `keptAddress` in src/counted-from.js.

use super::kind::Kind;
use super::{Formulas, Item, F};
use crate::value::Val;

/// A formula that is `f * by + more`, where `f` is what is left when all constants are gone
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Times {
    pub f: F,
    pub by: f64,
    pub more: f64,
}

pub fn is_factor(n: f64) -> bool {
    n.fract() == 0.0 && n > 0.0 && n <= 65_536.0
}
pub fn times_of(all: &Formulas, whole: F) -> Times {
    let (mut f, mut by, mut more) = (whole, 1.0, 0.0);
    loop {
        if all.is(f, Kind::NUMBER) {
            let Some(inner) = all.part(f, 0) else { break };
            f = inner; // An address is a number already
            continue;
        }
        let (a, b) = (all.part(f, 0), all.part(f, 1));
        let constant = |f: Option<F>| f.and_then(|f| all.as_number(f));
        let (inner, n, is_first) = match (constant(a), constant(b)) {
            (_, Some(n)) => (a, n, true),
            (Some(n), None) => (b, n, false),
            _ => break,
        };
        let Some(inner) = inner.filter(|inner| !all.is(*inner, Kind::NUM)) else { break };
        match all.kind(f) {
            Kind::ADD => more += by * n,
            Kind::SUBTRACT if is_first => more -= by * n,
            Kind::MULTIPLY if is_factor(n) => by *= n,
            Kind::LEFT if is_first && (0.0..=16.0).contains(&n) => by *= 2f64.powf(n),
            _ => break,
        }
        f = inner;
    }
    Times { f, by, more }
}
/// How far behind its instruction an address is that this formula keeps, or nothing if it is none
pub fn kept_address(all: &Formulas, f: F) -> Option<f64> {
    let inner = if all.is(f, Kind::DIVIDE) { all.part(f, 0)? } else { f };
    let is_place = all.is(inner, Kind::PC);
    match all.item(inner, 0) {
        Some(Item::Value(Val::Number(n))) if is_place => Some(n),
        _ => None,
    }
}
