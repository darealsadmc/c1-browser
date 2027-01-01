//! Texts whose letters have sources of their own, and what the functions of the language make of them:
//! src/text-parts.js. None means that it is not known how a text was made.

use super::sets::{How, Note, Set, Sets};
use super::store::Of;
use crate::formula::text::quoted;
use crate::regexp::RegExp;
use crate::walk::host::NOWHERE;
use std::rc::Rc;

/// Places in one text that are looked for
pub const MOST_FOUND: usize = 100_000;

/// A piece that a text was put together of
#[derive(Clone, PartialEq, Debug)]
pub struct Kid {
    /// None: a constant of a literal
    pub node: Option<Of>,
    pub start: usize,
    pub end: usize,
    pub way: Way,
    /// The step in which the script wrote it into the object or list that became the text
    pub put: Option<u64>,
}
/// Which characters of a piece some of the text stand for, counted from where the piece begins there
#[derive(Clone, PartialEq, Debug)]
pub enum Way {
    /// The same ones, so many further on
    By(usize),
    /// For each one the first of the piece and the one behind its last
    Each(Rc<[(usize, usize)]>),
    /// btoa and atob of a text of so many
    ToBase64(usize),
    FromBase64(usize),
}
impl Way {
    pub fn of(&self, start: usize, end: usize) -> (usize, usize) {
        match self {
            Way::By(by) => (start + by, end + by),
            Way::Each(_) if start >= end => (0, 0),
            Way::Each(all) => (all[start].0, all[end - 1].1),
            Way::ToBase64(length) => {
                let place = |n: usize, in_group: [usize; 4]| (n / 4 * 3 + in_group[n % 4]).min(*length);
                (place(start, [0, 1, 2, 2]), place(end, [0, 1, 1, 2]))
            }
            Way::FromBase64(length) => {
                let letter = |n: usize| n / 3 * 4 + n % 3;
                (letter(start), (letter(end.saturating_sub(1)) + 2).min(*length))
            }
        }
    }
}
/// `from` has one entry for each unit of the text. The others are only there when somebody asks what texts were put
/// together of: `node` is the value with this text, and `kids` are its pieces.
#[derive(Clone, PartialEq, Debug, Default)]
pub struct Part {
    pub text: Vec<u16>,
    pub from: Vec<Set>,
    pub node: Option<Of>,
    pub kids: Vec<Kid>,
    pub put: Option<u64>,
}
impl Part {
    pub fn new(text: Vec<u16>, from: Set) -> Self {
        let from = vec![from; text.len()];
        Part { text, from, ..Part::default() }
    }
    /// What stands for all of `whole`, letter by letter in another way
    fn changed(whole: &Part, text: Vec<u16>, from: Vec<Set>, way: impl FnOnce() -> Way) -> Self {
        let mut out = Part { text, from, ..Part::default() };
        if let Some(node) = whole.node {
            let way = way();
            if !whole.text.is_empty() || !matches!(way, Way::Each(_)) {
                out.kids.push(Kid { node: Some(node), start: 0, end: out.text.len(), way, put: None });
            }
        }
        out
    }
    /// What it was put together of. One that nobody cut up is a piece itself.
    pub fn into_kids(self) -> Vec<Kid> {
        if self.kids.is_empty() && (self.node.is_some() || self.put.is_some()) {
            return vec![Kid { node: self.node, start: 0, end: self.text.len(), way: Way::By(0), put: self.put }];
        }
        self.kids
    }
    pub fn plain(text: &str) -> Self {
        Part::new(text.encode_utf16().collect(), Set::EMPTY)
    }
    fn piece(&self, start: usize, end: usize) -> Self {
        Part { text: self.text[start..end].to_vec(), from: self.from[start..end].to_vec(), ..Part::default() }
    }
    pub fn push(&mut self, part: &Part) {
        let at = self.text.len();
        if part.kids.is_empty() && (part.node.is_some() || part.put.is_some()) {
            let (node, put) = (part.node, part.put);
            self.kids.push(Kid { node, start: at, end: at + part.text.len(), way: Way::By(0), put });
        }
        self.kids.extend(part.kids.iter().map(|kid| Kid {
            start: at + kid.start,
            end: at + kid.end,
            put: part.put.or(kid.put),
            ..kid.clone()
        }));
        self.text.extend(&part.text);
        self.from.extend(&part.from);
    }
}
pub fn join(parts: &[Part]) -> Part {
    let mut all = Part::default();
    for part in parts {
        all.push(part);
    }
    all
}
/// Its letters have these sources as well.
pub fn along(mut part: Part, more: Set, sets: &mut Sets) -> Part {
    let mut last = None;
    for from in part.from.iter_mut().filter(|_| more != Set::EMPTY) {
        let (_, all) = last.filter(|(was, _)| was == from).unwrap_or_else(|| (*from, sets.union(*from, more)));
        last = Some((*from, all));
        *from = all;
    }
    part
}

