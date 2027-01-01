//! A table that is gone through in the order in which its keys came, as a `Map` of JavaScript: src/taint.js hands out
//! the fields of an object in that order.

use crate::walk::place::Table;
use std::hash::Hash;

const FEW: usize = 32;

#[derive(Clone)]
pub struct Ordered<K, V> {
    places: Table<K, usize>,
    /// None: it was deleted.
    all: Vec<Option<(K, V)>>,
}
impl<K, V> Default for Ordered<K, V> {
    fn default() -> Self {
        Ordered { places: Table::default(), all: Vec::new() }
    }
}
impl<K: Copy + Eq + Hash, V> Ordered<K, V> {
    pub fn get(&self, key: K) -> Option<&V> {
        self.all[*self.places.get(&key)?].as_ref().map(|(_, v)| v)
    }
    pub fn get_mut(&mut self, key: K) -> Option<&mut V> {
        self.all[*self.places.get(&key)?].as_mut().map(|(_, v)| v)
    }
    pub fn has(&self, key: K) -> bool {
        self.places.contains_key(&key)
    }
    /// One that is there already keeps its place.
    pub fn set(&mut self, key: K, v: V) {
        if let Some(at) = self.places.get(&key) {
            self.all[*at] = Some((key, v));
            return;
        }
        self.places.insert(key, self.all.len());
        self.all.push(Some((key, v)));
    }
    pub fn delete(&mut self, key: K) {
        self.take(key);
    }
    /// Deletes it and gives what was there.
    pub fn take(&mut self, key: K) -> Option<V> {
        let at = self.places.remove(&key)?;
        let was = self.all[at].take();
        if self.all.len() > FEW && self.places.len() * 2 < self.all.len() {
            self.all.retain(Option::is_some);
            for (at, (key, _)) in self.all.iter().flatten().enumerate() {
                self.places.insert(*key, at);
            }
        }
        was.map(|(_, v)| v)
    }
    pub fn clear(&mut self) {
        self.places.clear();
        self.all.clear();
    }
    pub fn len(&self) -> usize {
        self.places.len()
    }
    pub fn is_empty(&self) -> bool {
        self.places.is_empty()
    }
    pub fn iter(&self) -> impl Iterator<Item = (K, &V)> + '_ {
        self.all.iter().flatten().map(|(key, v)| (*key, v))
    }
}
