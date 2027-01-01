//! Which places can be the same one.

use super::Statement;
use crate::formula::builtin;
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::value::Val;
use crate::walk::place::Table;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

/// Whether two lists are views of the same bytes
pub type ShowsSame<'a> = Box<dyn FnMut(&mut Formulas, F, F) -> bool + 'a>;

/// What a place is called where it is noted that it holds a list. The entries of lists that others can reach are not
/// told apart, they have none.
#[derive(PartialEq, Eq, Hash)]
enum Called {
    Itself(F),
    Entry(Option<F>, Vec<u16>),
    /// Some entry of the list
    Some(Option<F>),
    /// An entry whose name is worked out: it can be each of them
    Any(Option<F>),
}
/// The formulas together with what is known about the places in them
pub struct Places<'a> {
    pub all: &'a mut Formulas,
    /// The lists that only the interpreter itself can reach, such as its registers. What the program does with objects
    /// never touches those.
    pub own: HashSet<F>,
    /// Variables of the interpreter that other runs of it use as well, by name
    pub shared: HashSet<u32>,
    /// Nothing if no list is a view
    shows_same: Option<ShowsSame<'a>>,
    /// Variables that get a list which can have another name
    pub moving: HashSet<F>,
    /// Which places can hold a list
    lists: HashSet<Called>,
    can_be_lists: Table<F, bool>,
    inputs: Table<F, Rc<[F]>>,
    pub(super) length: F,
    /// The lists that the instruction at hand makes, and the places that it finds
    made_now: HashSet<F>,
    found: HashSet<F>,
}

/// Whether this is a name and no index: `l['5']` is `l[5]`.
fn is_index(units: &[u16]) -> bool {
    let is_digit = |unit: &u16| (48..58).contains(unit);
    !units.is_empty() && units.iter().all(is_digit) && (units[0] != 48 || units.len() == 1)
}
impl Formulas {
    pub fn is_place(&self, f: F) -> bool {
        matches!(self.kind(f), Kind::VAR | Kind::CELL | Kind::OBJECT)
    }
    /// A variable, or an entry whose name is known
    pub fn is_fixed_place(&self, f: F) -> bool {
        self.is(f, Kind::VAR) || self.is(f, Kind::CELL) && self.part(f, 1).is_some_and(|key| self.is(key, Kind::NUM))
    }
    /// Whether it is a text that is no index
    fn is_name(&mut self, f: F) -> bool {
        matches!(self.value(f), Some(Item::Value(Val::Text(n))) if !is_index(self.texts.units(n)))
    }
    /// The variable or list of the interpreter that it names
    pub fn own_name(&self, f: F) -> Option<u32> {
        if let Some(Item::Value(Val::Text(n))) = self.item(f, 0) {
            Some(n)
        } else {
            None
        }
    }
    /// The list and the name of an entry
    pub fn cell(&self, f: F) -> Option<(F, F)> {
        if self.is(f, Kind::CELL) {
            self.part(f, 0).zip(self.part(f, 1))
        } else {
            None
        }
    }
    /// Whether it makes a list that nobody else has
    fn is_new_list(&mut self, f: F) -> bool {
        [Kind::FRESH, Kind::NEW, Kind::COPY, Kind::REST].contains(&self.kind(f))
            || self.is(f, Kind::CALL) && self.name(f, 0).is_some_and(|name| builtin::makes_new_list(&name))
    }
    /// Whether it makes a number or a text of what it gets: of a list that is all that is in it.
    fn is_converting(&self, f: F) -> bool {
        self.kind(f).is_calculation() && ![Kind::SAME, Kind::NOT_SAME, Kind::NOT, Kind::BOOL].contains(&self.kind(f))
    }
    /// How often one formula is in another. What is shared counts as often as it is used.
    pub fn count(&self, f: F, what: F) -> u64 {
        if f <= what {
            return u64::from(f == what); // What it is made of was there before it
        }
        let mut times: HashMap<F, u64> = HashMap::new();
        for one in self.within(f) {
            let inside = self.parts(one).fold(0u64, |sum, part| sum.saturating_add(times[&part]));
            times.insert(one, if one == what { 1 } else { inside });
        }
        times[&f]
    }
    /// `what` becomes `by`. With `is_target` the formula itself stays: the target of a statement is no reading.
    pub fn swap(&mut self, f: F, what: F, by: F, is_target: bool) -> F {
        if f < what || is_target && f == what {
            return f;
        }
        self.change(f, |_, one| if one == what { by } else { one })
    }
}

