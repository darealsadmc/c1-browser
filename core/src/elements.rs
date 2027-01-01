//! The kinds of numbers in a typed array, and their bytes.

use crate::value::int32;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Element {
    I8,
    U8,
    Clamped,
    I16,
    U16,
    I32,
    U32,
    F32,
    F64,
    I64,
    U64,
}
use Element::*;
const VIEWS: [(&str, Element); 11] = [
    ("Int8Array", I8),
    ("Uint8Array", U8),
    ("Uint8ClampedArray", Clamped),
    ("Int16Array", I16),
    ("Uint16Array", U16),
    ("Int32Array", I32),
    ("Uint32Array", U32),
    ("Float32Array", F32),
    ("Float64Array", F64),
    ("BigInt64Array", I64),
    ("BigUint64Array", U64),
];
impl Element {
    pub fn class(self) -> &'static str {
        VIEWS.iter().find(|(_, kind)| *kind == self).map_or("", |(name, _)| name)
    }
    /// `name`: as `Uint8Array`
    pub fn of_class(name: &str) -> Option<Self> {
        VIEWS.iter().find(|(view, _)| *view == name).map(|(_, kind)| *kind)
    }
    pub fn size(self) -> usize {
        match self {
            I8 | U8 | Clamped => 1,
            I16 | U16 => 2,
            I32 | U32 | F32 => 4,
            F64 | I64 | U64 => 8,
        }
    }
    pub fn is_big(self) -> bool {
        matches!(self, I64 | U64)
    }
    /// What it holds when a number is written into it
    pub fn bytes_of(self, n: f64) -> Vec<u8> {
        let whole = int32(n);
        match self {
            I8 | U8 => vec![whole as u8],
            Clamped => vec![n.round_ties_even() as u8], // `as` keeps to 0 and 255 and makes NaN 0
            I16 | U16 => (whole as u16).to_le_bytes().to_vec(),
            I32 | U32 => whole.to_le_bytes().to_vec(),
            F32 => (n as f32).to_le_bytes().to_vec(),
            _ => n.to_le_bytes().to_vec(),
        }
    }
    pub fn number(self, bytes: &[u8]) -> f64 {
        let mut all = [0; 8];
        all[..bytes.len()].copy_from_slice(bytes);
        let n = u64::from_le_bytes(all);
        match self {
            I8 => f64::from(n as i8),
            U8 | Clamped | U16 | U32 => n as f64,
            I16 => f64::from(n as i16),
            I32 => f64::from(n as i32),
            F32 => f64::from(f32::from_bits(n as u32)),
            _ => f64::from_bits(n),
        }
    }
}
