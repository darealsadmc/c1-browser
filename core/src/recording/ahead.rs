//! Reads a recording a little ahead of what is told. Each process writes for itself, and the browser puts down what it
//! gets from them one after the other, so the record of a page can stand behind the first ones of a frame in it. Who
//! decides whether something may be told has to know every page that was there at that time.

use super::format::Kind;
use super::reader::{Reader, Record};
use super::realm::Realm;
use std::collections::VecDeque;
use std::sync::Arc;

const APART: f64 = 250e6; // Nanoseconds. In real recordings up to 68 ms were seen

/// Records, each with the realm it begins
pub type Piece = Vec<(Record, Option<Arc<Realm>>)>;
#[derive(Default)]
pub struct Ahead {
    pub reader: Reader,
    /// Pieces that were read and not taken yet, with the newest time up to their end
    pieces: VecDeque<(Piece, f64)>,
    newest: f64,
    realms: usize,
}
impl Ahead {
    /// `hear` is given each realm as soon as it is read.
    pub fn add(&mut self, bytes: &[u8], mut hear: impl FnMut(&Realm, f64)) -> Result<(), String> {
        let mut piece = Piece::new();
        for r in self.reader.feed(bytes)? {
            self.newest = self.newest.max(r.time);
            let is_realm = r.kind == Kind::RealmBegin;
            self.realms += usize::from(is_realm);
            let realm = is_realm.then(|| Realm::read(&r, self.realms).ok()).flatten().map(Arc::new);
            if let Some(realm) = &realm {
                hear(realm, r.time);
            }
            piece.push((r, realm));
        }
        self.pieces.push_back((piece, self.newest));
        Ok(())
    }
    /// The next piece that can be decided now: one with a record behind it that is late enough. `is_over`: any. Only
    /// who reads the file can say that nothing more is there. No clock can, because the rest of a long piece may be
    /// waiting to be read.
    pub fn take(&mut self, is_over: bool) -> Option<Piece> {
        let (_, end) = self.pieces.front()?;
        if !is_over && self.newest - end < APART {
            return None;
        }
        self.pieces.pop_front().map(|(piece, _)| piece)
    }
}
