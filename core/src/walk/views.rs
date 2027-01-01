//! Which objects show the same bytes: typed arrays, their buffers and DataViews. For all but those whose elements are
//! of one size a write to one makes the others uncertain.

use super::node::N;
use super::place::{Holder, Table};
use super::state::State;
use super::words::What;
use crate::elements::Element;
use crate::lifted::{Reach, Shown, Shows};
use crate::value::Val;

#[derive(Clone, Copy)]
struct View {
    object: Val,
    store: usize,
    /// Its first byte. Nothing for one whose places are its own.
    start: Option<f64>,
    place: Spot,
}
/// Where an object lies in its buffer. Here `start` is only missing if nobody knows it.
#[derive(Clone, Copy)]
struct Spot {
    start: Option<f64>,
    reach: Reach,
    is_data: bool,
}
const NOWHERE: Spot = Spot { start: None, reach: Reach::Unknown, is_data: false };
#[derive(Default)]
struct Store {
    views: Vec<Holder>,
    /// The first typed array, and where it begins: the one whose places all views of the same size use
    home: Option<(Val, f64)>,
    /// How many bytes there are, if the script made them with that many
    size: Option<f64>,
}
#[derive(Default)]
pub struct ViewsOfBytes {
    stores: Vec<Store>,
    of: Table<Holder, View>,
    /// Typed arrays and buffers that were made here with bytes of their own, and how many
    new: Table<Holder, Option<f64>>,
}
/// Whether `new about(...)` gave `v` bytes of its own, and how many
pub(super) fn new_bytes(s: &State, v: Val, about: &str, args: &[N]) -> Option<Option<f64>> {
    let first = args.first().map(|n| s.v(*n))?;
    let size = if matches!(about, "ArrayBuffer" | "SharedArrayBuffer") { Some(1.0) } else { size_of(s, v) };
    match first {
        Val::Number(n) => size.map(|size| whole(Val::Number(n)).map(|n| n * size)),
        _ if is_class(about) && matches!(s.what(first), Some(What::Array | What::Typed)) => Some(None),
        _ => None,
    }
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
    /// Whether it shows bytes that others can show as well
    pub fn has(&self, s: &State, object: Val) -> bool {
        s.id_of(object).is_some_and(|id| self.of.contains_key(&id))
    }
    /// The same by their numbers
    pub fn beside(&self, id: Holder) -> Vec<Holder> {
        let Some(view) = self.of.get(&id) else { return Vec::new() };
        self.stores[view.store].views.iter().copied().filter(|other| *other != id).collect()
    }
    /// Where an object lies among the bytes that it shows
    pub fn shown(&self, s: &State, object: Val) -> Option<Shown> {
        let view = self.of.get(&s.id_of(object)?)?;
        let Spot { start, reach, is_data } = view.place;
        let what = match s.what(object) {
            Some(What::Typed) => {
                Shows::Entries(crate::verdict::comparison::typed_kind(s.about(object)).and_then(Element::of_class))
            }
            _ if is_data => Shows::Data,
            _ => Shows::Buffer,
        };
        Some(Shown { store: u32::try_from(view.store).ok()?, size: self.stores[view.store].size, what, start, reach })
    }
    /// How many entries a typed array was made with
    pub fn length(&self, s: &State, object: Val) -> Option<f64> {
        let size = self.new.get(&s.id_of(object)?).copied()??;
        Some(size / size_of(s, object)?)
    }
    /// It was made with bytes of its own, so it begins with the first of them.
    pub fn is_new(&mut self, s: &State, object: Val, size: Option<f64>) {
        if let Some(id) = s.id_of(object) {
            self.new.insert(id, size);
        }
    }
    // One that is added to a store as the first
    fn whole(&mut self, s: &State, store: usize, object: Val, is_buffer: bool) -> Spot {
        let size = s.id_of(object).and_then(|id| self.new.get(&id).copied());
        if let Some(size) = size {
            self.stores[store].size = self.stores[store].size.or(size);
        }
        let start = Some(0.0).filter(|_| is_buffer || size.is_some());
        Spot { start, reach: if start.is_some() { Reach::ToEnd } else { Reach::Unknown }, is_data: false }
    }
    // Each of these gives the objects of which nothing is certain any more.
    /// `v` is `from.subarray(first)`.
    pub fn part(&mut self, s: &State, from: Val, first: Val, v: Val) -> Vec<Val> {
        let (Val::Object(_), Val::Object(_), Some(id)) = (from, v, s.id_of(from)) else { return Vec::new() };
        let view = match self.of.get(&id) {
            Some(view) => *view,
            None => {
                let store = self.new_store();
                let place = self.whole(s, store, from, false);
                self.add(s, store, from, Some(0.0), place)
            }
        };
        let first = if matches!(first, Val::Undefined) { Some(0.0) } else { whole(first).filter(|n| *n >= 0.0) };
        let behind = |start: Option<f64>| Some(start? + first? * size_of(s, from)?);
        let place = Spot { start: behind(view.place.start), ..NOWHERE };
        self.join(s, view.store, v, behind(view.start), place)
    }
    /// `v` is `new about(buffer, start, count)`.
    pub fn made(&mut self, s: &State, v: Val, buffer: Val, [start, count]: [Val; 2], about: &str) -> Vec<Val> {
        let is_view = about == "DataView" || is_class(about);
        let (Val::Object(_), Some(id)) = (v, s.id_of(buffer)) else { return Vec::new() };
        let is_copied = s.what(buffer) == Some(What::Array);
        if s.what(buffer) == Some(What::Typed) || is_copied || !is_view {
            return Vec::new();
        }
        let store = match self.of.get(&id) {
            Some(view) => view.store,
            None => {
                let store = self.new_store();
                let place = self.whole(s, store, buffer, true);
                self.add(s, store, buffer, None, place).store
            }
        };
        let start = if matches!(start, Val::Undefined) { Some(0.0) } else { whole(start) };
        let reach = match count {
            Val::Undefined => Reach::ToEnd,
            count => whole(count).map_or(Reach::Unknown, Reach::Count),
        };
        self.join(s, store, v, start, Spot { start, reach, is_data: about == "DataView" })
    }
    /// `buffer` is `object.buffer`.
    pub fn behind(&mut self, s: &State, object: Val, buffer: Val) -> Vec<Val> {
        let (Some(a), Some(b)) = (s.id_of(object), s.id_of(buffer)) else { return Vec::new() };
        match (self.of.get(&a).map(|view| view.store), self.of.get(&b).map(|view| view.store)) {
            (Some(one), Some(other)) if one == other => Vec::new(),
            (None, None) => {
                let store = self.new_store();
                for (one, is_buffer) in [(object, false), (buffer, true)] {
                    let place = self.whole(s, store, one, is_buffer);
                    self.add(s, store, one, None, place);
                }
                Vec::new()
            }
            (Some(store), None) => {
                let place = self.whole(s, store, buffer, true);
                self.add(s, store, buffer, None, place);
                Vec::new()
            }
            (None, Some(store)) => {
                let place = self.whole(s, store, object, false);
                self.join(s, store, object, None, place)
            }
            (Some(one), Some(other)) => {
                // Two stores turn out to be one. Where their views begin in it is not known.
                let ids = self.stores[one].views.iter().chain(&self.stores[other].views);
                let all: Vec<View> = ids.map(|id| self.of[id]).collect();
                let size = self.stores[one].size.or(self.stores[other].size);
                let store = self.new_store();
                self.stores[store].size = size;
                for view in &all {
                    self.add(s, store, view.object, None, view.place);
                }
                all.into_iter().map(|view| view.object).collect()
            }
        }
    }
    fn new_store(&mut self) -> usize {
        self.stores.push(Store::default());
        self.stores.len() - 1
    }
    fn add(&mut self, s: &State, store: usize, object: Val, start: Option<f64>, place: Spot) -> View {
        let view = View { object, store, start, place };
        if let Some(id) = s.id_of(object) {
            self.stores[store].views.push(id);
            self.of.insert(id, view);
        }
        if let (Some(start), None) = (start, self.stores[store].home) {
            self.stores[store].home = Some((object, start));
        }
        view
    }
    fn join(&mut self, s: &State, store: usize, v: Val, start: Option<f64>, place: Spot) -> Vec<Val> {
        if s.id_of(v).is_none_or(|id| self.of.contains_key(&id)) {
            return Vec::new();
        }
        let sized = start.zip(size_of(s, v));
        let fits = sized.is_some_and(|(start, size)| match self.stores[store].home {
            None => true,
            Some((home, begin)) => size_of(s, home) == Some(size) && start >= begin && (start - begin) % size == 0.0,
        });
        self.add(s, store, v, start.filter(|_| fits), place);
        if fits {
            Vec::new()
        } else {
            vec![v]
        }
    }
}
