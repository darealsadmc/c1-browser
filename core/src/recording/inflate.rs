//! Unpacks deflate, as in RFC 1951, and what is around it in RFC 1950 (zlib) and RFC 1952 (gzip). What a server sends
//! is hostile: a small answer can unpack into a huge one, so there is a limit, and no byte is read or written that is not
//! there.

use super::format::crc32;

pub const MOST: usize = 256 << 20;
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Failed {
    /// Packed bytes that end too early or hold something wrong
    Broken,
    /// More comes out than may be kept.
    TooLarge,
}
use Failed::{Broken, TooLarge};
/// Unpacks bytes by the name of their packing into no more than so many. Nothing for a name that it does not know.
pub type Unpack = fn(&str, &[u8], usize) -> Option<Result<Vec<u8>, Failed>>;

struct Bits<'a> {
    bytes: &'a [u8],
    at: usize,
    held: u64,
    count: u32,
}
impl Bits<'_> {
    fn fill(&mut self) {
        while self.count <= 56 {
            let Some(byte) = self.bytes.get(self.at) else { return };
            self.held |= u64::from(*byte) << self.count;
            self.at += 1;
            self.count += 8;
        }
    }
    fn take(&mut self, count: u32) -> Result<usize, Failed> {
        if self.count < count {
            self.fill();
        }
        if self.count < count {
            return Err(Broken);
        }
        let value = self.held & ((1 << count) - 1);
        self.held >>= count;
        self.count -= count;
        Ok(value as usize)
    }
    /// To the next whole byte. Gives where that is.
    fn align(&mut self) -> usize {
        self.at -= (self.count / 8) as usize;
        (self.held, self.count) = (0, 0);
        self.at
    }
}

const LONGEST: usize = 15;
const QUICK: u32 = 10;
/// The codes of one alphabet: how many there are of each length, and the signs in their order
struct Codes {
    counts: [u16; LONGEST + 1],
    signs: Vec<u16>,
    /// By the next bits: the sign and the length of its code, or 0 for a longer one
    quick: Vec<(u16, u8)>,
}
impl Codes {
    /// `lengths`: how many bits the code of each sign has. One code alone may be half of what it could be.
    fn new(lengths: &[u8]) -> Result<Codes, Failed> {
        let mut counts = [0u16; LONGEST + 1];
        for length in lengths {
            counts[usize::from(*length)] += 1;
        }
        let used = lengths.len() - usize::from(counts[0]);
        counts[0] = 0;
        let (mut left, mut places) = (1i32, [0u16; LONGEST + 2]);
        for length in 1..=LONGEST {
            left = left * 2 - i32::from(counts[length]);
            if left < 0 {
                return Err(Broken);
            }
            places[length + 1] = places[length] + counts[length];
        }
        if left > 0 && !(used == 0 || used == 1 && counts[1] == 1) {
            return Err(Broken);
        }
        let mut signs = vec![0; used];
        for (sign, length) in lengths.iter().enumerate().filter(|(_, length)| **length > 0) {
            let place = &mut places[usize::from(*length)];
            signs[usize::from(*place)] = sign as u16;
            *place += 1;
        }
        let mut codes = Codes { counts, signs, quick: Vec::new() };
        codes.quick = (0..1u64 << QUICK).map(|bits| codes.find(bits, QUICK).unwrap_or((0, 0))).collect();
        Ok(codes)
    }
    fn find(&self, bits: u64, count: u32) -> Option<(u16, u8)> {
        let (mut code, mut first, mut place) = (0u32, 0u32, 0u32);
        for length in 1..=LONGEST.min(count as usize) {
            code |= (bits >> (length - 1)) as u32 & 1;
            let here = u32::from(self.counts[length]);
            if code < first + here {
                return Some((*self.signs.get((place + code - first) as usize)?, length as u8));
            }
            place += here;
            first = (first + here) << 1;
            code <<= 1;
        }
        None
    }
    fn next(&self, bits: &mut Bits) -> Result<usize, Failed> {
        if bits.count < LONGEST as u32 {
            bits.fill();
        }
        let quick = self.quick[(bits.held & ((1 << QUICK) - 1)) as usize];
        let found = if quick.1 > 0 { Some(quick) } else { self.find(bits.held, LONGEST as u32) };
        let (sign, length) = found.filter(|(_, length)| u32::from(*length) <= bits.count).ok_or(Broken)?;
        bits.held >>= length;
        bits.count -= u32::from(length);
        Ok(usize::from(sign))
    }
}

