//! Whether a recorded run calculated what a known algorithm calculates. Here the algorithm is carried out as its
//! standard says, on the numbers of the recording, and every word it gives on the way has to be among the recorded
//! ones. A single other constant, turn, order or number of rounds gives other words from that step on.
//!
//! In a changed copy some rounds can still be right, by accident or because the change shows only later. So every line
//! of the program that belongs to the calculation has to give a word of it each time it ran: the lines with a constant
//! of the algorithm, and those that made the result of a round that fits. The same as src/algorithm-runs.js.

use super::algorithm_list::{crc_of, table_named, Sign};
use crate::formula::kind::Kind;
use std::collections::{HashMap, HashSet};

/// Tries for one block
const LONGEST: i64 = 200_000;
/// Numbers that are looked at for one algorithm
const MOST: i64 = 20_000_000;
/// Smaller numbers are made for many reasons.
const LARGE: u32 = 0xffff;

/// The numbers of a recording, each once, in their order
#[derive(Clone, Default)]
pub struct Values {
    pub list: Vec<u32>,
    set: HashSet<u32>,
}
impl Values {
    pub fn add(&mut self, x: u32) {
        if self.set.insert(x) {
            self.list.push(x);
        }
    }
    pub fn has(&self, x: u32) -> bool {
        self.set.contains(&x)
    }
    fn have(&self, all: &[u32]) -> bool {
        all.iter().all(|x| self.has(*x))
    }
}
/// An instruction, by the function it is in and by its address
pub type Line = (usize, u64);
/// What was recorded of some functions
#[derive(Default)]
pub struct Run {
    pub values: Values,
    /// For each time that an instruction ran the numbers that it gave the program
    pub lines: Vec<(Line, Vec<Vec<u32>>)>,
    pub with_constant: HashMap<Sign, HashSet<Line>>,
}

/// What a calculation makes
#[derive(Default)]
struct Made {
    /// All of it, also in between, in whatever order its sums are written
    words: HashSet<u32>,
    /// What a round ends with, by which its lines are found
    results: HashSet<u32>,
}
impl Made {
    fn add(&mut self, words: &[u32]) {
        self.words.extend(words);
    }
    fn result(&mut self, words: &[u32]) {
        self.add(words);
        self.results.extend(words.iter().filter(|x| **x > LARGE));
    }
    /// Everything that some of the numbers give together
    fn together(&mut self, terms: &[u32], join: fn(u32, u32) -> u32) {
        let mut all: Vec<u32> = Vec::new();
        for x in terms {
            let more: Vec<u32> = all.iter().map(|y| join(*x, *y)).collect();
            all.push(*x);
            all.extend(more);
        }
        self.add(&all);
    }
    fn sum(&mut self, terms: &[u32]) {
        self.together(terms, u32::wrapping_add);
    }
    fn xor(&mut self, terms: &[u32]) {
        self.together(terms, |x, y| x ^ y);
    }
    /// x * c, also by the halves of x, as programs without Math.imul multiply
    fn product(&mut self, x: u32, c: u32) {
        let [low, high] = [x & 0xffff, x >> 16].map(|half| half.wrapping_mul(c));
        self.add(&[low, high, high & 0xffff, high << 16, x.wrapping_mul(c)]);
    }
}
fn sum(terms: &[u32]) -> u32 {
    terms.iter().fold(0, |all, x| all.wrapping_add(*x))
}
struct Budget(i64);
impl Budget {
    /// Whether that many numbers can still be looked at
    fn take(&mut self, n: usize) -> bool {
        self.0 -= n as i64;
        self.0 >= 0
    }
}
/// What was found of an algorithm among the recorded numbers
struct Found {
    compared: String,
    made: Made,
    /// The lines with one of these belong to it.
    constants: Vec<Sign>,
    unit: &'static str,
    /// Why it is not certain although all of it is there
    open: Option<String>,
    unseen: Option<String>,
}
fn plus(n: u32) -> Sign {
    Sign::With(Kind::ADD, n)
}
fn by(n: u32) -> Sign {
    Sign::With(Kind::MULTIPLY, n)
}

/// Goes from step to step: `next(step, state)` gives all states that can follow, each with the words that must have
/// been recorded already checked. Gives every state after `steps`.
fn follow<S>(first: S, steps: usize, next: &mut dyn FnMut(usize, &S) -> Vec<S>) -> Vec<S> {
    let (mut left, mut ends) = (LONGEST, Vec::new());
    go(0, steps, first, &mut left, &mut ends, next);
    ends
}
fn go<S>(
    n: usize,
    steps: usize,
    state: S,
    left: &mut i64,
    ends: &mut Vec<S>,
    next: &mut dyn FnMut(usize, &S) -> Vec<S>,
) {
    if n == steps {
        ends.push(state);
        return;
    }
    for after in next(n, &state) {
        if *left <= 0 {
            *left = -1;
            return;
        }
        *left -= 1;
        go(n + 1, steps, after, left, ends, next);
    }
}

// ---- Hashes over blocks of 16 words. The words are unknown: any recorded number can be one, if the step it is used
// in gives another recorded number.

const START: [u32; 5] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
type Mix = fn(u32, u32, u32) -> u32;
const BOTH: Mix = |x, y, z| (x & y) | (!x & z);
const PARITY: Mix = |x, y, z| x ^ y ^ z;
const MOST_OF: Mix = |x, y, z| (x & y) | (x & z) | (y & z);
const OR_NOT: Mix = |x, y, z| (x | !y) ^ z;
const OTHER: Mix = |x, y, z| (z & x) | (!z & y);
const FIRST: Mix = |x, y, z| x ^ (y | !z);

