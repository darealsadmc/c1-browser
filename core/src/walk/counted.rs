//! Where an address of a program was counted from: countedFrom() of src/counted-from.js. `C[p + 1]` counts from `p`,
//! and so does `C[p * 4 + 1]`, only that one step of `p` is several places there.

use super::node::{Nodes, Op, N, NONE};
use crate::value::{int32, Sign, Val};

const MOST_FACTOR: f64 = 65536.0;
const MOST_SHIFT: f64 = 16.0;

fn constant(nodes: &Nodes, n: N) -> Option<f64> {
    match nodes.get(n).v {
        Val::Number(x) if nodes.get(n).op == Op::Const => Some(x),
        _ => None,
    }
}
fn two(nodes: &Nodes, n: N) -> Option<[N; 2]> {
    match nodes.args(n) {
        [a, b] if *a != NONE && *b != NONE => Some([*a, *b]),
        _ => None,
    }
}
/// The one part of a sum or product that is no constant, and the constant
fn apart(nodes: &Nodes, n: N) -> Option<(N, f64)> {
    let [a, b] = two(nodes, n)?;
    constant(nodes, b).map(|x| (a, x)).or_else(|| constant(nodes, a).map(|x| (b, x)))
}
fn is_factor(n: f64) -> bool {
    n.fract() == 0.0 && n > 0.0 && n <= MOST_FACTOR
}
fn is_shift(n: f64) -> bool {
    (0.0..=MOST_SHIFT).contains(&n)
}
fn is_product(op: Op) -> bool {
    matches!(op, Op::Two(Sign::Multiply | Sign::Left))
}
/// `p << 1` is `p * 2`. Only one step deep, since a sum in a hash can hold itself many times.
fn times_in(nodes: &Nodes, n: N) -> (N, f64) {
    let op = nodes.get(n).op;
    match apart(nodes, n).filter(|_| is_product(op)) {
        Some((inner, x)) if op == Op::Two(Sign::Multiply) && is_factor(x) => (inner, x),
        Some((inner, x)) if inner == nodes.arg(n, 0) && is_shift(x) => (inner, x.exp2()),
        _ => (n, 1.0),
    }
}
/// `(p << 1) + p` is `p * 3`.
fn twice_in(nodes: &Nodes, n: N) -> Option<(N, f64)> {
    let args = two(nodes, n).filter(|_| nodes.get(n).op == Op::Two(Sign::Add))?;
    if !args.iter().any(|a| is_product(nodes.get(*a).op)) {
        return None;
    }
    let [(a, n), (b, m)] = args.map(|a| times_in(nodes, a));
    (a == b && matches!(nodes.v(a), Val::Number(_))).then_some((a, n + m))
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Counted {
    pub node: N,
    /// The value of the whole is this many times that of `node`, and a constant.
    pub by: f64,
}
/// Also when it was written to memory and read again on the way, unless `is_here` asks for places only.
pub fn counted_from(nodes: &Nodes, whole: N, is_here: bool) -> Counted {
    let (mut node, mut by) = (whole, 1.0);
    let mut holes: Vec<(Counted, i32)> = Vec::new(); // Constants that were put into the lowest bits, and how many bits
    loop {
        let known = *nodes.get(node);
        let first = nodes.arg(node, 0);
        match (known.op, apart(nodes, node)) {
            (Op::Two(Sign::Add), Some((inner, _))) => node = inner,
            (Op::Two(Sign::Subtract), Some((inner, _))) if inner == first => node = inner,
            (Op::Two(Sign::Multiply), Some((inner, x))) if is_factor(x) => (node, by) = (inner, by * x),
            (Op::Two(Sign::Left), Some((inner, x))) if inner == first && is_shift(x) => {
                (node, by) = (inner, by * x.exp2());
            }
            (Op::Two(Sign::Or), Some((inner, x))) if x >= 0.0 => {
                let bits = if x == 0.0 { 0 } else { 32 - (int32(x) as u32).leading_zeros() as i32 };
                holes.push((Counted { node, by }, bits));
                node = inner;
            }
            (Op::Number, _) if matches!(nodes.v(first), Val::Number(_)) => node = first,
            (Op::Cell, _) if !is_here && known.from != NONE => node = known.from,
            _ => match twice_in(nodes, node) {
                Some((same, times)) => (node, by) = (same, by * times),
                None => break,
            },
        }
    }
    // `p << 2 | 1` is a sum only because the lowest bits of `p << 2` are free.
    let is_full = |(hole, bits): &(Counted, i32)| {
        let left = (by / hole.by) % f64::from(*bits).exp2();
        left != 0.0 && !left.is_nan()
    };
    holes.into_iter().find(is_full).map_or(Counted { node, by }, |(hole, _)| hole)
}
