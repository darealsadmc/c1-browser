//! Fewer statements: what a decompiler does between the instructions of a machine and code that a person reads. The
//! same as src/flow.js.

pub mod algorithm_list;
pub mod algorithm_runs;
pub mod algorithms;
mod by_place;
pub mod carried;
pub mod fold;
pub mod frames;
pub mod gather;
pub mod held;
pub mod known;
pub mod letters;
pub mod live;
pub mod order;
pub mod places;
pub mod pops;
pub mod settled;
pub mod shorten;
pub mod structure;

use crate::formula::F;
use crate::walk::place::Set;

/// The name of a block or a function, as a text of `Formulas`
pub type Id = u32;

/// Something is written: `to = f`.
#[derive(Clone, Debug)]
pub struct Statement {
    /// No other statement has the same.
    pub id: u32,
    pub to: F,
    pub f: F,
    /// It does something besides, such as calling into the browser.
    pub is_kept: bool,
    /// It is not explained, and may read and change everything.
    pub is_wild: bool,
    /// The function of the program that it runs
    pub runs: Option<Id>,
    /// A variable that says whether it threw
    pub flag: Option<F>,
    /// It is `list.push(f)` for this list.
    pub push: Option<F>,
    /// It fills the place of an entry that was taken off the end, or makes the list shorter, see pops.rs.
    pub is_popped: bool,
    /// The address of the instruction that wrote it
    pub pc: f64,
    /// The addresses of the instructions that it was made of, each once
    pub made_of: Vec<f64>,
}
impl Statement {
    fn is_plain(&self) -> bool {
        !self.is_kept && self.flag.is_none() && self.runs.is_none()
    }
}

/// Where a block goes on, or what ends it
#[derive(Clone, Debug, Default)]
pub struct Last {
    pub go: Option<Id>,
    /// It goes back to whoever called the function.
    pub is_back: bool,
    pub returns: Option<F>,
    /// What it returns are places in which the interpreter leaves its result, and no value.
    pub is_left: bool,
    /// Why nothing is known behind it
    pub stop: Option<String>,
    pub made_of: Vec<f64>,
}
#[derive(Clone, Debug)]
pub enum End {
    Choice { test: F, yes: Box<End>, no: Box<End>, made_of: Vec<f64> },
    Last(Last),
}
impl End {
    pub fn to(go: Id) -> Self {
        End::Last(Last { go: Some(go), ..Last::default() })
    }
    /// The one block that always follows
    pub fn go(&self) -> Option<Id> {
        if let End::Last(last) = self { last.go } else { None }
    }
    pub fn made_of(&self) -> &[f64] {
        match self {
            End::Choice { made_of, .. } => made_of,
            End::Last(last) => &last.made_of,
        }
    }
    pub fn lasts(&self) -> Vec<&Last> {
        match self {
            End::Choice { yes, no, .. } => [yes.lasts(), no.lasts()].concat(),
            End::Last(last) => vec![last],
        }
    }
    /// What it asks
    pub fn tests(&self) -> Vec<F> {
        match self {
            End::Choice { test, yes, no, .. } => [vec![*test], yes.tests(), no.tests()].concat(),
            End::Last(_) => Vec::new(),
        }
    }
    /// What it asks and what it returns
    pub fn formulas(&self) -> Vec<F> {
        match self {
            End::Choice { test, yes, no, .. } => [vec![*test], yes.formulas(), no.formulas()].concat(),
            End::Last(last) => last.returns.into_iter().collect(),
        }
    }
}

#[derive(Clone, Debug)]
pub struct Block {
    pub id: Id,
    /// The address where it begins
    pub pc: f64,
    pub body: Vec<Statement>,
    pub end: End,
}
#[derive(Clone, Debug)]
pub struct Function {
    pub id: Id,
    pub entry: Id,
    pub blocks: Vec<Block>,
}

/// The addresses of all of them, each once
pub fn made_of(parts: &[&[f64]]) -> Vec<f64> {
    let (mut all, mut seen) = (Vec::new(), Set::default());
    for address in parts.iter().flat_map(|part| part.iter()) {
        if seen.insert(address.to_bits()) {
            all.push(*address);
        }
    }
    all
}
