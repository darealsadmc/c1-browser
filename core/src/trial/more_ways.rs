//! The ways of more inputs in one program, as in src/more-ways.js. A recording holds only the ways that its own input
//! took. The trial with other inputs knows some that lead the program elsewhere: the script runs again with the
//! recorded input and then with each of these, and as all of that is one recording, the ways of all runs belong to one
//! program.

use super::asks::{Answer, Asks, Stop};
use super::choice::{Choice, Heavy, Lift, Parts};
use super::entry::Why;
use super::inputs::Changes;
use super::new_inputs::{Base, Kept, Trial, Tried};
use super::script::of_all;
use crate::fault::Fault;

const ROUNDS: usize = 4; // An input that leads somewhere new can show a place where the next one stops
const MOST: usize = 16; // Inputs beside the recorded one

/// Why it has to wait
#[derive(Debug)]
pub enum Need {
    /// This script has to be run, and its answer goes to `answered`.
    Ask(String),
    /// This script has to be run with every step recorded, and the trace goes to `traced`.
    Trace(String),
    Fault(Fault),
}
impl From<Stop> for Need {
    fn from(stop: Stop) -> Self {
        match stop {
            Stop::Ask(script) => Need::Ask(script),
            Stop::Fault(fault) => Need::Fault(fault),
        }
    }
}
/// A trace of more inputs and its VM. The first run is the recorded input.
pub struct Wider<P> {
    pub parts: P,
    pub choice: Choice,
    /// How many others there are
    pub inputs: usize,
}
enum Stage<P> {
    Next,
    Tracing,
    Choosing(Wider<P>),
    Trying(Wider<P>, Asks, Kept),
    Done,
}
pub struct MoreWays<P> {
    base: Base,
    ways: Vec<Changes>,
    left: usize,
    inputs: Vec<Changes>,
    rounds: usize,
    best: Option<Wider<P>>,
    stage: Stage<P>,
}
impl<P: Parts> MoreWays<P> {
    /// `trial`: the one of the recording itself. Gives why there are no more ways, if that is known already.
    pub fn of(trial: Option<&Result<Tried, Why>>) -> Result<Self, &'static str> {
        let Some(Ok(trial)) = trial else { return Err("the program could not be tried with other inputs") };
        if trial.differs.is_some() {
            return Err("the program gives something else than the script for another input");
        }
        let (base, ways, left) = (trial.base.clone(), trial.ways.clone(), trial.left);
        Ok(MoreWays { base, ways, left, inputs: Vec::new(), rounds: 0, best: None, stage: Stage::Next })
    }
    pub fn answered(&mut self, answer: Answer) {
        match &mut self.stage {
            Stage::Choosing(wider) => wider.choice.answered(answer),
            Stage::Trying(_, asks, _) => asks.answered(answer),
            Stage::Next | Stage::Tracing | Stage::Done => {}
        }
    }
    /// The trace that was asked for
    pub fn traced(&mut self, parts: P) {
        let inputs = self.inputs.len();
        self.stage = Stage::Choosing(Wider { parts, choice: Choice::default(), inputs });
    }
    pub fn go(&mut self) -> Result<(), Need> {
        loop {
            self.stage = match std::mem::replace(&mut self.stage, Stage::Done) {
                Stage::Next if self.rounds == ROUNDS || self.ways.is_empty() || self.inputs.len() >= MOST => {
                    Stage::Done
                }
                Stage::Next => {
                    self.rounds += 1;
                    self.inputs.append(&mut self.ways.clone());
                    self.inputs.truncate(MOST);
                    Stage::Tracing
                }
                Stage::Tracing => {
                    self.stage = Stage::Tracing;
                    let all: Vec<Changes> =
                        std::iter::once(Changes::new()).chain(self.inputs.iter().cloned()).collect();
                    return Err(Need::Trace(of_all(&self.base.bare, self.base.calls.nth, &all)));
                }
                Stage::Choosing(mut wider) => {
                    if let Err(stop) = wider.choice.go(&mut wider.parts) {
                        self.stage = Stage::Choosing(wider);
                        return Err(stop.into());
                    }
                    match wider.choice.chosen.is_some_and(|n| wider.choice.all[n].is_same()) {
                        true => Stage::Trying(wider, Asks::default(), Kept::default()),
                        false => Stage::Done,
                    }
                }
                Stage::Trying(mut wider, mut asks, mut kept) => {
                    asks.again();
                    match tried(&mut wider, self.base.clone(), &mut asks, &mut kept) {
                        Ok(trial) => self.taken(wider, trial),
                        Err(stop) => {
                            self.stage = Stage::Trying(wider, asks, kept);
                            return Err(stop.into());
                        }
                    }
                }
                Stage::Done => return Ok(()),
            };
        }
    }
    // What is next after a trial of more inputs. It is only kept if fewer inputs lead it somewhere that is not there.
    fn taken(&mut self, mut wider: Wider<P>, trial: Option<Tried>) -> Stage<P> {
        let Some(trial) = trial.filter(|trial| trial.differs.is_none() && trial.left < self.left) else {
            return Stage::Done;
        };
        (self.ways, self.left) = (trial.ways.clone(), trial.left);
        if let Some(n) = wider.choice.chosen {
            wider.choice.all[n].trial = Some(Ok(trial));
        }
        self.best = Some(wider);
        Stage::Next
    }
    /// The widest one, or why there is none. Only after `go` came to its end
    pub fn found(self) -> Result<Wider<P>, &'static str> {
        let why = match self.ways.is_empty() {
            true => "no other input led it anywhere else",
            false => "more inputs did not make it wider",
        };
        self.best.ok_or(why)
    }
}
/// Tries the chosen place of a wider trace with the script of the first one. Nothing if that cannot be done
fn tried<P: Parts>(wider: &mut Wider<P>, base: Base, asks: &mut Asks, kept: &mut Kept) -> Result<Option<Tried>, Stop> {
    let Wider { parts, choice, .. } = wider;
    let Some(one) = choice.chosen.map(|n| &mut choice.all[n]) else { return Ok(None) };
    let Some(Heavy { lift: Lift { all, lifted, .. }, made: Some(made), .. }) = &mut one.heavy else {
        return Ok(None);
    };
    let source = parts.source(lifted);
    let source = source.as_ref().map(|text| &**text).map_err(|why| *why);
    let (again, host) = (&|picker| parts.again(picker), parts.host());
    Ok(Trial { lifted, again, host, source, made, base: Some(base), kept }.go(all, asks)?.ok())
}
