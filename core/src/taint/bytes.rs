//! Which byte of a buffer holds what, as src/taint-bytes.js says it. A byte belongs to its buffer and its place there;
//! typed arrays, DataViews and the buffer itself are only windows onto it. So a number written as one kind can be read
//! as another, and it is known which bytes it was made of.

use super::store::{Of, Store, What};
use crate::value::{int32, Val};
use crate::walk::formula::clamped;
use crate::walk::place::Holder;
use std::collections::{HashMap, HashSet};

/// Bytes that one call writes. More than this is not followed byte by byte.
const MOST_WRITTEN: u64 = 1 << 20;
const PAGE: usize = 64;
const FREE: u32 = u32::MAX;

/// How an element is written into bytes
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Kind {
    I8,
    U8,
    Clamped,
    I16,
    U16,
    I32,
    U32,
    F32,
    F64,
}
/// The name in the trace, the class of its lists, and what the functions of a DataView call it
const KINDS: [(Kind, &str, &str, &str); 9] = [
    (Kind::I8, "i8", "Int8Array", "Int8"),
    (Kind::U8, "u8", "Uint8Array", "Uint8"),
    (Kind::Clamped, "clamped", "Uint8ClampedArray", ""),
    (Kind::I16, "i16", "Int16Array", "Int16"),
    (Kind::U16, "u16", "Uint16Array", "Uint16"),
    (Kind::I32, "i32", "Int32Array", "Int32"),
    (Kind::U32, "u32", "Uint32Array", "Uint32"),
    (Kind::F32, "f32", "Float32Array", "Float32"),
    (Kind::F64, "f64", "Float64Array", "Float64"),
];
impl Kind {
    fn found(fits: impl Fn(&(Kind, &str, &str, &str)) -> bool) -> Option<Kind> {
        KINDS.iter().find(|one| fits(one)).map(|one| one.0)
    }
    pub fn named(name: &str) -> Option<Kind> {
        Kind::found(|one| one.1 == name)
    }
    /// Nothing for a class that is not followed, such as BigInt64Array
    pub fn of_class(name: &str) -> Option<Kind> {
        Kind::found(|one| one.2 == name)
    }
    /// What a function of a DataView such as getUint16 reads or writes
    pub fn of_method(name: &str) -> Option<Kind> {
        name.get(3..).filter(|rest| !rest.is_empty()).and_then(|rest| Kind::found(|one| one.3 == rest))
    }
    pub fn size(self) -> u64 {
        match self {
            Kind::I8 | Kind::U8 | Kind::Clamped => 1,
            Kind::I16 | Kind::U16 => 2,
            Kind::I32 | Kind::U32 | Kind::F32 => 4,
            Kind::F64 => 8,
        }
    }
    fn written(self, x: f64, is_little: bool) -> [u8; 8] {
        let mut bytes = [0; 8];
        let size = self.size() as usize;
        match self {
            Kind::Clamped => bytes[0] = clamped(x) as u8,
            Kind::F32 if x.is_nan() => bytes[..4].copy_from_slice(&f32::NAN.to_le_bytes()),
            Kind::F32 => bytes[..4].copy_from_slice(&(x as f32).to_le_bytes()),
            Kind::F64 if x.is_nan() => bytes = f64::NAN.to_le_bytes(),
            Kind::F64 => bytes = x.to_le_bytes(),
            _ => bytes[..4].copy_from_slice(&int32(x).to_le_bytes()),
        }
        if !is_little {
            bytes[..size].reverse();
        }
        bytes
    }
    fn read(self, mut bytes: [u8; 8], is_little: bool) -> f64 {
        if !is_little {
            bytes[..self.size() as usize].reverse();
        }
        let [a, b, c, d, ..] = bytes;
        match self {
            Kind::I8 => f64::from(a as i8),
            Kind::U8 | Kind::Clamped => f64::from(a),
            Kind::I16 => f64::from(i16::from_le_bytes([a, b])),
            Kind::U16 => f64::from(u16::from_le_bytes([a, b])),
            Kind::I32 => f64::from(i32::from_le_bytes([a, b, c, d])),
            Kind::U32 => f64::from(u32::from_le_bytes([a, b, c, d])),
            Kind::F32 => f64::from(f32::from_le_bytes([a, b, c, d])),
            Kind::F64 => f64::from_le_bytes(bytes),
        }
    }
}

