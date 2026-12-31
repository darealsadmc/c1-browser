//! What `algorithms` knows: hashes, ciphers and generators with their constants, and tables. Constants that follow from
//! a rule are calculated, so that none of them can be written down wrong. The same as src/algorithm-list.js.

use crate::formula::kind::Kind;
use std::sync::OnceLock;

/// What a function does with a number, or does at all
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Sign {
    Number(u32),
    /// The operator has this number at one side, at the right one if it matters.
    With(Kind, u32),
    Does(Kind),
    /// A word is turned to the left by so many bits.
    Turn(u32),
}
impl Sign {
    /// The number of it, but not a distance by which a word is turned
    pub fn number(self) -> Option<u32> {
        if let Sign::Number(n) | Sign::With(_, n) = self { Some(n) } else { None }
    }
    pub fn text(self) -> String {
        match self {
            Sign::Number(n) => hex(n),
            Sign::With(kind, n) => format!("{} {}", kind.name(), hex(n)),
            Sign::Does(Kind::CHAR) => "charCodeAt".into(),
            Sign::Does(kind) => kind.name().into(),
            Sign::Turn(n) => format!("turn by {n}"),
        }
    }
}
pub fn hex(n: u32) -> String {
    if n > 255 { format!("{n:#x}") } else { n.to_string() }
}

/// One sign, or one of several that mean the same
pub type Need = &'static [Sign];

pub struct Known {
    pub name: &'static str,
    pub needs: &'static [Need],
    /// One of several spellings, in which more is needed
    pub any: &'static [&'static [Need]],
    pub never: &'static [Sign],
    /// What has to be an operand of what: the first one of the second
    pub order: Option<Order>,
    /// Without the whole shape it says nothing.
    pub is_weak: bool,
}
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Order {
    /// Mixed with ^ and then multiplied
    MixedFirst,
    MultipliedFirst,
}

const fn n(n: u32) -> Sign {
    Sign::Number(n)
}
const fn mul(n: u32) -> Sign {
    Sign::With(Kind::MULTIPLY, n)
}
const fn add(n: u32) -> Sign {
    Sign::With(Kind::ADD, n)
}
const fn left(n: u32) -> Sign {
    Sign::With(Kind::LEFT, n)
}
const fn right(n: u32) -> Sign {
    Sign::With(Kind::UNSIGNED, n)
}
const fn and(n: u32) -> Sign {
    Sign::With(Kind::AND, n)
}
const fn xor(n: u32) -> Sign {
    Sign::With(Kind::XOR, n)
}
const fn less(n: u32) -> Sign {
    Sign::With(Kind::SUBTRACT, n)
}
const XOR: Sign = Sign::Does(Kind::XOR);
const MINUS: Sign = Sign::Does(Kind::SUBTRACT);
const LETTER: Sign = Sign::Does(Kind::CHAR);
/// Added in one version, subtracted in the other, or counted down from its multiple
const DELTA: Need = &[add(0x9e3779b9), less(0x9e3779b9), add(0x61c88647), less(0x61c88647)];
const BY_FNV: &[&[Need]] = &[&[&[mul(0x1000193)]], &[&[left(1)], &[left(4)], &[left(7)], &[left(8)], &[left(24)]]];

