//! Which functions of one recording are those of another one, and which do the same as another one of their own: the
//! same as src/same-code.js. V8 numbers functions by the order it meets them, so the numbers differ from run to run.
//! Functions are the same when their bytecode is; several with equal bytecode are told apart by how far they stand from
//! the others in the text of the script.

use super::code::{Code, Function, Operand};
use crate::value::{Texts, Val};
use std::collections::{HashMap, HashSet};

/// Small numbers of the input stand in the bytecode itself. A function with fewer bytecodes than this could look like
/// another one without them.
const ENOUGH: usize = 30;

/// What is compared of a function, so that equal ones of two recordings have the same letters
#[derive(Default)]
struct Letters(Vec<u8>);
impl Letters {
    fn number(&mut self, n: u64) {
        self.0.extend(n.to_le_bytes());
    }
    fn units(&mut self, units: impl ExactSizeIterator<Item = u16>) {
        self.number(units.len() as u64);
        self.0.extend(units.flat_map(u16::to_le_bytes));
    }
    fn text(&mut self, text: &str) {
        self.number(text.len() as u64);
        self.0.extend(text.bytes());
    }
    fn names(&mut self, code: &Code, of: &Function) {
        of.all.iter().for_each(|i| self.text(&code.names[i.name as usize].text));
    }
    fn bytecode(&mut self, code: &Code, of: &Function) {
        self.number(of.parameters.into());
        self.number(of.all.len() as u64);
        for i in &of.all {
            self.number(u64::from(i.offset) << 32 | u64::from(i.next));
            self.text(&code.names[i.name as usize].text);
            for operand in of.operands(i) {
                match *operand {
                    Operand::Number(n) => {
                        self.0.push(0);
                        self.number(n as u64);
                    }
                    Operand::Register(slot) => {
                        let (kind, n) = of.register_name(slot);
                        self.0.push(1);
                        self.number(u64::from(kind) << 32 | u64::from(n));
                    }
                }
            }
            self.0.push(2);
        }
    }
    /// `inside`: what to write for a function that begins at a place of the script
    fn constants(&mut self, texts: &mut Texts, of: &Function, mut inside: impl FnMut(&mut Self, &mut Texts, u32)) {
        self.number(of.constants.len() as u64);
        for (n, v) in of.constants.iter().enumerate() {
            let n = n as u32;
            if let Some(start) = of.inner.get(&n) {
                self.0.push(3);
                inside(self, texts, *start);
            } else if let Some(digits) = of.digits.get(&n) {
                self.0.push(4);
                self.units(digits.iter().copied());
            } else if let Val::Number(x) = *v {
                self.0.push(5);
                self.number(if x.is_nan() { f64::NAN } else { x }.to_bits());
            } else if let Val::Text(text) = *v {
                self.0.push(6);
                self.units(texts.units(text).iter().copied());
            } else {
                self.0.push(7); // null, for whatever the trace has no word for
            }
        }
    }
    /// From where it stands in the script: that moves with the text before it.
    fn distance(&mut self, from: u32, to: u32) {
        self.0.push(0);
        self.number(u64::from(to.wrapping_sub(from)));
    }
}
/// All of it. A function made inside this one is named by where it stands in the script.
pub fn content_of(code: &Code, texts: &mut Texts, of: &Function) -> Vec<u8> {
    let mut all = Letters::default();
    all.number(of.end.wrapping_sub(of.start).into());
    all.bytecode(code, of);
    all.constants(texts, of, |all, _, start| all.distance(of.start, start));
    all.0
}
type Places = HashMap<(u32, u32), usize>;
fn places(code: &Code) -> Places {
    code.functions.iter().enumerate().map(|(n, of)| ((of.script, of.start), n)).collect()
}
/// What a function does, without how long its text is: one that is made anew under a longer name, a100 after a99, is the
/// same. One inside of it that never ran has no bytecode, and there its place has to do.
fn work_in(code: &Code, texts: &mut Texts, places: &Places, n: usize) -> Vec<u8> {
    let of = &code.functions[n];
    let mut all = Letters::default();
    all.bytecode(code, of);
    all.constants(texts, of, |all, texts, start| match places.get(&(of.script, start)) {
        Some(inner) if *inner != n => {
            let inner = work_in(code, texts, places, *inner);
            all.0.push(1);
            all.number(inner.len() as u64);
            all.0.extend(inner);
        }
        _ => all.distance(of.start, start),
    });
    all.0
}
/// The same for one of them, by its place in `functions`
pub fn work_of(code: &Code, texts: &mut Texts, n: usize) -> Vec<u8> {
    work_in(code, texts, &places(code), n)
}
fn bytecode_of(code: &Code, _: &mut Texts, of: &Function) -> Option<Vec<u8>> {
    let mut all = Letters::default();
    all.bytecode(code, of);
    Some(all.0)
}
fn names_of(code: &Code, _: &mut Texts, of: &Function) -> Option<Vec<u8>> {
    let mut all = Letters::default();
    all.names(code, of);
    Some(all.0).filter(|_| of.all.len() >= ENOUGH)
}