/// Where slice(start, end) of a list with so many entries begins and ends
pub fn range(length: usize, start: f64, end: f64) -> (usize, usize) {
    let place = |n: f64| {
        let n = if n.is_nan() { 0.0 } else { n.trunc() };
        let n = if n < 0.0 { n + length as f64 } else { n };
        n.clamp(0.0, length as f64) as usize
    };
    let (start, end) = (place(start), place(end));
    (start, end.max(start))
}
/// Letters of a text. When it was put together of several things and could not be split, nobody knows which of them is
/// in a piece.
pub fn cut(from: &[Set], start: f64, end: f64, sets: &mut Sets) -> Vec<Set> {
    let (start, end) = range(from.len(), start, end);
    let mut piece = from[start..end].to_vec();
    let length = piece.len();
    let mut last = None;
    for from in &mut piece {
        if !matches!(sets.note(*from), Some(Note::Loose(all)) if all > length) {
            continue;
        }
        let (_, loose) =
            last.filter(|(was, _)| was == from).unwrap_or_else(|| (*from, sets.changed(*from, |_, _| How::Maybe)));
        last = Some((*from, loose));
        *from = loose;
    }
    piece
}

// ---- Letter by letter
/// Changes each letter by itself, both halves of a pair together. One can become several. None when `change` says so
pub fn letterwise(part: &Part, mut change: impl FnMut(&[u16]) -> Option<Vec<u16>>) -> Option<Part> {
    let (mut text, mut from, mut places) = (Vec::new(), Vec::new(), Vec::new());
    let mut at = 0;
    for letter in char::decode_utf16(part.text.iter().copied()) {
        let end = at + letter.map_or(1, char::len_utf16);
        let made = change(&part.text[at..end])?;
        from.extend(std::iter::repeat_n(part.from[at], made.len()));
        if part.node.is_some() {
            places.extend(std::iter::repeat_n((at, end), made.len()));
        }
        text.extend(made);
        at = end;
    }
    Some(Part::changed(part, text, from, || Way::Each(places.into())))
}
fn units(text: impl IntoIterator<Item = char>) -> Vec<u16> {
    text.into_iter().collect::<String>().encode_utf16().collect()
}
fn letter_of(units: &[u16]) -> Option<char> {
    char::decode_utf16(units.iter().copied()).next()?.ok()
}
pub fn to_upper(letter: &[u16]) -> Option<Vec<u16>> {
    Some(letter_of(letter).map_or_else(|| letter.to_vec(), |letter| units(letter.to_uppercase())))
}
pub fn to_lower(letter: &[u16]) -> Option<Vec<u16>> {
    Some(letter_of(letter).map_or_else(|| letter.to_vec(), |letter| units(letter.to_lowercase())))
}
/// As JSON.stringify() writes it
pub fn as_json(letter: &[u16]) -> Option<Vec<u16>> {
    let text = quoted(letter);
    Some(text[1..text.len() - 1].encode_utf16().collect())
}