const fn known(name: &'static str, needs: &'static [Need]) -> Known {
    Known { name, needs, any: &[], never: &[], order: None, is_weak: false }
}
const fn weak(name: &'static str, needs: &'static [Need], any: &'static [&'static [Need]]) -> Known {
    Known { any, is_weak: true, ..known(name, needs) }
}
pub const KNOWN: &[Known] = &[
    Known { any: BY_FNV, order: Some(Order::MixedFirst), ..known("FNV-1a, 32 bit", &[&[n(0x811c9dc5)]]) },
    Known { any: BY_FNV, order: Some(Order::MultipliedFirst), ..known("FNV-1, 32 bit", &[&[n(0x811c9dc5)]]) },
    known(
        "MurmurHash3, 32 bit",
        &[&[mul(0xcc9e2d51)], &[mul(0x1b873593)], &[add(0xe6546b64)], &[mul(5)], &[left(15)], &[left(13)]],
    ),
    known("MurmurHash3, final mix", &[&[mul(0x85ebca6b)], &[mul(0xc2b2ae35)], &[right(16)], &[right(13)]]),
    known("MurmurHash2", &[&[mul(0x5bd1e995)], &[right(24)], &[right(13)], &[right(15)]]),
    known(
        "xxHash32",
        &[&[mul(0x9e3779b1)], &[mul(0x85ebca77)], &[mul(0xc2b2ae3d)], &[mul(0x27d4eb2f)], &[n(0x165667b1)]],
    ),
    known(
        "cyrb53",
        &[
            &[n(0xdeadbeef)],
            &[n(0x41c6ce57)],
            &[mul(0x9e3779b1)],
            &[mul(0x5f356495)],
            &[mul(0x85ebca6b)],
            &[mul(0xc2b2ae35)],
        ],
    ),
    weak("djb2", &[&[n(5381)]], &[&[&[mul(33)]], &[&[left(5)]]]),
    weak("sdbm", &[], &[&[&[mul(65599)]], &[&[left(6)], &[left(16)], &[MINUS]]]),
    weak("Java hashCode", &[&[LETTER]], &[&[&[mul(31)]], &[&[left(5)], &[MINUS]]]),
    Known { never: &[and(3), right(3)], ..known("TEA", &[DELTA, &[left(4)], &[right(5)], &[XOR]]) },
    known("XTEA", &[DELTA, &[left(4)], &[right(5)], &[right(11)], &[and(3)]]),
    known("XXTEA", &[DELTA, &[right(5)], &[left(2)], &[right(3)], &[left(4)], &[and(3)]]),
    known("CRC-32, polynomial 0xedb88320", &[&[xor(0xedb88320)], &[right(1)], &[and(1)]]),
    known("CRC-32C, polynomial 0x82f63b78", &[&[xor(0x82f63b78)], &[right(1)], &[and(1)]]),
    known("Adler-32", &[&[Sign::With(Kind::REMAINDER, 65521)], &[left(16)]]),
    known("ChaCha or Salsa20", &[&[n(0x61707865)], &[n(0x3320646e)], &[n(0x79622d32)], &[n(0x6b206574)]]),
    known("mulberry32", &[&[add(0x6d2b79f5)], &[right(15)], &[right(7)], &[right(14)]]),
    weak("xorshift32", &[&[left(13)], &[right(17)], &[left(5)], &[XOR]], &[]),
    known(
        "Mersenne Twister",
        &[
            &[n(0x9908b0df)],
            &[n(0x9d2c5680)],
            &[n(0xefc60000)],
            &[right(11)],
            &[left(7)],
            &[left(15)],
            &[right(18)],
        ],
    ),
    Known {
        any: &[
            &[&[mul(1103515245)], &[add(12345)]],
            &[&[mul(1664525)], &[add(1013904223)]],
            &[&[mul(16807)]],
            &[&[mul(48271)]],
        ],
        ..known("a linear congruential generator", &[])
    },
];

// ---- Tables