/// What was written in one go
struct Record {
    node: Of,
    v: Val,
    /// Before the beginning of the buffer where only the end of it was copied
    start: i64,
    /// None: the trace does not tell them.
    bytes: Option<[u8; 8]>,
    /// Counts all that was written
    order: u64,
    /// How many bytes still are of it
    left: u32,
}
struct Page {
    records: [u32; PAGE],
    count: usize,
}
/// A buffer
struct Buffer {
    pages: HashMap<u64, Page>,
    count: u64,
    length: Option<u64>,
    length_from: Option<Of>,
    objects: Vec<Holder>,
    /// It can change without a write to the object that is looked at.
    is_shared: bool,
    /// What chose the place of a write, and the order of the last one that it could have hit
    chosen: Option<(Of, u64)>,
}

/// The number of a buffer. None is given twice.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub struct BufferId(u32);

/// A window onto a buffer
#[derive(Clone, Copy, Debug)]
pub struct View {
    pub buffer: BufferId,
    /// In bytes
    pub start: u64,
    /// In elements, if it is known
    pub length: Option<u64>,
    pub kind: Option<Kind>,
    pub size: u64,
    /// What chose where it begins
    pub by: Option<Of>,
}
impl View {
    fn length_in_bytes(&self) -> Option<u64> {
        self.length.map(|length| length.saturating_mul(self.size))
    }
}
/// What is written into one place
#[derive(Clone, Copy)]
pub struct Entry {
    pub node: Of,
    pub v: Val,
    /// None: something whose bytes the trace does not tell
    pub kind: Option<Kind>,
    pub is_little: bool,
}
/// What stands at a place, read as one kind
#[derive(Clone, PartialEq, Debug)]
pub struct Found {
    pub nodes: Vec<Of>,
    /// All of its bytes were written.
    pub is_whole: bool,
    /// The number that they give, if that is known
    pub v: Option<f64>,
    /// What chose the place of something that was written later, or the place that is read
    pub by: Option<Of>,
}
/// The bytes of a window, and for each one that was written what it is of. The others are 0.
pub struct Content {
    pub bytes: Vec<u8>,
    pub nodes: Vec<Option<Of>>,
}

#[derive(Default)]
pub struct Bytes {
    views: HashMap<Holder, View>,
    /// None: they are not followed any more.
    buffers: Vec<Option<Buffer>>,
    records: Vec<Option<Record>>,
    free: Vec<u32>,
    order: u64,
}
impl Buffer {
    fn at(&self, place: i64) -> Option<u32> {
        let place = u64::try_from(place).ok()?;
        let record = self.pages.get(&(place / PAGE as u64))?.records[(place % PAGE as u64) as usize];
        (record != FREE).then_some(record)
    }
    /// Gives the record that stood there.
    fn put(&mut self, place: u64, record: Option<u32>) -> Option<u32> {
        let (page, at) = (place / PAGE as u64, (place % PAGE as u64) as usize);
        if record.is_none() && !self.pages.contains_key(&page) {
            return None;
        }
        let mine = self.pages.entry(page).or_insert(Page { records: [FREE; PAGE], count: 0 });
        let was = std::mem::replace(&mut mine.records[at], record.unwrap_or(FREE));
        let was = (was != FREE).then_some(was);
        let (more, less) = (usize::from(record.is_some()), usize::from(was.is_some()));
        mine.count = mine.count + more - less;
        self.count = self.count + more as u64 - less as u64;
        if mine.count == 0 {
            self.pages.remove(&page);
        }
        was
    }
    /// The places that were written, from `start` on, in no order
    fn places(&self, start: u64, end: Option<u64>) -> Vec<u64> {
        let all = self.pages.iter().flat_map(|(page, one)| {
            let written = one.records.iter().enumerate().filter(|(_, record)| **record != FREE);
            written.map(move |(n, _)| page * PAGE as u64 + n as u64)
        });
        all.filter(|place| *place >= start && end.is_none_or(|end| *place < end)).collect()
    }
}
impl Bytes {
    /// The window that this object is, or nothing when its bytes are not followed
    pub fn view_of(&self, object: Holder) -> Option<View> {
        self.views.get(&object).copied()
    }
    fn buffer_of(&self, view: &View) -> Option<&Buffer> {
        self.buffers[view.buffer.0 as usize].as_ref()
    }
    fn change(&mut self, view: &View) -> Option<&mut Buffer> {
        self.buffers[view.buffer.0 as usize].as_mut()
    }
    pub fn is_shared(&self, view: &View) -> bool {
        self.buffer_of(view).is_some_and(|buffer| buffer.is_shared)
    }
    /// It can change without a write to the object that is looked at.
    pub fn share_buffer(&mut self, view: &View) {
        if let Some(buffer) = self.change(view) {
            buffer.is_shared = true;
        }
    }
    /// The node that decided how long the buffer is
    pub fn length_from(&self, view: &View) -> Option<Of> {
        self.buffer_of(view)?.length_from
    }

