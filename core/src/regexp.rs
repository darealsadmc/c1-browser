//! Regular expressions of JavaScript, for programs that are kept in a text and read with one.
//!
//! What this does not know is refused by name and never matched in another way. Pattern and text come from a recording:
//! nothing here calls itself deeper than MOST_DEEP, and a search ends after MOST_STEPS.

use std::ops::Range;

/// The text of a pattern, where each group begins and ends. The first one is the whole.
pub type Found = Vec<Option<Range<usize>>>;
pub type Why = &'static str;

const MOST_DEEP: usize = 100; // Groups in one another
const MOST_STEPS: u64 = 50_000_000;
const MOST_CODE: usize = 1 << 20;
const UNKNOWN: usize = usize::MAX;
const NONE: u32 = u32::MAX;

#[derive(Clone, Debug, Default)]
struct Set {
    ranges: Vec<(u32, u32)>,
    is_negated: bool,
}
#[derive(Clone, Debug)]
enum Part {
    Set(Set),
    Start,
    End,
    Boundary(bool),                  // false: \B
    Group(Option<usize>, Box<Part>), // The number of a group that keeps what it found
    Back(usize),
    Row(Vec<Part>),
    Ways(Vec<Part>),
    Again { part: Box<Part>, least: u32, most: u32, is_lazy: bool, groups: Range<usize> },
    Look { part: Box<Part>, is_behind: bool, is_negated: bool },
}
#[derive(Debug)]
enum Code {
    Set(Set, bool), // Backwards inside of a lookbehind, here and below
    Start,
    End,
    Boundary(bool),
    Back(usize, bool),
    Save(usize),
    Forget(Range<usize>), // The groups of a round begin without what they found in the last one
    Go(usize),
    Either(usize, usize), // The first one is tried first
    Begin(usize),         // A loop: its counter, and behind that where the round began
    Round { at: usize, least: u32, most: u32, is_lazy: bool, over: usize },
    Again { at: usize, least: u32, head: usize },
    Look { is_negated: bool, over: usize },
    Done,
}

/// One that was read, with its flags
#[derive(Debug)]
pub struct RegExp {
    code: Vec<Code>,
    groups: usize,
    slots: usize,
    /// The names of groups with their numbers, in their order
    pub names: Vec<(Vec<u16>, usize)>,
    pub finds_all: bool,
    pub is_sticky: bool,
    ignores_case: bool,
    is_multiline: bool,
    is_unicode: bool,
}

struct Reader<'a> {
    source: &'a [u16],
    at: usize,
    groups: usize, // Those that were opened
    all: usize,    // Those of the whole pattern
    names: Vec<(Vec<u16>, usize)>,
    is_unicode: bool,
    ends_all: bool, // `.` finds the end of a line too
    ignores_case: bool,
}

const LINES: [(u32, u32); 3] = [(10, 10), (13, 13), (0x2028, 0x2029)];
const SPACES: [(u32, u32); 10] = [
    (9, 13),
    (32, 32),
    (0xa0, 0xa0),
    (0x1680, 0x1680),
    (0x2000, 0x200a),
    (0x2028, 0x2029),
    (0x202f, 0x202f),
    (0x205f, 0x205f),
    (0x3000, 0x3000),
    (0xfeff, 0xfeff),
];
const WORDS: [(u32, u32); 4] = [(48, 57), (65, 90), (95, 95), (97, 122)];
const DIGITS: [(u32, u32); 1] = [(48, 57)];
const LAST: u32 = 0x10ffff;

fn is_in(ranges: &[(u32, u32)], c: u32) -> bool {
    ranges.iter().any(|(from, to)| (*from..=*to).contains(&c))
}
// All that are not in there
fn others(ranges: &[(u32, u32)]) -> Vec<(u32, u32)> {
    let mut sorted = ranges.to_vec();
    sorted.sort_unstable();
    let mut out = Vec::new();
    let mut next = 0;
    for (from, to) in sorted {
        if from > next {
            out.push((next, from - 1));
        }
        next = next.max(to + 1);
    }
    if next <= LAST {
        out.push((next, LAST));
    }
    out
}
fn one(c: u32) -> Part {
    Part::Set(Set { ranges: vec![(c, c)], is_negated: false })
}
fn digit(c: u16) -> Option<u32> {
    (c as u8 as char).to_digit(16).filter(|_| c < 128)
}

