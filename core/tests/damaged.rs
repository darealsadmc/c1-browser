//! Whatever is in a recording, it is read or refused with a reason. Nothing panics, nothing goes on forever, and nothing
//! asks for all memory. With C1_DAMAGE set to a folder, its files `tables` and `steps` are damaged instead of the small
//! program below, C1_TIMES times.

use c1_core::fault::Fault;
use c1_core::index;
use std::{env, fs, path::Path};

const SIZE: usize = 9;
struct Table(Vec<u8>);
impl Table {
    fn numbers(&mut self, all: &[i32]) -> &mut Self {
        all.iter().for_each(|n| self.0.extend(n.to_le_bytes()));
        self
    }
    fn bytes(&mut self, all: &[u8]) -> &mut Self {
        self.0.extend(all);
        self
    }
}
/// r0 = 3; do { r1 = r1 + r1; r0 = r0 - 1 } while (r0); return r1
fn tables(first: &[u16]) -> Vec<u8> {
    let mut all = Table(Vec::new());
    all.numbers(&[0x3154_3143, 1, 7, SIZE as i32, 2]);
    all.bytes(&[4, 2, 1, 7, 2, 1, 8, 2, 0]); // number, store, load, calculate, store, load, with number, store, jump
    all.bytes(&[0, 0, 16, 0, 0, 0, 0, 0, 2]); // Where the loop begins, and the jump
    all.bytes(&[0, 0, 0, 0, 0, 0, 0, 0, 3]); // If it is true
    all.numbers(&[1, 2, 3, 4, 5, 6, 7, 8, 9]);
    all.numbers(&[3, 0, 1, 0, 1, 0, 1, 0, 0]); // x
    all.numbers(&[0, 0, 0, 1, 0, 0, 1, 0, 0]); // y
    all.numbers(&[0; SIZE]);
    all.numbers(&[2, -1, 1]); // `this` has no register, the first parameter is r1
    all.numbers(&[0, 1]).bytes(&[5]).numbers(&[2]).bytes(&[b'a', 0, b'b', 0]); // No lists, one constant
    all.numbers(&[1, first.len() as i32]);
    first.iter().for_each(|unit| all.0.extend(unit.to_le_bytes()));
    all.numbers(&[0]);
    all.0
}
fn trace(rounds: usize) -> Vec<u8> {
    let mut all = vec![3, 1, 0, 2, 2, b'h', b'i']; // Text 0 is "hi"
    all.extend([1, 7, 2, 0, 6, 0]); // Function 7 with undefined and text 0
    all.extend([0, 0]);
    for round in 0..rounds {
        // From behind the jump, seven back to where the loop begins
        all.push(if round > 0 { (2 * 7 - 1) * 8 } else { 0 });
        all.extend([0; 6]);
    }
    all
}
/// Numbers that look random and are the same each time.
struct Dice(u64);
impl Dice {
    fn below(&mut self, most: usize) -> usize {
        self.0 = self.0.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        ((self.0 >> 33) as usize) % most.max(1)
    }
    fn damages(&mut self, bytes: &mut Vec<u8>) {
        for _ in 0..1 + self.below(4) {
            let at = self.below(bytes.len());
            match self.below(6) {
                0 => bytes.truncate(at),
                1 | 2 if !bytes.is_empty() => bytes[at] = self.below(256) as u8,
                3 if !bytes.is_empty() => bytes[at] = [0, 1, 127, 128, 255][self.below(5)],
                4 => drop(bytes.drain(at..bytes.len().min(at + 1 + self.below(9)))),
                _ => {
                    let more = bytes[at..bytes.len().min(at + self.below(40))].to_vec();
                    bytes.splice(at..at, more);
                }
            }
        }
    }
}

#[test]
fn what_is_whole_is_read() {
    let out = index(&tables(&[]), &trace(3), false).unwrap();
    assert_eq!(out[..4], [23, 0, 0, 0], "steps");
    assert_eq!(out[24..28], [2, 0, 0, 0], "jumps that went where the values say");
    assert_eq!(out[32..36], [0, 0, 0, 0], "odd");
}

#[test]
fn whatever_is_damaged_is_read_or_refused() {
    let times = env::var("C1_TIMES").ok().and_then(|n| n.parse().ok()).unwrap_or(30_000);
    let (good, steps) = match env::var("C1_DAMAGE") {
        Ok(folder) => {
            let read = |name| fs::read(Path::new(&folder).join(name)).unwrap();
            (read("tables"), read("steps"))
        }
        Err(_) => (tables(&[b'h' as u16; 1100]), trace(5)),
    };
    let mut dice = Dice(times as u64);
    let (mut read, mut refused) = (0, 0);
    for n in 0..times {
        let (mut a, mut b) = (good.clone(), steps.clone());
        if n % 3 > 0 {
            dice.damages(&mut a);
        }
        if n % 3 < 2 {
            dice.damages(&mut b);
        }
        match index(&a, &b, n % 2 == 0) {
            Ok(_) => read += 1,
            Err(fault) => {
                assert!(!fault.to_string().is_empty());
                refused += 1;
            }
        }
    }
    println!("{read} read, {refused} refused");
    assert!(read > 0 && refused > 0);
}

#[test]
fn a_text_that_doubles_without_end_is_refused() {
    assert!(index(&tables(&[]), &trace(20), false).is_ok());
    assert!(matches!(index(&tables(&[]), &trace(60), true), Err(Fault::TooMuch(_))));
}

#[test]
fn numbers_that_ask_for_all_memory_are_refused() {
    let id = [255, 255, 255, 255, 15];
    let text = [&[3, 1][..], &id, &[1, 1, b'x']].concat();
    assert!(matches!(index(&tables(&[]), &text, false), Err(Fault::Wrong(_))));
    let long = [&[3, 1, 0][..], &id, &id].concat();
    assert!(matches!(index(&tables(&[]), &long, false), Err(Fault::Wrong(_))));
    // 40 million functions, one inside of the other
    let deep = [1, 7, 0].repeat(40_000_000);
    assert!(matches!(index(&tables(&[]), &deep, true), Err(Fault::TooMuch(_))));
    assert_eq!(index(&tables(&[]), &[255; 12], false), Err(Fault::Wrong("a number without an end")));
}
