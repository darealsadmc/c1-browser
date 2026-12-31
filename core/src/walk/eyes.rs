//! What others hear of a walk: the eyes of `Shadow` in src/shadow.js, where the names are explained.

use super::node::N;
use super::place::{Holder, Place};
use super::state::{Frame, State};
use crate::value::Val;

/// A function whose result was known, so that it was passed over
#[derive(Clone, Copy)]
pub struct Glanced {
    pub from: u64,
    pub to: u64,
    pub gone: i64,
    pub is_ghost: bool,
    pub steps: u64,
}

#[allow(unused_variables)]
pub trait Eyes {
    /// Texts and buffers can hold a program, so that each piece of them is followed letter by letter.
    const IS_PROGRAM: bool = false;
    /// Whether a Map with numbers as its keys remembers what was decoded from the program
    fn is_memory(&self, id: Holder) -> bool {
        false
    }
    fn at(&mut self, s: &mut State) {}
    fn head(&mut self, s: &mut State, offset: u32) {}
    fn put(&mut self, s: &mut State, register: u32, node: N) {}
    fn aged(&mut self, s: &mut State, node: N, was: N) {}
    fn folded(&mut self, s: &mut State, node: N, a: N, b: N) {}
    /// Whether another input gives another value here
    fn is_given(&self, s: &State, node: N) -> bool {
        false
    }
    fn branch(&mut self, s: &mut State, node: N, answer: bool) {}
    fn pick(&mut self, s: &mut State, node: N) {}
    fn asked(&mut self, s: &mut State, node: N) {}
    fn touch(&mut self, s: &mut State, object: N, key: N) {}
    fn load(&mut self, s: &mut State, node: N, object: N, key: N) {}
    fn write(&mut self, s: &mut State, cell: Place, node: N, object: N, key: N, was: Option<f64>) {}
    fn surprise(&mut self, s: &mut State, object: N, key: N, v: Val, is_new: bool) {}
    fn lost(&mut self, s: &mut State) {}
    fn call(&mut self, s: &mut State, node: N) {}
    fn makes_code(&mut self, s: &mut State, nodes: &[N]) {}
    /// The function is on top of the others already. Gives its result, a text, if it need not be followed.
    fn enter(&mut self, s: &mut State) -> Option<u32> {
        None
    }
    /// What the function gives, `gone.acc`, can be put into another node here: its caller goes on with that.
    fn leave(&mut self, s: &mut State, gone: &mut Frame) {}
    /// What was thrown is in the accumulator now. `is_known`: the script threw it, and it is the same node.
    fn caught(&mut self, s: &mut State, is_known: bool) {}
    /// Which of these runs of a function, all of them stopped, can go on with this value. Without an answer none does.
    fn runs_with(&mut self, s: &mut State, runs: &[u64], v: Val) -> Vec<u64> {
        Vec::new()
    }
    /// A node for what is one of these, OPEN when they have other values. There is at least one.
    fn one_of(&mut self, s: &mut State, nodes: &[N]) -> N {
        nodes[0]
    }
    /// Whether this object can change without a write that is seen, so that nothing read there before counts
    fn is_shared(&self, s: &State, v: Val) -> bool {
        false
    }
    /// Whether this object is the browser's: each read of what the script did not write is a reading of its own.
    fn is_asked(&self, s: &State, v: Val) -> bool {
        false
    }
    /// Whether a place that was found in another way than before is a node of its own
    fn is_every_read(&self) -> bool {
        false
    }
    fn glanced(&mut self, s: &mut State, frame: &Frame, range: Glanced) {}
    /// This regular expression read a text of a program.
    fn finds(&mut self, s: &mut State, expression: Holder, text: Val) {}
    /// The last entry of a list without any was taken.
    fn empty(&mut self, s: &mut State, length: N) {}
    /// The nodes that they still ask about. All others can go after this.
    fn nodes(&mut self) -> Vec<N> {
        Vec::new()
    }
    /// This node stays, so what was noted about it does too: the nodes in there. NONE can be among them.
    fn hangs_on(&mut self, node: N, left: &mut Vec<N>) {}
    /// Those that nobody needed are gone, and their numbers are given to others from now on.
    fn swept(&mut self, s: &mut State) {}
}