impl<'a> Reader<'a> {
    fn peek(&self) -> Option<u16> {
        self.source.get(self.at).copied()
    }
    fn is(&self, text: &str) -> bool {
        text.bytes().enumerate().all(|(n, b)| self.source.get(self.at + n) == Some(&(b as u16)))
    }
    fn eat(&mut self, text: &str) -> bool {
        let is = self.is(text);
        self.at += if is { text.len() } else { 0 };
        is
    }
    fn next(&mut self) -> Result<u32, Why> {
        let c = self.peek().ok_or("the end of a pattern")? as u32;
        self.at += 1;
        if self.is_unicode && (0xd800..0xdc00).contains(&c) {
            if let Some(low) = self.peek().map(u32::from).filter(|low| (0xdc00..0xe000).contains(low)) {
                self.at += 1;
                return Ok(0x10000 + ((c - 0xd800) << 10) + (low - 0xdc00));
            }
        }
        Ok(c)
    }
    // The names have to be known before a \k<name> in front of its group, and how many groups there are before a \2.
    fn count(&mut self) -> Result<(), Why> {
        let mut is_in_class = false;
        let mut number = 0;
        while let Some(c) = self.peek() {
            self.at += 1;
            match c as u8 as char {
                _ if c > 127 => {}
                '\\' => self.at += 1,
                '[' => is_in_class = true,
                ']' => is_in_class = false,
                '(' if !is_in_class => {
                    let is_named = self.is("?<") && !self.is("?<=") && !self.is("?<!");
                    if !self.is("?") || is_named {
                        number += 1;
                    }
                    if is_named {
                        self.at += 2;
                        let name = self.name()?;
                        if self.names.iter().any(|(other, _)| *other == name) {
                            return Err("two groups of a pattern with one name");
                        }
                        self.names.push((name, number));
                    }
                }
                _ => {}
            }
        }
        self.all = number;
        self.at = 0;
        Ok(())
    }
    fn name(&mut self) -> Result<Vec<u16>, Why> {
        let from = self.at;
        while self.peek().is_some_and(|c| c != b'>' as u16) {
            if self.is("\\") {
                return Err("the name of a group with an escape");
            }
            self.at += 1;
        }
        let name = self.source[from..self.at].to_vec();
        if !self.eat(">") {
            Err("the name of a group")
        } else {
            Ok(name)
        }
    }

    fn ways(&mut self, deep: usize) -> Result<Part, Why> {
        if deep > MOST_DEEP {
            return Err("a pattern that is too deep");
        }
        let mut ways = vec![self.row(deep)?];
        while self.eat("|") {
            ways.push(self.row(deep)?);
        }
        Ok(if ways.len() == 1 { ways.remove(0) } else { Part::Ways(ways) })
    }
    fn row(&mut self, deep: usize) -> Result<Part, Why> {
        let mut row = Vec::new();
        while self.peek().is_some() && !self.is("|") && !self.is(")") {
            let before = self.groups;
            let (part, can_repeat) = self.part(deep)?;
            row.push(if can_repeat { self.repeated(part, before)? } else { part });
        }
        Ok(Part::Row(row))
    }
    fn repeated(&mut self, part: Part, before: usize) -> Result<Part, Why> {
        let (least, most) = if self.eat("*") {
            (0, NONE)
        } else if self.eat("+") {
            (1, NONE)
        } else if self.eat("?") {
            (0, 1)
        } else if let Some(counts) = self.counts() {
            counts
        } else {
            return Ok(part);
        };
        if most < least {
            return Err("the numbers of a repeated part");
        }
        let is_lazy = self.eat("?");
        Ok(Part::Again { part: Box::new(part), least, most, is_lazy, groups: before + 1..self.groups + 1 })
    }
    // `{2}`, `{2,}` or `{2,5}`. Anything else is a brace.
    fn counts(&mut self) -> Option<(u32, u32)> {
        let from = self.at;
        let counts = self.eat("{").then(|| {
            let least = self.whole()?;
            let most = if self.eat(",") {
                if self.is("}") {
                    NONE
                } else {
                    self.whole()?
                }
            } else {
                least
            };
            self.eat("}").then_some((least, most))
        });
        let counts = counts.flatten();
        if counts.is_none() {
            self.at = from;
        }
        counts
    }
    fn whole(&mut self) -> Option<u32> {
        let from = self.at;
        let mut sum: u32 = 0;
        while let Some(c) = self.peek().filter(|c| (48..58).contains(c)) {
            sum = sum.saturating_mul(10).saturating_add(c as u32 - 48).min(NONE - 1);
            self.at += 1;
        }
        (self.at > from).then_some(sum)
    }

