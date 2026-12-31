//! What is known when a run is over: what lies in each place, and of which objects nobody can tell what they hold. The
//! same as memoryAfter() of src/recorded-result.js.

use crate::formula::kind::Kind;
use crate::formula::Formulas;
use crate::lifted::{Call, Key, Lifted, Place, Run};
use crate::value::Val;
use std::collections::{HashMap, HashSet};

/// Values that are compared, in all lists together
pub const MOST: usize = 50_000;

/// Functions of the language that only read what they are given. After any other, such as splice or Object.assign, the
/// recording does not say what a list or an object holds.
pub fn only_reads(name: &str) -> bool {
    const READS: &str =
        "at codePointAt concat entries every filter find findIndex findLast findLastIndex flat forEach \
        from fromCharCode get getOwnPropertyNames has hasOwn hasOwnProperty includes indexOf isArray join keys \
        lastIndexOf map reduce reduceRight slice some String stringify subarray toString values";
    let is_word = |c: char| c.is_ascii_alphanumeric() || c == '_';
    let makes_list = name.strip_suffix("Array").is_some_and(|kind| !kind.is_empty() && kind.chars().all(is_word));
    makes_list || READS.split(' ').any(|one| one == name)
}

#[derive(Default)]
pub struct After {
    cells: HashMap<Place, Val>,
    /// In the order in which they were met
    pub order: Vec<Place>,
    /// The places that were only read
    pub seen: HashSet<Place>,
    /// Objects that something changed without a word about what they hold now
    pub changed: HashSet<u32>,
    /// Entries that lay behind the end when a list was made shorter
    pub gone: HashSet<Place>,
    /// An object that shift() or its like changed -> the places in it that are known from later on
    pub since: HashMap<u32, HashSet<Place>>,
}
fn holder_of(place: Place) -> Option<u32> {
    if let Place::Entry(id, _) = place {
        Some(id)
    } else {
        None
    }
}
impl After {
    pub fn get(&self, place: Place) -> Option<Val> {
        self.cells.get(&place).copied()
    }
    fn set(&mut self, place: Place, v: Val) -> Option<Val> {
        let was = self.cells.insert(place, v);
        if was.is_none() {
            self.order.push(place);
        }
        was
    }
    fn later_of(&mut self, place: Place) -> Option<&mut HashSet<Place>> {
        holder_of(place).and_then(|id| self.since.get_mut(&id))
    }
    fn write(&mut self, all: &Formulas, place: Place, v: Val) {
        let was = self.set(place, v);
        self.seen.remove(&place);
        self.gone.remove(&place);
        if let Some(later) = self.later_of(place) {
            later.insert(place);
        }
        // `list.length = 3`, as pop() does it
        let (Val::Number(v), Place::Entry(list, Key::Name(name))) = (v, place) else { return };
        if !all.is_word(name, "length") {
            return;
        }
        let end = if let Some(Val::Number(was)) = was { was.min(v + MOST as f64) } else { f64::NAN };
        let mut n = v;
        // A length is whole and not below zero, and never so large that one more is the same number.
        while n >= 0.0 && n.fract() == 0.0 && n < f64::from(u32::MAX) {
            let entry = Place::Entry(list, Key::Index(n as u32));
            if !(n < end || self.cells.contains_key(&entry)) {
                break;
            }
            self.gone.insert(entry);
            n += 1.0;
        }
    }
    fn read(&mut self, place: Place, v: Val) {
        let is_known = match self.later_of(place) {
            Some(later) => !later.insert(place),
            None => self.cells.contains_key(&place),
        };
        if !is_known {
            self.set(place, v);
            self.seen.insert(place);
        }
    }
    fn call(&mut self, all: &mut Formulas, lifted: &Lifted, call: &Call) {
        // A literal such as { a: 1 }: nothing says what it began with.
        if let (true, Val::Object(id)) = (all.is(call.f, Kind::FRESH), call.v) {
            if all.name(call.f, 0).as_deref() == Some("unknown") {
                self.changed.insert(id);
            }
        }
        let callee = if let Some(Val::Object(id)) = call.callee { lifted.kinds.get(&id) } else { None };
        let about = callee.map(|kind| all.written(kind.about));
        // What functions of the script write is in `aside`.
        let is_of_script = callee.is_some_and(|kind| all.is_word(kind.what, "function"));
        if is_of_script || about.as_deref().is_some_and(only_reads) {
            return;
        }
        let writes = about.as_deref().is_some_and(crate::walk::words::is_writing);
        for id in call.given.iter().filter_map(|id| u32::try_from(*id).ok()) {
            self.changed.insert(id);
            if writes {
                self.since.insert(id, HashSet::new());
            }
        }
    }
    pub fn of(all: &mut Formulas, lifted: &Lifted, run: &Run) -> After {
        let mut after = After::default();
        let (from, until) = run.time;
        let mut inside: Vec<_> = lifted.steps.iter().filter(|s| s.at >= from && s.at <= until).collect();
        inside.sort_by(|a, b| a.at.total_cmp(&b.at));
        for x in inside.into_iter().flat_map(|step| &step.stretches) {
            for place in &x.read_order {
                after.read(*place, x.reads[place]);
            }
            for e in &x.effects {
                match holder_of(e.place).filter(|_| e.is_unnamed) {
                    Some(id) => _ = after.changed.insert(id),
                    None => after.write(all, e.place, e.v),
                }
            }
            for (place, v) in &x.aside {
                after.write(all, *place, *v);
            }
            for call in &x.calls {
                after.call(all, lifted, call);
            }
        }
        after
    }
}
