//! A map that keeps the order in which its keys came, as the one of JavaScript does. The order decides what is told
//! first and what makes room.

use std::collections::{BTreeMap, HashMap};
use std::hash::Hash;

pub struct Ordered<K, V> {
    places: HashMap<K, u64>,
    all: BTreeMap<u64, (K, V)>,
    next: u64,
}
impl<K, V> Default for Ordered<K, V> {
    fn default() -> Self {
        Ordered { places: HashMap::new(), all: BTreeMap::new(), next: 0 }
    }
}
impl<K: Hash + Eq + Clone, V> Ordered<K, V> {
    pub fn get(&self, key: &K) -> Option<&V> {
        self.all.get(self.places.get(key)?).map(|(_, value)| value)
    }
    pub fn get_mut(&mut self, key: &K) -> Option<&mut V> {
        self.all.get_mut(self.places.get(key)?).map(|(_, value)| value)
    }
    pub fn has(&self, key: &K) -> bool {
        self.places.contains_key(key)
    }
    /// A key that is there already keeps its place.
    pub fn set(&mut self, key: K, value: V) {
        match self.get_mut(&key) {
            Some(known) => *known = value,
            None => {
                self.places.insert(key.clone(), self.next);
                self.all.insert(self.next, (key, value));
                self.next += 1;
            }
        }
    }
    pub fn of(&mut self, key: K, new: impl FnOnce() -> V) -> &mut V {
        let place = *self.places.entry(key.clone()).or_insert_with(|| {
            self.next += 1;
            self.next - 1
        });
        &mut self.all.entry(place).or_insert_with(|| (key, new())).1
    }
    pub fn remove(&mut self, key: &K) -> Option<V> {
        self.all.remove(&self.places.remove(key)?).map(|(_, value)| value)
    }
    /// The one that came first
    pub fn shift(&mut self) -> Option<(K, V)> {
        let (_, (key, value)) = self.all.pop_first()?;
        self.places.remove(&key);
        Some((key, value))
    }
    pub fn first(&self) -> Option<&K> {
        self.all.first_key_value().map(|(_, (key, _))| key)
    }
    pub fn iter(&self) -> impl DoubleEndedIterator<Item = (&K, &V)> {
        self.all.values().map(|(key, value)| (key, value))
    }
    pub fn iter_mut(&mut self) -> impl Iterator<Item = (&K, &mut V)> {
        self.all.values_mut().map(|(key, value)| (&*key, value))
    }
    pub fn into_pairs(self) -> impl Iterator<Item = (K, V)> {
        self.all.into_values()
    }
    pub fn into_values(self) -> impl Iterator<Item = V> {
        self.all.into_values().map(|(_, value)| value)
    }
    pub fn count(&self) -> usize {
        self.all.len()
    }
    pub fn is_empty(&self) -> bool {
        self.all.is_empty()
    }
    pub fn clear(&mut self) {
        self.places.clear();
        self.all.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_key_keeps_its_place_until_it_goes() {
        let mut all = Ordered::default();
        for (key, value) in [("a", 1), ("b", 2), ("c", 3), ("a", 4)] {
            all.set(key, value);
        }
        *all.of("d", || 0) += 5;
        *all.of("b", || 0) += 5;
        assert_eq!(all.iter().map(|(k, v)| (*k, *v)).collect::<Vec<_>>(), [("a", 4), ("b", 7), ("c", 3), ("d", 5)]);
        assert_eq!((all.remove(&"a"), all.remove(&"a"), all.first()), (Some(4), None, Some(&"b")));
        all.set("a", 6);
        assert_eq!((all.shift(), all.count(), all.iter().next_back()), (Some(("b", 7)), 3, Some((&"a", &6))));
    }
}