    /// A new buffer behind this object
    pub fn add(&mut self, object: Holder, kind: Option<Kind>, length: Option<u64>, length_from: Option<Of>) -> View {
        let size = kind.map_or(1, Kind::size);
        self.buffers.push(Some(Buffer {
            pages: HashMap::new(),
            count: 0,
            length: length.map(|length| length.saturating_mul(size)),
            length_from,
            objects: Vec::new(),
            is_shared: false,
            chosen: None,
        }));
        let buffer = BufferId(self.buffers.len() as u32 - 1);
        self.window(object, View { buffer, start: 0, length, kind, size, by: None })
    }
    /// Another window onto the same bytes. `start` counts bytes from the beginning of the one that is given.
    pub fn share(
        &mut self,
        object: Holder,
        of: &View,
        kind: Option<Kind>,
        start: u64,
        length: Option<u64>,
        by: Option<Of>,
    ) -> View {
        let size = kind.map_or(1, Kind::size);
        let start = of.start + start;
        let left = self.buffer_of(of).and_then(|buffer| buffer.length).map(|all| all.saturating_sub(start) / size);
        self.window(object, View { buffer: of.buffer, start, length: length.or(left), kind, size, by })
    }
    /// The whole buffer behind a typed array
    pub fn whole(&mut self, object: Holder, of: &View) -> View {
        let length = self.buffer_of(of).and_then(|buffer| buffer.length);
        self.window(object, View { buffer: of.buffer, start: 0, length, kind: None, size: 1, by: None })
    }
    fn window(&mut self, object: Holder, view: View) -> View {
        self.views.insert(object, view);
        if let Some(buffer) = self.change(&view) {
            if !buffer.objects.contains(&object) {
                buffer.objects.push(object);
            }
            buffer.is_shared |= buffer.objects.len() > 1;
        }
        view
    }
    /// Gives up following these bytes: the windows, and all that was written.
    pub fn forget(&mut self, view: &View) -> (Vec<Holder>, Vec<Of>) {
        let Some(buffer) = self.buffers[view.buffer.0 as usize].take() else { return Default::default() };
        for object in &buffer.objects {
            self.views.remove(object);
        }
        let mut all: Vec<u32> = buffer.pages.values().flat_map(|page| page.records).filter(|n| *n != FREE).collect();
        all.sort_unstable();
        all.dedup();
        let nodes = self.nodes_in(all.iter().map(|n| Some(*n)));
        for n in all {
            self.records[n as usize] = None;
            self.free.push(n);
        }
        (buffer.objects, nodes)
    }

