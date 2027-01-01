//! Whatever is in a trace, it is read or refused with a reason. Nothing panics, nothing goes on forever, and nothing asks
//! for all memory. C1_TIMES says how often the small trace below is damaged.

use super::{Fault, Program, Reader, Texts, Val};
use std::collections::HashMap;
use std::env;

/// r0 = 3; do { r1 = r1 + r1; r0 = r0 - 1 } while (r0); return r1
fn read(steps: &[u8]) -> Result<u64, Fault> {
    let mut texts = Texts::new();
    let program = Program {
        number: 7,
        slots: 2,
        does: vec![4, 2, 1, 7, 2, 1, 8, 2, 0], // number, store, load, calculate, store, load, with number, store, jump
        flags: vec![0, 0, 16, 0, 0, 0, 0, 0, 2], // Where the loop begins, and the jump
        next: (1..=9).collect(),
        x: vec![3, 0, 1, 0, 1, 0, 1, 0, 0],
        y: vec![0, 0, 0, 1, 0, 0, 1, 0, 0],
        z: vec![0; 9],
        parameters: vec![-1, 1], // `this` has no register, the first parameter is r1
        names: vec![0, 1],
        lists: HashMap::new(),
        constants: vec![Val::Text(texts.add_str("ab"))],
    };
    program.check()?;
    let long = vec![texts.add(vec![u16::from(b'h'); 1100])];
    let programs = HashMap::from([(program.number, program)]);
    let mut reader = Reader::new(&programs, texts, &long, Vec::new(), steps, ());
    reader.run_to(u64::MAX)?;
    Ok(reader.steps)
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
    assert_eq!(read(&trace(3)), Ok(23));
}
#[test]
fn whatever_is_damaged_is_read_or_refused() {
    let times = env::var("C1_TIMES").ok().and_then(|n| n.parse().ok()).unwrap_or(30_000);
    let (good, mut dice) = (trace(5), Dice(times as u64));
    let (mut whole, mut refused) = (0, 0);
    for _ in 0..times {
        let mut steps = good.clone();
        dice.damages(&mut steps);
        match read(&steps) {
            Ok(_) => whole += 1,
            Err(fault) => {
                assert!(!fault.to_string().is_empty());
                refused += 1;
            }
        }
    }
    println!("{whole} read, {refused} refused");
    assert!(whole > 0 && refused > 0);
}
#[test]
fn a_text_that_doubles_without_end_is_refused() {
    assert!(read(&trace(20)).is_ok());
    assert!(matches!(read(&trace(60)), Err(Fault::TooMuch(_))));
}
#[test]
fn numbers_that_ask_for_all_memory_are_refused() {
    let id = [255, 255, 255, 255, 15];
    let text = [&[3, 1][..], &id, &[1, 1, b'x']].concat();
    assert!(matches!(read(&text), Err(Fault::Wrong(_))));
    let long = [&[3, 1, 0][..], &id, &id].concat();
    assert!(matches!(read(&long), Err(Fault::Wrong(_))));
    // 40 million functions, one inside of the other
    let deep = [1, 7, 0].repeat(40_000_000);
    assert!(matches!(read(&deep), Err(Fault::TooMuch(_))));
    assert_eq!(read(&[255; 12]), Err(Fault::Wrong("a number without an end")));
}
