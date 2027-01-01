//! Which place of a script is the dispatcher of a VM, as in src/candidates.js. Many loops pick code by numbers from
//! memory: decoders, parsers and flattened code do it as well, and their formulas fit just as good. So the places that
//! look most like one are lifted one after another, and each has to stand three questions:
//!
//!   does it run a program, with instructions that differ and pass values on
//!   does its program give what the script got, when it runs with the recorded input
//!   does the work of the script happen inside of it, or is it only a helper on the way
//!
//! The one that is taken is then tried with inputs that nobody recorded.
//!
//! If none of them gives the recorded result, the calls that look like a dispatcher by what they do are tried, see
//! walk/call_sites.rs. That is only a guess, so the program of such a call has to give that result.

use super::asks::{Answer, Asks, Stop};
use super::entry::Why;
use super::new_inputs::{Kept, Made, Trial, Tried};
use super::on_recorded::{Checked, OnRecorded, Outcome};
use super::page::written_by;
use super::Plain;
use crate::explain::{explain, Explained};
use crate::fault::Fault;
use crate::formula::Formulas;
use crate::lifted::{Key, Lifted, Picker, Place, Run};
use crate::repairs;
use crate::source::parse;
use crate::value::Val;
use crate::verdict::after::{only_reads, After};
use crate::verdict::{against, elsewhere_text, program_of, unexplained_text, Signs, Verdict, LOOSE};
use crate::walk::came_in::Told;
use crate::walk::host::Host;
use crate::walk::search::Again;
use std::rc::Rc;

const MOST: usize = 5; // Places that are tried
const LONG: usize = 50_000; // Instructions of a VM, from which on the first place that fits well is taken
pub const HALF: f64 = 0.5;
const NEARLY: f64 = 0.9; // Of its steps, for one that is taken although its result could not be checked
const MOST_CODE: usize = 2_000_000; // Characters that are read again to know whether they are JavaScript
const OTHER_ANSWER: &str =
    "the script gave something else in the end, so this is only a part of what it did, or it did not use it";
const NO_JAVASCRIPT: &str =
    "its code is no JavaScript, so nobody can run it: a part of it has no name that the code knows";

/// A lift of one place
pub struct Lift {
    pub all: Formulas,
    pub lifted: Lifted,
    /// Why it has only a part of the trace
    pub ended: Option<String>,
}
/// What the decompiler makes of a lift
pub struct Decompiled {
    pub made: Made,
    /// What it takes for granted because it was the same each time
    pub rests: Vec<String>,
}
/// What the choice needs of whoever has the trace
pub trait Parts {
    /// The place that is used the most is 1. Nothing if there is none with this number
    fn lift(&mut self, which: usize) -> Result<Option<Lift>, Fault>;
    /// How many places there are
    fn places(&mut self) -> Result<usize, Fault>;
    /// How many calls look like a dispatcher by what they do. Their numbers go on behind those of the places.
    fn call_sites(&mut self) -> Result<usize, Fault>;
    /// One of them, from 0. Nothing if its position or its program is not known
    fn lift_at_call(&mut self, n: usize) -> Result<Option<Lift>, Fault>;
    fn decompile(&mut self, lift: &mut Lift, explained: &mut Explained) -> Result<Decompiled, Fault>;
    /// The text of the script with the interpreter, or why there is none
    fn source(&self, lifted: &Lifted) -> Result<Rc<[u16]>, &'static str>;
    /// The trace to walk through once more. `picker`: the function with the dispatcher, by its number
    fn again(&self, picker: u32) -> Result<Again, Fault>;
    /// Whoever has the steps of the trace
    fn host(&self) -> &dyn Host;
    /// Whether scripts can be run
    fn can_run(&self) -> bool {
        true
    }
    /// Whether somebody asked for an end, and no limit did. What is known already is still worked out, but nothing new is begun.
    fn was_stopped(&self) -> bool {
        false
    }
}