    // ---- Writing
    fn record(&mut self, record: Record) -> u32 {
        if let Some(n) = self.free.pop() {
            self.records[n as usize] = Some(record);
            return n;
        }
        self.records.push(Some(record));
        self.records.len() as u32 - 1
    }
    fn get(&self, record: u32) -> Option<&Record> {
        self.records[record as usize].as_ref()
    }
    fn put(&mut self, view: &View, place: u64, record: Option<u32>) {
        let was = self.change(view).and_then(|buffer| buffer.put(place, record));
        if let Some(record) = record.and_then(|n| self.records[n as usize].as_mut()) {
            record.left += 1;
        }
        let Some(n) = was else { return };
        if let Some(was) = &mut self.records[n as usize] {
            was.left -= 1;
            if was.left == 0 {
                self.records[n as usize] = None;
                self.free.push(n);
            }
        }
    }
    fn is_inside(view: &View, at: i64, size: u64) -> bool {
        at >= 0 && view.length_in_bytes().is_none_or(|length| at as u64 + size <= length)
    }
    fn write_bytes(&mut self, view: &View, at: i64, size: u64, (node, v): (Of, Val), bytes: Option<[u8; 8]>) {
        if !Bytes::is_inside(view, at, size) || size == 0 {
            return;
        }
        self.order += 1;
        let start = view.start + at as u64;
        let n = self.record(Record { node, v, start: start as i64, bytes, order: self.order, left: 0 });
        for place in start..start + size {
            self.put(view, place, Some(n));
        }
    }
    /// `at` counts bytes from the beginning of the window. `size`: how many bytes something without a kind has
    pub fn write(&mut self, view: &View, at: i64, entry: Entry, size: u64) {
        let size = entry.kind.map_or(size, Kind::size);
        let bytes = match (entry.kind, entry.v) {
            (Some(kind), Val::Number(x)) => Some(kind.written(x, entry.is_little)),
            _ => None,
        };
        self.write_bytes(view, at, size, (entry.node, entry.v), bytes);
    }
    /// Something was written to a place that `by` chose. It could have been any other one, so each byte tells of it.
    pub fn choose(&mut self, view: &View, by: Of) {
        let order = self.order;
        if let Some(buffer) = self.change(view) {
            buffer.is_shared = true;
            buffer.chosen = Some((by, order));
        }
    }
    fn chosen_by(&self, view: &View, record: &Record) -> Option<Of> {
        self.buffer_of(view)?.chosen.filter(|(_, order)| record.order <= *order).map(|(by, _)| by)
    }
    /// A text in UTF-8, as far as it fits. `part_of` gives the node of one letter, where it stands and what it is.
    pub fn write_text(&mut self, view: &View, text: &[u16], mut part_of: impl FnMut(u32, &[u16]) -> (Of, Val)) -> bool {
        self.share_buffer(view);
        if text.len() as u64 > MOST_WRITTEN {
            return false;
        }
        let (mut at, mut letter) = (0, 0);
        for char in char::decode_utf16(text.iter().copied()) {
            let char = char.unwrap_or(char::REPLACEMENT_CHARACTER);
            let mut bytes = [0; 8];
            let size = char.encode_utf8(&mut bytes).len();
            if view.length.is_some_and(|length| (at + size) as u64 > length) {
                break;
            }
            let units = char.len_utf16(); // Half of a pair alone is one letter as well.
            let part = part_of(letter as u32, &text[letter..letter + units]);
            self.write_bytes(view, at as i64, size as u64, part, Some(bytes));
            at += size;
            letter += units;
        }
        true
    }
    /// All of the window comes from one call. False when that is too much to write down
    pub fn write_all(&mut self, view: &View, node: Of, v: Val) -> bool {
        self.share_buffer(view);
        let Some(length) = view.length_in_bytes().filter(|length| *length <= MOST_WRITTEN) else { return false };
        self.write_bytes(view, 0, length, (node, v), None);
        true
    }
    /// Bytes of one window into another one. They can be the same bytes.
    pub fn copy(&mut self, from: &View, bytes: (i64, i64), into: &View, at: i64, store: &mut Store) -> bool {
        self.share_buffer(into);
        let (start, end) = bytes;
        if end - start > MOST_WRITTEN as i64 {
            return false;
        }
        let begin = from.start as i64;
        let found: Vec<Option<u32>> =
            (start..end).map(|n| self.buffer_of(from).and_then(|buffer| buffer.at(begin + n))).collect();
        // One of them can be overwritten before it is copied.
        let mut moved: HashMap<u32, u32> = HashMap::new();
        let by = into.start as i64 + at - (begin + start);
        for n in found.iter().copied().flatten() {
            let Some(record) = self.get(n).filter(|_| !moved.contains_key(&n)) else { continue };
            let chosen = self.chosen_by(from, record);
            let (v, start, bytes) = (record.v, record.start + by, record.bytes);
            let node = chosen.map_or(record.node, |by| store.add(What::Picked, vec![record.node, by], v));
            self.order += 1;
            let copy = self.record(Record { node, v, start, bytes, order: self.order, left: 0 });
            moved.insert(n, copy);
        }
        for (n, record) in found.iter().enumerate() {
            let place = into.start as i64 + at + n as i64;
            self.put(into, place as u64, record.map(|n| moved[&n]));
        }
        true
    }
    /// Nobody knows any more what is in this window.
    pub fn clear(&mut self, view: &View) {
        let end = view.length_in_bytes().map(|length| view.start.saturating_add(length));
        let places = self.buffer_of(view).map(|buffer| buffer.places(view.start, end)).unwrap_or_default();
        for place in places {
            self.put(view, place, None);
        }
    }

