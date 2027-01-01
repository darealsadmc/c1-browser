//! What a VM held at every step of its runs. Not one object for each step: every write stands once in packed arrays, in
//! the order it happened, and once more sorted by place, so what a place held at any step is found by halving.
//!
//! A place is a cell of an object, `17.3`, a variable that functions share, `c4.2` (scope 4, slot 2), or a register of
//! a function of the interpreter in one run, `0:f3.r4`. What was seen at a place before anything wrote there counts as
//! there from the beginning.

use super::list_changes::{Known, MOST_GONE};
use super::names::PlaceName;
use super::place::{Holder, Key};
use super::words::Word;
use crate::value::{Texts, Val};
use std::cell::OnceCell;
use std::collections::{BTreeSet, HashMap};

/// Whose places these are
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Owner {
    /// An object or a scope
    Object(Holder),
    /// The registers of a function of the interpreter in one run
    Registers { run: u32, function: u32 },
    /// A variable of a scope that was not seen, in one run
    Named { run: u32, name: PlaceName },
    /// A name that a `with` looked up in one run
    With { run: u32, name: Word },
}
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub struct Spot {
    pub owner: Owner,
    pub key: Key,
}
/// The number of a place, of a step and of a write
pub type PlaceId = u32;
pub type Step = usize;

/// `N` is how the lifted program calls it.
pub struct Place<N> {
    pub spot: Spot,
    pub name: N,
    pub run: u32,
    /// The value that was seen there before anything wrote, and the step that found it
    first: Option<usize>,
    pub seen: Option<Step>,
}
/// A function of the language, and the function that called it
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub struct By {
    pub name: u32,
    pub code: Option<u32>,
}

// What kind of value each is, and a number that says the rest. Together they take nine bytes, and there are as many as
// writes.
#[derive(Default)]
struct Values {
    kinds: Vec<u8>,
    numbers: Vec<f64>,
}
const LOST: u8 = 0;
impl Values {
    fn packed(v: Known) -> (u8, f64) {
        match v {
            None => (LOST, 0.0),
            Some(Val::Undefined) => (1, 0.0),
            Some(Val::Null) => (2, 0.0),
            Some(Val::Bool(is)) => (3 + u8::from(is), 0.0),
            Some(Val::Number(x)) => (5, x),
            Some(Val::Text(n)) => (6, f64::from(n)),
            Some(Val::Object(n)) => (7, f64::from(n)),
            Some(Val::Cut(n)) => (8, f64::from(n)),
            Some(Val::Other | Val::Thing(_) | Val::BigInt(_)) => (9, 0.0),
        }
    }
    fn push(&mut self, v: Known) {
        let (kind, number) = Self::packed(v);
        self.kinds.push(kind);
        self.numbers.push(number);
    }
    fn set(&mut self, n: usize, v: Known) {
        (self.kinds[n], self.numbers[n]) = Self::packed(v);
    }
    fn at(&self, n: usize) -> Known {
        let number = self.numbers[n];
        Some(match self.kinds[n] {
            LOST => return None,
            1 => Val::Undefined,
            2 => Val::Null,
            3 => Val::Bool(false),
            4 => Val::Bool(true),
            5 => Val::Number(number),
            6 => Val::Text(number as u32),
            7 => Val::Object(number as u32),
            8 => Val::Cut(number as u32),
            _ => Val::Other,
        })
    }
}
// `Object.is`
fn is_same(texts: &mut Texts, a: Val, b: Val) -> bool {
    match (a, b) {
        (Val::Number(a), Val::Number(b)) => a.to_bits() == b.to_bits() || (a.is_nan() && b.is_nan()),
        (Val::Text(a), Val::Text(b)) => texts.is_equal(a, b),
        (Val::Object(a), Val::Object(b)) | (Val::Cut(a), Val::Cut(b)) => a == b,
        (Val::Bool(a), Val::Bool(b)) => a == b,
        (Val::BigInt(a), Val::BigInt(b)) => a == b,
        (Val::Undefined, Val::Undefined) | (Val::Null, Val::Null) | (Val::Other, Val::Other) => true,
        _ => false,
    }
}

