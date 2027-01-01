//! Whoever asks for a walk: a page, Node or a test. It has the steps of the trace and hands them over piece by piece,
//! so that a long trace is not in memory twice, and it decides whether the work goes on.

use crate::taint::origins::Fields;
use std::rc::Rc;

/// What a walk asks for while it runs
pub trait Host {
    /// Fills `to` with the steps from the byte `at` on. The trace has as many, or nobody asks.
    fn read(&self, at: usize, to: &mut [u8]);
    /// Hears how far it is, `at` in the trace and in which step, and says whether to go on. `look`: which of several
    /// walks through the same trace this is, from 0.
    fn goes_on(&self, look: u32, at: usize, step: u64) -> bool;
    /// The text of a script, `4`, if it is in the recording. Only the code of a program asks for it.
    fn source(&self, _script: &str) -> Option<Rc<[u16]>> {
        None
    }
    /// Words for why it said no, and how far the walk was then. Nothing if it never did
    fn ended(&self) -> Option<String> {
        None
    }
    /// Whether somebody asked for that end, and no limit did. Then nothing new is begun.
    fn is_stopped(&self) -> bool {
        self.ended().is_some()
    }
    /// What searches with a pattern that core/src/regexp.rs does not know. A host without JavaScript has nothing.
    fn finder(&self) -> Finder {
        |_, _, _, _| None
    }
    /// What is asked about each text that is handed out. Nothing: nobody wants to know who put its fields there.
    fn asker(&self) -> Option<Asker> {
        None
    }
    /// What does calculations again. A host without JavaScript has nothing.
    fn doer(&self) -> Option<Doer> {
        None
    }
}
/// Does a calculation again with real values, as slice.rs of core/src/taint writes it down, and says what came of it.
pub type Doer = fn(&[u8]) -> u32;
/// The fields of a text that goes to this place, if it is one whose origins are wanted. `is_bytes`: a letter for each
/// byte. `is_constant`: no reading is in it.
pub type Asker = fn(to: &[u16], text: &[u16], is_bytes: bool, is_constant: bool) -> Option<Fields>;
/// Where JavaScript itself finds a pattern with these flags in a text, up to so many times: for each time the number of
/// its groups, the whole counted as one, and where each begins and ends, or twice NOWHERE
pub type Finder = fn(&[u16], &str, &[u16], usize) -> Option<Vec<u32>>;
/// A group of a pattern that found nothing
pub const NOWHERE: u32 = u32::MAX;
/// Steps that lie in this program
impl Host for &[u8] {
    fn read(&self, at: usize, to: &mut [u8]) {
        to.copy_from_slice(&self[at..at + to.len()]);
    }
    fn goes_on(&self, _: u32, _: usize, _: u64) -> bool {
        true
    }
}

const PIECE: usize = 1 << 16;
/// The piece of a trace that is read now
pub(super) struct Steps<'a> {
    pub host: &'a dyn Host,
    /// Of the whole trace
    pub size: usize,
    from: usize,
    held: Vec<u8>,
}
impl<'a> Steps<'a> {
    pub fn new(host: &'a dyn Host, size: usize) -> Self {
        Steps { host, size, from: 0, held: Vec::new() }
    }
    /// One byte, if it lies in this piece
    #[inline]
    pub fn byte(&self, at: usize) -> Option<u8> {
        self.held.get(at.wrapping_sub(self.from)).copied()
    }
    /// So many bytes, or fewer where the trace ends
    pub fn part(&mut self, at: usize, size: usize) -> &[u8] {
        let at = at.min(self.size);
        let size = size.min(self.size - at);
        if at < self.from || at + size > self.from + self.held.len() {
            self.from = at;
            self.held.resize(size.max(PIECE).min(self.size - at), 0);
            self.host.read(at, &mut self.held);
        }
        &self.held[at - self.from..][..size]
    }
}
