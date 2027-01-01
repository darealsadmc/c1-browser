//! What others hear of a walk: the eyes of `Shadow` in src/shadow.js, where the names are explained.

use super::closures::Taken;
use super::node::N;
use super::place::{Holder, Place};
use super::state::{Called, Frame, State};
use super::words::Word;
use crate::value::Val;
use std::rc::Rc;

/// A function whose result was known, so that it was passed over
#[derive(Clone, Copy)]
pub struct Glanced {
    pub from: u64,
    pub to: u64,
    pub gone: i64,
    pub is_ghost: bool,
    pub steps: u64,
    /// Whether a run of a generator that had stopped before can have gone on in there
    pub moves_runs: bool,
}

#[allow(unused_variables)]
pub trait Eyes {
    /// Texts and buffers can hold a program, so that each piece of them is followed letter by letter.
    const IS_PROGRAM: bool = false;
    /// Whether this text or buffer does, where some can
    fn is_program(&self, s: &mut State, v: Val) -> bool {
        Self::IS_PROGRAM
    }
    /// Whether a Map with numbers as its keys remembers what was decoded from the program
    fn is_memory(&self, id: Holder) -> bool {
        false
    }
    /// Whether a node of an earlier stretch stays known, by the rule that `cut_keeping` got. `cell`: the place that is read
    /// now, or none.
    fn keeps(&mut self, s: &mut State, rule: u32, node: N, cell: Place) -> bool {
        false
    }
    /// Whether the formulas become code, and not a picture of where values come from. Then each new object has to be
    /// told from those that were there before, and all that is asked from here to `numbered` counts.
    fn is_for_code(&self) -> bool {
        false
    }
    /// Whether the program calls next() of this iterator by itself, so that it has to stay one
    fn is_iterating(&self, iterator: Holder) -> bool {
        false
    }
    /// It does, see iterated.rs.
    fn iterates_itself(&mut self, iterator: Holder) {}
    /// Whether a built-in that is given a list with `...` got its entries, and a call that V8 puts together by itself, as
    /// for `f(...a, b)`, is one like any other. Always so for code.
    fn links_lists(&self) -> bool {
        false
    }
    /// Whether an iterator of a list becomes an object that holds the list, see iterated.rs, and its next() no call
    fn opens_iterators(&self) -> bool {
        true
    }
    /// Whether what goes on now made this object
    fn is_new(&self, s: &State, v: Val) -> bool {
        false
    }
    /// Whether an instruction of the program runs, and not what comes before it
    fn is_in_step(&self, s: &State) -> bool {
        false
    }
    /// Asked when a function of the script begins: is it something the VM calls, and no part of it?
    fn outside(&mut self, s: &mut State, call: &Called, code: u32) -> bool {
        false
    }
    /// Whether the program has the function with this code under a name of its own, and it was found there
    fn is_at_home(&self, s: &State, found: N, code: u32) -> bool {
        false
    }
    /// Whether a read or a write of this object is a step of the program, like a call
    fn is_access(&self, s: &State, object: N) -> bool {
        false
    }
    /// Whether this object is one of several that the program can have meant
    fn is_chosen(&self, s: &State, n: N) -> bool {
        false
    }
    /// What a function uses from outside, if the program can make it of that
    fn takes_of(&self, s: &mut State, v: Val) -> Option<Rc<[Taken]>> {
        None
    }
    /// Whether the program has the text of this function
    fn is_written(&self, s: &State, v: Val) -> bool {
        false
    }
    /// Whether the code made this function more than once, so that it matters which one it is
    fn is_one_of_many(&self, s: &State, v: Val) -> bool {
        false
    }
    /// Whether there are copies of this scope, so that it is an object in memory
    fn is_copy(&self, s: &State, scope: Holder) -> bool {
        false
    }
    /// Whether the next two are asked
    fn asks_scopes(&self) -> bool {
        false
    }
    /// The function that runs found a scope that many levels outside of its own code.
    fn uses_scope(&mut self, s: &mut State, level: i64, scope: Val) {}
    /// It found one of its own, or nobody knows any more how it was found.
    fn uses_own_scope(&mut self, s: &mut State, level: Option<i64>, scope: Val) {}
    fn finds_scope(&mut self, s: &mut State, level: Option<i64>, scope: Holder) {}
    /// What a built-in function gets, before it runs: it can read all of it, and no bytecode says so.
    fn takes(&mut self, s: &mut State, nodes: &[N]) {}
    /// These objects were written into by a function of the language, which `node` is the call of.
    fn rewrote(&mut self, s: &mut State, node: N, ids: &[Holder]) {}
    /// A view of a buffer was made with `new`: `about` says which kind, `count` how many entries, if that was given.
    fn view(&mut self, s: &mut State, v: Val, buffer: Val, [start, count]: [Val; 2], about: Word) {}
    /// A buffer or a typed array of its own was made, of so many bytes if that is known.
    fn new_bytes(&mut self, s: &mut State, v: Val, size: Option<f64>) {}
    fn buffer_of(&mut self, s: &mut State, view: Val, buffer: Val) {}
    /// subarray() gave a part of a list.
    fn part(&mut self, s: &mut State, of: Val, start: Val, v: Val) {}
    /// This counts something: `++` adds one to it.
    fn counts(&mut self, s: &mut State, node: N) {}
    /// Whether what goes on now made this list, and nobody else has it
    fn is_own_list(&mut self, s: &mut State, list: Val) -> bool {
        false
    }
    /// What comes out now holds for this value only: which argument was read, or how many entries were taken.
    fn only_for(&mut self, s: &mut State, node: N) {}
    /// Whether the program was given this place of a list or a text
    fn is_input(&mut self, s: &mut State, at: N, holder: N) -> bool {
        false
    }
    /// This function was made here.
    fn makes(&mut self, s: &mut State, v: Val) {}
    /// An object that only the formulas had is this one of the trace.
    fn numbered(&mut self, s: &mut State, was: Val, v: Val) {}
    fn at(&mut self, s: &mut State) {}
    fn head(&mut self, s: &mut State, offset: u32) {}
    fn put(&mut self, s: &mut State, register: u32, node: N) {}
    fn aged(&mut self, s: &mut State, node: N, was: N) {}
    fn folded(&mut self, s: &mut State, node: N, a: N, b: N) {}
    /// Whether another input gives another value here
    fn is_given(&mut self, s: &mut State, node: N) -> bool {
        false
    }
    /// `at`: the place of the bytecode that asks
    fn branch(&mut self, s: &mut State, node: N, answer: bool, at: u32) {}
    fn pick(&mut self, s: &mut State, node: N) {}
    fn asked(&mut self, s: &mut State, node: N) {}
    fn touch(&mut self, s: &mut State, object: N, key: N) {}
    fn load(&mut self, s: &mut State, node: N, object: N, key: N) {}
    fn write(&mut self, s: &mut State, cell: Place, node: N, object: N, key: N, was: Option<f64>) {}
    fn surprise(&mut self, s: &mut State, object: N, key: N, v: Val, is_new: bool) {}
    /// Something was written, and nobody knows where. `name`: what the script calls that place, if it says so
    fn lost(&mut self, s: &mut State, name: Option<Word>) {}
    fn call(&mut self, s: &mut State, node: N) {}
    fn makes_code(&mut self, s: &mut State, nodes: &[N]) {}
    /// The function is on top of the others already. Gives its result, a text, if it need not be followed.
    fn enter(&mut self, s: &mut State) -> Option<u32> {
        None
    }
    /// What the function gives, `gone.acc`, can be put into another node here: its caller goes on with that.
    fn leave(&mut self, s: &mut State, gone: &mut Frame) {}
    /// What was thrown is in the accumulator now. `is_known`: the script threw it, and it is the same node.
    /// `by`: what was thrown, or the operation that failed, or NONE.
    fn caught(&mut self, s: &mut State, is_known: bool, by: N) {}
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
    /// The run of the last function goes on after it has stopped. `run`: its generator, if it is known which one it is
    fn resumed(&mut self, s: &mut State, run: Option<u64>) {}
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