/// Two equal words can change places without giving anything else, so it does not show which of them a step takes.
/// `lists`: the words of each block or key. Gives why that is open for all of them, or what is unseen of some.
fn hidden_order<T: PartialEq>(lists: &[Vec<T>], whose: &str) -> (Option<String>, Option<String>) {
    let size = lists[0].len();
    let is_same = |a: usize, b: usize| lists.iter().all(|words| words[a] == words[b]);
    let equal = (0..size).filter(|a| (0..size).any(|b| b != *a && is_same(*a, b))).count();
    if (1..size).all(|n| is_same(0, n)) {
        let equal = format!("all {size} words of {whose} are equal");
        let why = format!("its calculation: {equal}, so which one a step takes does not show");
        return (Some(why), None);
    }
    let unseen = format!("which word of {whose} a step takes: {equal} of {size} are equal to another one");
    (None, Some(unseen).filter(|_| equal > 0))
}

/// A hash over blocks, with the words of a block as far as they are known
trait Blocks {
    const STEPS: usize;
    fn start(&self) -> Vec<u32>;
    fn constants(&self) -> Vec<u32>;
    /// The words of all blocks that can stand here, and the numbers that the block after each of them begins with
    fn from(&self, values: &Values, start: &[u32], budget: &mut Budget) -> Vec<(Vec<u32>, Vec<u32>)>;
    /// All that a block makes
    fn replay(&self, start: &[u32], words: &[u32], made: &mut Made);
}
/// All blocks from the numbers of the standard on, also those that go on where another one ended
fn every_block<B: Blocks>(values: &Values, hash: &B) -> Option<Found> {
    let (mut made, mut budget) = (Made::default(), Budget(MOST));
    let mut waiting = vec![hash.start()];
    let mut seen = HashSet::from([hash.start()]);
    let mut blocks = Vec::new();
    let mut at = 0;
    while let Some(from) = waiting.get(at).cloned() {
        at += 1;
        made.add(&from);
        for (words, next) in hash.from(values, &from, &mut budget) {
            if !values.have(&next) {
                continue;
            }
            hash.replay(&from, &words, &mut made);
            blocks.push(words[..16].to_vec());
            made.result(&next);
            if seen.insert(next.clone()) {
                waiting.push(next);
            }
        }
    }
    let steps = B::STEPS;
    let compared = match blocks.len() {
        0 => return None,
        1 => format!("a block of {steps} steps"),
        count => format!("{count} blocks of {steps} steps"),
    };
    let (open, unseen) = hidden_order(&blocks, "the block");
    let constants = hash.constants().into_iter().map(plus).collect();
    Some(Found { compared, made, constants, unit: "steps", open, unseen })
}
/// A state, and the words of the block that are known
#[derive(Clone)]
struct Now<const N: usize> {
    state: [u32; N],
    words: [Option<u32>; 16],
}
/// The states after a step that uses one word of the block, if the word that it makes is known
fn with_word<const N: usize>(
    values: &Values,
    now: &Now<N>,
    at: usize,
    budget: &mut Budget,
    apply: impl Fn(&[u32; N], u32) -> [u32; N],
) -> Vec<Now<N>> {
    let one = now.words[at].map(|word| [word]);
    let candidates = one.as_ref().map_or(&values.list[..], |word| &word[..]);
    if !budget.take(candidates.len()) {
        return Vec::new();
    }
    let after = candidates.iter().filter_map(|word| {
        let state = apply(&now.state, *word);
        let mut words = now.words;
        words[at] = Some(*word);
        values.has(state[1]).then_some(Now { state, words })
    });
    after.collect()
}
fn known(words: &[Option<u32>; 16]) -> Vec<u32> {
    words.iter().map(|word| word.unwrap_or(0)).collect()
}
fn added(state: &[u32], start: &[u32]) -> Vec<u32> {
    state.iter().zip(start).map(|(x, y)| x.wrapping_add(*y)).collect()
}

/// MD4 and MD5: steps that change one of four words and pass them on
struct FourWords<const STEPS: usize> {
    order: fn(usize) -> usize,
    turns: &'static [[u32; 4]],
    functions: &'static [Mix],
    constants: Vec<u32>,
    is_added: bool,
}
impl<const STEPS: usize> FourWords<STEPS> {
    fn step(&self, [a, b, c, d]: [u32; 4], word: u32, n: usize, made: Option<&mut Made>) -> [u32; 4] {
        let terms = [a, self.functions[n / 16](b, c, d), word, self.constants[n]];
        let turned = sum(&terms).rotate_left(self.turns[n / 16][n % 4]);
        if let Some(made) = made {
            made.sum(&terms);
            made.add(&[turned]);
        }
        [d, if self.is_added { turned.wrapping_add(b) } else { turned }, b, c]
    }
}
impl<const COUNT: usize> Blocks for FourWords<COUNT> {
    const STEPS: usize = COUNT;
    fn start(&self) -> Vec<u32> {
        START[..4].to_vec()
    }
    fn constants(&self) -> Vec<u32> {
        self.constants.iter().copied().filter(|n| *n != 0).collect()
    }
    fn from(&self, values: &Values, start: &[u32], budget: &mut Budget) -> Vec<(Vec<u32>, Vec<u32>)> {
        let first = Now { state: [start[0], start[1], start[2], start[3]], words: [None; 16] };
        let ends = follow(first, COUNT, &mut |n, now| {
            with_word(values, now, (self.order)(n), budget, |state, word| self.step(*state, word, n, None))
        });
        ends.iter().map(|now| (known(&now.words), added(&now.state, start))).collect()
    }
    fn replay(&self, start: &[u32], words: &[u32], made: &mut Made) {
        let mut state = [start[0], start[1], start[2], start[3]];
        for n in 0..COUNT {
            state = self.step(state, words[(self.order)(n)], n, Some(made));
            made.result(&[state[1]]);
        }
    }
}
fn md5() -> FourWords<64> {
    FourWords {
        order: |n| [n, 5 * n + 1, 3 * n + 5, 7 * n][n / 16] % 16,
        turns: &[[7, 12, 17, 22], [5, 9, 14, 20], [4, 11, 16, 23], [6, 10, 15, 21]],
        functions: &[BOTH, OTHER, PARITY, |x, y, z| y ^ (x | !z)],
        constants: table_named("MD5").to_vec(),
        is_added: true,
    }
}
fn md4() -> FourWords<48> {
    const LAST: [usize; 16] = [0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15];
    FourWords {
        order: |n| [n % 16, (n % 4) * 4 + (n % 16 >> 2), LAST[n % 16]][n / 16],
        turns: &[[3, 7, 11, 19], [3, 5, 9, 13], [3, 9, 11, 15]],
        functions: &[BOTH, MOST_OF, PARITY],
        constants: (0..48).map(|n| [0, 0x5a827999, 0x6ed9eba1][n / 16]).collect(),
        is_added: false,
    }
}

