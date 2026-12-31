//! A map that keeps the order in which its entries came, as those of JavaScript do. The order decides which place gives
//! another one its name, so without it the same program would get other names each time.

use crate::walk::place::Quick;
use std::collections::HashMap;
use std::hash::Hash;

#[derive(Clone)]
pub struct Ordered<K, V> {
    at: HashMap<K, u32, Quick>,
    /// Nothing where an entry was taken out
    all: Vec<Option<(K, V)>>,
}
impl<K, V> Default for Ordered<K, V> {
    fn default() -> Self {
        Self { at: HashMap::default(), all: Vec::new() }
    }
}
impl<K: Copy + Eq + Hash, V> Ordered<K, V> {
    pub fn len(&self) -> usize {
        self.at.len()
    }
    pub fn has(&self, key: K) -> bool {
        self.at.contains_key(&key)
    }
    pub fn get(&self, key: K) -> Option<&V> {
        let n = *self.at.get(&key)?;
        self.all[n as usize].as_ref().map(|(_, v)| v)
    }
    pub fn get_mut(&mut self, key: K) -> Option<&mut V> {
        let n = *self.at.get(&key)?;
        self.all[n as usize].as_mut().map(|(_, v)| v)
    }
    /// One that is there already keeps its place in the order.
    pub fn set(&mut self, key: K, v: V) {
        if let Some(n) = self.at.get(&key) {
            self.all[*n as usize] = Some((key, v));
            return;
        }
        self.at.insert(key, self.all.len() as u32);
        self.all.push(Some((key, v)));
    }
    pub fn remove(&mut self, key: K) {
        let Some(n) = self.at.remove(&key) else { return };
        self.all[n as usize] = None;
        if self.all.len() > 16 && self.all.len() > 2 * self.at.len() {
            self.all.retain(Option::is_some);
            for (n, one) in self.all.iter().enumerate() {
                if let Some((key, _)) = one {
                    self.at.insert(*key, n as u32);
                }
            }
        }
    }
    pub fn clear(&mut self) {
        self.at.clear();
        self.all.clear();
    }
    pub fn iter(&self) -> impl Iterator<Item = (K, &V)> + '_ {
        self.all.iter().flatten().map(|(key, v)| (*key, v))
    }
    pub fn keys(&self) -> impl Iterator<Item = K> + '_ {
        self.iter().map(|(key, _)| key)
    }
    /// The entry with this number, for whoever adds some while they go through them. Only without `remove`.
    pub fn nth(&self, n: usize) -> Option<(K, &V)> {
        self.all.get(n)?.as_ref().map(|(key, v)| (*key, v))
    }
}
pub type Several<K> = Ordered<K, ()>;
impl<K: Copy + Eq + Hash> Several<K> {
    pub fn add(&mut self, key: K) {
        if !self.has(key) {
            self.set(key, ());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_was_taken_out_comes_last_when_it_comes_again() {
        let mut all = Several::default();
        (0..40).for_each(|n| all.add(n));
        (0..38).for_each(|n| all.remove(n));
        all.add(3);
        all.add(39);
        assert_eq!(all.keys().collect::<Vec<i32>>(), [38, 39, 3]);
        assert_eq!((all.len(), all.has(3), all.has(4)), (3, true, false));
    }
}