// How a write came about: by the step that was going on, by an earlier one that stood still meanwhile, or by something
// outside of the VM, which only shows when a step reads another value than the one that was left there. From BUILT_IN
// on it is a function of the language that a step called: its number in a list.
const OWN: u8 = 0;
const EARLIER: u8 = 1;
const OUTSIDE: u8 = 2;
const BUILT_IN: u8 = 3;
const MOST_CALLS: usize = (u8::MAX - BUILT_IN) as usize; // Places that call such a function and are told apart

struct Loss {
    index: usize,
    step: Step,
    by: By,
}
/// While the recording is read
pub struct Recorder<N> {
    ids: HashMap<Spot, PlaceId>,
    places: Vec<Place<N>>,
    now: Vec<Option<usize>>, // Place -> the last write
    addresses: Vec<f64>,
    kinds: Vec<u32>,
    runs: Vec<u32>,
    at: Vec<f64>,     // V8 steps
    from: Vec<usize>, // Where the writes of a step begin
    targets: Vec<PlaceId>,
    how: Vec<u8>,
    values: Values,
    first: Values,
    owners: HashMap<usize, Step>, // Those of EARLIER
    of_owner: HashMap<Owner, Vec<PlaceId>>,
    calls: Vec<By>,
    losses: HashMap<Owner, Vec<Loss>>, // All of it was lost before that write
}
impl<N> Default for Recorder<N> {
    fn default() -> Self {
        Recorder {
            ids: HashMap::new(),
            places: Vec::new(),
            now: Vec::new(),
            addresses: Vec::new(),
            kinds: Vec::new(),
            runs: Vec::new(),
            at: Vec::new(),
            from: Vec::new(),
            targets: Vec::new(),
            how: Vec::new(),
            values: Values::default(),
            first: Values::default(),
            owners: HashMap::new(),
            of_owner: HashMap::new(),
            calls: Vec::new(),
            losses: HashMap::new(),
        }
    }
}
impl<N> Recorder<N> {
    // The last time that nobody knew what was in a place, behind a write to it and before a step
    fn loss_of(&self, owner: Owner, write: Option<usize>, before: Option<Step>) -> Option<&Loss> {
        let all = self.losses.get(&owner)?;
        let count = before.map_or(all.len(), |n| all.partition_point(|loss| loss.step < n));
        let last = all.get(count.checked_sub(1)?)?;
        write.is_none_or(|write| last.index > write).then_some(last)
    }
}
impl<N: Copy + From<Spot>> Recorder<N> {
    /// Another step. `pc` is NaN if the address is no number.
    pub fn begin(&mut self, pc: f64, kind: u32, run: u32, at: f64) -> Step {
        self.addresses.push(pc);
        self.kinds.push(kind);
        self.runs.push(run);
        self.at.push(at);
        self.from.push(self.targets.len());
        self.addresses.len() - 1
    }
    fn place(&mut self, spot: Spot, name: N, run: u32) -> PlaceId {
        if let Some(id) = self.ids.get(&spot) {
            return *id;
        }
        let id = self.places.len() as PlaceId;
        self.ids.insert(spot, id);
        self.places.push(Place { spot, name, run, first: None, seen: None });
        self.now.push(None);
        self.of_owner.entry(spot.owner).or_default().push(id);
        id
    }
    /// What a step found somewhere
    pub fn read(&mut self, texts: &mut Texts, spot: Spot, name: N, run: u32, v: Val) {
        let id = self.place(spot, name, run) as usize;
        let last = self.now[id];
        let is_lost = self.loss_of(spot.owner, last, None).is_some();
        let known = match (last, self.places[id].first) {
            _ if is_lost => None,
            (Some(last), _) => self.values.at(last),
            (None, Some(first)) => self.first.at(first),
            (None, None) => {
                self.places[id].first = Some(self.first.kinds.len());
                self.places[id].seen = self.addresses.len().checked_sub(1);
                return self.first.push(Some(v));
            }
        };
        if !known.is_some_and(|known| is_same(texts, known, v)) {
            self.put(id as PlaceId, Some(v), OUTSIDE, 0);
        }
    }
    /// `step`: whose write it is
    pub fn write(&mut self, spot: Spot, name: N, run: u32, v: Known, step: Step) {
        let id = self.place(spot, name, run);
        let how = if step + 1 == self.addresses.len() { OWN } else { EARLIER };
        self.put(id, v, how, step);
    }
    /// A list was `from` entries long at its shortest, and `to` before: what lay between is gone, also what nobody has
    /// read so far. `by` is the length of the list. `emptied` gives the key of a number, if that place did not get a
    /// value again in the same step.
    pub fn shorten(
        &mut self,
        holder: Holder,
        [from, to]: [f64; 2],
        run: u32,
        step: Step,
        by: By,
        mut emptied: impl FnMut(f64) -> Option<Key>,
    ) {
        if to - from > MOST_GONE {
            return self.lose(Owner::Object(holder), step, by);
        }
        let mut n = from;
        while n < to {
            if let Some(key) = emptied(n) {
                let spot = Spot { owner: Owner::Object(holder), key };
                self.write(spot, spot.into(), run, Some(Val::Undefined), step);
            }
            n += 1.0;
        }
    }
    /// The same for what a function of the language wrote
    pub fn change(&mut self, spot: Spot, v: Known, step: Step, by: By) {
        let id = self.place(spot, spot.into(), self.runs[step]);
        let how = self.call(by);
        self.put(id, v, how, step);
    }
    /// Nobody knows what is in an object from now on.
    pub fn lose(&mut self, owner: Owner, step: Step, by: By) {
        self.losses.entry(owner).or_default().push(Loss { index: self.targets.len(), step, by });
    }
    fn call(&mut self, by: By) -> u8 {
        let at = self.calls.iter().position(|known| *known == by).unwrap_or_else(|| {
            if self.calls.len() < MOST_CALLS {
                self.calls.push(by);
            }
            self.calls.len() - 1
        });
        BUILT_IN + at as u8
    }
    fn put(&mut self, id: PlaceId, v: Known, how: u8, step: Step) {
        let index = self.targets.len();
        self.targets.push(id);
        self.how.push(how);
        self.values.push(v);
        self.now[id as usize] = Some(index);
        if how == EARLIER || (how >= BUILT_IN && step + 1 != self.addresses.len()) {
            self.owners.insert(index, step);
        }
    }
    /// Which opcode it is shows only once its handler was picked.
    pub fn is_kind(&mut self, step: Step, kind: u32) {
        self.kinds[step] = kind;
    }
    pub fn done(mut self) -> States<N> {
        self.now = Vec::new();
        self.from.push(self.targets.len());
        let sorted = Sorted::by_key(&self.targets, self.places.len());
        let mut next = vec![0; self.addresses.len()];
        let mut later = HashMap::new();
        for (n, run) in self.runs.iter().enumerate().rev() {
            next[n] = later.insert(*run, n as u32).unwrap_or(0);
        }
        States { all: self, sorted, next, by_address: OnceCell::new() }
    }
}