pub struct Table {
    pub name: &'static str,
    pub values: Vec<u32>,
}
/// What stands in a table is known by calculation, so none has to be written down here.
pub fn tables() -> &'static [Table] {
    static ALL: OnceLock<Vec<Table>> = OnceLock::new();
    ALL.get_or_init(|| {
        let cubes: Vec<u64> = primes(80).into_iter().map(|p| fraction(p, 3)).collect();
        let (upper, lower) = (|x: &u64| (x >> 32) as u32, |x: &u64| *x as u32);
        let sbox = sbox();
        let mut inverse = vec![0; 256];
        for (n, v) in sbox.iter().enumerate() {
            inverse[*v as usize] = n as u32;
        }
        let sine = |n: u32| (f64::from(n).sin().abs() * 4_294_967_296.0) as u32;
        let table = |name, values| Table { name, values };
        vec![
            table("CRC-32 table", crc_table(0xedb88320)),
            table("CRC-32C table", crc_table(0x82f63b78)),
            table("AES S-box", sbox),
            table("AES inverse S-box", inverse),
            table("MD5", (1..=64).map(sine).collect()),
            table("SHA-256", cubes[..64].iter().map(upper).collect()),
            table("SHA-512", cubes.iter().flat_map(|x| [upper(x), lower(x)]).collect()),
            table("SHA-512, upper halves", cubes.iter().map(upper).collect()),
            table("SHA-512, lower halves", cubes.iter().map(lower).collect()),
        ]
    })
}
pub fn table_named(name: &str) -> &'static [u32] {
    tables().iter().find(|table| table.name == name).map_or(&[], |table| &table.values)
}
/// What one byte of a CRC becomes, bit by bit
pub fn crc_of(x: u32, polynomial: u32, note: &mut dyn FnMut(u32)) -> u32 {
    let mut c = x;
    for _ in 0..8 {
        note(c >> 1);
        c = if c & 1 == 1 { (c >> 1) ^ polynomial } else { c >> 1 };
        note(c);
    }
    c
}
fn crc_table(polynomial: u32) -> Vec<u32> {
    (0..256).map(|n| crc_of(n, polynomial, &mut |_| ())).collect()
}
fn sbox() -> Vec<u32> {
    let mut table = vec![0; 256];
    let (mut p, mut q) = (1u8, 1u8);
    loop {
        p = p ^ (p << 1) ^ if p & 128 != 0 { 0x1b } else { 0 };
        q ^= q << 1;
        q ^= q << 2;
        q ^= q << 4;
        if q & 128 != 0 {
            q ^= 9;
        }
        let turned = (1..5).fold(q, |all, n| all ^ q.rotate_left(n));
        table[usize::from(p)] = u32::from(turned ^ 0x63);
        if p == 1 {
            break;
        }
    }
    table[0] = 0x63;
    table
}
fn primes(count: usize) -> Vec<u32> {
    let mut all: Vec<u32> = Vec::new();
    let mut n = 2;
    while all.len() < count {
        if all.iter().all(|p| n % p != 0) {
            all.push(n);
        }
        n += 1;
    }
    all
}
/// Large whole numbers, the lowest 32 bits first
type Wide = [u32; 12];
fn product(a: &Wide, b: &Wide) -> Wide {
    let mut out = [0; 12];
    for (n, x) in a.iter().enumerate() {
        let mut more = 0;
        for (k, y) in b.iter().enumerate().take(12 - n) {
            let sum = u64::from(*x) * u64::from(*y) + u64::from(out[n + k]) + more;
            out[n + k] = sum as u32;
            more = sum >> 32;
        }
    }
    out
}
/// The first 64 bits behind the point of a root: `x` is the largest number whose power is at most prime * 2^(64 power).
fn fraction(prime: u32, power: usize) -> u64 {
    let mut wanted = [0; 12];
    wanted[power * 2] = prime;
    let mut root = 0u128;
    for bit in (0..70).rev() {
        let next = root | 1 << bit;
        let mut x = [0; 12];
        for (n, part) in x.iter_mut().enumerate().take(4) {
            *part = (next >> (32 * n)) as u32;
        }
        let all = (1..power).fold(x, |all, _| product(&all, &x));
        if all.iter().rev().le(wanted.iter().rev()) {
            root = next;
        }
    }
    root as u64
}

// ---- Families

/// A hash that begins with the numbers of its family
#[derive(Default)]
pub struct Member {
    pub name: &'static str,
    /// Every constant that it has besides those of the beginning
    pub all: Vec<u32>,
    pub table: Option<&'static str>,
    /// What it does with small numbers
    pub uses: Vec<Sign>,
    /// All distances by which it turns a word to the left
    pub turns: Vec<u32>,
    /// How a list can hold these
    pub orders: Vec<Vec<u32>>,
}
pub struct Family {
    pub start: Vec<u32>,
    /// So many of these have to be there.
    pub least: usize,
    /// The best known ones come first.
    pub members: Vec<Member>,
}
const ROUNDS: [u32; 3] = [0x5a827999, 0x6ed9eba1, 0x8f1bbcdc];
const PARALLEL: [u32; 3] = [0x50a28be6, 0x5c4dd124, 0x6d703ef3];
const RIPEMD_TURNS: [u32; 10] = [5, 6, 7, 8, 9, 11, 12, 13, 14, 15];
/// For each of the four rounds of MD5. A list holds them once, or for each of the 64 steps, or one round alone.
const MD5_TURNS: [[u32; 4]; 4] = [[7, 12, 17, 22], [5, 9, 14, 20], [4, 11, 16, 23], [6, 10, 15, 21]];

