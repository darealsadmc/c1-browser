//! Which objects show the same bytes: typed arrays, their buffers and DataViews. Those whose elements are of one size
//! share the entries of the first of them, moved by where they begin. For all others a write to one makes the others
//! uncertain.

use super::place::{Holder, Table};
use crate::value::{int32, Val};

/// An object that shows bytes
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Shows {
    pub id: Holder,
    /// How many bytes an element has, if it is a typed array of one of these kinds
    pub size: Option<u32>,
}
/// How many bytes an element of a typed array has. `kind`: as the trace says it
pub fn size_of(kind: &str) -> Option<u32> {
    Some(match kind {
        "i8" | "u8" | "clamped" => 1,
        "i16" | "u16" => 2,
        "i32" | "u32" | "f32" => 4,
        "f64" => 8,
        _ => return None,
    })
}
/// What an element holds when a value was written into it
pub fn kept(kind: &str, v: Val) -> Val {
    let Val::Number(x) = v else { return v };
    let n = int32(x);
    Val::Number(match kind {
        "i8" => f64::from(n as i8),
        "u8" => f64::from(n as u8),
        // To the nearest one, and from the middle to the even one
        "clamped" => x.clamp(0.0, 255.0).round_ties_even().max(0.0) + 0.0,
        "i16" => f64::from(n as i16),
        "u16" => f64::from(n as u16),
        "i32" => f64::from(n),
        "u32" => f64::from(n as u32),
        "f32" => f64::from(x as f32),
        _ => x,
    })
}

struct View {
    of: Shows,
    /// Its first byte, if that is known and its elements are those of the first array of the store
    start: Option<u64>,
}
#[derive(Default)]
struct Store {
    views: Vec<View>,
    /// The array whose entries count for all with a `start`, and its first byte
    home: Option<(Shows, u64)>,
    /// How many have no `start`
    apart: usize,
}
#[derive(Default)]
pub struct ShownBytes {
    stores: Vec<Store>,
    /// The store of each object, and its place there
    of: Table<Holder, (usize, usize)>,
}
impl ShownBytes {
    fn view(&self, id: Holder) -> Option<(&Store, &View)> {
        let (store, at) = *self.of.get(&id)?;
        let store = &self.stores[store];
        Some((store, &store.views[at]))
    }
    /// The object that the entries of this one are kept with, and which of them its first one is
    pub fn home(&self, id: Holder) -> (Holder, u32) {
        let found = self.view(id).and_then(|(store, view)| {
            let (home, first) = store.home?;
            Some((home.id, u32::try_from((view.start? - first) / u64::from(home.size?)).ok()?))
        });
        found.unwrap_or((id, 0))
    }
    /// The other objects with these bytes. `is_entry`: without those that share its entries, for a write to one of them
    pub fn others(&self, id: Holder, is_entry: bool) -> Vec<Holder> {
        let Some((store, own)) = self.view(id) else { return Vec::new() };
        if is_entry && own.start.is_some() && store.apart == 0 {
            return Vec::new();
        }
        let shares = |view: &&View| is_entry && own.start.is_some() && view.start.is_some();
        store.views.iter().filter(|view| view.of.id != id && !shares(view)).map(|view| view.of.id).collect()
    }

    // ---- Each of these gives the objects of which nothing is certain any more.
    /// `part` is `from.subarray(first)`.
    pub fn part(&mut self, from: Shows, first: Val, part: Shows) -> Vec<Holder> {
        let store = match self.of.get(&from.id) {
            Some((store, _)) => *store,
            None => {
                let store = self.new_store();
                self.add(store, from, Some(0).filter(|_| from.size.is_some()));
                store
            }
        };
        let start = self.view(from.id).and_then(|(_, view)| view.start);
        let first = first_of(first).zip(from.size).map(|(first, size)| first * u64::from(size));
        self.join(store, part, start.zip(first).map(|(start, first)| start + first))
    }
    /// `view` was made with `new` on a buffer.
    pub fn made(&mut self, view: Shows, buffer: Shows, start: Val) -> Vec<Holder> {
        let store = self.store_of(buffer);
        self.join(store, view, first_of(start))
    }
    /// `buffer` is `object.buffer`.
    pub fn behind(&mut self, object: Shows, buffer: Shows) -> Vec<Holder> {
        match [object, buffer].map(|one| self.of.get(&one.id).map(|(store, _)| *store)) {
            [Some(one), Some(other)] if one == other => Vec::new(),
            // Two stores turn out to be one. Where the views of one begin in the other is not known.
            [Some(one), Some(other)] => {
                let mut all = std::mem::take(&mut self.stores[one]).views;
                all.append(&mut std::mem::take(&mut self.stores[other]).views);
                all.iter().for_each(|view| self.add(one, view.of, None));
                all.iter().map(|view| view.of.id).collect()
            }
            [None, Some(store)] => self.join(store, object, None),
            [_, None] => {
                let store = self.store_of(object);
                self.add(store, buffer, None);
                Vec::new()
            }
        }
    }
    fn new_store(&mut self) -> usize {
        self.stores.push(Store::default());
        self.stores.len() - 1
    }
    fn store_of(&mut self, one: Shows) -> usize {
        if let Some((store, _)) = self.of.get(&one.id) {
            return *store;
        }
        let store = self.new_store();
        self.add(store, one, None);
        store
    }
    fn add(&mut self, store: usize, of: Shows, start: Option<u64>) {
        self.of.insert(of.id, (store, self.stores[store].views.len()));
        let store = &mut self.stores[store];
        store.views.push(View { of, start });
        store.apart += usize::from(start.is_none());
        if let (Some(start), None) = (start, store.home) {
            store.home = Some((of, start));
        }
    }
    fn join(&mut self, store: usize, view: Shows, start: Option<u64>) -> Vec<Holder> {
        if self.of.contains_key(&view.id) {
            return Vec::new();
        }
        let start = start.zip(view.size).map(|(start, size)| (start, u64::from(size)));
        let start = start.filter(|(start, size)| match self.stores[store].home {
            None => true,
            Some((home, first)) => home.size == view.size && *start >= first && (start - first) % size == 0,
        });
        self.add(store, view, start.map(|(start, _)| start));
        if start.is_some() {
            Vec::new()
        } else {
            vec![view.id]
        }
    }
}
// Where something begins, when it is not given or a whole number
fn first_of(v: Val) -> Option<u64> {
    match v {
        Val::Undefined => Some(0),
        Val::Number(x) if x >= 0.0 && x <= f64::from(u32::MAX) && x.fract() == 0.0 => Some(x as u64),
        _ => None,
    }
}