// The positions of a list sorted by what stands there: those of key k are order[starts[k]..starts[k + 1]].
struct Sorted {
    starts: Vec<u32>,
    order: Vec<u32>,
}
impl Sorted {
    fn by_key(keys: &[u32], count: usize) -> Self {
        let mut starts = vec![0u32; count + 1];
        keys.iter().for_each(|k| starts[*k as usize + 1] += 1);
        for k in 0..count {
            starts[k + 1] += starts[k];
        }
        let mut next = starts.clone();
        let mut order = vec![0; keys.len()];
        for (n, k) in keys.iter().enumerate() {
            order[next[*k as usize] as usize] = n as u32;
            next[*k as usize] += 1;
        }
        Sorted { starts, order }
    }
    fn of(&self, key: u32) -> &[u32] {
        &self.order[self.starts[key as usize] as usize..self.starts[key as usize + 1] as usize]
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum How {
    Own,
    Outside,
    BuiltIn(By),
}
#[derive(Clone, Copy, Debug)]
pub struct Write {
    pub id: PlaceId,
    /// Nothing if nobody knows what it wrote
    pub v: Known,
    pub step: Step,
    pub how: How,
}
/// Afterwards
pub struct States<N> {
    all: Recorder<N>,
    sorted: Sorted,
    next: Vec<u32>, // The next step of its run, or 0 if there is none
    /// The key of each step in there, by its run and address
    by_address: OnceCell<(Vec<u32>, Sorted)>,
}
impl<N> States<N> {
    /// The values as somebody else calls them
    pub fn change_values(&mut self, mut called: impl FnMut(Val) -> Val) {
        for values in [&mut self.all.values, &mut self.all.first] {
            for n in 0..values.kinds.len() {
                if let Some(v @ (Val::Text(_) | Val::Object(_) | Val::Cut(_))) = values.at(n) {
                    values.set(n, Some(called(v)));
                }
            }
        }
    }
    /// Every value that lay somewhere
    pub fn each_value(&self, mut see: impl FnMut(Val)) {
        for values in [&self.all.values, &self.all.first] {
            (0..values.kinds.len()).filter_map(|n| values.at(n)).for_each(&mut see);
        }
    }
    /// How many writes there were
    pub fn writes(&self) -> usize {
        self.all.targets.len()
    }
    /// The places as somebody else calls them
    pub fn named<M>(self, mut name: impl FnMut(&Place<N>) -> M) -> States<M> {
        let States { all, sorted, next, by_address } = self;
        let renamed = |place: Place<N>| {
            let name = name(&place);
            let Place { spot, run, first, seen, .. } = place;
            Place { spot, name, run, first, seen }
        };
        let all = Recorder {
            places: all.places.into_iter().map(renamed).collect(),
            ids: all.ids,
            now: all.now,
            addresses: all.addresses,
            kinds: all.kinds,
            runs: all.runs,
            at: all.at,
            from: all.from,
            targets: all.targets,
            how: all.how,
            values: all.values,
            first: all.first,
            owners: all.owners,
            of_owner: all.of_owner,
            calls: all.calls,
            losses: all.losses,
        };
        States { all, sorted, next, by_address }
    }
    pub fn len(&self) -> usize {
        self.all.addresses.len()
    }
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
    pub fn places(&self) -> &[Place<N>] {
        &self.all.places
    }
    pub fn address(&self, n: Step) -> f64 {
        self.all.addresses[n]
    }
    pub fn kind(&self, n: Step) -> u32 {
        self.all.kinds[n]
    }
    pub fn run(&self, n: Step) -> u32 {
        self.all.runs[n]
    }
    pub fn at(&self, n: Step) -> f64 {
        self.all.at[n]
    }
    /// The step after this one in the same run
    pub fn next(&self, n: Step) -> Option<Step> {
        Some(self.next[n] as Step).filter(|next| *next > 0)
    }
    pub fn id(&self, spot: Spot) -> Option<PlaceId> {
        self.all.ids.get(&spot).copied()
    }
    pub fn places_of(&self, owner: Owner) -> &[PlaceId] {
        self.all.of_owner.get(&owner).map_or(&[], Vec::as_slice)
    }
    // The first write that a step did itself. What it found changed when it began was so before it.
    fn begin_of(&self, n: Step) -> usize {
        let (from, end) = (self.all.from[n], self.all.from[n + 1]);
        from + self.all.how[from..end].iter().take_while(|how| **how == OUTSIDE).count()
    }
    // The last write to a place before one of all
    fn last(&self, id: PlaceId, before: usize) -> Option<usize> {
        let all = self.sorted.of(id);
        let count = all.partition_point(|index| (*index as usize) < before);
        Some(all[count.checked_sub(1)?] as usize)
    }
    fn value_of(&self, id: PlaceId, write: Option<usize>, before: Option<Step>) -> Known {
        let place = &self.all.places[id as usize];
        if self.all.loss_of(place.spot.owner, write, before).is_some() {
            return None;
        }
        match write {
            Some(write) => self.all.values.at(write),
            None => self.all.first.at(place.first?),
        }
    }
    /// What a place held when a step began, or nothing if that is not known by then
    pub fn value(&self, id: PlaceId, n: Step) -> Known {
        self.value_of(id, self.last(id, self.begin_of(n)), Some(n))
    }
    /// After the last step
    pub fn end(&self, id: PlaceId) -> Known {
        self.value_of(id, self.last(id, self.all.targets.len()), None)
    }
    /// Who gave a place the value it has when a step begins, or nothing if it was there from the beginning
    pub fn writer(&self, id: PlaceId, n: Step) -> Option<Write> {
        let index = self.last(id, self.begin_of(n));
        if let Some(loss) = self.all.loss_of(self.all.places[id as usize].spot.owner, index, Some(n)) {
            return Some(Write { id, v: None, step: loss.step, how: How::BuiltIn(loss.by) });
        }
        index.map(|index| self.write_at(index))
    }
    fn write_at(&self, index: usize) -> Write {
        let how = match self.all.how[index] {
            OWN | EARLIER => How::Own,
            OUTSIDE => How::Outside,
            call => How::BuiltIn(self.all.calls[usize::from(call - BUILT_IN)]),
        };
        let step = self.all.owners.get(&index).copied();
        let step = step.unwrap_or_else(|| self.all.from[..self.len()].partition_point(|from| *from <= index) - 1);
        Write { id: self.all.targets[index], v: self.all.values.at(index), step, how }
    }
    /// The next write to a place whose value is known, from one step on
    pub fn following(&self, id: PlaceId, n: Step) -> Option<Write> {
        let all = self.sorted.of(id);
        let from = all.partition_point(|index| (*index as usize) < self.begin_of(n));
        let index = all[from..].iter().find(|index| self.all.values.kinds[**index as usize] != LOST)?;
        Some(self.write_at(*index as usize))
    }
    /// Every write to a place that is known
    pub fn history(&self, id: PlaceId) -> impl Iterator<Item = Write> + '_ {
        self.sorted.of(id).iter().map(|index| self.write_at(*index as usize)).filter(|write| write.v.is_some())
    }
    /// What was there before anything wrote it, as far as it was seen
    pub fn beginning(&self, id: PlaceId) -> Known {
        self.all.first.at(self.all.places[id as usize].first?)
    }
    pub fn times_written(&self, id: PlaceId) -> usize {
        self.sorted.of(id).len()
    }
    /// The places that got a value from the beginning of one step to the beginning of a later one
    pub fn written(&self, from: Step, to: Step) -> BTreeSet<PlaceId> {
        let end = if to >= self.len() { self.all.targets.len() } else { self.begin_of(to) };
        let mut all: BTreeSet<PlaceId> = self.all.targets[self.begin_of(from)..end].iter().copied().collect();
        for (owner, losses) in &self.all.losses {
            if losses.iter().any(|loss| (from..to).contains(&loss.step)) {
                all.extend(self.places_of(*owner));
            }
        }
        all
    }
    /// What a step wrote itself, the last value of each place
    pub fn own_writes(&self, n: Step) -> Vec<(PlaceId, Val)> {
        let owned = |index: &usize| self.all.owners.contains_key(index);
        let is_own = |index: &usize| match self.all.how[*index] {
            OWN => true,
            how => how >= BUILT_IN && !owned(index),
        };
        let mut later: Vec<usize> = Vec::new();
        if !self.all.owners.is_empty() {
            later = self.all.owners.iter().filter(|(_, step)| **step == n).map(|(index, _)| *index).collect();
            later.sort_unstable();
        }
        let mut out: Vec<(PlaceId, Known)> = Vec::new();
        for index in (self.begin_of(n)..self.all.from[n + 1]).filter(is_own).chain(later) {
            let (id, v) = (self.all.targets[index], self.all.values.at(index));
            match out.iter_mut().find(|(known, _)| *known == id) {
                Some(known) => known.1 = v,
                None => out.push((id, v)),
            }
        }
        out.into_iter().filter_map(|(id, v)| Some((id, v?))).collect()
    }
    /// The last step before this one, in the same run, that stood at the same address
    pub fn last_here(&self, n: Step) -> Option<Step> {
        let (keys, sorted) = self.by_address.get_or_init(|| {
            let mut known = HashMap::new();
            let steps = self.all.runs.iter().zip(&self.all.addresses);
            let keys: Vec<u32> = steps
                .map(|(run, address)| {
                    let address = if address.is_nan() { f64::NAN } else { address + 0.0 };
                    let next = known.len() as u32;
                    *known.entry((*run, address.to_bits())).or_insert(next)
                })
                .collect();
            let sorted = Sorted::by_key(&keys, known.len());
            (keys, sorted)
        });
        let all = sorted.of(keys[n]);
        let count = all.partition_point(|step| (*step as usize) < n);
        Some(all[count.checked_sub(1)?] as usize)
    }
    /// The step that was going on at a step of V8
    pub fn step_at(&self, at: f64) -> Option<Step> {
        self.all.at.partition_point(|began| *began <= at).checked_sub(1)
    }
}