/// From a base that grows: how many more bits each length or distance has
fn extra(sign: usize, same: usize, first: usize) -> (usize, u32) {
    let group = (sign / same).max(1) as u32 - 1;
    if sign < 2 * same {
        (first + sign, 0)
    } else {
        (first + ((same + sign % same) << group), group)
    }
}
fn inflate(bits: &mut Bits, out: &mut Vec<u8>, most: usize) -> Result<(), Failed> {
    loop {
        let is_last = bits.take(1)? == 1;
        match bits.take(2)? {
            0 => {
                let at = bits.align();
                let head = bits.bytes.get(at..at + 4).ok_or(Broken)?;
                let size = u16::from_le_bytes([head[0], head[1]]);
                if size != !u16::from_le_bytes([head[2], head[3]]) {
                    return Err(Broken);
                }
                let end = at + 4 + usize::from(size);
                out.extend_from_slice(bits.bytes.get(at + 4..end).ok_or(Broken)?);
                bits.at = end;
            }
            1 => {
                let mut lengths = [8; 288];
                lengths[144..256].fill(9);
                lengths[256..280].fill(7);
                coded(bits, out, most, &Codes::new(&lengths)?, &Codes::new(&[5; 32])?)?;
            }
            2 => {
                let (signs, distances) = codes_of(bits)?;
                coded(bits, out, most, &signs, &distances)?;
            }
            _ => return Err(Broken),
        }
        if out.len() > most {
            return Err(TooLarge);
        }
        if is_last {
            return Ok(());
        }
    }
}
fn codes_of(bits: &mut Bits) -> Result<(Codes, Codes), Failed> {
    let (signs, distances, lengths) = (bits.take(5)? + 257, bits.take(5)? + 1, bits.take(4)? + 4);
    if signs > 286 || distances > 30 {
        return Err(Broken);
    }
    let mut of_lengths = [0; 19];
    for place in &[16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15][..lengths] {
        of_lengths[*place] = bits.take(3)? as u8;
    }
    let codes = Codes::new(&of_lengths)?;
    let mut all = Vec::with_capacity(signs + distances);
    while all.len() < signs + distances {
        let (length, count) = match codes.next(bits)? {
            16 => (*all.last().ok_or(Broken)?, 3 + bits.take(2)?),
            17 => (0, 3 + bits.take(3)?),
            18 => (0, 11 + bits.take(7)?),
            length => (length as u8, 1),
        };
        all.resize(all.len() + count, length);
    }
    if all.len() > signs + distances || all[256] == 0 {
        return Err(Broken);
    }
    Ok((Codes::new(&all[..signs])?, Codes::new(&all[signs..])?))
}
fn coded(bits: &mut Bits, out: &mut Vec<u8>, most: usize, signs: &Codes, distances: &Codes) -> Result<(), Failed> {
    loop {
        let sign = signs.next(bits)?;
        if sign < 256 {
            if out.len() >= most {
                return Err(TooLarge);
            }
            out.push(sign as u8);
            continue;
        }
        let (length, more) = match sign - 256 {
            0 => return Ok(()),
            29 => (258, 0),
            n @ 1..=28 => extra(n - 1, 4, 3),
            _ => return Err(Broken),
        };
        let length = length + bits.take(more)?;
        let (distance, more) = match distances.next(bits)? {
            n @ 0..=29 => extra(n, 2, 1),
            _ => return Err(Broken),
        };
        let distance = distance + bits.take(more)?;
        let from = out.len().checked_sub(distance).ok_or(Broken)?;
        if out.len() + length > most {
            return Err(TooLarge);
        }
        for at in from..from + length {
            out.push(out[at]);
        }
    }
}

/// Deflate without anything around it, and how many bytes it took
fn raw(bytes: &[u8], most: usize) -> Result<(Vec<u8>, usize), Failed> {
    let mut bits = Bits { bytes, at: 0, held: 0, count: 0 };
    let mut out = Vec::new();
    inflate(&mut bits, &mut out, most)?;
    let end = bits.align();
    Ok((out, end))
}
fn zlib(bytes: &[u8], most: usize) -> Result<Vec<u8>, Failed> {
    let [method, flags, rest @ ..] = bytes else { return Err(Broken) };
    let is_zlib = method & 15 == 8 && method >> 4 <= 7 && flags & 32 == 0;
    if !is_zlib || (u32::from(*method) * 256 + u32::from(*flags)) % 31 != 0 {
        return Err(Broken);
    }
    let (out, end) = raw(rest, most)?;
    let sum = rest.get(end..end + 4).ok_or(Broken)?;
    let (mut a, mut b) = (1u32, 0u32);
    for part in out.chunks(5552) {
        for byte in part {
            a += u32::from(*byte);
            b += a;
        }
        (a, b) = (a % 65_521, b % 65_521);
    }
    if (b << 16 | a).to_be_bytes() == *sum {
        Ok(out)
    } else {
        Err(Broken)
    }
}
/// One or more members. Zeros behind the last one only fill up.
fn gzip(mut bytes: &[u8], most: usize) -> Result<Vec<u8>, Failed> {
    let mut all = Vec::new();
    loop {
        let head = bytes.get(..10).filter(|head| head[..3] == [31, 139, 8] && head[3] & 0xe0 == 0).ok_or(Broken)?;
        let (flags, mut at) = (head[3], 10);
        if flags & 4 > 0 {
            let size = bytes.get(at..at + 2).ok_or(Broken)?;
            at += 2 + usize::from(u16::from_le_bytes([size[0], size[1]]));
        }
        for _ in 0..(flags >> 3 & 1) + (flags >> 4 & 1) {
            at += bytes.get(at..).and_then(|rest| rest.iter().position(|byte| *byte == 0)).ok_or(Broken)? + 1;
        }
        if flags & 2 > 0 {
            let sum = (crc32(bytes.get(..at).ok_or(Broken)?) as u16).to_le_bytes();
            if bytes.get(at..at + 2) != Some(&sum) {
                return Err(Broken);
            }
            at += 2;
        }
        let rest = bytes.get(at..).ok_or(Broken)?;
        let (out, end) = raw(rest, most - all.len())?;
        let sums = [crc32(&out).to_le_bytes(), (out.len() as u32).to_le_bytes()].concat();
        if rest.get(end..end + 8) != Some(&sums) {
            return Err(Broken);
        }
        all.extend(out);
        bytes = &rest[end + 8..];
        if bytes.first().is_none_or(|next| *next == 0) {
            return Ok(all);
        }
    }
}

/// Nothing for an encoding that is not known here
pub fn unpack(encoding: &str, bytes: &[u8], most: usize) -> Option<Result<Vec<u8>, Failed>> {
    Some(match encoding {
        "gzip" | "x-gzip" => gzip(bytes, most),
        // Servers disagree about what this name means.
        "deflate" => match zlib(bytes, most) {
            Err(Broken) => raw(bytes, most).map(|(out, _)| out),
            done => done,
        },
        _ => return None,
    })
}