/// Letters that decodeURI leaves as they are written, and encodeURI too
const RESERVED: &str = ";/?:@&=+$,#";
/// encodeURI, or encodeURIComponent for a part of an address
pub fn escaped(letter: &[u16], is_whole: bool) -> Option<Vec<u16>> {
    let letter = letter_of(letter)?;
    let is_kept =
        letter.is_ascii_alphanumeric() || "-_.!~*'()".contains(letter) || (is_whole && RESERVED.contains(letter));
    if is_kept {
        return Some(units([letter]));
    }
    let bytes = letter.encode_utf8(&mut [0; 4]).as_bytes().to_vec();
    Some(units(bytes.iter().flat_map(|byte| format!("%{byte:02X}").chars().collect::<Vec<_>>())))
}
/// The byte that `%41` stands for
fn byte_at(text: &[u16], at: usize) -> Option<u8> {
    let sign = |at: usize| char::from_u32(u32::from(*text.get(at)?));
    let digit = |at: usize| sign(at)?.to_digit(16);
    (sign(at)? == '%').then_some(())?;
    Some((digit(at + 1)? << 4 | digit(at + 2)?) as u8)
}
/// decodeURI, or decodeURIComponent for a part of an address
pub fn unescaped(part: &Part, is_whole: bool, sets: &mut Sets) -> Option<Part> {
    let text = &part.text;
    let mut out = Part::default();
    let mut places = Vec::new();
    let mut at = 0;
    while at < text.len() {
        if text[at] != u16::from(b'%') {
            out.push(&part.piece(at, at + 1));
            places.push((at, at + 1));
            at += 1;
            continue;
        }
        let count = match byte_at(text, at)? {
            0..0x80 => 1,
            0x80..0xe0 => 2,
            0xe0..0xf0 => 3,
            _ => 4,
        };
        let bytes: Option<Vec<u8>> = (0..count).map(|n| byte_at(text, at + 3 * n)).collect();
        let bytes = bytes?;
        let letter = std::str::from_utf8(&bytes).ok()?.chars().next()?;
        let end = at + 3 * count;
        let from = part.from[at..end].iter().fold(Set::EMPTY, |all, one| sets.union(all, *one));
        let made = if is_whole && RESERVED.contains(letter) { text[at..end].to_vec() } else { units([letter]) };
        places.extend(std::iter::repeat_n((at, end), made.len()));
        out.push(&Part::new(made, from));
        at = end;
    }
    Some(Part::changed(part, out.text, out.from, || Way::Each(places.into())))
}

