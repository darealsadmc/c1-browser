//! What is kept in the order in which it came, as `Map` of JavaScript does.

use crate::walk::place::Table;
use std::hash::Hash;

pub struct InOrder<K, V> {
    all: Vec<Option<(K, V)>>,
    at: Table<K, usize>,
}
impl<K, V> Default for InOrder<K, V> {
    fn default() -> Self {
        InOrder { all: Vec::new(), at: Table::default() }
    }
}
impl<K: Copy + Eq + Hash, V> InOrder<K, V> {
    pub fn get(&self, key: K) -> Option<&V> {
        let at = *self.at.get(&key)?;
        self.all[at].as_ref().map(|(_, v)| v)
    }
    pub fn get_mut(&mut self, key: K) -> Option<&mut V> {
        let at = *self.at.get(&key)?;
        self.all[at].as_mut().map(|(_, v)| v)
    }
    pub fn has(&self, key: K) -> bool {
        self.at.contains_key(&key)
    }
    /// One that is there already keeps its place in the order.
    pub fn set(&mut self, key: K, v: V) {
        let next = self.all.len();
        match *self.at.entry(key).or_insert(next) {
            at if at == next => self.all.push(Some((key, v))),
            at => self.all[at] = Some((key, v)),
        }
    }
    /// It is the last one from now on.
    pub fn put_last(&mut self, key: K, v: V) {
        self.remove(key);
        self.set(key, v);
    }
    pub fn remove(&mut self, key: K) -> Option<V> {
        let (_, v) = self.at.remove(&key).and_then(|at| self.all[at].take())?;
        // Otherwise a place that is written again and again would leave a gap each time.
        if self.all.len() > 32 && self.all.len() > 2 * self.at.len() {
            self.all.retain(Option::is_some);
            let keys = self.all.iter().flatten().enumerate();
            self.at = keys.map(|(n, (key, _))| (*key, n)).collect();
        }
        Some(v)
    }
    pub fn iter(&self) -> impl DoubleEndedIterator<Item = (K, &V)> + '_ {
        self.all.iter().flatten().map(|(key, v)| (*key, v))
    }
    pub fn values_mut(&mut self) -> impl Iterator<Item = &mut V> + '_ {
        self.all.iter_mut().flatten().map(|(_, v)| v)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn it_keeps_the_order_of_a_map() {
        let mut all = InOrder::default();
        for n in 0..100 {
            all.set(n, n);
        }
        all.set(3, 30);
        (5..95).for_each(|n| assert_eq!(all.remove(n), Some(n)));
        all.put_last(1, 10);
        let left: Vec<(i32, i32)> = all.iter().map(|(key, v)| (key, *v)).collect();
        assert_eq!(left, [(0, 0), (2, 2), (3, 30), (4, 4), (95, 95), (96, 96), (97, 97), (98, 98), (99, 99), (1, 10)]);
        assert_eq!((all.get(1), all.get(5), all.has(3), all.iter().count()), (Some(&10), None, true, 10));
    }
}