    // And whether it can be repeated
    fn part(&mut self, deep: usize) -> Result<(Part, bool), Why> {
        if self.eat("^") {
            return Ok((Part::Start, false));
        }
        if self.eat("$") {
            return Ok((Part::End, false));
        }
        if self.eat("(") {
            return self.group(deep);
        }
        if self.eat(".") {
            let ranges = if self.ends_all { Vec::new() } else { LINES.to_vec() };
            return Ok((Part::Set(Set { ranges, is_negated: true }), true));
        }
        if self.eat("[") {
            return Ok((Part::Set(self.class()?), true));
        }
        if self.eat("\\") {
            return self.escaped();
        }
        if ["*", "+", "?"].iter().any(|sign| self.is(sign)) || self.counts().is_some() {
            return Err("a repeated part without a part");
        }
        if self.is_unicode && ["{", "}", "]"].iter().any(|sign| self.is(sign)) {
            return Err("a sign that needs an escape");
        }
        Ok((one(self.next()?), true))
    }
    fn group(&mut self, deep: usize) -> Result<(Part, bool), Why> {
        let look = |is_behind, is_negated| Some((is_behind, is_negated));
        let kind = if self.eat("?=") {
            look(false, false)
        } else if self.eat("?!") {
            look(false, true)
        } else if self.eat("?<=") {
            look(true, false)
        } else if self.eat("?<!") {
            look(true, true)
        } else {
            None
        };
        let mut number = None;
        if kind.is_none() && !self.eat("?:") {
            if self.eat("?<") {
                self.name()?;
            } else if self.is("?") {
                return Err("a group with flags of its own");
            }
            self.groups += 1;
            number = Some(self.groups);
        }
        let part = Box::new(self.ways(deep + 1)?);
        if !self.eat(")") {
            return Err("a group without an end");
        }
        Ok(match kind {
            // Only the older way to write patterns lets a lookahead be repeated.
            Some((is_behind, is_negated)) => {
                (Part::Look { part, is_behind, is_negated }, !is_behind && !self.is_unicode)
            }
            None => (Part::Group(number, part), true),
        })
    }
    fn escaped(&mut self) -> Result<(Part, bool), Why> {
        if self.eat("b") {
            return Ok((Part::Boundary(true), false));
        }
        if self.eat("B") {
            return Ok((Part::Boundary(false), false));
        }
        let from = self.at;
        if self.peek().is_some_and(|c| (49..58).contains(&c)) {
            let number = self.whole().unwrap_or(0) as usize;
            if number <= self.all {
                return Ok((Part::Back(number), true));
            }
            self.at = from;
        }
        if self.is("k") && (self.is_unicode || !self.names.is_empty()) {
            self.at += 1;
            if !self.eat("<") {
                return Err("a group that is not there");
            }
            let name = self.name()?;
            let number = self.names.iter().find(|(own, _)| *own == name).map(|(_, number)| *number);
            return Ok((Part::Back(number.ok_or("a group that is not there")?), true));
        }
        if let Some(ranges) = self.kind()? {
            return Ok((Part::Set(Set { ranges, is_negated: false }), true));
        }
        Ok((one(self.letter(false)?), true))
    }
    // \d and the others
    fn kind(&mut self) -> Result<Option<Vec<(u32, u32)>>, Why> {
        let Some(c) = self.peek().filter(|c| *c < 128) else { return Ok(None) };
        let ranges = match c as u8 {
            b'd' => DIGITS.to_vec(),
            b'D' => others(&DIGITS),
            b's' => SPACES.to_vec(),
            b'S' => others(&SPACES),
            b'w' => WORDS.to_vec(),
            b'W' => others(&WORDS),
            b'p' | b'P' if self.is_unicode => return Err("a pattern that asks for a property of letters"),
            _ => return Ok(None),
        };
        self.at += 1;
        Ok(Some(ranges))
    }
    // The letter that is behind a backslash
    fn letter(&mut self, is_in_class: bool) -> Result<u32, Why> {
        let from = self.at;
        let c = self.next()?;
        Ok(match char::from_u32(c).unwrap_or(' ') {
            't' => 9,
            'n' => 10,
            'v' => 11,
            'f' => 12,
            'r' => 13,
            'b' if is_in_class => 8,
            '-' if is_in_class => c,
            'c' => {
                let is_letter = |c: u16| (c as u8).is_ascii_alphabetic() && c < 128;
                let is_more = |c: u16| is_in_class && ((48..58).contains(&c) || c == b'_' as u16);
                match self.peek().filter(|c| is_letter(*c) || (!self.is_unicode && is_more(*c))) {
                    Some(c) => {
                        self.at += 1;
                        c as u32 % 32
                    }
                    None if self.is_unicode => return Err("an escape in a pattern"),
                    None => {
                        self.at = from; // The backslash stands for itself, and the c comes next
                        b'\\' as u32
                    }
                }
            }
            'x' => self.of_hex(2).map_or_else(|| self.plain(c), Ok)?,
            'u' if self.is_unicode && self.eat("{") => {
                let mut sum: u32 = 0;
                let start = self.at;
                while let Some(more) = self.peek().and_then(digit) {
                    sum = (sum * 16 + more).min(LAST + 1);
                    self.at += 1;
                }
                if self.at == start || !self.eat("}") || sum > LAST {
                    return Err("an escape in a pattern");
                }
                sum
            }
            'u' => {
                let high = self.of_hex(4).map_or_else(|| self.plain(c), Ok)?;
                let after = self.at;
                if self.is_unicode && (0xd800..0xdc00).contains(&high) && self.eat("\\u") {
                    if let Some(low) = self.of_hex(4).filter(|low| (0xdc00..0xe000).contains(low)) {
                        return Ok(0x10000 + ((high - 0xd800) << 10) + (low - 0xdc00));
                    }
                    self.at = after;
                }
                high
            }
            '0' if !self.peek().is_some_and(|c| (48..58).contains(&c)) => 0,
            '0'..='9' if self.is_unicode => return Err("an escape in a pattern"),
            // A number in eights, and at most 255
            '0'..='7' => {
                let mut sum = c - 48;
                for _ in 0..2 {
                    let Some(more) = self.peek().filter(|c| (48..56).contains(c)).map(|c| c as u32 - 48) else { break };
                    if sum * 8 + more > 255 {
                        break;
                    }
                    sum = sum * 8 + more;
                    self.at += 1;
                }
                sum
            }
            _ => self.plain(c)?,
        })
    }
    fn plain(&self, c: u32) -> Result<u32, Why> {
        let is_sign = |c| "^$\\.*+?()[]{}|/".contains(c);
        let is_right = !self.is_unicode || char::from_u32(c).is_some_and(is_sign);
        if is_right {
            Ok(c)
        } else {
            Err("an escape in a pattern")
        }
    }
    fn of_hex(&mut self, count: usize) -> Option<u32> {
        let digits = self.source.get(self.at..self.at + count)?;
        let sum = digits.iter().try_fold(0, |sum, c| Some(sum * 16 + digit(*c)?))?;
        self.at += count;
        Some(sum)
    }
    // Behind the bracket that opens it
    fn class(&mut self) -> Result<Set, Why> {
        let is_negated = self.eat("^");
        let mut ranges = Vec::new();
        while !self.eat("]") {
            let first = self.member()?;
            let is_range = self.is("-") && !self.is("-]") && self.at + 1 < self.source.len();
            if !is_range {
                ranges.extend(first);
                continue;
            }
            self.at += 1;
            let last = self.member()?;
            match (&first[..], &last[..]) {
                ([(from, a)], [(to, b)]) if from == a && to == b => {
                    if from > to {
                        return Err("the order of a range in a pattern");
                    }
                    ranges.push((*from, *to));
                }
                // `[\d-x]`: three members, and the one in the middle is a line
                _ if !self.is_unicode => {
                    ranges.extend(first.into_iter().chain(last));
                    ranges.push((45, 45));
                }
                _ => return Err("the ends of a range in a pattern"),
            }
        }
        // Letters of another case are asked for one by one, and that is not written here for so many of them.
        if self.ignores_case && is_negated && ranges.iter().any(|(_, to)| *to > 127) {
            return Err("a negated class of other letters without their case");
        }
        Ok(Set { ranges, is_negated })
    }
    fn member(&mut self) -> Result<Vec<(u32, u32)>, Why> {
        let c = if self.eat("\\") {
            if let Some(ranges) = self.kind()? {
                return Ok(ranges);
            }
            self.letter(true)?
        } else {
            self.next()?
        };
        Ok(vec![(c, c)])
    }
}

