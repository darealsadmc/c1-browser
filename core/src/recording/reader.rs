//! The reader of files in the format of engine/record_format.h. It never guesses: whatever is missing or damaged is
//! listed in `problems`. A file can be read while the browser is still writing it: give `feed` each new piece.

use super::format::{crc32, Id, Kind, MAGIC};
use super::ordered::Ordered;
use super::text::Text;
use super::Thread;
use crate::value::text_of_number;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

/// The date of a computer can be set right while it records, in ms.
const CLOCK_MOVES: f64 = 60_000.0;
const NO_RECORDING: &str = "Not a C1 recording, or an unsupported version";

#[derive(Clone, Debug)]
pub enum Value {
    Whole(u64),
    Double(f64),
    Bytes(Arc<[u8]>),
    Text(Text),
    /// A part of it is missing.
    Lost,
}
impl Value {
    /// Whether it counts as true in JavaScript
    pub fn is_true(&self) -> bool {
        match self {
            Value::Whole(n) => *n != 0,
            Value::Double(n) => *n != 0.0 && !n.is_nan(),
            Value::Text(text) => !text.is_empty(),
            Value::Bytes(_) => true,
            Value::Lost => false,
        }
    }
    /// How much of the memory for values it takes, by the count of JavaScript
    pub fn size(&self) -> usize {
        match self {
            Value::Text(text) => text.length(),
            Value::Bytes(bytes) => bytes.len(),
            _ => 8,
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Frame {
    pub script: u32,
    pub line: u32,
    pub column: u32,
}
#[derive(Clone, Debug)]
pub struct Argument {
    pub value: Value,
    pub kind: Option<Value>,
}
#[derive(Clone, Debug)]
pub struct Record {
    /// Stamped by the browser
    pub process: u32,
    pub kind: Kind,
    pub sequence: u64,
    /// In nanoseconds since the computer started. After 104 days it is exact to two of them, not to one.
    pub time: f64,
    pub stream: u32,
    pub realm: u32,
    pub fields: Vec<(Id, Value)>,
    pub arguments: Vec<Argument>,
    pub stack: Option<Arc<[Frame]>>,
}
/// A field holds something of another type than it is written with.
#[derive(Debug, PartialEq)]
pub struct Wrong(pub Id);

impl Record {
    pub fn get(&self, id: Id) -> Option<&Value> {
        self.fields.iter().find(|(one, _)| *one == id).map(|(_, value)| value)
    }
    /// Whether the field is there, also if what it held was lost
    pub fn has(&self, id: Id) -> bool {
        self.get(id).is_some()
    }
    pub fn is(&self, id: Id) -> bool {
        self.get(id).is_some_and(Value::is_true)
    }
    fn set(&mut self, id: Id, value: Value) {
        match self.fields.iter_mut().find(|(one, _)| *one == id) {
            Some((_, known)) => *known = value,
            None => self.fields.push((id, value)),
        }
    }
    pub fn text(&self, id: Id) -> Result<Option<&Text>, Wrong> {
        match self.get(id) {
            Some(Value::Text(text)) => Ok(Some(text)),
            None | Some(Value::Lost) => Ok(None),
            _ => Err(Wrong(id)),
        }
    }
    pub fn bytes(&self, id: Id) -> Result<Option<&Arc<[u8]>>, Wrong> {
        match self.get(id) {
            Some(Value::Bytes(bytes)) => Ok(Some(bytes)),
            None | Some(Value::Lost) => Ok(None),
            _ => Err(Wrong(id)),
        }
    }
    pub fn whole(&self, id: Id) -> Result<Option<u64>, Wrong> {
        match self.get(id) {
            Some(Value::Whole(n)) => Ok(Some(*n)),
            None | Some(Value::Lost) => Ok(None),
            _ => Err(Wrong(id)),
        }
    }
    pub fn number(&self, id: Id) -> Result<Option<f64>, Wrong> {
        match self.get(id) {
            Some(Value::Whole(n)) => Ok(Some(*n as f64)),
            Some(Value::Double(n)) => Ok(Some(*n)),
            None | Some(Value::Lost) => Ok(None),
            _ => Err(Wrong(id)),
        }
    }
}

struct Stream {
    next: u64,
    is_over: bool,
}
struct Blob {
    total: u64,
    bytes: Vec<u8>,
}
#[derive(Clone, Copy)]
struct Part {
    count: Option<u64>,
    time: f64,
    clock: f64,
}

#[derive(Default)]
pub struct Reader {
    /// Everything wrong so far. `finish` adds what is wrong if nothing more comes.
    pub problems: Vec<String>,
    streams: Ordered<Thread, Stream>,
    blobs: HashMap<(Thread, u64), Blob>,
    /// By process, how many records are missing. A number can go back in a damaged file, and then it is below 0.
    lost: HashMap<u32, i128>,
    /// The beginning of a record whose end is still to come
    rest: Vec<u8>,
    at: u64,
    is_begun: bool,
    is_broken: bool,
    sent: HashSet<Option<u64>>,
    received: Vec<Option<u64>>,
    part: Option<Part>,
}

fn number(bytes: &[u8], size: usize) -> Option<u64> {
    Some(bytes.get(..size)?.iter().rev().fold(0, |all, byte| all << 8 | u64::from(*byte)))
}
/// What the value of a field is, before the parts of a long one are put together
enum Given {
    Whole(Value),
    InParts { blob: u64, kind: u64 },
}
/// A value of a record that is still to be put together
struct InParts {
    /// Nothing for an argument, whose number comes next
    field: Option<Id>,
    argument: usize,
    blob: u64,
    kind: u64,
}
fn decoded(kind: u64, bytes: &[u8]) -> Value {
    match kind {
        4 => Value::Text(Text::latin1(bytes)),
        5 => Value::Text(Text::utf16(bytes)),
        _ => Value::Bytes(bytes.into()),
    }
}

impl Reader {
    /// The records completed by these bytes. An error is a file that nobody can read here.
    pub fn feed(&mut self, bytes: &[u8]) -> Result<Vec<Record>, String> {
        let mut out = Vec::new();
        if self.rest.is_empty() {
            let read = self.read(bytes, &mut out)?;
            if !self.is_broken {
                self.rest.extend_from_slice(&bytes[read..]);
            }
        } else {
            let mut all = std::mem::take(&mut self.rest);
            all.extend_from_slice(bytes);
            let read = self.read(&all, &mut out)?;
            all.drain(..read);
            if !self.is_broken {
                self.rest = all;
            }
        }
        Ok(out)
    }
    /// How many bytes were read
    fn read(&mut self, file: &[u8], out: &mut Vec<Record>) -> Result<usize, String> {
        let begun = self.at;
        let mut at = 0;
        if !self.is_begun {
            if file.len() < MAGIC.len() && MAGIC.starts_with(file) {
                return Ok(0);
            }
            if !file.starts_with(&MAGIC) {
                return Err(NO_RECORDING.into());
            }
            self.is_begun = true;
            at = MAGIC.len();
        }
        while !self.is_broken && file.len() - at >= 16 {
            let place = begun + at as u64;
            let size = number(&file[at..], 4).unwrap_or(0) as usize;
            if size < 32 {
                self.problems.push(format!("bad record size at byte {place}"));
                self.is_broken = true;
                break;
            }
            let Some(record) = file[at + 8..].get(..size) else { break };
            let is_whole = number(&file[at + 4..], 4) == Some(u64::from(crc32(record)));
            match if is_whole { self.record(record, place)? } else { None } {
                Some((record, parts)) => out.extend(self.take(record, parts)),
                None => self.problems.push(format!("damaged record at byte {place}")),
            }
            at += 8 + size;
        }
        self.at = begun + at as u64;
        Ok(at)
    }
    /// The record with what of it is in parts, or nothing if a field is longer than its record
    fn record(&self, bytes: &[u8], place: u64) -> Result<Option<(Record, Vec<InParts>)>, String> {
        let head = |at: usize, size: usize| number(&bytes[at..], size).unwrap_or(0);
        let mut record = Record {
            process: head(0, 4) as u32,
            kind: Kind(head(4, 4) as u32),
            sequence: head(8, 8),
            time: head(16, 8) as f64,
            stream: head(24, 4) as u32,
            realm: head(28, 4) as u32,
            fields: Vec::new(),
            arguments: Vec::new(),
            stack: None,
        };
        let mut parts = Vec::new();
        let mut rest = &bytes[32..];
        while let [id, kind, behind @ ..] = rest {
            let given = match kind {
                1 | 2 => number(behind, 8).map(|n| {
                    (Given::Whole(if *kind == 1 { Value::Whole(n) } else { Value::Double(f64::from_bits(n)) }), 8)
                }),
                6 => number(behind, 8)
                    .and_then(|blob| Some((Given::InParts { blob, kind: number(&behind[8..], 8)? }, 16))),
                3..=5 => number(behind, 4).and_then(|size| {
                    let size = size as usize;
                    let value = behind[4..].get(..size)?;
                    Some((Given::Whole(decoded(u64::from(*kind), value)), 4 + size))
                }),
                _ => {
                    let at = place + 8 + (bytes.len() - behind.len()) as u64;
                    return Err(format!("Unknown field type {kind} at byte {at}"));
                }
            };
            let Some((given, size)) = given else { return Ok(None) };
            rest = &behind[size..];
            let id = Id(*id);
            // The kind of an argument follows its value.
            let is_kind = id == Id::ValueKind && !record.arguments.is_empty();
            let field = (id != Id::Argument).then_some(id);
            parts.retain(|part: &InParts| part.field.is_none() || part.field != field);
            let value = match given {
                Given::Whole(value) => value,
                Given::InParts { blob, kind } => {
                    if !is_kind {
                        parts.push(InParts { field, argument: record.arguments.len(), blob, kind });
                    }
                    Value::Lost
                }
            };
            match record.arguments.last_mut() {
                _ if field.is_none() => record.arguments.push(Argument { value, kind: None }),
                Some(last) if is_kind => last.kind = Some(value),
                _ => record.set(id, value),
            }
        }
        let place = |part: &InParts| record.fields.iter().position(|(id, _)| Some(*id) == part.field);
        parts.sort_by_key(|part| place(part).unwrap_or(usize::MAX));
        Ok(rest.is_empty().then_some((record, parts)))
    }
    /// Files that are read together count as one session, so it is said when they are not. The browser numbers the
    /// parts of a session from 1; a recording in one file has 0, and older ones have no number. The value is the date
    /// at that time.
    fn begin(&mut self, record: &Record) {
        let count = record.whole(Id::Count).ok().flatten();
        let value = record.number(Id::Value).ok().flatten().unwrap_or(f64::NAN);
        let now = Part { count, time: record.time, clock: value - record.time / 1e6 };
        let said = |n: u64| {
            let (s, are) = if n > 1 { ("s", "are") } else { ("", "is") };
            format!("{n} part{s} of the session {are} missing before part")
        };
        let Some(last) = self.part.replace(now) else {
            if let Some(count) = count.filter(|count| *count > 1) {
                self.problems.push(format!("{} {count}, so the beginning is missing", said(count - 1)));
            }
            return;
        };
        let is_later = match (count, last.count) {
            (Some(count), Some(before)) => count > before.max(1),
            _ => now.time > last.time,
        };
        if is_later && (now.clock - last.clock).abs() < CLOCK_MOVES {
            if let (Some(count), Some(before)) = (count, last.count) {
                if count - before > 1 {
                    self.problems.push(format!("{} {count}", said(count - before - 1)));
                }
            }
            return;
        }
        let from = date(value).map_or(String::new(), |date| format!(" from {date}"));
        let other = "is of another recording, or is there twice; it is shown as if it were one session";
        self.problems.push(format!("the part{from} {other}"));
    }
    fn take(&mut self, mut r: Record, parts: Vec<InParts>) -> Option<Record> {
        let process = r.process;
        let thread = (process, r.stream);
        let key = format!("{process}:{}", r.stream);
        if r.kind == Kind::RingEnd {
            // Written by the browser process when the page process is gone.
            if !r.is(Id::Result) {
                self.problems.push(format!("process {process} damaged its records; the rest was not read"));
            }
            let seen = self.lost.get(&process).copied().unwrap_or(0);
            let count = r.whole(Id::Count).ok().flatten().map_or(0, i128::from);
            if r.has(Id::Count) && count > seen {
                self.problems.push(format!("process {process} lost {} records at the end of a stream", count - seen));
            }
            for (_, stream) in self.streams.iter_mut().filter(|((one, _), _)| *one == process) {
                stream.is_over = true;
            }
            return Some(r);
        }
        if r.kind == Kind::PartBegin {
            self.begin(&r);
        }
        // The browser process does not number its records: it writes them straight to the file.
        if r.stream == 0 {
            return Some(r);
        }
        let stream = self.streams.of(thread, || Stream { next: 0, is_over: false });
        if stream.is_over && r.sequence == 0 {
            *stream = Stream { next: 0, is_over: false };
        }
        if r.sequence != stream.next {
            let missing = i128::from(r.sequence) - i128::from(stream.next);
            *self.lost.entry(process).or_default() += missing;
            self.problems.push(format!("stream {key} lost {missing} records before {}", r.sequence));
        }
        stream.next = r.sequence.saturating_add(1);
        stream.is_over |= r.kind == Kind::StreamEnd;
        if r.kind == Kind::BlobPart {
            self.blob(thread, &r);
            return None;
        }
        for InParts { field, argument, blob, kind } in parts {
            let found = self.blobs.remove(&(thread, blob)).filter(|blob| blob.bytes.len() as u64 == blob.total);
            let value = found.map_or(Value::Lost, |blob| decoded(kind, &blob.bytes));
            if matches!(value, Value::Lost) {
                let name = field.map_or("value".into(), Id::name);
                self.problems.push(format!("{} {key}:{} is missing part of its {name}", r.kind.name(), r.sequence));
            }
            match (field, r.arguments.get_mut(argument)) {
                (Some(id), _) => r.set(id, value),
                (None, Some(argument)) => argument.value = value,
                _ => {}
            }
        }
        if r.kind == Kind::StreamBegin && r.number(Id::Result) == Ok(Some(0.0)) {
            self.problems.push(format!("stream {key} can miss API and WASM calls made by optimised code"));
        }
        if let Some(at) = r.fields.iter().position(|(id, value)| *id == Id::Stack && !matches!(value, Value::Lost)) {
            let word = |at: &[u8]| number(at, 4).unwrap_or(0) as u32;
            let frame = |one: &[u8]| Frame { script: word(one), line: word(&one[4..]), column: word(&one[8..]) };
            r.stack = Some(match r.fields.remove(at).1 {
                Value::Bytes(bytes) => bytes.chunks_exact(12).map(frame).collect(),
                _ => Arc::new([]),
            });
        }
        let edge = r.whole(Id::Edge).ok().flatten();
        if r.kind == Kind::MessageSend {
            self.sent.insert(edge);
        }
        if r.kind == Kind::MessageReceive {
            self.received.push(edge);
        }
        Some(r)
    }
    /// Parts are always written before the record that uses them.
    fn blob(&mut self, thread: Thread, r: &Record) {
        let (Ok(Some(blob)), Ok(Some(total))) = (r.whole(Id::Blob), r.whole(Id::Total)) else { return };
        let (Ok(offset), Ok(Some(value))) = (r.whole(Id::Offset), r.bytes(Id::Value)) else { return };
        let known = self.blobs.entry((thread, blob)).or_insert_with(|| Blob { total, bytes: Vec::new() });
        if offset == Some(known.bytes.len() as u64) {
            known.bytes.extend_from_slice(value);
        }
    }
    /// The recording goes on in another file. A part never ends inside a record.
    pub fn next_part(&mut self) {
        if !self.rest.is_empty() && !self.is_broken {
            self.problems.push("a part ends inside a record".into());
        }
        self.rest = Vec::new();
        self.is_begun = false;
        self.is_broken = false;
    }
    /// Everything that is wrong with the recording if nothing more comes
    pub fn finish(&self) -> Vec<String> {
        let mut problems = self.problems.clone();
        if !self.rest.is_empty() && !self.is_broken {
            problems.push("file ends inside a record".into());
        }
        if self.streams.is_empty() {
            problems.push("the recording is empty".into());
        }
        let open = self.streams.iter().filter(|(_, stream)| !stream.is_over);
        problems.extend(open.map(|((process, stream), _)| format!("stream {process}:{stream} has no end")));
        let alone = self.received.iter().filter(|edge| !self.sent.contains(edge));
        problems.extend(alone.map(|edge| {
            let edge = edge.map_or("undefined".into(), |edge| edge.to_string());
            format!("message {edge} was received but its sending is not recorded")
        }));
        problems
    }
}

/// `new Date(ms).toISOString()`, or nothing for what is no date
pub fn date(ms: f64) -> Option<String> {
    if ms.is_nan() || ms.abs() >= 8.64e15 + 1.0 {
        return None;
    }
    let ms = ms.trunc() as i64;
    let (days, rest) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    // Years from March on, in rounds of 400 years
    let day = days + 719_468;
    let (era, of_era) = (day.div_euclid(146_097), day.rem_euclid(146_097));
    let year_of_era = (of_era - of_era / 1460 + of_era / 36_524 - of_era / 146_096) / 365;
    let of_year = of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let shifted = (5 * of_year + 2) / 153;
    let (day, month) = (of_year - (153 * shifted + 2) / 5 + 1, if shifted < 10 { shifted + 3 } else { shifted - 9 });
    let year = year_of_era + era * 400 + i64::from(month <= 2);
    let year = match year {
        0..=9999 => format!("{year:04}"),
        _ => format!("{}{:06}", if year < 0 { '-' } else { '+' }, year.abs()),
    };
    let (hour, minute, second) = (rest / 3_600_000, rest / 60_000 % 60, rest / 1000 % 60);
    Some(format!("{year}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{:03}Z", rest % 1000))
}
/// A number as JavaScript writes it in a text, a large one with all its digits
pub fn digits(value: &Value) -> Option<String> {
    match value {
        Value::Whole(n) => Some(n.to_string()),
        Value::Double(n) => Some(text_of_number(*n)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(process: u32, kind: Kind, stream: u32, sequence: u64, fields: &[u8]) -> Vec<u8> {
        let mut inside = Vec::new();
        inside.extend(process.to_le_bytes());
        inside.extend(kind.0.to_le_bytes());
        inside.extend(sequence.to_le_bytes());
        inside.extend(5_000_000u64.to_le_bytes());
        inside.extend(stream.to_le_bytes());
        inside.extend(0u32.to_le_bytes());
        inside.extend(fields);
        let mut out = (inside.len() as u32).to_le_bytes().to_vec();
        out.extend(crc32(&inside).to_le_bytes());
        out.extend(inside);
        out
    }
    fn whole(id: Id, n: u64) -> Vec<u8> {
        [&[id.0, 1][..], &n.to_le_bytes()].concat()
    }
    fn read(records: &[Vec<u8>]) -> (Vec<Record>, Vec<String>) {
        let mut reader = Reader::default();
        let records = reader.feed(&[MAGIC.to_vec(), records.concat()].concat()).unwrap();
        (records, reader.finish())
    }
    #[test]
    fn a_field_longer_than_its_record_is_damage() {
        let in_parts = [8, 6, 1, 0, 0, 0, 0, 0, 0, 0];
        for fields in [&[8, 1, 0][..], &[8, 3, 200, 0, 0, 0, 1], &[8, 4, 255, 255, 255, 255], &[8], &in_parts] {
            let records = [record(1, Kind::ApiCall, 1, 0, fields), record(1, Kind::StreamEnd, 1, 0, &[])];
            let (records, problems) = read(&records);
            assert_eq!((records.len(), problems), (1, vec!["damaged record at byte 8".to_string()]), "{fields:?}");
        }
    }
    #[test]
    fn numbers_at_the_end_of_their_range_are_told() {
        let last = u64::MAX;
        let (records, problems) = read(&[
            record(1, Kind::ApiCall, 1, last, &whole(Id::Count, last)),
            record(1, Kind::ApiCall, 1, last, &[]),
            record(1, Kind::ApiCall, 1, 3, &[]),
            record(1, Kind::RingEnd, 0, 0, &whole(Id::Count, last)),
        ]);
        assert_eq!(records.len(), 4);
        assert_eq!(problems[0], format!("stream 1:1 lost {last} records before {last}"));
        assert_eq!(problems[2], "process 1 damaged its records; the rest was not read");
    }
    #[test]
    fn a_blob_takes_no_more_room_than_its_bytes() {
        let part = |offset| {
            let all = [whole(Id::Blob, 1), whole(Id::Total, u64::MAX), whole(Id::Offset, offset)].concat();
            [&all[..], &[8, 3, 1, 0, 0, 0, 7]].concat()
        };
        let uses = [&[8, 6][..], &1u64.to_le_bytes(), &3u64.to_le_bytes()].concat();
        let (records, problems) = read(&[
            record(1, Kind::BlobPart, 1, 0, &part(0)),
            record(1, Kind::BlobPart, 1, 1, &part(u64::MAX)),
            record(1, Kind::ApiCall, 1, 2, &uses),
        ]);
        assert!(matches!(records[0].get(Id::Value), Some(Value::Lost)));
        assert_eq!(problems[0], "ApiCall 1:1:2 is missing part of its value");
    }
    #[test]
    fn a_date_is_written_as_in_javascript() {
        for (ms, expected) in [
            (0.0, "1970-01-01T00:00:00.000Z"),
            (-1.0, "1969-12-31T23:59:59.999Z"),
            (1_709_164_800_000.9, "2024-02-29T00:00:00.000Z"),
            (8.64e15, "+275760-09-13T00:00:00.000Z"),
            (-8.64e15, "-271821-04-20T00:00:00.000Z"),
            (-62_198_755_200_000.0, "-000001-01-01T00:00:00.000Z"),
        ] {
            assert_eq!(date(ms).as_deref(), Some(expected));
        }
        assert_eq!((date(f64::NAN), date(8.64e15 + 1.0), date(f64::INFINITY)), (None, None, None));
    }
}