/// What a place holds for each step, and what was made of it
pub struct Heavy {
    pub lift: Lift,
    pub explained: Explained,
    /// Nothing for one that is no VM, or of which only a part is there
    pub made: Option<Made>,
}
/// A place and the answers to its questions
#[derive(Default)]
pub struct One {
    /// Which place it was, by how often it was used
    pub number: usize,
    pub picker: Picker,
    pub verdict: Option<Verdict>,
    /// Why it is no VM, and what is open
    pub against: Vec<String>,
    pub doubts: Vec<String>,
    /// The share of the steps of V8 that ran inside of it, since it began and of all
    pub work: f64,
    pub share: f64,
    pub tried: Option<Checked>,
    /// Nobody was there who could run its program.
    is_not_run: bool,
    pub takes_nothing: bool,
    pub rests: Vec<String>,
    /// The trace ended, or the memory did.
    pub is_part: bool,
    /// Whether the script gave in the end what it gave. Nothing if nobody can tell
    pub is_answer: Option<bool>,
    /// The script gave something in the end, and read the memory of the VM before.
    pub has_left: bool,
    pub steps: usize,
    pub steps_explained: usize,
    pub trial: Option<Result<Tried, Why>>,
    /// Only of the chosen one, and of the best one until then. It can be made once more.
    pub heavy: Option<Heavy>,
    signs: Option<Signs>,
}
impl One {
    pub fn outcome(&self) -> Option<Outcome> {
        self.tried.as_ref().map(|tried| tried.outcome)
    }
    pub fn is_same(&self) -> bool {
        self.outcome() == Some(Outcome::Same)
    }
    /// The right result of a small part says little about the script. Enough other inputs that agree say more.
    pub fn is_small(&self) -> bool {
        let is_enough = matches!(&self.trial, Some(Ok(tried)) if tried.is_enough);
        self.is_same() && elsewhere_text(self.work).is_some() && !is_enough
    }
    fn is_enough(&self) -> bool {
        // A loop at the end of a script can be small beside one before it.
        if self.share < HALF && self.steps < LONG && self.verdict.is_some() {
            return false;
        }
        if !self.against.is_empty() || self.is_part || (!self.is_same() && self.doubts.len() > 1) {
            return false;
        }
        if self.is_same() {
            return self.work >= HALF && self.is_answer != Some(false); // Another place may give what the script gave
        }
        // A program that leaves the recorded way with the recorded input is not the right one, or not all of it. It is
        // only taken if no other place is better. In a long trace each further one takes as long as the first.
        if self.tried.as_ref().is_some_and(|tried| tried.is_astray) && self.steps < LONG {
            return false;
        }
        self.work >= HALF && self.steps_explained as f64 >= self.steps as f64 * NEARLY
    }
    fn rank(&self) -> [f64; 5] {
        let is = |is: bool| f64::from(u8::from(is));
        // Where nothing can run, no result says which one is right, but a wrong place leaves more unexplained.
        let explained = self.steps_explained as f64 / self.steps.max(1) as f64;
        let worth = if self.is_not_run { self.share * explained } else { self.share };
        // Of a result that nobody could check it says nothing that the script gave none.
        let is_answer = self.is_answer.unwrap_or(self.is_same() || !repairs::are_on());
        [is(self.is_same()), is(!self.is_part), is(is_answer), worth, self.picker.count as f64]
    }
}
/// The best one that nothing speaks against, the first of those that are as good
fn best_of(all: &[One], is_asked: impl Fn(&One) -> bool) -> Option<usize> {
    let mut best: Option<usize> = None;
    for (n, one) in all.iter().enumerate().filter(|(_, one)| one.against.is_empty() && is_asked(one)) {
        if best.is_none_or(|other| one.rank().partial_cmp(&all[other].rank()).is_some_and(|order| order.is_gt())) {
            best = Some(n);
        }
    }
    best
}

