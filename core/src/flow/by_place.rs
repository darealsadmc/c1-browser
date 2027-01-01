//! Statements by the places that they name. A straight block can have thousands of them, and looking through all of
//! them for each one would grow with their square.

use super::places::Places;
use crate::formula::kind::Kind;
use crate::formula::{Item, F};
use crate::value::Val;
use crate::walk::place::{Set, Table};
use std::collections::BTreeSet;

/// What a place is found under. Lists that somebody else can reach have no name of their own.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Name {
    Variable(F),
    /// By the number of its text
    Entry(Option<F>, u32),
    /// An entry with a known name
    Known(Option<F>),
    /// An entry whose name is worked out
    WorkedOut(Option<F>),
}
type At = u32;

/// Numbers by the places that they belong to. What is found still has to be compared: a name says "maybe".
#[derive(Default)]
pub struct ByPlace {
    at: Table<Name, BTreeSet<At>>,
    /// Every list that an entry was noted of
    lists: Set<F>,
}
/// Where to look for a place
pub struct Sought(Vec<Name>);

impl ByPlace {
    pub fn note(&mut self, places: &mut Places, place: F, at: At) {
        self.lists.extend(places.all.cell(place).map(|(list, _)| list));
        for name in places.names_of(place) {
            self.at.entry(name).or_default().insert(at);
        }
    }
    /// It does not belong to this place any more.
    pub fn forget(&mut self, places: &mut Places, place: F, at: At) {
        for name in places.names_of(place) {
            if let Some(all) = self.at.get_mut(&name) {
                all.remove(&at);
            }
        }
    }
    /// The first one from `from` on. `is_same`: only for the very same place, where that has a known name
    pub fn next(&self, sought: &Sought, from: At, is_same: bool) -> Option<At> {
        let names = &sought.0[..if is_same { 1 } else { sought.0.len() }];
        names.iter().filter_map(|name| self.at.get(name)?.range(from..).next().copied()).min()
    }
    pub fn all<'a>(&'a self, sought: &'a Sought) -> impl Iterator<Item = At> + 'a {
        sought.0.iter().filter_map(|name| self.at.get(name)).flatten().copied()
    }
    pub fn has(&self, sought: &Sought, at: At) -> bool {
        sought.0.iter().any(|name| self.at.get(name).is_some_and(|all| all.contains(&at)))
    }
    /// The lists as which `list` can be seen: itself, and views of the same bytes. With each whether it is a view:
    /// `words[0]` and `bytes[3]` are the same bytes, so there no name of an entry says no.
    fn owners(&self, places: &mut Places, list: F) -> Vec<(Option<F>, bool)> {
        let mut all = vec![(places.owner(list), false)];
        if !places.has_views() {
            return all;
        }
        for other in &self.lists {
            if !places.is_view(*other, list) && !places.is_view(list, *other) {
                continue;
            }
            let owner = places.owner(*other);
            match all.iter_mut().find(|(known, _)| *known == owner) {
                Some((_, is_view)) => *is_view = true,
                None => all.push((owner, true)),
            }
        }
        all
    }
    /// Whatever may_be() says yes to for this place
    pub fn of(&self, places: &mut Places, place: F) -> Sought {
        let Some((list, key)) = places.all.cell(place) else { return Sought(vec![Name::Variable(place)]) };
        let owners = self.owners(places, list).into_iter();
        let name = places.name_of_key(key);
        let names = owners.flat_map(|(o, is_view)| {
            let known = name.filter(|_| !is_view).map_or(Name::Known(o), |n| Name::Entry(o, n));
            [known, Name::WorkedOut(o)]
        });
        // The very same place comes first, see next().
        let own = name.map(|n| Name::Entry(places.owner(list), n));
        Sought(own.into_iter().chain(names.filter(|one| Some(*one) != own)).collect())
    }
    /// What a write can change that one of these formulas was made of: changes() and is_inside() say no to all others.
    pub fn of_changes(&self, places: &mut Places, inputs: &[F]) -> Sought {
        let mut all = Set::default();
        let length = places.name_of_key(places.length);
        for g in inputs {
            if let Some((list, key)) = places.all.cell(*g) {
                let name = places.name_of_key(key).filter(|_| key != places.length);
                for (o, is_view) in self.owners(places, list) {
                    all.insert(Name::WorkedOut(o));
                    let Some(name) = name.filter(|_| !is_view) else {
                        all.insert(Name::Known(o));
                        continue;
                    };
                    all.insert(Name::Entry(o, name));
                    all.extend(length.map(|length| Name::Entry(o, length)));
                }
            } else {
                all.insert(Name::Variable(*g));
            }
            let mut inside: Vec<Option<F>> = Vec::new();
            for list in places.whole_of(*g) {
                inside.extend(self.owners(places, list).into_iter().map(|(owner, _)| owner));
            }
            // It looks into one that it does not name.
            if places.all.is(*g, Kind::CALL) && places.all.name(*g, 0).as_deref() == Some("next") {
                inside.push(None);
            }
            all.extend(inside.into_iter().flat_map(|o| [Name::Known(o), Name::WorkedOut(o)]));
        }
        Sought(all.into_iter().collect())
    }
}
impl Sought {
    /// Both of them
    pub fn and(mut self, other: &Sought) -> Self {
        let more: Vec<Name> = other.0.iter().filter(|name| !self.0.contains(name)).copied().collect();
        self.0.extend(more);
        self
    }
}
impl Places<'_> {
    fn names_of(&mut self, place: F) -> Vec<Name> {
        let Some((list, key)) = self.all.cell(place) else { return vec![Name::Variable(place)] };
        let owner = self.owner(list);
        match self.name_of_key(key) {
            Some(name) => vec![Name::Entry(owner, name), Name::Known(owner)],
            None => vec![Name::WorkedOut(owner)],
        }
    }
    fn owner(&self, list: F) -> Option<F> {
        Some(list).filter(|list| self.own.contains(list))
    }
    /// The same for two names that are the same one. Nothing for a name that is worked out
    fn name_of_key(&mut self, key: F) -> Option<u32> {
        let key = self.all.property_of(key);
        match self.all.item(key, 0).filter(|_| self.all.is(key, Kind::NUM))? {
            Item::Value(v) => {
                let text = self.all.text_of_value(v);
                match self.all.settled(Val::Text(text)) {
                    Val::Text(name) => Some(name),
                    _ => None,
                }
            }
            Item::BigInt(digits) => match self.all.settled(Val::Text(digits)) {
                Val::Text(name) => Some(name),
                _ => None,
            },
            _ => None,
        }
    }
}
