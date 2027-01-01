//! What can be said of a formula itself, the functions below the class in src/shadow.js.

use super::node::{Call, Kind, Node, Op, Size, N, NONE};
use super::place::entry_of;
use super::state::{State, CALL};
use super::words::What;
use crate::value::{int32, numbers, Sign, Val};

const MOST_ALIKE: u32 = 6; // Levels of two calculations that are compared
const MOST_PARTS: usize = 8; // Of a sum that is taken apart

pub(super) fn is_whole(v: Val) -> bool {
    matches!(v, Val::Number(x) if x.is_finite() && x.fract() == 0.0)
}
pub(super) fn number(v: Val) -> Option<f64> {
    match v {
        Val::Number(x) => Some(x),
        _ => None,
    }
}
fn range_of_entries(kind: Op) -> Option<(f64, f64)> {
    Some(match kind {
        Op::I8 => (-128.0, 127.0),
        Op::U8 | Op::Clamped => (0.0, 255.0),
        Op::I16 => (-32768.0, 32767.0),
        Op::U16 => (0.0, 65535.0),
        Op::I32 => (i32::MIN as f64, i32::MAX as f64),
        Op::U32 => (0.0, u32::MAX as f64),
        Op::F32 => (-16_777_216.0, 16_777_216.0), // Whole numbers
        _ => return None,
    })
}
// Uint8ClampedArray: to the nearest one, and to the even one of two.
pub(crate) fn clamped(x: f64) -> f64 {
    if x.is_nan() {
        0.0
    } else {
        x.clamp(0.0, 255.0).round_ties_even() + 0.0 // -0 becomes 0
    }
}