enum Stage {
    Judging,
    /// One of the calls that look like a dispatcher
    AtCalls(usize),
    Trying,
    /// Another place, by where it stands among those that were judged
    Wider(usize),
    Done,
}
/// The choice. Whenever it ends with a script, that has to run and its answer to be handed over before it goes on.
pub struct Choice {
    /// All places that were judged, in their order
    pub all: Vec<One>,
    pub chosen: Option<usize>,
    stage: Stage,
    /// One that waits for an answer
    open: Option<One>,
    asks: Asks,
    kept: Kept,
    /// The one place that a person wants to see, whatever speaks against it
    only: Option<usize>,
}
impl Default for Choice {
    fn default() -> Self {
        let (all, asks, kept) = (Vec::new(), Asks::default(), Kept::default());
        Choice { all, chosen: None, stage: Stage::Judging, open: None, asks, kept, only: None }
    }
}
impl Choice {
    /// No choice: this place is judged and tried, and no other one.
    pub fn only(which: usize) -> Self {
        Choice { only: Some(which), ..Choice::default() }
    }
    pub fn answered(&mut self, answer: Answer) {
        self.asks.answered(answer);
    }
    pub fn go(&mut self, parts: &mut impl Parts) -> Result<(), Stop> {
        loop {
            self.asks.again();
            match (&self.stage, self.only) {
                (Stage::Judging, Some(which)) => {
                    self.judge(parts, which)?;
                    self.all.extend(self.open.take());
                    self.chosen = (!self.all.is_empty()).then_some(0);
                    self.stage = Stage::Trying;
                }
                (Stage::Judging, None) => {
                    let which = self.all.len() + 1;
                    let places = self.all.first().map_or(MOST, |one| (one.picker.others.len() + 1).min(MOST));
                    let is_over = self.all.last().is_some_and(One::is_enough) || which > places;
                    if is_over || (self.all.len() > 0 && parts.was_stopped()) || !self.judge(parts, which)? {
                        self.chosen = best_of(&self.all, |_| true);
                        let is_sure = self.chosen.is_some_and(|n| self.all[n].is_same()) || parts.was_stopped();
                        // Without running it nobody can tell whether such a call is one.
                        self.stage = if is_sure || !parts.can_run() { Stage::Trying } else { Stage::AtCalls(0) };
                        continue;
                    }
                    if self.was_cut(parts) {
                        // It may have had too little room only because of what is kept of the others.
                        if self.all.iter().any(|one| one.heavy.is_some()) {
                            self.open = None;
                            self.make_room();
                            continue;
                        }
                        self.all.extend(self.open.take());
                        self.make_room();
                        continue;
                    }
                    self.all.extend(self.open.take());
                    // Each of a long trace takes a large part of the memory, so only the best one so far is kept.
                    let best = best_of(&self.all, |_| true);
                    let is_last = self.all.last().is_some_and(One::is_enough) || parts.was_stopped();
                    for (n, one) in self.all.iter_mut().enumerate() {
                        if Some(n) != best && !is_last {
                            one.heavy = None;
                        }
                    }
                }
                (Stage::AtCalls(n), _) => {
                    let n = *n;
                    let count = match parts.call_sites() {
                        Err(Fault::TooMuch(_)) => 0,
                        count => count?,
                    };
                    if n >= count || parts.was_stopped() {
                        self.stage = Stage::Trying;
                        continue;
                    }
                    self.judge_call(parts, n)?;
                    let found = self.open.take().filter(|one| one.is_same() && one.against.is_empty());
                    self.stage = if found.is_some() { Stage::Trying } else { Stage::AtCalls(n + 1) };
                    if let Some(one) = found {
                        self.chosen = Some(self.all.len());
                        self.all.push(one);
                    }
                }
                (Stage::Trying, _) => {
                    self.hold_chosen(parts)?;
                    self.try_chosen(parts)?;
                    let is_small = self.chosen.is_some_and(|n| self.all[n].is_small());
                    // A reader of texts gives its text, whatever the VM around it is. Unless other inputs say that the
                    // script does no more than that, the place where most of the work happens is the one to look at,
                    // though its result is open.
                    let wider = best_of(&self.all, |one| one.work >= HALF).filter(|_| is_small);
                    self.asks = Asks::default();
                    self.stage = wider.map_or(Stage::Done, Stage::Wider);
                }
                (Stage::Wider(n), _) => {
                    let n = *n;
                    self.chosen = Some(n);
                    self.judge_again(parts, n)?;
                    self.stage = Stage::Done;
                }
                (Stage::Done, _) => return Ok(()),
            }
        }
    }
    /// Asks the questions of one place. It is `open` then, unless there is none with this number.
    fn judge(&mut self, parts: &mut impl Parts, which: usize) -> Result<bool, Stop> {
        if self.open.is_none() {
            let mut found = parts.lift(which);
            if self.only.is_some() && matches!(found, Ok(None)) {
                let n = which.checked_sub(parts.places()? + 1);
                found = n.map_or(Ok(None), |n| parts.lift_at_call(n));
            }
            self.open = begun(parts, found, which, self.only.is_some())?;
        }
        self.finish(parts)
    }
    /// The same for a call that looks like a dispatcher by what it does
    fn judge_call(&mut self, parts: &mut impl Parts, n: usize) -> Result<bool, Stop> {
        if self.open.is_none() {
            let found = parts.lift_at_call(n);
            let number = parts.places()? + 1 + n;
            self.open = begun(parts, found, number, false)?;
        }
        self.finish(parts)
    }
    fn finish(&mut self, parts: &impl Parts) -> Result<bool, Stop> {
        let Some(one) = &mut self.open else { return Ok(false) };
        finished(one, parts.can_run(), &mut self.asks)?;
        self.asks = Asks::default();
        Ok(true)
    }
    // Whether a limit ended the lift of the one that is open
    fn was_cut(&self, parts: &impl Parts) -> bool {
        !parts.was_stopped() && self.open.as_ref().is_some_and(|one| one.is_part)
    }
    fn make_room(&mut self) {
        self.all.iter_mut().for_each(|one| one.heavy = None);
    }
    // What the chosen place holds may have made room for another one.
    fn hold_chosen(&mut self, parts: &mut impl Parts) -> Result<(), Stop> {
        match self.chosen {
            Some(n) if self.all[n].heavy.is_none() && self.all[n].against.is_empty() => self.judge_again(parts, n),
            _ => Ok(()),
        }
    }
    fn judge_again(&mut self, parts: &mut impl Parts, n: usize) -> Result<(), Stop> {
        self.make_room();
        self.judge(parts, self.all[n].number)?;
        if let Some(one) = self.open.take() {
            self.all[n] = one;
        }
        Ok(())
    }
    /// Tries the program of the chosen place with new inputs, if it gave the recorded result.
    fn try_chosen(&mut self, parts: &mut impl Parts) -> Result<(), Stop> {
        let Some(one) = self.chosen.map(|n| &mut self.all[n]) else { return Ok(()) };
        if !one.is_same() || !one.against.is_empty() {
            return Ok(());
        }
        let Some(Heavy { lift: Lift { all, lifted, .. }, made: Some(made), .. }) = &mut one.heavy else {
            return Ok(());
        };
        let source = parts.source(lifted);
        let source = source.as_ref().map(|text| &**text).map_err(|why| *why);
        let (again, host) = (&|picker| parts.again(picker), parts.host());
        let mut trial = Trial { lifted, again, host, source, made, base: None, kept: &mut self.kept };
        one.trial = Some(trial.go(all, &mut self.asks)?);
        Ok(())
    }
}