    // ---- Reading
    /// `at` counts bytes. Nothing when nobody wrote there, unless a reading chose the window.
    pub fn read(&self, view: &View, at: i64, kind: Option<Kind>, is_little: bool) -> Option<Found> {
        let kind = kind.unwrap_or(Kind::U8);
        let size = kind.size() as usize;
        let buffer = self.buffer_of(view)?;
        let first = view.start as i64 + at;
        let mut records = [None; 8];
        for (n, record) in records[..size].iter_mut().enumerate() {
            *record = buffer.at(first + n as i64);
        }
        let records = &records[..size];
        if view.by.is_none() && records.iter().all(Option::is_none) {
            return None;
        }
        let (mut bytes, mut is_known, mut by) = ([0; 8], true, view.by);
        for (n, record) in records.iter().enumerate() {
            let Some(record) = record.and_then(|n| self.get(n)) else { continue };
            match record.bytes {
                Some(own) => bytes[n] = own[(first + n as i64 - record.start) as usize],
                None => is_known = false,
            }
            by = self.chosen_by(view, record).or(by);
        }
        Some(Found {
            nodes: self.nodes_in(records.iter().copied()),
            is_whole: records.iter().all(Option::is_some),
            v: is_known.then(|| kind.read(bytes, is_little)),
            by,
        })
    }
    /// What read() gives for each element that was written to. For all, if a reading chose the window
    pub fn elements(&self, view: &View) -> Vec<(u64, Found)> {
        let Some(buffer) = self.buffer_of(view) else { return Vec::new() };
        let is_every = |length: u64| match view.by {
            Some(_) => length <= MOST_WRITTEN,
            None => length.saturating_mul(view.size) < buffer.count,
        };
        let mut places: Vec<u64> = match view.length.filter(|length| is_every(*length)) {
            Some(length) => (0..length).collect(),
            None => {
                let end = view.length_in_bytes().map(|length| view.start.saturating_add(length));
                buffer.places(view.start, end).iter().map(|place| (place - view.start) / view.size).collect()
            }
        };
        places.sort_unstable();
        places.dedup();
        let read = |n: u64| Some((n, self.read(view, (n * view.size) as i64, view.kind, true)?));
        places.into_iter().filter_map(read).collect()
    }
    /// Nothing when some bytes are not known
    pub fn content_of(&self, view: &View, store: &mut Store) -> Option<Content> {
        let count = view.length_in_bytes().filter(|count| *count <= MOST_WRITTEN)?;
        let buffer = self.buffer_of(view)?;
        let mut all = Content { bytes: vec![0; count as usize], nodes: vec![None; count as usize] };
        let mut known: HashMap<u32, Of> = HashMap::new();
        for n in 0..count as usize {
            let place = view.start as i64 + n as i64;
            let Some((number, record)) = buffer.at(place).and_then(|n| Some((n, self.get(n)?))) else { continue };
            all.bytes[n] = record.bytes?[(place - record.start) as usize];
            let node = known.entry(number).or_insert_with(|| {
                let chosen = self.chosen_by(view, record);
                chosen.map_or(record.node, |by| store.add(What::Picked, vec![record.node, by], record.v))
            });
            all.nodes[n] = Some(*node);
        }
        Some(all)
    }
    /// Each node once, in the order in which it is met
    fn nodes_in(&self, records: impl Iterator<Item = Option<u32>>) -> Vec<Of> {
        let mut seen = HashSet::new();
        records
            .flatten()
            .filter_map(|n| self.get(n))
            .map(|record| record.node)
            .filter(|node| seen.insert(*node))
            .collect()
    }
    /// All that is still asked about here, for whoever throws away the others
    pub fn nodes(&self) -> impl Iterator<Item = Of> + '_ {
        let buffers = self.buffers.iter().flatten();
        let of_buffers =
            buffers.flat_map(|buffer| buffer.length_from.into_iter().chain(buffer.chosen.map(|(by, _)| by)));
        let of_views = self.views.values().filter_map(|view| view.by);
        self.records.iter().flatten().map(|record| record.node).chain(of_buffers).chain(of_views)
    }
}
