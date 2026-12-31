//! What is found out about a node, by its number. The same as src/node-notes.js. A number is used again once nobody can
//! reach its node any more, so whoever keeps a book tells it when that was done.

use super::node::{Nodes, Op, N};

pub struct Book<T>(Vec<Option<T>>);
impl<T> Default for Book<T> {
    fn default() -> Self {
        Book(Vec::new())
    }
}
impl<T: Copy> Book<T> {
    pub fn get(&self, n: N) -> Option<T> {
        self.0.get(n as usize).copied().flatten()
    }
    pub fn set(&mut self, n: N, note: T) {
        let n = n as usize;
        if self.0.len() <= n {
            self.0.resize(n + 1, None);
        }
        self.0[n] = Some(note);
    }
    /// All that it says
    pub fn notes(&self) -> impl Iterator<Item = T> + '_ {
        self.0.iter().copied().flatten()
    }
    /// Forgets the nodes that are gone.
    pub fn swept(&mut self, nodes: &Nodes) {
        for (n, note) in self.0.iter_mut().enumerate() {
            if nodes.get(n as N).op == Op::Free {
                *note = None;
            }
        }
    }
}