struct Writer {
    code: Vec<Code>,
    slots: usize,
}
impl Writer {
    fn put(&mut self, code: Code) -> Result<usize, Why> {
        if self.code.len() >= MOST_CODE {
            return Err("a pattern that is too long");
        }
        self.code.push(code);
        Ok(self.code.len() - 1)
    }
    fn write(&mut self, part: &Part, is_back: bool) -> Result<(), Why> {
        match part {
            Part::Set(set) => {
                self.put(Code::Set(set.clone(), is_back))?;
            }
            Part::Start => {
                self.put(Code::Start)?;
            }
            Part::End => {
                self.put(Code::End)?;
            }
            Part::Boundary(is) => {
                self.put(Code::Boundary(*is))?;
            }
            Part::Back(number) => {
                self.put(Code::Back(*number, is_back))?;
            }
            Part::Group(None, part) => self.write(part, is_back)?,
            Part::Group(Some(number), part) => {
                self.put(Code::Save(2 * number + is_back as usize))?;
                self.write(part, is_back)?;
                self.put(Code::Save(2 * number + !is_back as usize))?;
            }
            Part::Row(row) if is_back => row.iter().rev().try_for_each(|part| self.write(part, true))?,
            Part::Row(row) => row.iter().try_for_each(|part| self.write(part, false))?,
            Part::Ways(ways) => {
                let mut ends = Vec::new();
                for (n, way) in ways.iter().enumerate() {
                    let choice = if n + 1 < ways.len() { Some(self.put(Code::Either(0, 0))?) } else { None };
                    self.write(way, is_back)?;
                    if let Some(choice) = choice {
                        ends.push(self.put(Code::Go(0))?);
                        self.code[choice] = Code::Either(choice + 1, self.code.len());
                    }
                }
                for end in ends {
                    self.code[end] = Code::Go(self.code.len());
                }
            }
            Part::Again { part, least, most, is_lazy, groups } => {
                let at = self.slots;
                self.slots += 2;
                self.put(Code::Begin(at))?;
                let head = self.put(Code::Done)?;
                if !groups.is_empty() {
                    self.put(Code::Forget(2 * groups.start..2 * groups.end))?;
                }
                self.write(part, is_back)?;
                self.put(Code::Again { at, least: *least, head })?;
                let over = self.code.len();
                self.code[head] = Code::Round { at, least: *least, most: *most, is_lazy: *is_lazy, over };
            }
            Part::Look { part, is_behind, is_negated } => {
                let at = self.put(Code::Done)?;
                self.write(part, *is_behind)?;
                self.put(Code::Done)?;
                self.code[at] = Code::Look { is_negated: *is_negated, over: self.code.len() };
            }
        }
        Ok(())
    }
}