// ---- btoa and atob
const LETTERS: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
/// btoa: four letters for three bytes. The two in the middle hold bits of two of them, and that is noted.
pub fn to_base64(part: &Part, sets: &mut Sets) -> Option<Part> {
    let bytes: Option<Vec<u8>> = part.text.iter().map(|unit| u8::try_from(*unit).ok()).collect();
    let mut out = Part::default();
    for (n, three) in bytes?.chunks(3).enumerate() {
        let byte = |k: usize| u32::from(three.get(k).copied().unwrap_or(0));
        let bits = byte(0) << 16 | byte(1) << 8 | byte(2);
        let from = |k: usize| part.from.get(3 * n + k).copied().unwrap_or(Set::EMPTY);
        for at in 0..4 {
            let is_there = at <= three.len();
            let letter = if is_there { LETTERS[(bits >> (18 - 6 * at) & 63) as usize] } else { b'=' };
            out.text.push(letter.into());
            out.from.push(match at {
                1 | 2 => {
                    let (high, low) = (from(at - 1), from(at));
                    if high == low && matches!(sets.note(high), Some(Note::Loose(_))) {
                        high
                    } else {
                        let both = sets.union(high, low);
                        sets.noted(both, Note::Half { at: at as u8, high, low })
                    }
                }
                // What it was in a text before is over.
                _ => match (from(at.min(2)), sets.note(from(at.min(2)))) {
                    (set, Some(Note::Half { .. })) => sets.changed(set, |_, how| how),
                    (set, _) => set,
                },
            });
        }
    }
    Some(Part::changed(part, out.text, out.from, || Way::ToBase64(part.text.len())))
}
/// atob: three bytes for four letters, each made of two of them. One of the two can hold bits of the next byte. What is
/// known of them is used. Of other letters nobody knows it, then a byte has for sure only what cannot be of a neighbour:
/// the first and the last of three have a letter of their own, the one between them has not. `is_one`: the text came in
/// one piece, so each of its letters stands for all of it.
pub fn from_base64(part: &Part, is_one: bool, sets: &mut Sets) -> Option<Part> {
    let Part { text, from, .. } = part;
    let ends = |sign: u8| text.last() == Some(&sign.into());
    let signs =
        if text.len() % 4 == 0 && ends(b'=') { 1 + usize::from(text[text.len() - 2] == u16::from(b'=')) } else { 0 };
    let bits: Option<Vec<u32>> = text[..text.len() - signs]
        .iter()
        .map(|unit| LETTERS.iter().position(|letter| u16::from(*letter) == *unit).map(|n| n as u32))
        .collect();
    let bits = bits.filter(|bits| bits.len() % 4 != 1)?;
    let mut out = Part::default();
    for n in 0..bits.len() * 3 / 4 {
        let at = n / 3 * 4 + n % 3;
        let shift = 2 * (n % 3 + 1);
        out.text.push(((bits[at] << shift | bits[at + 1] >> (6 - shift)) & 255) as u16);
        let first = bits_of(from, at, true, is_one, sets);
        let last = bits_of(from, at + 1, false, is_one, sets);
        out.from.push(sets.union(first, last));
    }
    Some(Part::changed(part, out.text, out.from, || Way::FromBase64(text.len())))
}
/// What the last bits of a letter are made of, or its first ones
fn bits_of(from: &[Set], n: usize, is_low: bool, is_one: bool, sets: &mut Sets) -> Set {
    let (set, at) = (from[n], n % 4);
    if at == 0 || at == 3 {
        return set; // All its bits are in one byte
    }
    match sets.note(set) {
        Some(Note::Half { at: known, high, low }) if usize::from(known) == at => {
            return if is_low { low } else { high }
        }
        _ => {}
    }
    // The letter behind it, seen from this byte: what it does not have must be of this byte.
    let (other, behind) = if is_low { (n + 1, Some(n - 1)) } else { (n - 1, Some(n + 1)) };
    let beside = from[other];
    let behind = behind.and_then(|n| from.get(n)).copied().unwrap_or(Set::EMPTY);
    let is_alone = matches!(other % 4, 0 | 3);
    let own: Vec<_> = sets.of(set).map(|(name, _)| name).collect();
    let own: Vec<_> = own
        .into_iter()
        .filter(|name| if is_alone { sets.how(beside, *name).is_some() } else { sets.how(behind, *name).is_none() })
        .collect();
    if is_one || own.len() == sets.of(set).count() {
        return set;
    }
    sets.changed(set, |name, how| if own.contains(&name) || how == How::Choice { how } else { How::Maybe })
}