/// In the order in which their keys were met first
struct Groups {
    at: HashMap<Vec<u8>, usize>,
    all: Vec<Vec<usize>>,
}
impl Groups {
    fn by(those: impl Iterator<Item = usize>, mut key: impl FnMut(usize) -> Option<Vec<u8>>) -> Self {
        let mut groups = Groups { at: HashMap::new(), all: Vec::new() };
        for n in those {
            let Some(key) = key(n) else { continue };
            let at = *groups.at.entry(key).or_insert(groups.all.len());
            if at == groups.all.len() {
                groups.all.push(Vec::new());
            }
            groups.all[at].push(n);
        }
        groups
    }
}
fn most_often(all: impl Iterator<Item = i64>) -> i64 {
    let (mut counts, mut order) = (HashMap::new(), Vec::new());
    for one in all {
        let count = counts.entry(one).or_insert(0);
        if *count == 0 {
            order.push(one);
        }
        *count += 1;
    }
    order.sort_by_key(|one| std::cmp::Reverse(counts[one]));
    order.first().copied().unwrap_or(0)
}
/// A recording: its functions, and the texts of their constants
pub struct Recorded<'a> {
    pub code: &'a Code,
    pub texts: &'a mut Texts,
}
/// For each function the one of the other recording that it is, both by their place in `functions`
pub fn pair_codes(mine: &mut Recorded, known: &mut Recorded) -> Vec<Option<usize>> {
    let mut pairs = vec![None; mine.code.functions.len()];
    let mut taken = HashSet::new();
    let mut order = Vec::new(); // Those with one, the one that was found first in front
    let shift = |a: usize, b: usize| i64::from(mine.code.functions[a].start) - i64::from(known.code.functions[b].start);
    let all = |code: &Code, texts: &mut Texts, of: &Function| Some(content_of(code, texts, of));
    // First by everything, then without the constants, where a script may hold its input.
    let keys: [&dyn Fn(&Code, &mut Texts, &Function) -> Option<Vec<u8>>; 3] = [&all, &bytecode_of, &names_of];
    for key in keys {
        let left = (0..pairs.len()).filter(|n| pairs[*n].is_none()).collect::<Vec<_>>();
        let left = Groups::by(left.into_iter(), |n| key(mine.code, mine.texts, &mine.code.functions[n]));
        let right = (0..known.code.functions.len()).filter(|n| !taken.contains(n));
        let right = Groups::by(right, |n| key(known.code, known.texts, &known.code.functions[n]));
        // Those of each kind on both sides
        let mut both: Vec<(&[usize], &[usize])> = left.all.iter().map(|those| (those.as_slice(), &[][..])).collect();
        for (key, at) in &left.at {
            if let Some(others) = right.at.get(key) {
                both[*at].1 = &right.all[*others];
            }
        }
        for (those, others) in &both {
            if let ([a], [b]) = (those, others) {
                pairs[*a] = Some(*b);
                taken.insert(*b);
                order.push((*a, *b));
            }
        }
        let moved = most_often(order.iter().map(|(a, b)| shift(*a, *b)));
        for (those, others) in both {
            for a in those {
                let b = others.iter().find(|b| !taken.contains(*b) && shift(*a, **b) == moved);
                if let Some(b) = b.filter(|_| pairs[*a].is_none()) {
                    pairs[*a] = Some(*b);
                    taken.insert(*b);
                    order.push((*a, *b));
                }
            }
        }
    }
    pairs
}
/// Gives the functions of a recording the numbers they have in another one. Those that are not in there get new ones.
pub fn number_like(code: &mut Code, texts: &mut Texts, known: &mut Recorded) {
    let pairs = pair_codes(&mut Recorded { code, texts }, known);
    let mut next = known.code.functions.iter().map(|of| of.number).max().unwrap_or(0);
    for (of, pair) in code.functions.iter_mut().zip(pairs) {
        of.number = match pair {
            Some(n) => known.code.functions[n].number,
            None => {
                next += 1;
                next
            }
        };
    }
    code.numbered.clear();
    for (of, n) in code.functions.iter().zip(0..) {
        code.numbered.entry(of.number).or_insert(n);
    }
}
/// Gives functions that do the same and were made from a text more than once, so that they stand in different scripts,
/// the number of the first of them. A variable of one is then the same variable in all. Functions with a loop keep their
/// numbers, and so does `but`: the place of a dispatcher is known by the number.
pub fn join_copies(code: &mut Code, texts: &mut Texts, but: Option<u32>) {
    let places = places(code);
    let roughly = |n: usize| {
        let of = &code.functions[n];
        (of.parameters, of.all.len(), of.constants.len())
    };
    // One that nothing looks like needs no closer look.
    let mut scripts: HashMap<_, HashSet<u32>> = HashMap::new();
    let small = |of: &Function| Some(of.number) != but && !of.all.iter().any(|i| i.is_head);
    let small: Vec<usize> = (0..code.functions.len()).filter(|n| small(&code.functions[*n])).collect();
    for n in &small {
        scripts.entry(roughly(*n)).or_default().insert(code.functions[*n].script);
    }
    let those = small.into_iter().filter(|n| scripts[&roughly(*n)].len() > 1);
    let same = Groups::by(those, |n| Some(work_in(code, texts, &places, n)));
    for those in same.all {
        let first = &code.functions[those[0]];
        let (number, script) = (first.number, first.script);
        for n in &those[1..] {
            let of = &mut code.functions[*n];
            if of.script != script {
                (of.number, of.copy_of) = (number, Some(those[0] as u32));
            }
        }
    }
}