impl RegExp {
    pub fn new(source: &[u16], flags: &str) -> Result<RegExp, Why> {
        let has = |flag| flags.contains(flag);
        if has('v') {
            return Err("a pattern with the flag v");
        }
        let (is_unicode, ignores_case) = (has('u'), has('i'));
        if is_unicode && ignores_case {
            return Err("a pattern with the flags i and u");
        }
        let mut reader = Reader {
            source,
            at: 0,
            groups: 0,
            all: 0,
            names: Vec::new(),
            is_unicode,
            ends_all: has('s'),
            ignores_case,
        };
        reader.count()?;
        let part = reader.ways(0)?;
        if reader.at < source.len() {
            return Err("a group that nothing opened");
        }
        let groups = reader.all + 1;
        let mut writer = Writer { code: Vec::new(), slots: 2 * groups };
        writer.write(&part, false)?;
        writer.put(Code::Done)?;
        let Writer { code, slots } = writer;
        let names = reader.names;
        let (finds_all, is_sticky, is_multiline) = (has('g'), has('y'), has('m'));
        Ok(RegExp { code, groups, slots, names, finds_all, is_sticky, ignores_case, is_multiline, is_unicode })
    }
    /// What `exec()` finds from there on
    pub fn exec(&self, text: &[u16], from: usize) -> Result<Option<Found>, Why> {
        let is_low = |at: usize| text.get(at).is_some_and(|c| (0xdc00..0xe000).contains(c));
        let is_inside = self.is_unicode && from > 0 && is_low(from) && (0xd800..0xdc00).contains(&text[from - 1]);
        let mut steps = 0;
        let mut at = from - (is_inside && (self.finds_all || self.is_sticky)) as usize;
        while at <= text.len() {
            let mut run = Run { of: self, text, slots: vec![UNKNOWN; self.slots], undo: Vec::new(), steps };
            if let Some(end) = run.go(0, at)? {
                let slots = &run.slots;
                let of = |n: usize| {
                    let (from, to) = (slots[2 * n], slots[2 * n + 1]);
                    (from != UNKNOWN && to != UNKNOWN).then_some(from..to)
                };
                let groups = (1..self.groups).map(of);
                return Ok(Some([Some(at..end)].into_iter().chain(groups).collect()));
            }
            steps = run.steps;
            if self.is_sticky {
                break;
            }
            at += 1; // V8 begins between the halves of a letter too, and can find an empty text there
        }
        Ok(None)
    }
    /// Where a search goes on that found an empty text there
    pub fn behind(&self, text: &[u16], at: usize) -> usize {
        self.read(text, at, false).map_or(at + 1, |(_, behind)| behind)
    }
    // The letter there, and the place behind it, or the one before it when it goes backwards. Between the halves of a
    // letter there is none.
    fn read(&self, text: &[u16], at: usize, is_back: bool) -> Option<(u32, usize)> {
        let is_high = |c: u32| (0xd800..0xdc00).contains(&c);
        let is_low = |c: u32| (0xdc00..0xe000).contains(&c);
        let unit = |at: usize| text.get(at).map(|c| *c as u32);
        let whole = |high: u32, low: u32| 0x10000 + ((high - 0xd800) << 10) + (low - 0xdc00);
        if is_back {
            let c = unit(at.checked_sub(1)?)?;
            if self.is_unicode && is_high(c) && unit(at).is_some_and(is_low) {
                return None;
            }
            let before = at.checked_sub(2).and_then(unit).filter(|high| self.is_unicode && is_low(c) && is_high(*high));
            return Some(before.map_or((c, at - 1), |high| (whole(high, c), at - 2)));
        }
        let c = unit(at)?;
        if self.is_unicode && is_low(c) && at.checked_sub(1).and_then(unit).is_some_and(is_high) {
            return None;
        }
        let after = unit(at + 1).filter(|low| self.is_unicode && is_high(c) && is_low(*low));
        Some(after.map_or((c, at + 1), |low| (whole(c, low), at + 2)))
    }
    // As the language compares letters without their case when there is no flag u
    fn folded(&self, c: u32) -> u32 {
        let Some(letter) = char::from_u32(c).filter(|_| self.ignores_case) else { return c };
        let mut upper = letter.to_uppercase();
        match (upper.next().map(|c| c as u32), upper.next()) {
            (Some(up), None) if up <= 0xffff && (up > 127 || c <= 127) => up,
            _ => c,
        }
    }
    fn has(&self, set: &Set, c: u32) -> bool {
        let mut is = is_in(&set.ranges, c);
        if self.ignores_case && !is {
            let own = self.folded(c);
            is = if own <= 127 {
                is_in(&set.ranges, own) || is_in(&set.ranges, (own as u8).to_ascii_lowercase() as u32)
            } else {
                (128..=0xffff).any(|other| is_in(&set.ranges, other) && self.folded(other) == own)
            };
        }
        is != set.is_negated
    }
}