// All that is known of a place without running its program. `is_wanted`: a person asked for it, so it is shown even if
// it looks like no VM.
fn begun(
    parts: &mut impl Parts,
    found: Result<Option<Lift>, Fault>,
    which: usize,
    is_wanted: bool,
) -> Result<Option<One>, Fault> {
    let mut lift = match found {
        Ok(Some(lift)) => lift,
        Ok(None) => return Ok(None),
        Err(why @ Fault::TooMuch(_)) => {
            let against = vec![why.to_string()];
            return Ok(Some(One { number: which, against, ..One::default() }));
        }
        Err(why) => return Err(why),
    };
    let picker = lift.lifted.picker.clone();
    let mut one = One { number: which, steps: lift.lifted.steps.len(), ..One::default() };
    let count = picker.count;
    one.picker = picker;
    if one.steps == 0 {
        one.is_part = lift.ended.is_some();
        one.against.push(lift.ended.unwrap_or_else(|| "no instruction could be cut out".into()));
        return Ok(Some(one));
    }
    let found = against(&mut lift.all, &lift.lifted, count);
    (one.work, one.share, one.verdict) = (found.work, found.share, Some(found.signs.verdict));
    if let Some(kind) = found.kind {
        one.against.push(kind.into());
        if !is_wanted {
            return Ok(Some(one));
        }
    }
    // What was counted at this place and not cut out has become a part of the instruction before. The formula of that
    // one is right for the recorded input, so its result says nothing.
    one.against.extend(found.missing.filter(|_| lift.ended.is_none()));
    let mut explained = explain(&mut lift.all, &lift.lifted);
    one.steps_explained = explained.steps_explained;
    let is_over = |run: &Run| run.end.is_some_and(|end| !matches!(end, Val::Undefined)) && !run.outputs.is_empty();
    one.has_left = lift.lifted.runs.iter().any(is_over);
    // Nobody knows what the rest of it would have given, so what is there is shown and not run.
    if let Some(ended) = lift.ended.clone() {
        let unexplained = unexplained_text(one.steps, one.steps_explained);
        one.doubts = [Some(ended.clone()), elsewhere_text(one.work), unexplained].into_iter().flatten().collect();
        (one.tried, one.is_part) = (Some(Checked { why: ended, ..Checked::default() }), true);
        one.heavy = Some(Heavy { lift, explained, made: None });
        return Ok(Some(one));
    }
    let Decompiled { made, rests } = parts.decompile(&mut lift, &mut explained)?;
    one.takes_nothing = takes_nothing(&mut lift.all, &lift.lifted, &made);
    (one.rests, one.signs) = (rests, Some(found.signs));
    one.heavy = Some(Heavy { lift, explained, made: Some(made) });
    Ok(Some(one))
}
// The rest of it, with the answers of its program
fn finished(one: &mut One, can_run: bool, asks: &mut Asks) -> Result<(), Stop> {
    let Some(signs) = &one.signs else { return Ok(()) };
    let Some(Heavy { lift: Lift { all, lifted, .. }, made: Some(made), .. }) = &mut one.heavy else { return Ok(()) };
    let params: Vec<(String, Val)> = made.taken.params.iter().map(|one| (one.name.clone(), one.value)).collect();
    let (code, bare, cells) = (&*made.code, &*made.bare, &made.taken.cells[..]);
    let program = OnRecorded { lifted, run: 0, code, bare, params: &params, cells };
    one.is_not_run = !can_run;
    let tried = if can_run {
        program.go(all, asks)?
    } else {
        Checked { why: "the program was not run here".into(), ..Checked::default() }
    };
    let outcome = tried.outcome;
    if matches!(outcome, Outcome::Other | Outcome::Nothing) {
        one.against.push(tried.why.clone());
    }
    if outcome == Outcome::Stopped {
        one.doubts.push(format!("its result could not be checked: {}", tried.why));
        if !is_readable(&made.code) {
            one.doubts.push(NO_JAVASCRIPT.into());
        }
    }
    if signs.back == 0 {
        ask_straight(&mut one.against, &mut one.doubts, &tried, signs, one.takes_nothing);
    }
    // One that went back in its list is a program, but it can be a small part of a page.
    if let Some(elsewhere) = elsewhere_text(one.work) {
        let is_program = signs.back > 0 || outcome == Outcome::Same;
        if is_program { &mut one.doubts } else { &mut one.against }.push(elsewhere);
    }
    one.doubts.extend(unexplained_text(one.steps, one.steps_explained));
    if signs.is_loose {
        one.doubts.push(LOOSE.into());
    }
    one.is_answer = is_answer(all, lifted);
    if matches!(outcome, Outcome::Same | Outcome::Stopped) && one.is_answer == Some(false) {
        one.doubts.push(OTHER_ANSWER.into());
    }
    (one.tried, one.signs) = (Some(tried), None);
    Ok(())
}
// A reader of data goes through its list from one end to the other as well.
fn ask_straight(
    against: &mut Vec<String>,
    doubts: &mut Vec<String>,
    tried: &Checked,
    signs: &Signs,
    takes_nothing: bool,
) {
    let straight = "it read its list once from one end to the other";
    let (is_stopped, why) = (tried.outcome == Outcome::Stopped, &tried.why);
    if takes_nothing {
        against.push(format!("{straight} and took nothing from outside, so it only unpacks what the list holds"));
    } else if tried.is_missing {
        // Something of what decodes a text is mostly missing, and what it gives without it is another text.
        against.push(format!("{straight}, and {why}"));
    } else if is_stopped && !signs.has_operands {
        against.push(format!("{straight}, no instruction took an operand, and {why}"));
    } else if is_stopped {
        doubts.push(straight.into());
    }
    if signs.is_one_by_one && signs.programs > 1 {
        let programs = signs.programs;
        doubts
            .push(format!("it read {programs} lists, each from one piece to the next, so it may be a reader of texts"));
    }
}