// ---- Searches
/// A place in a text, and those of the groups that found something there
#[derive(Clone, PartialEq, Debug)]
pub struct Place {
    pub start: usize,
    pub end: usize,
    pub groups: Vec<Option<(usize, usize)>>,
}
/// Where replaceAll() finds a text, or replace() the first one
pub fn places_of_text(text: &[u16], what: &[u16], is_all: bool) -> Option<Vec<Place>> {
    let mut out = Vec::new();
    let mut from = 0;
    while from + what.len() <= text.len() {
        let found =
            if what.is_empty() { Some(0) } else { text[from..].windows(what.len()).position(|one| one == what) };
        let Some(start) = found.map(|n| from + n) else { break };
        out.push(Place { start, end: start + what.len(), groups: Vec::new() });
        if !is_all {
            break;
        }
        if out.len() > MOST_FOUND {
            return None;
        }
        from = start + what.len().max(1);
    }
    Some(out)
}
/// All places where a pattern finds something. None also for one with the flag y: where that begins is kept in the
/// object.
pub fn places_of(text: &[u16], what: &RegExp, is_all: bool) -> Option<Vec<Place>> {
    if what.is_sticky {
        return None;
    }
    let mut out = Vec::new();
    let mut from = 0;
    while from <= text.len() {
        let Some(found) = what.exec(text, from).ok()? else { break };
        let mut found = found.into_iter().map(|range| range.map(|range| (range.start, range.end)));
        let (start, end) = found.next().flatten()?;
        out.push(Place { start, end, groups: found.collect() });
        if !is_all {
            break;
        }
        if out.len() > MOST_FOUND {
            return None;
        }
        from = if end > start { end } else { what.behind(text, end) };
    }
    Some(out)
}
/// The same as a host says it
pub fn places_from(found: &[u32], length: usize) -> Option<Vec<Place>> {
    let mut out = Vec::new();
    let mut rest = found;
    while let Some((count, behind)) = rest.split_first() {
        let numbers = (*count as usize).checked_mul(2)?;
        let ranges = behind.get(..numbers)?;
        rest = &behind[numbers..];
        let mut groups = ranges.chunks_exact(2).map(|range| {
            let (start, end) = (range[0] as usize, range[1] as usize);
            (range[0] != NOWHERE && start <= end && end <= length).then_some((start, end))
        });
        let (start, end) = groups.next().flatten()?;
        out.push(Place { start, end, groups: groups.collect() });
    }
    Some(out)
}
/// A text with something else in these places
pub fn replaced(
    of: &Part,
    places: &[Place],
    sets: &mut Sets,
    mut put: impl FnMut(usize, &mut Sets) -> Option<Part>,
) -> Option<Part> {
    let mut out = Part::default();
    let mut at = 0;
    for (n, place) in places.iter().enumerate() {
        out.push(&part_of(of, at, place.start, sets));
        out.push(&put(n, sets)?);
        at = place.end;
    }
    out.push(&part_of(of, at, of.text.len(), sets));
    Some(out)
}
pub fn part_of(of: &Part, start: usize, end: usize, sets: &mut Sets) -> Part {
    let from = cut(&of.from, start as f64, end as f64, sets);
    let (start, end) = range(of.text.len(), start as f64, end as f64);
    Part::changed(of, of.text[start..end].to_vec(), from, || Way::By(start))
}
/// What a text such as `$1-$&` stands for in one place of `of`, or None for the rarer signs
pub fn written(by: &Part, place: &Place, of: &Part, sets: &mut Sets) -> Option<Part> {
    let sign = |at: usize| by.text.get(at).and_then(|unit| char::from_u32((*unit).into()));
    if !by.text.contains(&u16::from(b'$')) {
        return Some(by.clone());
    }
    let mut out = Part::default();
    let mut at = 0;
    while at < by.text.len() {
        let digit = |at: usize| sign(at).and_then(|sign| sign.to_digit(10));
        match (sign(at), sign(at + 1)) {
            (Some('$'), Some('$')) => {
                out.push(&by.piece(at, at + 1));
                at += 2;
            }
            (Some('$'), Some('&')) => {
                out.push(&part_of(of, place.start, place.end, sets));
                at += 2;
            }
            (Some('$'), Some('`' | '\'' | '<')) => return None,
            (Some('$'), Some('0'..='9')) => {
                let (first, second) = (digit(at + 1)? as usize, digit(at + 2));
                let number = second.map_or(first, |second| first * 10 + second as usize);
                let group = place.groups.get(number.checked_sub(1)?)?;
                if let Some((start, end)) = group {
                    out.push(&part_of(of, *start, *end, sets));
                }
                at += 2 + usize::from(second.is_some());
            }
            _ => {
                out.push(&by.piece(at, at + 1));
                at += 1;
            }
        }
    }
    Some(out)
}