impl<'a> Places<'a> {
    pub fn new(
        all: &'a mut Formulas,
        own: HashSet<F>,
        shared: HashSet<u32>,
        shows_same: Option<ShowsSame<'a>>,
    ) -> Self {
        let length = Val::Text(all.word("length"));
        let length = all.constant(length);
        let (moving, lists) = (HashSet::new(), HashSet::new());
        let (can_be_lists, inputs) = (Table::default(), Table::default());
        let (made_now, found) = (HashSet::new(), HashSet::new());
        Self { all, own, shared, shows_same, moving, lists, can_be_lists, inputs, length, made_now, found }
    }
    /// Notes which variables get a list that can have another name: any value but a new list. And which places hold
    /// lists: the program uses an entry of what is there, or makes it one, or copies it from such a place or to one.
    pub fn see<'b>(&mut self, statements: impl IntoIterator<Item = &'b Statement>) {
        self.see_writes(statements.into_iter().map(|s| (s.to, s.f)));
    }
    /// The same for what is written, before it is a statement
    pub fn see_writes(&mut self, writes: impl IntoIterator<Item = (F, F)>) {
        let mut copies = Vec::new();
        for (to, f) in writes {
            if self.all.is(to, Kind::VAR) && !self.all.is(f, Kind::FRESH) {
                self.moving.insert(to);
            }
            self.see_read(to);
            self.see_read(f);
            let mut chosen = vec![f];
            while let Some(f) = chosen.pop() {
                let kind = self.all.kind(f);
                if [Kind::CHOICE, Kind::BOTH, Kind::EITHER].contains(&kind) {
                    chosen.extend(self.all.parts(f).skip(usize::from(kind == Kind::CHOICE)));
                } else if self.all.is_place(f) {
                    copies.push((to, f));
                } else if self.all.is_new_list(f) {
                    self.note_list(to);
                }
            }
        }
        loop {
            let before = self.lists.len();
            for (a, b) in &copies {
                match (self.can_be_list(*a), self.can_be_list(*b)) {
                    (true, false) => self.note_list(*b),
                    (false, true) => self.note_list(*a),
                    _ => {}
                }
            }
            if self.lists.len() == before {
                break;
            }
        }
    }
    /// A formula that is only read, before the writes are seen: what it takes an entry of is a list.
    pub fn see_read(&mut self, f: F) {
        for g in self.all.within(f) {
            if let Some((list, _)) = self.all.cell(g) {
                self.note_list(list);
            }
        }
    }
    fn note_list(&mut self, place: F) {
        // #512: without it only a call that looks into a list by its name takes all of it.
        if !self.all.is_place(place) || !crate::repairs::are_on() {
            return;
        }
        for name in self.called(place).0 {
            if self.lists.insert(name) {
                self.can_be_lists.clear();
            }
        }
    }
    /// The names under which it is noted that a place holds a list, and those that say so for this one
    fn called(&mut self, place: F) -> (Vec<Called>, Vec<Called>) {
        let Some((list, key)) = self.all.cell(place) else {
            return (vec![Called::Itself(place)], vec![Called::Itself(place)]);
        };
        let list = Some(list).filter(|list| self.own.contains(list));
        let name = match self.all.item(key, 0) {
            Some(Item::Value(v)) if self.all.is(key, Kind::NUM) => self.all.text_of_value(v),
            Some(Item::BigInt(digits)) if self.all.is(key, Kind::NUM) => digits,
            _ => return (vec![Called::Any(list)], vec![Called::Some(list), Called::Any(list)]),
        };
        let name = self.all.texts.units(name).to_vec();
        (
            vec![Called::Entry(list, name.clone()), Called::Some(list)],
            vec![Called::Entry(list, name), Called::Any(list)],
        )
    }
    fn can_be_list(&mut self, place: F) -> bool {
        if let Some(known) = self.can_be_lists.get(&place) {
            return *known;
        }
        let names = self.called(place).1;
        let is_list = names.iter().any(|name| self.lists.contains(name));
        self.can_be_lists.insert(place, is_list);
        is_list
    }
    /// The lists and objects that a formula looks into as a whole, as far as it names them
    pub fn whole_of(&mut self, g: F) -> Vec<F> {
        let is_looking = self.all.looks_into(g);
        let mut lists: Vec<F> = if is_looking {
            self.all.parts(g).collect()
        } else if let Some((_, key)) = self.all.cell(g) {
            vec![key]
        } else if self.all.is(g, Kind::CALL) || self.all.is_converting(g) {
            self.all.parts(g).collect()
        } else {
            return Vec::new();
        };
        lists.retain(|p| self.all.is_place(*p) && (is_looking || self.can_be_list(*p)));
        lists
    }
    /// The places that a formula reads, itself included
    pub fn inputs(&mut self, f: F) -> Rc<[F]> {
        if let Some(known) = self.inputs.get(&f) {
            return known.clone();
        }
        let within = self.all.walk(f).into_iter();
        let places: Rc<[F]> = within.filter(|g| matches!(self.all.kind(*g), Kind::VAR | Kind::CELL)).collect();
        self.inputs.insert(f, places.clone());
        places
    }
    /// How often a place is in a formula
    pub fn count(&mut self, f: F, place: F) -> u64 {
        if self.inputs(f).contains(&place) {
            self.all.count(f, place)
        } else {
            0
        }
    }
    /// An instruction is put in order: it makes these calls, which have these names then. What it finds in a place is no
    /// list that it makes itself. `formulas`: all of its own, which speak of the places as it finds them
    pub fn begins(&mut self, calls: &[F], names: &[F], formulas: impl IntoIterator<Item = F>) {
        self.ends();
        // #516
        if !crate::repairs::are_on() {
            return;
        }
        self.made_now =
            calls.iter().zip(names).filter(|(f, _)| self.all.is_new_list(**f)).map(|(_, name)| *name).collect();
        if self.made_now.is_empty() {
            return;
        }
        for f in formulas {
            for place in self.inputs(f).iter().copied() {
                if !self.all.within(place).into_iter().any(|g| self.all.is(g, Kind::RESULT)) {
                    self.found.insert(place);
                }
            }
        }
    }
    pub fn ends(&mut self) {
        self.made_now.clear();
        self.found.clear();
    }
    /// Whether two formulas can stand for the same list
    pub fn is_one_list(&self, a: F, b: F) -> bool {
        if a == b {
            return true;
        }
        let is_apart = |f| self.all.makes_list(f) || self.own.contains(&f);
        let is_later = |new, found| self.made_now.contains(&new) && self.found.contains(&found);
        if is_apart(a) || is_apart(b) || is_later(a, b) || is_later(b, a) {
            return false;
        }
        let are_variables = self.all.is(a, Kind::VAR) && self.all.is(b, Kind::VAR);
        !are_variables || self.moving.contains(&a) || self.moving.contains(&b)
    }
    pub(super) fn has_views(&self) -> bool {
        self.shows_same.is_some()
    }
    /// Whether two lists show the same bytes
    pub fn is_view(&mut self, a: F, b: F) -> bool {
        self.shows_same.as_mut().is_some_and(|is_same| is_same(self.all, a, b))
    }
    pub fn is_own(&self, place: F) -> bool {
        match self.all.cell(place) {
            Some((list, _)) => self.own.contains(&list),
            None => self.all.own_name(place).is_none_or(|name| !self.shared.contains(&name)),
        }
    }
    /// Whether two names of entries, both constants, are the same name
    fn is_same_name(&mut self, a: F, b: F) -> bool {
        let of = |f| match self.all.item(f, 0) {
            Some(Item::Value(v)) => self.all.text_of_value(v),
            Some(Item::BigInt(digits)) => digits,
            _ => u32::MAX,
        };
        let [a, b] = [a, b].map(of);
        a != u32::MAX && b != u32::MAX && self.all.texts.is_equal(a, b)
    }
    /// An index is not the word "length", and a calculated name can be anything.
    fn is_index(&self, key: F) -> bool {
        let is_length = |key: F| self.all.cell(key).is_some_and(|(_, name)| name == self.length);
        self.all.is(key, Kind::ADD) || self.all.as_number(key).is_some() || is_length(key)
    }
    pub fn may_be(&mut self, a: F, b: F) -> bool {
        if a == b {
            return self.all.is(a, Kind::VAR) || self.all.is(a, Kind::CELL);
        }
        let (Some(a), Some(b)) = (self.all.cell(a), self.all.cell(b)) else { return false };
        self.may_be_entries(a, b)
    }
    fn may_be_entries(&mut self, a: (F, F), b: (F, F)) -> bool {
        if self.is_view(a.0, b.0) {
            return true;
        }
        let [one, other] = [a.1, b.1].map(|key| self.all.property_of(key));
        let are_known = self.all.is(one, Kind::NUM) && self.all.is(other, Kind::NUM);
        if are_known && one != other && !self.is_same_name(one, other) || !self.is_one_list(a.0, b.0) {
            return false;
        }
        !(self.all.is_name(one) && self.is_index(other)) && !(self.all.is_name(other) && self.is_index(one))
    }
    /// `list[list.length - 2]`: a write there leaves the length as it is.
    fn is_in_front(&self, list: F, key: F) -> bool {
        self.all.is(key, Kind::ADD)
            && self.all.part(key, 0).and_then(|from| self.all.cell(from)) == Some((list, self.length))
            && self.all.part(key, 1).and_then(|by| self.all.as_number(by)).is_some_and(|by| by < 0.0)
    }
    /// `list.length += 2`
    pub fn is_longer(&self, to: F, f: F) -> bool {
        self.all.cell(to).is_some_and(|(_, key)| key == self.length)
            && self.all.is(f, Kind::ADD)
            && self.all.part(f, 0) == Some(to)
            && self.all.part(f, 1).and_then(|by| self.all.as_number(by)).is_some_and(|n| n > 0.0 && n.fract() == 0.0)
    }
    /// Whether what is written to `to` can change what `g` holds. An entry behind the end makes its list longer, and a
    /// shorter list has lost its last entries. `f`: what is written, if that is known.
    pub fn changes(&mut self, to: F, g: F, f: Option<F>) -> bool {
        if self.may_be(to, g) {
            return true;
        }
        let (Some((list, name)), Some((others, key))) = (self.all.cell(to), self.all.cell(g)) else { return false };
        if !self.may_be_entries((list, key), (others, key)) {
            return false;
        }
        if key == self.length {
            return !self.all.is_name(name) && !self.is_in_front(list, name);
        }
        name == self.length && !self.all.is_name(key) && !f.is_some_and(|f| self.is_longer(to, f))
    }
    /// Whether `g` is a call that looks into the list that is written to. next() looks into one that it does not name.
    pub fn is_inside(&mut self, to: F, g: F) -> bool {
        let Some((written, _)) = self.all.cell(to) else { return false };
        let lists = self.whole_of(g);
        if lists.iter().any(|list| self.is_view(written, *list)) {
            return true;
        }
        if self.all.is(g, Kind::CALL) && self.all.name(g, 0).as_deref() == Some("next") {
            return !self.is_own(to);
        }
        lists.into_iter().any(|list| self.is_one_list(written, list))
    }
    pub fn mentions(&mut self, f: F, to: F) -> bool {
        self.inputs(f).iter().any(|g| self.may_be(*g, to))
    }
    /// Whether a formula has another value after `value` is written to `to`
    pub fn is_stale(&mut self, f: F, to: F, value: F) -> bool {
        self.all.within(f).into_iter().any(|g| self.changes(to, g, Some(value)) || self.is_inside(to, g))
    }
    /// Whether a call in this formula looks into the list that is written to
    pub fn looks_into(&mut self, f: F, to: F) -> bool {
        self.all.is(to, Kind::CELL) && self.all.within(f).into_iter().any(|g| self.is_inside(to, g))
    }
    /// Whether `target = f` reads a place that `to` may be
    pub fn reads(&mut self, target: F, f: F, to: F) -> bool {
        let inside = self.all.cell(target);
        self.mentions(f, to) || inside.is_some_and(|(list, key)| self.mentions(list, to) || self.mentions(key, to))
    }
}