enum Undo {
    Slot(usize, usize),
    Way { code: usize, at: usize },
}
struct Run<'a> {
    of: &'a RegExp,
    text: &'a [u16],
    slots: Vec<usize>,
    undo: Vec<Undo>,
    steps: u64,
}
impl Run<'_> {
    fn set(&mut self, slot: usize, value: usize) {
        self.undo.push(Undo::Slot(slot, self.slots[slot]));
        self.slots[slot] = value;
    }
    // Back to the last choice that has another way, but not behind `until`
    fn back(&mut self, until: usize) -> Option<(usize, usize)> {
        while self.undo.len() > until {
            match self.undo.pop()? {
                Undo::Slot(slot, was) => self.slots[slot] = was,
                Undo::Way { code, at } => return Some((code, at)),
            }
        }
        None
    }
    fn is_word(&self, at: Option<usize>) -> bool {
        at.and_then(|at| self.text.get(at)).is_some_and(|c| is_in(&WORDS, *c as u32))
    }
    fn is_line(&self, at: usize) -> bool {
        self.of.is_multiline && self.text.get(at).is_some_and(|c| is_in(&LINES, *c as u32))
    }
    // Where the group with this number is found once more from here on
    fn again(&self, number: usize, at: usize, is_back: bool) -> Option<usize> {
        let (from, to) = (self.slots[2 * number], self.slots[2 * number + 1]);
        if from == UNKNOWN || to == UNKNOWN {
            return Some(at);
        }
        let size = to - from;
        let begin = if is_back { at.checked_sub(size)? } else { at };
        let here = self.text.get(begin..begin + size)?;
        let is_same = |(a, b): (&u16, &u16)| a == b || self.of.folded(*a as u32) == self.of.folded(*b as u32);
        here.iter().zip(&self.text[from..to]).all(is_same).then_some(if is_back { begin } else { at + size })
    }
    // Lookarounds call it again, and those are not deeper than the pattern.
    fn go(&mut self, mut pc: usize, mut at: usize) -> Result<Option<usize>, Why> {
        let bottom = self.undo.len();
        loop {
            self.steps += 1;
            if self.steps > MOST_STEPS || self.undo.len() > MOST_CODE * 8 {
                return Err("a pattern that takes too long");
            }
            let of = self.of;
            let next = match &of.code[pc] {
                Code::Done => return Ok(Some(at)),
                Code::Set(set, is_back) => {
                    let read = of.read(self.text, at, *is_back).filter(|(c, _)| of.has(set, *c));
                    read.map(|(_, to)| (pc + 1, to))
                }
                Code::Start => (at == 0 || self.is_line(at - 1)).then_some((pc + 1, at)),
                Code::End => (at == self.text.len() || self.is_line(at)).then_some((pc + 1, at)),
                Code::Boundary(is) => {
                    let is_one = self.is_word(at.checked_sub(1)) != self.is_word(Some(at));
                    (is_one == *is).then_some((pc + 1, at))
                }
                Code::Back(number, is_back) => self.again(*number, at, *is_back).map(|to| (pc + 1, to)),
                Code::Save(slot) => {
                    self.set(*slot, at);
                    Some((pc + 1, at))
                }
                Code::Forget(slots) => {
                    for slot in slots.clone() {
                        if self.slots[slot] != UNKNOWN {
                            self.set(slot, UNKNOWN);
                        }
                    }
                    Some((pc + 1, at))
                }
                Code::Go(to) => Some((*to, at)),
                Code::Either(first, second) => {
                    self.undo.push(Undo::Way { code: *second, at });
                    Some((*first, at))
                }
                Code::Begin(slot) => {
                    self.set(*slot, 0);
                    Some((pc + 1, at))
                }
                Code::Round { at: slot, least, most, is_lazy, over } => {
                    let count = self.slots[*slot];
                    self.set(slot + 1, at);
                    if count < *least as usize {
                        Some((pc + 1, at))
                    } else if *most != NONE && count >= *most as usize {
                        Some((*over, at))
                    } else {
                        let (first, second) = if *is_lazy { (*over, pc + 1) } else { (pc + 1, *over) };
                        self.undo.push(Undo::Way { code: second, at });
                        Some((first, at))
                    }
                }
                Code::Again { at: slot, least, head } => {
                    let (count, began) = (self.slots[*slot], self.slots[slot + 1]);
                    let is_empty = count >= *least as usize && began == at;
                    if !is_empty {
                        self.set(*slot, count + 1);
                    }
                    (!is_empty).then_some((*head, at))
                }
                Code::Look { is_negated, over } => {
                    let before = self.undo.len();
                    let is_found = self.go(pc + 1, at)?.is_some();
                    if is_found && !is_negated {
                        // What it found stays, and no other way to find it is tried.
                        let mut n = 0;
                        self.undo.retain(|undo| {
                            n += 1;
                            n <= before || matches!(undo, Undo::Slot(..))
                        });
                    } else {
                        while self.back(before).is_some() {}
                    }
                    (is_found != *is_negated).then_some((*over, at))
                }
            };
            match next.or_else(|| self.back(bottom)) {
                Some(to) => (pc, at) = to,
                None => return Ok(None),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn found(source: &str, flags: &str, text: &str) -> String {
        let units = |text: &str| text.encode_utf16().collect::<Vec<_>>();
        let text = units(text);
        match RegExp::new(&units(source), flags).and_then(|of| of.exec(&text, 0)) {
            Err(why) => format!("! {why}"),
            Ok(None) => "null".into(),
            Ok(Some(all)) => {
                let of = |r: &Option<Range<usize>>| {
                    r.clone().map_or("undefined".into(), |r| String::from_utf16_lossy(&text[r]))
                };
                all.iter().map(of).collect::<Vec<_>>().join(",")
            }
        }
    }
    // The examples of the language's own description among them
    #[test]
    fn finds_what_javascript_finds() {
        for (source, flags, text, answer) in [
            ("((a)|(ab))((c)|(bc))", "", "abc", "abc,a,a,undefined,bc,undefined,bc"),
            ("a[a-z]{2,4}?", "", "abcdefghi", "abc"),
            ("(aa|aabaac|ba|b|c)*", "", "aabaac", "aaba,ba"),
            ("(z)((a+)?(b+)?(c))*", "", "zaacbbbcac", "zaacbbbcac,z,ac,a,undefined,c"),
            ("(a*)*", "", "b", ",undefined"),
            ("(?=(a+))a*b\\1", "", "baaabac", "aba,a"),
            ("(.*?)a(?!(a+)b\\2c)\\2(.*)", "", "baaabaac", "baaabaac,ba,undefined,abaac"),
            ("(?<=\\$)\\d+", "", "a$42", "42"),
            ("(?<=(\\d+)(\\d+))$", "", "1053", ",1,053"),
            ("(?<a>.)\\k<a>", "", "abccd", "cc,c"),
            ("^b$", "m", "a\nb\nc", "b"),
            ("\\u{1f600}", "u", "x\u{1f600}", "\u{1f600}"),
            ("[^\\s]+$", "", "ab cd", "cd"),
            ("(?:)", "", "", ""),
            ("a{,2}", "", "a{,2}", "a{,2}"),
            ("[\\d-x]+", "", "z1-x", "1-x"),
            ("\\101\\x42\\u0043", "", "ABC", "ABC"),
            ("STRASSE|\u{e4}", "i", "\u{c4}", "\u{c4}"),
            ("(x+x+)+y", "", "xxxx", "null"),
            ("\\p{L}", "u", "a", "! a pattern that asks for a property of letters"),
        ] {
            assert_eq!(found(source, flags, text), answer, "/{source}/{flags} on {text}");
        }
    }
    #[test]
    fn a_pattern_without_end_is_refused() {
        let text = "a".repeat(40) + "b";
        assert_eq!(found("(a+)+$", "", &text), "! a pattern that takes too long");
        assert_eq!(found(&"(".repeat(5000), "", ""), "! a pattern that is too deep");
    }
}