impl State<'_> {
    pub fn is_text(&self, v: Val) -> bool {
        matches!(v, Val::Text(_) | Val::Cut(_))
    }
    pub(super) fn text_length(&self, v: Val) -> Option<f64> {
        match v {
            Val::Text(n) => Some(self.texts.length(n) as f64),
            Val::Cut(n) => Some(self.cuts[n as usize].length as f64),
            _ => None,
        }
    }
    pub(super) fn is_array(&self, v: Val) -> bool {
        self.what(v) == Some(What::Array)
    }
    /// The kind of number that a typed array keeps
    pub(super) fn entries_of(&self, v: Val) -> Option<Op> {
        if self.what(v) == Some(What::Typed) {
            Op::of_entries(self.about(v))
        } else {
            None
        }
    }
    /// `CALC` for a node with one argument
    pub(super) fn worked(&mut self, op: Op, v: Val) -> Val {
        if !v.is_plain() {
            return match op {
                _ if v.is_other() => Val::Other,
                Op::Not => Val::Bool(false),
                Op::Bool => Val::Bool(true),
                _ => Val::Other,
            };
        }
        match op {
            Op::Not => return Val::Bool(!self.texts.truth(v)),
            Op::Bool => return Val::Bool(self.texts.truth(v)),
            _ => {}
        }
        if let Val::BigInt(n) = v {
            return match op {
                Op::Neg | Op::BitNot => self.texts.one_of_big(op == Op::BitNot, n),
                _ => Val::Other,
            };
        }
        let x = self.texts.number_of(v);
        Val::Number(match op {
            Op::Neg => -x,
            Op::BitNot => !int32(x) as f64,
            Op::I8 => int32(x) as i8 as f64,
            Op::U8 => int32(x) as u8 as f64,
            Op::I16 => int32(x) as i16 as f64,
            Op::U16 => int32(x) as u16 as f64,
            Op::I32 => int32(x) as f64,
            Op::U32 => int32(x) as u32 as f64,
            Op::Clamped => clamped(x),
            Op::F32 => x as f32 as f64,
            _ => x,
        })
    }
    pub(super) fn one(&mut self, op: Op, a: N) -> N {
        let v = self.worked(op, self.v(a));
        self.add(Node::one(op, a, v))
    }
    pub(super) fn calculated(&mut self, sign: Sign, a: Val, b: Val) -> Val {
        match (a, b) {
            (Val::Number(a), Val::Number(b)) => numbers(sign, a, b),
            _ => self.texts.two(sign, a, b, &self.cuts),
        }
    }
    /// The place of an entry as a number, for `list['1']` too, or nothing for another field
    pub(super) fn entry_named(&mut self, key: N) -> N {
        let v = self.v(key);
        if is_whole(v) {
            return key;
        }
        let Val::Text(text) = v else { return NONE };
        let Some(at) = entry_of(self.texts.units(text)) else { return NONE };
        let v = Val::Number(f64::from(at));
        if self.is_const(key) {
            return self.constant(v);
        }
        self.add(Node::one(Op::Number, key, v))
    }
    /// a + 2 - 1 is a + 1: the top of a stack has to look the same however it was reached.
    pub(super) fn plus(&mut self, node: N, n: f64) -> N {
        if n == 0.0 {
            return node;
        }
        let whole = self.nodes.get(node);
        let more = match whole.op {
            Op::Two(Sign::Add) if self.is_const(whole.args[1]) => number(self.v(whole.args[1])),
            _ => None,
        };
        let (base, more) = more.map_or((node, 0.0), |more| (whole.args[0], more));
        let sum = more + n;
        if sum == 0.0 || sum.is_nan() {
            return base;
        }
        let v = self.calculated(Sign::Add, self.v(base), Val::Number(sum));
        let sum = self.constant(Val::Number(sum));
        self.add(Node::two(Op::Two(Sign::Add), base, sum, v))
    }
    /// The larger of two lengths. `v`: which one that is now
    pub(super) fn longest(&mut self, a: N, end: N, v: f64) -> N {
        let whole = *self.nodes.get(end);
        let is_sum = whole.op == Op::Two(Sign::Add) && whole.args.iter().all(|n| self.is_const(*n));
        let end = if is_sum { self.constant(whole.v) } else { end };
        if self.is_const(a) && self.is_const(end) {
            return self.constant(Val::Number(v));
        }
        // `max(max(n, 1), 2)` is `max(n, 2)`, or a loop that fills a list gives one around the other.
        let from = self.nodes.get(a).from;
        let is_longest = |n: N| n != NONE && self.nodes.call(n).is_some_and(|call| call.kind == Kind::Longest);
        let was = if is_longest(from) { from } else { a };
        if is_longest(was) && self.is_const(end) {
            let [first, second] = [1, 2].map(|k| self.nodes.arg(was, k));
            if let (true, Some(x), Some(y)) = (self.is_const(second), number(self.v(second)), number(self.v(end))) {
                let end = self.constant(Val::Number(x.max(y)));
                return self.longest(first, end, v);
            }
        }
        let (nothing, callee) = (self.constant(Val::Undefined), self.constant(Val::Other));
        let name = self.words.of("max");
        let about = Call { kind: Kind::Longest, is_pure: true, ..CALL };
        self.add_call(name, callee, vec![nothing, a, end], Val::Number(v), about)
    }
    // The recording had entries for each pop() and behind each write. Another list can be shorter: pop() leaves an
    // empty one as it is, and a write behind the end makes it longer. The formula says both, also where it did not
    // happen. A place with a `low` is counted from there.
    pub(super) fn exact_length(&mut self, node: N) -> N {
        let size = self.nodes.size(node);
        if size.exact != NONE {
            return size.exact;
        }
        let whole = *self.nodes.get(node);
        let (base, more) = if whole.op == Op::Two(Sign::Add) && self.is_const(whole.args[1]) {
            (whole.args[0], number(self.v(whole.args[1])).unwrap_or(0.0))
        } else {
            let base = self.nodes.with_value(node, whole.v);
            self.nodes.set_size(base, Size { low: 0.0, ..size });
            (base, 0.0)
        };
        let v = (number(self.v(base)).unwrap_or(f64::NAN) - size.low).max(0.0);
        let least = self.plus(base, -size.low);
        let nothing = self.constant(Val::Number(0.0));
        let most = self.longest(least, nothing, v);
        let exact = self.plus(most, more + size.low);
        self.nodes.set_size(exact, Size { of: node, ..self.nodes.size(exact) });
        self.nodes.set_size(node, Size { exact, ..size });
        exact
    }
    /// The same length once more. How long the list is hangs on `low`, so it is worked out again.
    pub(super) fn with_low(&mut self, node: N, low: f64) -> N {
        let made = self.nodes.with_value(node, self.v(node));
        self.nodes.set_size(made, Size { low, exact: NONE, ..self.nodes.size(node) });
        made
    }
    /// Whether a place is counted from how long its list is. `end`: that length, if the instruction made it longer
    pub(super) fn is_from_end(&mut self, key: N, list: Val, end: N) -> bool {
        let whole = *self.nodes.get(key);
        let is_sum = whole.op == Op::Two(Sign::Add) && self.is_const(whole.args[1]);
        let base = if is_sum { whole.args[0] } else { key };
        let Node { op, args, .. } = *self.nodes.get(base);
        if op == Op::Cell {
            return self.is_length_name(args[1]) && self.id_of(self.v(args[0])) == self.id_of(list);
        }
        end != NONE && base == end
    }
    pub(super) fn is_length_name(&mut self, n: N) -> bool {
        self.is_length(self.v(n))
    }

    /// Whether a value is a number whatever its inputs are, and not only this time
    pub fn is_numeric(&mut self, node: N) -> bool {
        // A sum that a loop made has thousands of levels.
        let mut left = vec![node];
        while let Some(n) = left.pop() {
            let Node { op, args, v, .. } = *self.nodes.get(n);
            if !matches!(v, Val::Number(_)) {
                return false;
            }
            match op {
                Op::Two(Sign::Add) => left.extend(args),
                Op::Const | Op::Neg | Op::BitNot | Op::Number => {}
                Op::I8 | Op::U8 | Op::I16 | Op::U16 | Op::I32 | Op::U32 => {}
                Op::Two(sign) if !matches!(numbers(sign, 0.0, 0.0), Val::Bool(_)) => {}
                Op::Cell if self.is_length_name(args[1]) => {
                    let of = self.v(args[0]);
                    if !self.is_array(of) && !self.is_text(of) {
                        return false;
                    }
                }
                _ => return false,
            }
        }
        true
    }
    pub(super) fn is_in_memory(&self, n: N) -> bool {
        let node = self.nodes.get(n);
        node.op == Op::Cell && {
            let of = self.v(node.args[0]);
            of.is_ref() && self.what(of) != Some(What::Scope)
        }
    }
    /// Whether a value is a text whatever its inputs are
    pub(super) fn is_surely_text(&self, node: N) -> bool {
        let mut left = vec![node];
        while let Some(n) = left.pop() {
            let is_one = match self.nodes.get(n).op {
                Op::Const => matches!(self.v(n), Val::Text(_)),
                Op::Two(Sign::Add) => {
                    left.extend(self.nodes.args(n).iter().rev());
                    false
                }
                Op::Text | Op::TypeOf => true,
                Op::Call => ["String", "fromCharCode", "fromCodePoint"].contains(&self.name_of(n)),
                _ => false,
            };
            if is_one {
                return true;
            }
        }
        false
    }
    pub(super) fn name_of(&self, n: N) -> &str {
        self.nodes.call(n).map_or("", |call| self.words.text(call.name))
    }
    /// Whether everything that such a node can give goes into a typed array as it is
    pub(super) fn fits(&mut self, node: N, kind: Op) -> bool {
        if self.is_const(node) {
            return true;
        }
        if kind == Op::F64 {
            return self.is_numeric(node);
        }
        match (range_of_entries(kind), self.range_of(node)) {
            (Some((from, to)), Some((least, most))) => from <= least && most <= to,
            _ => false,
        }
    }
    // The least and the greatest of the whole numbers that it gives, or nothing if it can give others.
    fn range_of(&mut self, n: N) -> Option<(f64, f64)> {
        let whole = range_of_entries(Op::I32);
        match self.nodes.get(n).op {
            Op::F32 => None,
            Op::Two(Sign::And) => {
                for arg in self.nodes.get(n).args {
                    let limit = if self.is_const(arg) { self.texts.number_of(self.v(arg)) } else { -1.0 };
                    if (0.0..2_147_483_648.0).contains(&limit) {
                        return Some((0.0, limit.trunc()));
                    }
                }
                whole
            }
            Op::Two(Sign::Or | Sign::Xor | Sign::Left | Sign::Right) | Op::BitNot | Op::Imul => whole,
            Op::Two(Sign::Unsigned) => range_of_entries(Op::U32),
            Op::Cell => {
                let from = self.entries_of(self.v(self.nodes.get(n).args[0]));
                from.filter(|kind| *kind != Op::F32).and_then(range_of_entries)
            }
            op => range_of_entries(op),
        }
    }

    // A number as parts that are added up, each a node and how many times, and a constant.
    fn sum_of(&self, whole: N) -> (Vec<(N, f64)>, f64) {
        let (mut parts, mut more, mut todo) = (Vec::new(), 0.0, vec![(whole, 1.0)]);
        while let Some((n, times)) = todo.pop() {
            let is_one = |n: N| self.is_const(n) && is_whole(self.v(n));
            let of = |n: N| number(self.v(n)).unwrap_or(f64::NAN);
            let args = self.nodes.args(n);
            if is_one(n) {
                more += times * of(n);
                continue;
            }
            let are_two = args.len() == 2 && args.iter().all(|a| *a != NONE && number(self.v(*a)).is_some());
            if !are_two || parts.len() + todo.len() > MOST_PARTS {
                parts.push((n, times));
                continue;
            }
            let [a, b] = [args[0], args[1]];
            match self.nodes.get(n).op {
                Op::Two(Sign::Add) => todo.extend([(a, times), (b, times)]),
                Op::Two(Sign::Subtract) => todo.extend([(a, times), (b, -times)]),
                Op::Two(Sign::Multiply) if is_one(a) => todo.push((b, times * of(a))),
                Op::Two(Sign::Multiply) if is_one(b) => todo.push((a, times * of(b))),
                Op::Two(Sign::Left) if !is_one(a) && is_one(b) && (0.0..8.0).contains(&of(b)) => {
                    todo.push((a, times * 2f64.powi(of(b) as i32)));
                }
                _ => parts.push((n, times)),
            }
        }
        (parts, more)
    }
    /// How far one address is behind another, if that is so in every step
    pub(super) fn gap(&mut self, a: N, b: N) -> Option<f64> {
        let ((one, one_more), (mut left, other_more)) = (self.sum_of(a), self.sum_of(b));
        for (node, times) in one {
            let n = (0..left.len()).find(|n| left[*n].1 == times && self.is_alike(left[*n].0, node, 0))?;
            left.remove(n);
        }
        left.is_empty().then_some(other_more - one_more)
    }
    /// Whether two nodes are the same calculation with the same places
    pub(super) fn is_alike(&mut self, a: N, b: N, depth: u32) -> bool {
        if a == b {
            return true;
        }
        let (one, other) = (*self.nodes.get(a), *self.nodes.get(b));
        if one.op != other.op || !self.texts.is_same(one.v, other.v, &[]) || depth > MOST_ALIKE {
            return false;
        }
        let mut is_of_text = false;
        match one.op {
            Op::Const => return true,
            Op::Reg => return one.p == other.p && one.q == other.q,
            Op::Cell => {
                // A text has no place in memory, and nothing changes it, so its length is the same each time.
                is_of_text = self.is_text(self.v(one.args[0])) && self.is_text(self.v(other.args[0]));
                if !is_of_text {
                    return one.cell.is_some() && one.cell == other.cell;
                }
            }
            _ => {}
        }
        if !is_of_text && !one.op.is_calculation() {
            return false;
        }
        let (first, second) = (self.nodes.args(a).to_vec(), self.nodes.args(b).to_vec());
        first.len() == second.len() && first.iter().zip(second).all(|(a, b)| self.is_alike(*a, b, depth + 1))
    }
    /// Whether a node is how long this list was
    pub(super) fn is_length_of(&mut self, n: N, list: Val, was: f64) -> bool {
        let Node { op, args, v, .. } = *self.nodes.get(n);
        op == Op::Cell && self.is_this(args[0], list) && self.is_length_name(args[1]) && number(v) == Some(was)
    }
    fn is_this(&self, n: N, object: Val) -> bool {
        matches!((self.v(n), object), (Val::Object(a), Val::Object(b)) if a == b)
    }
    /// How many entries splice() takes off the end of its list, if its arguments say so in every step
    pub(super) fn count_of_end(&mut self, args: &[N], list: Val, was: f64) -> Option<N> {
        let (start, count) = match args {
            [start] => (*start, None),
            [start, count] => (*start, Some(*count)),
            _ => return None,
        };
        let Node { op, args, v, .. } = *self.nodes.get(start);
        if op == Op::Two(Sign::Subtract) && self.is_length_of(args[0], list, was) {
            let is_same = count.is_none_or(|count| self.is_alike(args[1], count, 0));
            return is_same.then_some(args[1]);
        }
        if op == Op::Neg {
            return count.filter(|count| self.is_alike(args[0], *count, 0));
        }
        let start = number(v).filter(|x| op == Op::Const && is_whole(v) && *x < 0.0)?;
        let is_same = |count: N| self.is_const(count) && number(self.v(count)) == Some(-start);
        count.is_none_or(is_same).then(|| self.constant(Val::Number(-start)))
    }
    /// How far from the end of its list a place is that is found from there
    pub(super) fn from_end_of(&mut self, start: N, list: Val, was: f64) -> Option<f64> {
        let Node { op, args, v, .. } = *self.nodes.get(start);
        match op {
            Op::Const => number(v).filter(|x| is_whole(v) && *x < 0.0).map(|x| -x),
            Op::Neg if self.is_const(args[0]) => number(self.v(args[0])),
            Op::Two(sign @ (Sign::Add | Sign::Subtract)) if self.is_const(args[1]) => {
                let n = number(self.v(args[1]))?;
                let is_one = self.is_length_of(args[0], list, was);
                is_one.then_some(if sign == Sign::Add { -n } else { n })
            }
            _ => None,
        }
    }
    /// The number of a letter that was made of one. A letter has 16 bits, whatever it was made of.
    pub(super) fn number_of_letter(&mut self, node: N) -> Option<N> {
        let args = self.nodes.args(node);
        if self.nodes.get(node).op != Op::Call || args.len() != 2 || self.name_of(node) != "fromCharCode" {
            return None;
        }
        let made = args[1];
        let v = self.v(made);
        if !matches!(v, Val::Number(_) | Val::Text(_)) {
            return None;
        }
        let low = self.calculated(Sign::And, v, Val::Number(65535.0));
        let is_letter = if self.is_const(made) {
            matches!((v, low), (Val::Number(a), Val::Number(b)) if a == b)
        } else {
            self.nodes.get(made).is(super::node::CHAR) || self.fits(made, Op::U16)
        };
        if is_letter {
            return Some(made);
        }
        let mask = self.constant(Val::Number(65535.0));
        Some(self.add(Node::two(Op::Two(Sign::And), made, mask, low)))
    }
    /// The same the next time, also what lies in it
    pub(super) fn is_firm(&mut self, n: N) -> bool {
        n == NONE || {
            let v = self.v(n);
            (!v.is_ref() || self.is_code(v)) && self.is_fixed(n)
        }
    }
    pub fn is_fixed(&mut self, n: N) -> bool {
        let (objects, of_call) = (&self.objects, &self.of_call);
        let is_on = crate::repairs::are_on();
        let is_list = |v| {
            let Val::Object(n) = v else { return false };
            let object = &objects[n as usize];
            object.what == What::Array && !(is_on && of_call.contains_key(&object.id))
            // What a call brought is not
        };
        n == NONE || self.nodes.is_fixed(n, is_list)
    }
}