/// SHA-1 and SHA-256: the block grows into a list of words, which have to be recorded as well.
trait Grown<const N: usize> {
    const COUNT: usize;
    const BEGIN: [u32; N];
    /// The constant of each step
    fn numbers(&self) -> Vec<u32>;
    fn word_at(&self, words: &[u32], n: usize, made: Option<&mut Made>) -> u32;
    fn apply(&self, state: &[u32; N], word: u32, n: usize, made: Option<&mut Made>) -> [u32; N];
    /// What a step has made
    fn results(&self, state: &[u32; N]) -> Vec<u32>;
}
struct Growing<const N: usize, G: Grown<N>>(G);
impl<const N: usize, G: Grown<N>> Blocks for Growing<N, G> {
    const STEPS: usize = G::COUNT;
    fn start(&self) -> Vec<u32> {
        G::BEGIN.to_vec()
    }
    fn constants(&self) -> Vec<u32> {
        self.0.numbers()
    }
    fn from(&self, values: &Values, start: &[u32], budget: &mut Budget) -> Vec<(Vec<u32>, Vec<u32>)> {
        let mut state = [0; N];
        state.copy_from_slice(start);
        let ends = follow((state, Vec::new()), G::COUNT, &mut |n, (state, words): &([u32; N], Vec<u32>)| {
            let one = (n >= 16).then(|| [self.0.word_at(words, n, None)]);
            let candidates = one.as_ref().map_or(&values.list[..], |word| &word[..]);
            if !budget.take(candidates.len()) || one.is_some_and(|[word]| !values.has(word)) {
                return Vec::new();
            }
            let after = candidates.iter().filter_map(|word| {
                let after = self.0.apply(state, *word, n, None);
                values.have(&self.0.results(&after)).then(|| (after, [&words[..], &[*word]].concat()))
            });
            after.collect()
        });
        ends.into_iter().map(|(state, words)| (words, added(&state, start))).collect()
    }
    fn replay(&self, start: &[u32], words: &[u32], made: &mut Made) {
        let mut state = [0; N];
        state.copy_from_slice(start);
        for (n, word) in words.iter().enumerate() {
            made.add(&[*word]);
            if n >= 16 {
                let word = self.0.word_at(words, n, Some(made));
                made.result(&[word]);
            }
            state = self.0.apply(&state, *word, n, Some(made));
            made.result(&self.0.results(&state));
        }
    }
}
struct Sha1;
const OF_SHA1: [u32; 4] = [0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xca62c1d6];
impl Grown<5> for Sha1 {
    const COUNT: usize = 80;
    const BEGIN: [u32; 5] = START;
    fn numbers(&self) -> Vec<u32> {
        OF_SHA1.to_vec()
    }
    fn word_at(&self, w: &[u32], n: usize, made: Option<&mut Made>) -> u32 {
        let parts = [w[n - 3], w[n - 8], w[n - 14], w[n - 16]];
        if let Some(made) = made {
            made.xor(&parts);
        }
        parts.iter().fold(0, |x, y| x ^ y).rotate_left(1)
    }
    fn apply(&self, &[a, b, c, d, e]: &[u32; 5], word: u32, n: usize, made: Option<&mut Made>) -> [u32; 5] {
        let mixed = [BOTH, PARITY, MOST_OF, PARITY][n / 20](b, c, d);
        let terms = [a.rotate_left(5), mixed, e, OF_SHA1[n / 20], word];
        if let Some(made) = made {
            made.sum(&terms);
            made.add(&[b.rotate_left(30)]);
        }
        [sum(&terms), a, b.rotate_left(30), c, d]
    }
    fn results(&self, state: &[u32; 5]) -> Vec<u32> {
        vec![state[0]]
    }
}
struct Sha256(&'static [u32]);
fn back(x: u32, by: &[u32]) -> u32 {
    by.iter().fold(0, |all, n| all ^ x.rotate_right(*n))
}
impl Grown<8> for Sha256 {
    const COUNT: usize = 64;
    const BEGIN: [u32; 8] =
        [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    fn numbers(&self) -> Vec<u32> {
        self.0.to_vec()
    }
    fn word_at(&self, w: &[u32], n: usize, made: Option<&mut Made>) -> u32 {
        let (p, q) = (w[n - 15], w[n - 2]);
        let terms = [back(p, &[7, 18]) ^ (p >> 3), w[n - 7], back(q, &[17, 19]) ^ (q >> 10), w[n - 16]];
        if let Some(made) = made {
            made.sum(&terms);
        }
        sum(&terms)
    }
    fn apply(&self, state: &[u32; 8], word: u32, n: usize, made: Option<&mut Made>) -> [u32; 8] {
        let &[a, b, c, d, e, f, g, h] = state;
        let terms = [h, back(e, &[6, 11, 25]), BOTH(e, f, g), self.0[n], word];
        let s = sum(&terms);
        let more = [s, back(a, &[2, 13, 22]), MOST_OF(a, b, c)];
        if let Some(made) = made {
            made.sum(&terms);
            made.sum(&more);
        }
        [sum(&more), a, b, c, d.wrapping_add(s), e, f, g]
    }
    fn results(&self, state: &[u32; 8]) -> Vec<u32> {
        vec![state[0], state[4]]
    }
}

/// RIPEMD: two lines of steps over the same words. The first one finds the words, the second one has to agree. The
/// shorter one with four words and four rounds leaves the last function out, at the end of one line and at the
/// beginning of the other.
struct Ripemd<const N: usize> {
    /// Which word each step takes, for both lines
    orders: [Vec<usize>; 2],
    constants: [&'static [u32]; 2],
}
const PERMUTED: [usize; 16] = [7, 4, 13, 1, 10, 6, 15, 3, 12, 0, 9, 5, 2, 14, 11, 8];
const BY_WORD: [[u32; 16]; 5] = [
    [11, 14, 15, 12, 5, 8, 7, 9, 11, 13, 14, 15, 6, 7, 9, 8],
    [12, 13, 11, 15, 6, 9, 9, 7, 12, 15, 11, 13, 7, 8, 7, 7],
    [13, 15, 14, 11, 7, 7, 6, 8, 13, 14, 13, 12, 5, 5, 6, 9],
    [14, 11, 12, 14, 8, 6, 5, 5, 15, 12, 15, 14, 9, 9, 8, 6],
    [15, 12, 13, 13, 9, 5, 8, 6, 14, 11, 12, 11, 8, 6, 5, 5],
];
const LINES: [[Mix; 5]; 2] = [[PARITY, BOTH, OR_NOT, OTHER, FIRST], [FIRST, OTHER, OR_NOT, BOTH, PARITY]];
impl<const N: usize> Ripemd<N> {
    fn new(constants: [&'static [u32]; 2]) -> Self {
        let order = |first: fn(usize) -> usize| {
            let mut all: Vec<usize> = (0..16).map(first).collect();
            for n in 0..(N - 1) * 16 {
                all.push(PERMUTED[all[n]]);
            }
            all
        };
        Self { orders: [order(|n| n), order(|n| (9 * n + 5) % 16)], constants }
    }
    fn step(&self, k: usize, state: &[u32; N], word: u32, n: usize, made: Option<&mut Made>) -> [u32; N] {
        let (round, is_long) = (n / 16, N == 5);
        let [a, b, c, d] = [state[0], state[1], state[2], state[3]];
        let mixed = LINES[k][if k == 1 && !is_long { round + 1 } else { round }](b, c, d);
        let terms = [a, mixed, word, self.constants[k][round]];
        let turned = sum(&terms).rotate_left(BY_WORD[round][self.orders[k][n]]);
        let mut next = *state;
        if is_long {
            let e = state[4];
            next.copy_from_slice(&[e, turned.wrapping_add(e), b, c.rotate_left(10), d]);
        } else {
            next.copy_from_slice(&[d, turned, b, c]);
        }
        if let Some(made) = made {
            made.sum(&terms);
            if is_long {
                made.add(&[turned, c.rotate_left(10)]);
            }
        }
        next
    }
    fn line(&self, values: &Values, k: usize, first: Now<N>, budget: &mut Budget) -> Vec<Now<N>> {
        follow(first, N * 16, &mut |n, now| {
            with_word(values, now, self.orders[k][n], budget, |state, word| self.step(k, state, word, n, None))
        })
    }
    /// What is added up at the end: one of the start, one of each line
    fn ends(start: &[u32], left: &[u32; N], right: &[u32; N]) -> Vec<[u32; 3]> {
        (0..N).map(|n| [start[(n + 1) % N], left[(n + 2) % N], right[(n + 3) % N]]).collect()
    }
}
impl<const N: usize> Blocks for Ripemd<N> {
    const STEPS: usize = N * 16;
    fn start(&self) -> Vec<u32> {
        START[..N].to_vec()
    }
    fn constants(&self) -> Vec<u32> {
        self.constants.concat().into_iter().filter(|n| *n != 0).collect()
    }
    fn from(&self, values: &Values, start: &[u32], budget: &mut Budget) -> Vec<(Vec<u32>, Vec<u32>)> {
        let mut state = [0; N];
        state.copy_from_slice(start);
        let mut out = Vec::new();
        for left in self.line(values, 0, Now { state, words: [None; 16] }, budget) {
            for right in self.line(values, 1, Now { state, words: left.words }, budget) {
                let next = Self::ends(start, &left.state, &right.state).iter().map(|terms| sum(terms)).collect();
                out.push((known(&left.words), next));
            }
        }
        out
    }
    fn replay(&self, start: &[u32], words: &[u32], made: &mut Made) {
        let [left, right] = [0, 1].map(|k| {
            let mut state = [0; N];
            state.copy_from_slice(start);
            for (n, at) in self.orders[k].iter().enumerate() {
                state = self.step(k, &state, words[*at], n, Some(made));
                made.result(&[state[1]]);
            }
            state
        });
        for terms in Self::ends(start, &left, &right) {
            made.sum(&terms);
        }
    }
}
fn ripemd<const N: usize>(values: &Values, constants: [&'static [u32]; 2]) -> Option<Found> {
    let found = every_block(values, &Ripemd::<N>::new(constants))?;
    Some(Found { compared: found.compared.replace(" of ", " of twice "), ..found })
}

// ---- Hashes over single letters or words. How long the text is does not belong to the algorithm.

/// Letters are smaller.
const UNITS: u32 = 0x10000;
const FEWEST: usize = 3;
/// What a step over one letter gives
struct Step {
    /// Whether all that it makes was recorded
    is_there: bool,
    next: u32,
    /// Nothing of the algorithm shows in it.
    is_plain: bool,
}
/// Follows `step(h, unit)` as long as it goes. `note(h, unit)` hears of every step that fits. Gives how many steps in a
/// row show something.
fn chain(values: &Values, start: u32, step: impl Fn(u32, u32) -> Step, mut note: impl FnMut(u32, u32)) -> usize {
    let units: Vec<u32> = values.list.iter().copied().filter(|v| *v < UNITS).collect();
    let mut budget = Budget(MOST);
    let mut longest = 0;
    let mut seen = HashSet::from([start]);
    let mut waiting = if values.has(start) { vec![(start, 0)] } else { Vec::new() };
    while !waiting.is_empty() && budget.take(units.len()) {
        let Some((h, length)) = waiting.pop() else { break };
        longest = longest.max(length);
        for unit in &units {
            let Step { is_there, next, is_plain } = step(h, *unit);
            if !is_there {
                continue;
            }
            note(h, *unit);
            if seen.insert(next) {
                waiting.push((next, length + usize::from(!is_plain)));
            }
        }
    }
    longest
}
const FNV: [u32; 2] = [0x811c9dc5, 0x1000193];
fn fnv(values: &Values, is_mixed_first: bool) -> Option<Found> {
    let words_of = |h: u32, c: u32| {
        let first = if is_mixed_first { h ^ c } else { h.wrapping_mul(FNV[1]) };
        [first, if is_mixed_first { first.wrapping_mul(FNV[1]) } else { first ^ c }]
    };
    let step = |h, c| {
        let words = words_of(h, c);
        Step { is_there: values.have(&words), next: words[1], is_plain: false }
    };
    let mut made = Made::default();
    let length = chain(values, FNV[0], step, |h, c| {
        made.product(if is_mixed_first { h ^ c } else { h }, FNV[1]);
        made.result(&words_of(h, c));
    });
    (length >= FEWEST).then(|| Found {
        compared: format!("{length} letters in a row"),
        made,
        // A sum of shifts counts as the product, see `held`.
        constants: vec![by(FNV[1])],
        unit: "letters",
        open: None,
        unseen: None,
    })
}
/// The register of a CRC after each byte. With a table only these are made, bit by bit also the ones between.
fn crc(values: &Values, polynomial: u32) -> Option<Found> {
    let mut made = Made::default();
    // A table can be made in the same run.
    let entries: Vec<u32> = (0..256).map(|n| crc_of(n, polynomial, &mut |x| made.add(&[x]))).collect();
    let mut is_ended = false;
    let step = |h: u32, byte: u32| {
        let next = crc_of(h ^ byte, polynomial, &mut |_| ());
        let is_byte = byte < 256 && (values.has(h ^ byte) || values.has((h ^ byte) & 255));
        // A zero shows no polynomial.
        Step { is_there: is_byte && values.has(next), next, is_plain: (h ^ byte) & 255 == 0 }
    };
    let length = chain(values, u32::MAX, step, |h, byte| {
        let c = crc_of(h ^ byte, polynomial, &mut |x| made.add(&[x]));
        made.add(&[h, h ^ byte, h >> 8, (h ^ byte) >> 8, entries[((h ^ byte) & 255) as usize], !c]);
        made.result(&[c]);
        is_ended |= values.has(!c);
    });
    (length >= FEWEST && is_ended).then(|| Found {
        compared: format!("{length} letters in a row"),
        made,
        constants: vec![Sign::With(Kind::XOR, polynomial)],
        unit: "times",
        open: None,
        unseen: None,
    })
}

const MURMUR: [u32; 3] = [0xcc9e2d51, 0x1b873593, 0xe6546b64];
struct Round {
    x: u32,
    mixed: u32,
    from: u32,
}
/// The rounds have to follow each other: all but those with the first number begin with what another one gave.
fn murmur3(values: &Values) -> Option<Found> {
    // The mixture of a word -> what is made for it, the word first
    let mut order: Vec<u32> = Vec::new();
    let mut words: HashMap<u32, Vec<u32>> = HashMap::new();
    for k in &values.list {
        let first = k.wrapping_mul(MURMUR[0]);
        let turned = first.rotate_left(15);
        let mixed = turned.wrapping_mul(MURMUR[1]);
        if *k != 0
            && values.have(&[first, turned, mixed])
            && words.insert(mixed, vec![*k, first, turned, mixed]).is_none()
        {
            order.push(mixed);
        }
    }
    // A word that is zero shows only in its round.
    if words.insert(0, vec![0]).is_none() {
        order.push(0);
    }
    let five = |x: u32| x.rotate_left(13).wrapping_mul(5);
    let after = |x: u32| five(x).wrapping_add(MURMUR[2]);
    let mut rounds = Vec::new();
    let mut budget = Budget(MOST);
    for x in values.list.iter().copied() {
        if x == 0 || !values.have(&[x, x.rotate_left(13), after(x)]) || !budget.take(words.len()) {
            continue;
        }
        for mixed in order.iter().copied() {
            let from = x ^ mixed;
            // The state itself is no word of a text.
            if values.has(from) && !(from == words[&mixed][0] && from > LARGE) {
                rounds.push(Round { x, mixed, from });
            }
        }
    }
    let given: HashSet<u32> = rounds.iter().map(|round| after(round.x)).collect();
    // With a word that is zero everything would be its own beginning.
    rounds.retain(|round| round.mixed != 0 || given.contains(&round.from));
    let starts: HashSet<u32> = rounds.iter().map(|round| round.from).filter(|h| !given.contains(h)).collect();
    if !rounds.iter().any(|round| round.mixed != 0) || starts.len() > 1 {
        return None;
    }
    let mut made = Made::default();
    let mut used = HashSet::from([0]);
    let add_word = |made: &mut Made, parts: &[u32]| {
        made.add(parts);
        made.product(parts[0], MURMUR[0]);
        if let Some(turned) = parts.get(2) {
            made.product(*turned, MURMUR[1]);
        }
    };
    for Round { x, mixed, from } in &rounds {
        used.insert(*mixed);
        add_word(&mut made, &words[mixed]);
        made.add(&[*from, *x, x.rotate_left(13), five(*x)]);
        made.result(&[after(*x)]);
    }
    // What is left at the end is mixed in without a round.
    let mut rests = vec![0];
    for mixed in &order {
        if !used.contains(mixed) && given.iter().any(|h| values.has(h ^ mixed)) {
            add_word(&mut made, &words[mixed]);
            rests.push(*mixed);
        }
    }
    let count = rounds.iter().map(|round| round.x).collect::<HashSet<_>>().len();
    let before: HashMap<u32, u32> = rounds.iter().map(|round| (after(round.x), round.from)).collect();
    let goes_on: HashSet<u32> = rounds.iter().map(|round| round.from).collect();
    let is_mixed_in = |last: u32| rests.iter().any(|rest| is_mixed(values, last ^ rest));
    let is_ended = |last: u32| {
        let (mut seen, mut h) = (HashSet::new(), last);
        while let Some(from) = before.get(&h).filter(|_| seen.insert(h)) {
            h = *from;
        }
        // Some copies make a round of each letter, not of four.
        let size = seen.len() as u32;
        let is_length = |n: u32| rests.iter().any(|rest| is_mixed(values, last ^ rest ^ n));
        is_length(size) || (0..4).any(|n| is_length(size * 4 + n))
    };
    let compared = if count > 1 { format!("{count} rounds") } else { "a round".into() };
    let left: Vec<u32> = before.keys().copied().filter(|h| !goes_on.contains(h) && !is_ended(*h)).collect();
    let lacks = if left.iter().all(|h| is_mixed_in(*h)) {
        "the final mix follows without the length"
    } else {
        "the final mix does not follow"
    };
    let open = (!left.is_empty()).then(|| format!("its calculation: {compared}, but {lacks}"));
    let constants = vec![plus(MURMUR[2]), by(MURMUR[0]), by(MURMUR[1])];
    Some(Found { compared, made, constants, unit: "rounds", open, unseen: None })
}
const FINAL: [u32; 2] = [0x85ebca6b, 0xc2b2ae35];
/// Whether the final mix of this number was recorded
fn is_mixed(values: &Values, h: u32) -> bool {
    let a = h ^ (h >> 16);
    values.have(&[h, a, a.wrapping_mul(FINAL[0])])
}
fn final_mix(values: &Values) -> Option<Found> {
    let mut made = Made::default();
    let mut is_shown = false; // A small number has nothing to shift: its first step shows nothing
    for h in values.list.iter().copied() {
        let a = h ^ (h >> 16);
        let b = a.wrapping_mul(FINAL[0]);
        let c = b ^ (b >> 13);
        let d = c.wrapping_mul(FINAL[1]);
        let end = d ^ (d >> 16);
        if h == 0 || !values.have(&[a, b, c, d, end]) {
            continue;
        }
        is_shown |= h > LARGE;
        made.add(&[h, a, c]);
        made.product(a, FINAL[0]);
        made.product(c, FINAL[1]);
        made.result(&[b, d, end]);
    }
    let constants = FINAL.map(by).to_vec();
    let compared = "a whole one".into();
    is_shown.then_some(Found { compared, made, constants, unit: "times", open: None, unseen: None })
}

// ---- Ciphers over two words with a key of four

const DELTA: u32 = 0x9e3779b9;
const HALVES: usize = 64;
type Key = [Option<u32>; 4];
#[derive(Clone)]
struct State {
    v: [u32; 2],
    key: Key,
    sum: u32,
}
struct Cipher<'a> {
    values: &'a Values,
    is_x: bool,
}
impl Cipher<'_> {
    /// All words of the key that give together with something another recorded number
    fn partners(&self, known: Option<u32>, join: impl Fn(u32) -> u32) -> Vec<u32> {
        let one = known.map(|k| [k]);
        let all = one.as_ref().map_or(&self.values.list[..], |k| &k[..]);
        all.iter().copied().filter(|k| self.values.has(join(*k))).collect()
    }
    /// What one word is mixed to, with the key as far as it is known then
    fn mix(&self, x: u32, key: &Key, sum: u32, at: usize) -> Vec<(u32, Key)> {
        let values = self.values;
        let mut out = Vec::new();
        if self.is_x {
            let mixed = ((x << 4) ^ (x >> 5)).wrapping_add(x);
            if values.has(mixed) {
                for k in self.partners(key[at], |n| sum.wrapping_add(n)) {
                    let mut key = *key;
                    key[at] = Some(k);
                    out.push((mixed ^ sum.wrapping_add(k), key));
                }
            }
            return out;
        }
        let (left, right, middle) = (x << 4, x >> 5, x.wrapping_add(sum));
        if !values.have(&[left, right, middle]) {
            return out;
        }
        let rights = self.partners(key[at + 1], |k| right.wrapping_add(k));
        for p in self.partners(key[at], |k| left.wrapping_add(k)) {
            for q in rights.iter().copied() {
                let (a, b) = (left.wrapping_add(p), right.wrapping_add(q));
                // Three words are joined, in whatever order.
                let term = a ^ middle ^ b;
                if values.has(term) && [a ^ middle, b ^ middle, a ^ b].iter().any(|x| values.has(*x)) {
                    let mut key = *key;
                    (key[at], key[at + 1]) = (Some(p), Some(q));
                    out.push((term, key));
                }
            }
        }
        out
    }
    /// Which word of the key half a round takes
    fn place(&self, sum: u32, n: usize) -> usize {
        match (self.is_x, n % 2 == 0) {
            (true, true) => (sum & 3) as usize,
            (true, false) => (sum >> 11 & 3) as usize,
            (false, true) => 0,
            (false, false) => 2,
        }
    }
    fn sum_at(&self, n: usize, sum: u32) -> u32 {
        if (n % 2 == 0) == self.is_x {
            sum
        } else {
            sum.wrapping_add(DELTA)
        }
    }
    fn next(&self, n: usize, now: &State) -> Vec<State> {
        let sum = self.sum_at(n, now.sum);
        if !self.values.has(sum) {
            return Vec::new();
        }
        let grows = n % 2;
        let after =
            self.mix(now.v[1 - grows], &now.key, sum, self.place(sum, n)).into_iter().filter_map(|(term, key)| {
                let mut v = now.v;
                v[grows] = v[grows].wrapping_add(term);
                self.values.has(v[grows]).then_some(State { v, key, sum })
            });
        after.collect()
    }
    fn replay(&self, mut v: [u32; 2], key: &Key, made: &mut Made, words: &mut HashSet<u32>) {
        let mut sum = 0;
        made.add(&[v[0], v[1], 0]);
        made.add(&key.iter().flatten().copied().collect::<Vec<_>>());
        for n in 0..HALVES {
            sum = if n > 0 { self.sum_at(n, sum) } else { self.first() };
            let (grows, x, at) = (n % 2, v[1 - n % 2], self.place(sum, n));
            let (left, right) = (x << 4, x >> 5);
            let word = |at: usize| key[at].unwrap_or(0);
            made.add(&[sum, sum.wrapping_add(DELTA), left, right]);
            let term = if self.is_x {
                let mixed = (left ^ right).wrapping_add(x);
                let by = sum.wrapping_add(word(at));
                made.add(&[left ^ right, mixed, by, mixed ^ by]);
                mixed ^ by
            } else {
                let parts = [left.wrapping_add(word(at)), x.wrapping_add(sum), right.wrapping_add(word(at + 1))];
                made.xor(&parts);
                parts[0] ^ parts[1] ^ parts[2]
            };
            v[grows] = v[grows].wrapping_add(term);
            made.result(&[v[grows]]);
            words.insert(v[grows]);
        }
    }
    /// The sum in the first half of a round
    fn first(&self) -> u32 {
        if self.is_x {
            0
        } else {
            DELTA
        }
    }
    fn find(&self) -> Option<Found> {
        let (values, sum) = (self.values, self.first());
        if !(1..33).all(|n| values.has(DELTA.wrapping_mul(n))) {
            return None;
        }
        let shifted: Vec<u32> = values.list.iter().copied().filter(|b| values.have(&[b << 4, b >> 5])).collect();
        // What a word grows to is mixed in the next half round, so only words whose mixture was recorded can come out.
        let mixed: Vec<u32> = if self.is_x {
            values.list.iter().copied().filter(|x| values.has((x << 4 ^ x >> 5).wrapping_add(*x))).collect()
        } else {
            shifted.clone()
        };
        let mut made = Made::default();
        let mut keys: Vec<Key> = Vec::new();
        let mut blocks = 0;
        let mut starts: HashSet<u32> = HashSet::new();
        let mut words: HashSet<u32> = HashSet::new(); // What the blocks that were found have in their rounds
                                                      // Each time for one key more. A block with another key leaves the words of its rounds over.
        loop {
            let before = keys.len();
            let old = keys.clone();
            let is_other = |b: &&u32| !words.contains(b) && !starts.contains(b);
            if before > 0 && shifted.iter().filter(is_other).count() < HALVES / 2 {
                break;
            }
            // The same words can be the beginning with both keys.
            let left: Vec<u32> = shifted.iter().copied().filter(|b| !words.contains(b) || starts.contains(b)).collect();
            let mut seen: HashSet<[u32; 2]> = HashSet::new();
            let mut known: Option<Key> = None; // The key of its first block: the others are found faster with it
            let mut budget = Budget(MOST / 4);
            for b in left {
                // That there is another key is known here, and each beginning of a block that was found costs as much.
                if before > 0 {
                    budget = Budget(MOST / 4);
                }
                for (term, key) in self.mix(b, &known.unwrap_or_default(), sum, 0) {
                    if !budget.take(mixed.len()) {
                        break;
                    }
                    for after in mixed.iter().copied() {
                        let a = after.wrapping_sub(term);
                        if !values.has(a) || seen.contains(&[a, b]) {
                            continue;
                        }
                        let begins = State { v: [after, b], key, sum };
                        for end in follow(begins, HALVES - 1, &mut |n, state| self.next(n + 1, state)) {
                            // One round more is another cipher. Its last 32 rounds can look like whole ones when the
                            // key is zero.
                            if !self.next(HALVES, &end).is_empty() {
                                return None;
                            }
                            if old.contains(&end.key) {
                                continue;
                            }
                            seen.insert([a, b]);
                            starts.insert(b);
                            known = known.or(Some(end.key));
                            keys.push(end.key);
                            self.replay([a, b], &end.key, &mut made, &mut words);
                        }
                    }
                }
            }
            blocks += seen.len();
            if keys.len() == before {
                break;
            }
        }
        let compared = match blocks {
            0 => return None,
            1 => "32 rounds".into(),
            count => format!("{count} blocks of 32 rounds"),
        };
        let keys: Vec<Vec<Option<u32>>> = keys.iter().map(|key| key.to_vec()).collect();
        let (open, unseen) = hidden_order(&keys, "its key");
        Some(Found { compared, made, constants: vec![plus(DELTA)], unit: "rounds", open, unseen })
    }
}

const ROUNDS: [u32; 5] = [0, 0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xa953fd4e];
const PARALLEL: [u32; 5] = [0x50a28be6, 0x5c4dd124, 0x6d703ef3, 0x7a6d76e9, 0];
const PARALLEL_SHORT: [u32; 4] = [0x50a28be6, 0x5c4dd124, 0x6d703ef3, 0];
/// What of the algorithm was found among the recorded numbers. Nothing for one that is not known here
fn run_of(name: &str, values: &Values) -> Option<Option<Found>> {
    Some(match name {
        "MD4" => every_block(values, &md4()),
        "MD5" => every_block(values, &md5()),
        "SHA-1" => every_block(values, &Growing(Sha1)),
        "SHA-256" => every_block(values, &Growing(Sha256(table_named("SHA-256")))),
        "RIPEMD-160" => ripemd::<5>(values, [&ROUNDS, &PARALLEL]),
        "RIPEMD-128" => ripemd::<4>(values, [&ROUNDS[..4], &PARALLEL_SHORT]),
        "FNV-1a, 32 bit" => fnv(values, true),
        "FNV-1, 32 bit" => fnv(values, false),
        "MurmurHash3, 32 bit" => murmur3(values),
        "MurmurHash3, final mix" => final_mix(values),
        "CRC-32, polynomial 0xedb88320" => crc(values, 0xedb88320),
        "CRC-32C, polynomial 0x82f63b78" => crc(values, 0x82f63b78),
        "TEA" => Cipher { values, is_x: false }.find(),
        "XTEA" => Cipher { values, is_x: true }.find(),
        _ => return None,
    })
}
/// What stands around the calculation and is no part of it, so nothing is known about it
fn around(name: &str) -> &'static str {
    if ["MD", "SHA", "RIPEMD"].iter().any(|kind| name.starts_with(kind)) {
        "how a text becomes the words of a block, and what is done with the result"
    } else if name.starts_with("TEA") || name.starts_with("XTEA") {
        "where its words and its key come from, and what is done with the result"
    } else if name.starts_with("Murmur") && name.ends_with("mix") {
        "the number it is given, and what is done with the result"
    } else if name.starts_with("Murmur") {
        "the number it begins with, where its words come from, and what is done with the result"
    } else {
        "where its letters come from, and what is done with the result"
    }
}

/// How often a line of a calculation gave a word of it
#[derive(Clone, Copy)]
struct Fit {
    fits: usize,
    ran: usize,
    is_constant: bool,
}
impl Fit {
    fn share(self) -> f64 {
        self.fits as f64 / self.ran as f64
    }
}
/// The line of a calculation that gave something else at some time. A line with a constant of the algorithm may never
/// do so, and for each result there has to be a line that never did. Other lines give a right word by accident:
/// `b & c` can be the same as `b`.
fn wrong_line(run: &Run, Found { made, constants, .. }: &Found) -> Option<Fit> {
    let known: HashSet<Line> =
        constants.iter().filter_map(|sign| run.with_constant.get(sign)).flatten().copied().collect();
    let mut wrong: Vec<Fit> = Vec::new();
    // Result -> the line that gives it and was right most often
    let mut best: Vec<(u32, Fit)> = Vec::new();
    let mut place: HashMap<u32, usize> = HashMap::new();
    for (line, times) in &run.lines {
        if known.contains(line) {
            let fits = times.iter().filter(|list| list.iter().any(|x| made.words.contains(x))).count();
            let fit = Fit { fits, ran: times.len(), is_constant: true };
            if fits < fit.ran {
                wrong.push(fit);
            }
            see_results(&mut best, &mut place, made, fit, times.iter().flatten());
        }
        let most = times.iter().map(Vec::len).max().unwrap_or(0);
        for n in 0..most {
            let results = || times.iter().filter_map(|list| list.get(n));
            let fits = results().filter(|x| made.words.contains(x)).count();
            let fit = Fit { fits, ran: results().count(), is_constant: false };
            see_results(&mut best, &mut place, made, fit, results());
        }
    }
    let least = |all: &mut dyn Iterator<Item = Fit>| all.reduce(|a, b| if b.share() < a.share() { b } else { a });
    let other = &mut best.iter().map(|(_, fit)| *fit).filter(|fit| fit.fits < fit.ran);
    least(&mut wrong.into_iter()).or_else(|| least(other))
}
fn see_results<'a>(
    best: &mut Vec<(u32, Fit)>,
    place: &mut HashMap<u32, usize>,
    made: &Made,
    fit: Fit,
    results: impl Iterator<Item = &'a u32>,
) {
    for x in results.filter(|x| made.results.contains(x)) {
        let n = *place.entry(*x).or_insert(best.len());
        if n == best.len() {
            best.push((*x, fit));
        } else if fit.share() > best[n].1.share() {
            best[n].1 = fit;
        }
    }
}

/// What a recorded run says about an algorithm
#[derive(Clone, Debug, Default)]
pub struct Compared {
    /// What was found whole, if it was
    pub compared: Option<String>,
    /// What is open
    pub not_compared: Vec<String>,
}
/// Compares the calculation of one algorithm.
pub fn compare_run(name: &str, run: &Run) -> Compared {
    let open = |why: &str| Compared { compared: None, not_compared: vec![format!("its calculation{why}")] };
    if run.values.list.is_empty() {
        return open(", as there is no recorded run of it");
    }
    let Some(found) = run_of(name, &run.values) else {
        return open(", as C1 has no copy of this one to compare with");
    };
    let Some(found) = found else { return open(": the recorded numbers are not those of a whole one") };
    if run.lines.is_empty() {
        return open(": how often its rounds ran is not known");
    }
    if let Some(worst) = wrong_line(run, &found) {
        let what = match found.unit {
            _ if !worst.is_constant => "results of one of its lines",
            "times" => "times that it ran",
            unit => unit,
        };
        let Fit { fits, ran, .. } = worst;
        return open(&format!(": only {fits} of {ran} {what} in the recording are those of the standard"));
    }
    if let Some(why) = found.open {
        return Compared { compared: None, not_compared: vec![why] };
    }
    let not_compared = [Some(around(name).into()), found.unseen].into_iter().flatten().collect();
    Compared { compared: Some(found.compared), not_compared }
}
