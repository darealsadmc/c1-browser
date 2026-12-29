//! The part of C1's analysis that reads the steps of V8. No crates from outside.

pub mod steps;
pub mod table;
pub mod value;

use steps::Reader;
use table::{Bytes, Fault};
use value::Texts;

/// The index of a trace as numbers of four bytes, the lowest first. `read` in test/core.js says what stands where.
pub fn index(tables: &[u8], steps: &[u8]) -> Result<Vec<u8>, Fault> {
    let mut texts = Texts::new();
    let programs = table::programs(&mut Bytes::new(tables), &mut texts)?;
    let mut reader = Reader::new(&programs, texts, steps);
    reader.run()?;
    let mut out = Vec::new();
    let mut put = |n: u32| out.extend_from_slice(&n.to_le_bytes());
    let Reader { steps, bytecodes, compared, decided, odd, unknown, .. } = reader;
    for count in [steps, bytecodes, compared, decided, odd, unknown] {
        put(count as u32);
        put((count >> 32) as u32);
    }
    let all = &reader.stretches;
    put(all.way.len() as u32);
    put(reader.ways.len() as u32);
    for list in [&all.way, &all.position, &all.caller, &all.site] {
        list.iter().for_each(|n| put(*n));
    }
    for way in &reader.ways {
        for n in [way.code, way.first, way.count, way.offsets.len() as u32] {
            put(n);
        }
        way.offsets.iter().for_each(|n| put(*n));
    }
    Ok(out)
}