pub fn families() -> &'static [Family] {
    static ALL: OnceLock<Vec<Family>> = OnceLock::new();
    ALL.get_or_init(|| {
        let roots: Vec<u64> = primes(8).into_iter().map(|p| fraction(p, 2)).collect();
        let uppers: Vec<u32> = roots.iter().map(|x| (x >> 32) as u32).collect();
        let each_step = MD5_TURNS.iter().flat_map(|round| [round; 4]).flatten().copied().collect();
        let mut orders = vec![MD5_TURNS.concat(), each_step];
        orders.extend(MD5_TURNS.iter().map(|round| round.to_vec()));
        let member = |name| Member { name, ..Member::default() };
        vec![
            Family {
                start: vec![0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476],
                least: 2,
                members: vec![
                    Member { table: Some("MD5"), turns: MD5_TURNS.concat(), orders, ..member("MD5") },
                    // SHA-0 differs only in that it does not turn the words by one.
                    Member {
                        all: [&[0xc3d2e1f0], &ROUNDS[..], &[0xca62c1d6]].concat(),
                        turns: vec![1, 5, 30],
                        ..member("SHA-1")
                    },
                    Member {
                        all: [&[0xc3d2e1f0], &ROUNDS[..], &[0xa953fd4e], &PARALLEL, &[0x7a6d76e9]].concat(),
                        turns: [&RIPEMD_TURNS[..], &[10]].concat(),
                        ..member("RIPEMD-160")
                    },
                    Member { all: ROUNDS[..2].to_vec(), turns: vec![3, 7, 11, 19, 5, 9, 13, 15], ..member("MD4") },
                    Member {
                        all: [ROUNDS, PARALLEL].concat(),
                        turns: RIPEMD_TURNS.to_vec(),
                        ..member("RIPEMD-128")
                    },
                ],
            },
            Family {
                start: roots.iter().flat_map(|x| [(x >> 32) as u32, *x as u32]).collect(),
                least: 12, // The upper halves alone are those of the next family
                members: vec![
                    Member { table: Some("SHA-512"), ..member("SHA-512") },
                    Member { uses: vec![left(1), right(24), right(16)], ..member("BLAKE2b") },
                ],
            },
            Family {
                start: uppers,
                least: 4,
                members: vec![
                    Member {
                        table: Some("SHA-256"),
                        uses: vec![right(3), right(10)],
                        turns: [2, 13, 22, 6, 11, 25, 7, 18, 17, 19].map(|right| 32 - right).to_vec(),
                        ..member("SHA-256")
                    },
                    Member { turns: vec![16, 20, 24, 25], ..member("BLAKE2s or BLAKE3") },
                ],
            },
        ]
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    // As the standards print them.
    #[test]
    fn tables_and_beginnings_are_those_of_the_standards() {
        let first = |name: &str| table_named(name)[..3].to_vec();
        assert_eq!(first("CRC-32 table"), [0, 0x77073096, 0xee0e612c]);
        assert_eq!(first("AES S-box"), [0x63, 0x7c, 0x77]);
        assert_eq!(first("AES inverse S-box"), [0x52, 0x09, 0x6a]);
        assert_eq!(first("MD5"), [0xd76aa478, 0xe8c7b756, 0x242070db]);
        assert_eq!(first("SHA-256"), [0x428a2f98, 0x71374491, 0xb5c0fbcf]);
        assert_eq!(first("SHA-512"), [0x428a2f98, 0xd728ae22, 0x71374491]);
        assert_eq!(table_named("SHA-512")[158..], [0x6c44198c, 0x4a475817]);
        assert_eq!(families()[2].start[7], 0x5be0cd19);
        assert_eq!(families()[1].start[..2], [0x6a09e667, 0xf3bcc908]);
    }
}