/// Whether its first run began with nothing but the list it reads and values that its own code sets, such as
/// `var bits = 0`, and called nobody, so it gives the same for the same list. An input can be 0 or null as well.
fn takes_nothing(all: &mut Formulas, lifted: &Lifted, made: &Made) -> bool {
    let run = &lifted.runs[0];
    let program = program_of(all, run);
    let program = Told::in_lift(all, program);
    // One that goes on until its list ends reads data. It can fill a list of its own, such as `out = [0, 0, 0]`.
    let length = all.word("length");
    let is_length = |place: &Place| match place {
        Place::Entry(id, Key::Name(name)) => Some(*id) == program.object() && *name == length,
        _ => false,
    };
    let ends_with_list = made.taken.cells.iter().any(|(place, _)| is_length(place));
    let is_known = |v: &Told, place: Option<Place>| match v {
        Told::Object(id) => Some(*id) == program.object() || (ends_with_list && run.made.contains(id)),
        Told::Plain(v) => {
            let is_own = place.is_some_and(|at| matches!(at, Place::Variable(_)) && run.said.contains(&at));
            (matches!(v, Plain::Text(_)) && program.plain().is_some_and(|text| text.is(v))) || (is_own && is_falsy(v))
        }
        Told::Other => false,
    };
    for param in &made.taken.params {
        if !is_known(&Told::in_lift(all, param.value), param.place) {
            return false;
        }
    }
    let mut calls = lifted.steps.iter().flat_map(|step| &step.stretches).flat_map(|one| one.calls());
    calls.all(|call| {
        let Some(Val::Object(id)) = call.callee.filter(|_| ends_with_list) else { return false };
        let Some(kind) = lifted.kinds.get(&id) else { return false };
        all.is_word(kind.what, "native") && only_reads(&all.written(kind.about))
    })
}
fn is_falsy(v: &Plain) -> bool {
    match v {
        Plain::Undefined | Plain::Null | Plain::Bool(false) => true,
        Plain::Number(x) => *x == 0.0 || x.is_nan(),
        Plain::Text(text) => text.is_empty(),
        Plain::BigInt(big) => big.is_zero(),
        Plain::Bool(true) => false,
    }
}
/// Whether the script gave in the end what a run of the VM gave, or what it left in a variable of the page or in its
/// memory. Nothing if it gave nothing, as most scripts of a page do, or if only its own code can tell.
fn is_answer(all: &mut Formulas, lifted: &Lifted) -> Option<bool> {
    let mut has_given = false;
    for (n, run) in lifted.runs.iter().enumerate() {
        let Some(end) = run.end.filter(|end| !matches!(end, Val::Undefined)) else { continue };
        let end = Told::in_lift(all, end);
        let is_end = |all: &mut Formulas, v: Val| match (Told::in_lift(all, v), &end) {
            (Told::Object(mine), Told::Object(other)) => mine == *other,
            (Told::Plain(Plain::Undefined), _) => false,
            (Told::Plain(mine), Told::Plain(other)) => mine.is(other),
            _ => false,
        };
        let given = std::iter::once(run.gave).chain(written_by(all, lifted, n).into_values());
        if given.into_iter().any(|v| is_end(all, v)) {
            return Some(true);
        }
        if !run.left.is_empty() {
            let after = After::of(all, lifted, run);
            if run.left.iter().any(|at| after.get(*at).is_some_and(|v| is_end(all, v))) {
                return Some(true);
            }
        }
        has_given |= !matches!(run.gave, Val::Undefined);
    }
    has_given.then_some(false)
}
/// Whether the code of a program can be read at all. One that ran and gave a result was.
fn is_readable(code: &str) -> bool {
    let units: Vec<u16> = code.encode_utf16().collect();
    units.len() > MOST_CODE || parse(&units).is_ok()
}
