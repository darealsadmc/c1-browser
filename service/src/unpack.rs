//! Opens what servers pack. The core knows gzip and deflate, and the two newer ways come from libraries.

use c1_core::recording::inflate::{unpack as older, Failed};
use std::io::Read;

/// `bytes` unpacked into no more than `most`. Nothing for a packing that nobody here knows.
pub fn unpack(packing: &str, bytes: &[u8], most: usize) -> Option<Result<Vec<u8>, Failed>> {
    Some(match packing {
        "br" => read(brotli_decompressor::Decompressor::new(bytes, 64 << 10), most),
        "zstd" => zstd(bytes, most),
        _ => return older(packing, bytes, most),
    })
}
/// One more byte than allowed is enough to know that it is too large.
fn read(from: impl Read, most: usize) -> Result<Vec<u8>, Failed> {
    let mut all = Vec::new();
    from.take(most as u64 + 1).read_to_end(&mut all).map_err(|_| Failed::Broken)?;
    if all.len() > most {
        return Err(Failed::TooLarge);
    }
    Ok(all)
}
/// A file can be several pieces, one behind the other.
fn zstd(mut bytes: &[u8], most: usize) -> Result<Vec<u8>, Failed> {
    let mut all = Vec::new();
    loop {
        bytes = behind_skipped(bytes)?;
        if bytes.is_empty() && !all.is_empty() {
            return Ok(all);
        }
        let mut piece = ruzstd::decoding::StreamingDecoder::new(&mut bytes).map_err(|_| Failed::Broken)?;
        let part = read(&mut piece, most - all.len())?;
        // The library leaves both to whoever calls it.
        let size = piece.decoder.content_size();
        let sum = piece.decoder.get_checksum_from_data();
        if (size > 0 && size != part.len() as u64) || (sum.is_some() && sum != piece.decoder.get_calculated_checksum())
        {
            return Err(Failed::Broken);
        }
        all.extend(part);
        if bytes.is_empty() {
            return Ok(all);
        }
    }
}
/// Pieces that hold something for other programs: a number of their own, and how long they are
fn behind_skipped(mut bytes: &[u8]) -> Result<&[u8], Failed> {
    while let [0x50..=0x5f, 0x2a, 0x4d, 0x18, a, b, c, d, rest @ ..] = bytes {
        let size = u32::from_le_bytes([*a, *b, *c, *d]) as usize;
        bytes = rest.get(size..).ok_or(Failed::Broken)?;
    }
    Ok(bytes)
}
