//! Lists that show the same bytes: what is written into one of them changes what the others hold.

use crate::lifted::{Key, Place, Shown, Shows};
use std::collections::{HashMap, HashSet};
use std::ops::Range;

/// The objects of a recording that show bytes of a buffer
pub struct SameBytes<'a> {
    shown: &'a HashMap<u32, Shown>,
    of: HashMap<u32, Vec<u32>>,
}
impl<'a> SameBytes<'a> {
    pub fn new(shown: &'a HashMap<u32, Shown>) -> Self {
        let mut of: HashMap<u32, Vec<u32>> = HashMap::new();
        for (id, one) in shown {
            of.entry(one.store).or_default().push(*id);
        }
        of.values_mut().for_each(|ids| ids.sort_unstable());
        Self { shown, of }
    }
    pub fn is_empty(&self) -> bool {
        self.shown.is_empty()
    }
    pub fn get(&self, id: u32) -> Option<&'a Shown> {
        self.shown.get(&id)
    }
    /// All that show this buffer
    pub fn of(&self, store: u32) -> &[u32] {
        self.of.get(&store).map_or(&[], |ids| ids)
    }
    /// The entry of an object that shows bytes, if the place is one
    pub fn entry(&self, place: Place) -> Option<(u32, u32, &'a Shown)> {
        let Place::Entry(id, Key::Index(n)) = place else { return None };
        Some((id, n, self.shown.get(&id)?))
    }
}
/// The bytes of the nth entry
pub fn bytes_of(one: &Shown, n: u32) -> Option<Range<u64>> {
    let Shows::Entries(Some(kind)) = one.what else { return None };
    let size = kind.size() as u64;
    let from = one.start? as u64 + u64::from(n) * size;
    Some(from..from + size)
}
/// The entries that show any of these bytes
pub fn entries_at(one: &Shown, bytes: &Range<u64>) -> Option<Range<u32>> {
    let Shows::Entries(Some(kind)) = one.what else { return None };
    let (start, size) = (one.start? as u64, kind.size() as u64);
    let [from, to] = [bytes.start.saturating_sub(start) / size, bytes.end.saturating_sub(start).div_ceil(size)];
    Some(u32::try_from(from).ok()?..u32::try_from(to).ok()?)
}

/// The bytes that something wrote, through any of the objects
#[derive(Default)]
pub struct Overwritten {
    bytes: HashSet<(u32, u64)>,
    /// Buffers of which nobody knows which bytes
    whole: HashSet<u32>,
}
impl Overwritten {
    pub fn write(&mut self, same: &SameBytes, place: Place) {
        let Some((_, n, one)) = same.entry(place) else { return };
        match bytes_of(one, n) {
            Some(bytes) => self.bytes.extend(bytes.map(|at| (one.store, at))),
            None => _ = self.whole.insert(one.store),
        }
    }
    pub fn write_all(&mut self, same: &SameBytes, id: u32) {
        self.whole.extend(same.get(id).map(|one| one.store));
    }
    /// Whether what the place holds can come from there
    pub fn has(&self, same: &SameBytes, place: Place) -> bool {
        let Some((_, n, one)) = same.entry(place) else { return false };
        if self.whole.contains(&one.store) {
            return true;
        }
        match bytes_of(one, n) {
            Some(mut bytes) => bytes.any(|at| self.bytes.contains(&(one.store, at))),
            None => self.bytes.iter().any(|(store, _)| *store == one.store),
        }
    }
}
