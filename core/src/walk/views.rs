//! Which objects show the same bytes: typed arrays, their buffers and DataViews. For all but those whose elements are
//! of one size a write to one makes the others uncertain.

use super::place::{Holder, Table};
use super::state::State;
use super::words::What;
use crate::value::Val;

#[derive(Clone, Copy)]
struct View {
    object: Val,
    store: usize,
    /// Its first byte. Nothing for one whose places are its own.
    start: Option<f64>,
}
#[derive(Default)]
struct Store {
    views: Vec<Holder>,
    /// The first typed array, and where it begins: the one whose places all views of the same size use
    home: Option<(Val, f64)>,
}
#[derive(Default)]
pub struct ViewsOfBytes {
    stores: Vec<Store>,
    of: Table<Holder, View>,
}
fn size_of(s: &State, object: Val) -> Option<f64> {
    if s.what(object) != Some(What::Typed) {
        return None;
    }
    Some(match s.about(object) {
        "i8" | "u8" | "clamped" => 1.0,
        "i16" | "u16" => 2.0,
        "i32" | "u32" | "f32" => 4.0,
        "f64" => 8.0,
        _ => return None,
    })
}
fn is_class(about: &str) -> bool {
    let kind = about.strip_suffix("Array");
    kind.is_some_and(|kind| {
        matches!(
            kind,
            "Int8" | "Uint8" | "Uint8Clamped" | "Int16" | "Uint16" | "Int32" | "Uint32" | "Float32" | "Float64"
        )
    })
}
fn whole(v: Val) -> Option<f64> {
    match v {
        Val::Number(x) if x.is_finite() && x.fract() == 0.0 => Some(x),
        _ => None,
    }
}
impl ViewsOfBytes {
    /// The other objects with these bytes
    pub fn others(&self, s: &State, object: Val) -> Vec<Val> {
        let Some(id) = s.id_of(object) else { return Vec::new() };
        self.beside(id).into_iter().map(|other| self.of[&other].object).collect()
    }
    /// The same by their numbers
    pub fn beside(&self, id: Holder) -> Vec<Holder> {
        let Some(view) = self.of.get(&id) else { return Vec::new() };
        self.stores[view.store].views.iter().copied().filter(|other| *other != id).collect()
    }
    // Each of these gives the objects of which nothing is certain any more.
    /// `v` is `from.subarray(first)`.
    pub fn part(&mut self, s: &State, from: Val, first: Val, v: Val) -> Vec<Val> {
        let (Val::Object(_), Val::Object(_), Some(id)) = (from, v, s.id_of(from)) else { return Vec::new() };
        let view = match self.of.get(&id) {
            Some(view) => *view,
            None => {
                let store = self.new_store();
                self.add(s, store, from, Some(0.0))
            }
        };
        let first = if matches!(first, Val::Undefined) { Some(0.0) } else { whole(first).filter(|n| *n >= 0.0) };
        let start = view.start.zip(first).map(|(start, first)| start + first * size_of(s, from).unwrap_or(f64::NAN));
        self.join(s, view.store, v, start)
    }
    /// `v` is `new about(buffer, start)`.
    pub fn made(&mut self, s: &State, v: Val, buffer: Val, start: Val, about: &str) -> Vec<Val> {
        let is_view = about == "DataView" || is_class(about);
        let (Val::Object(_), Some(id)) = (v, s.id_of(buffer)) else { return Vec::new() };
        if s.what(buffer) == Some(What::Typed) || !is_view {
            return Vec::new();
        }
        let store = match self.of.get(&id) {
            Some(view) => view.store,
            None => {
                let store = self.new_store();
                self.add(s, store, buffer, None).store
            }
        };
        let start = if matches!(start, Val::Undefined) { Some(0.0) } else { whole(start) };
        self.join(s, store, v, start)
    }
    /// `buffer` is `object.buffer`.
    pub fn behind(&mut self, s: &State, object: Val, buffer: Val) -> Vec<Val> {
        let (Some(a), Some(b)) = (s.id_of(object), s.id_of(buffer)) else { return Vec::new() };
        match (self.of.get(&a).map(|view| view.store), self.of.get(&b).map(|view| view.store)) {
            (Some(one), Some(other)) if one == other => Vec::new(),
            (None, None) => {
                let store = self.new_store();
                self.add(s, store, object, None);
                self.add(s, store, buffer, None);
                Vec::new()
            }
            (Some(store), None) => {
                self.add(s, store, buffer, None);
                Vec::new()
            }
            (None, Some(store)) => self.join(s, store, object, None),
            (Some(one), Some(other)) => {
                // Two stores turn out to be one. Where their views begin in it is not known.
                let ids = self.stores[one].views.iter().chain(&self.stores[other].views);
                let all: Vec<Val> = ids.map(|id| self.of[id].object).collect();
                let store = self.new_store();
                for object in &all {
                    self.add(s, store, *object, None);
                }
                all
            }
        }
    }
    fn new_store(&mut self) -> usize {
        self.stores.push(Store::default());
        self.stores.len() - 1
    }
    fn add(&mut self, s: &State, store: usize, object: Val, start: Option<f64>) -> View {
        let view = View { object, store, start };
        if let Some(id) = s.id_of(object) {
            self.stores[store].views.push(id);
            self.of.insert(id, view);
        }
        if let (Some(start), None) = (start, self.stores[store].home) {
            self.stores[store].home = Some((object, start));
        }
        view
    }
    fn join(&mut self, s: &State, store: usize, v: Val, start: Option<f64>) -> Vec<Val> {
        if s.id_of(v).is_none_or(|id| self.of.contains_key(&id)) {
            return Vec::new();
        }
        let sized = start.zip(size_of(s, v));
        let fits = sized.is_some_and(|(start, size)| match self.stores[store].home {
            None => true,
            Some((home, begin)) => size_of(s, home) == Some(size) && start >= begin && (start - begin) % size == 0.0,
        });
        self.add(s, store, v, start.filter(|_| fits));
        if fits {
            Vec::new()
        } else {
            vec![v]
        }
    }
}
