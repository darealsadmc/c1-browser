//! How sure the reading of a VM is, in words: `readingOf` and `noProgram` of src/candidates.js.

use super::choice::{Choice, One};
use super::new_inputs::{Tried, LEAST};
use super::on_recorded::Outcome;
use crate::value::text_of_number;

const NO_ANSWER: &str = "the script itself gave nothing back, so nothing tells whether this is all that it did";
const SAME_EACH_TIME: &str = "it takes nothing from outside, gives the same each time";
const OTHER_THAN_LEFT: &str =
    "the script gave something else than what this left in its memory, so it did more with it or did not use it";
const BEHIND: &str = "or the script did more with what it took from the memory of the VM";
const ONLY_THAT: &str = "it was tried with no other input";
const PICKED: &str =
    "what the program begins with was chosen before it ran, and another input can choose something else";
pub const RESTS: &str = "it takes for granted what was the same each time, and nothing proves that";
const MOST_NAMED: usize = 20; // Things that are taken for granted

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    /// Its program gives the recorded result, and the same as the script for enough other inputs.
    Checked,
    /// It gives the recorded result, and for another input something else than the script.
    Differs,
    /// It gives the recorded result, and too few other inputs say anything about it.
    Fits,
    /// The same, but nothing from outside went into it. That says little: a value that was worked into it by mistake
    /// would look like this too.
    Fixed,
    /// The same, but it rests on something that nothing proves: that it was so each time. Another input can show that
    /// it is not.
    Assumed,
    /// That could not be tried. Or it could, but most of what the script did happened elsewhere, and too few other
    /// inputs say anything about it.
    Open,
    /// Something speaks against it, and a person opened it all the same.
    Wrong,
    /// Something speaks against every place.
    None,
}
impl State {
    pub fn name(self) -> &'static str {
        match self {
            State::Checked => "checked",
            State::Differs => "differs",
            State::Fits => "fits",
            State::Fixed => "fixed",
            State::Assumed => "assumed",
            State::Open => "open",
            State::Wrong => "wrong",
            State::None => "none",
        }
    }
}
/// A place that was looked at
#[derive(Clone, Debug)]
pub struct Candidate {
    pub kind: &'static str,
    pub times: u64,
    pub opcodes: usize,
    pub site: String,
    pub number: usize,
    /// Why it was not taken
    pub dropped: Option<String>,
    /// Can hold text of the page
    pub detail: Option<String>,
}
/// How many other inputs there were, and how many of them gave the same, led to something nobody recorded, or say
/// nothing
#[derive(Clone, Copy, Debug)]
pub struct Counts {
    pub tried: usize,
    pub same: usize,
    pub answers: usize,
    pub left: usize,
    pub other: usize,
}
/// Only `assumed`, `differs`, `unchanged` and `detail`, here and of each candidate, can hold text of the page.
#[derive(Clone, Debug)]
pub struct Reading {
    pub state: State,
    pub why: Vec<String>,
    pub detail: Option<String>,
    /// What was held against the recording: `returned`, what the call gave, or `left`, what the script read afterwards
    /// in its memory or in variables of the page
    pub compared: Option<&'static str>,
    pub candidates: Vec<Candidate>,
    pub trial: Option<Counts>,
    /// What it rests on
    pub assumed: Vec<String>,
    pub differs: Option<String>,
    /// Inputs that no trial changed
    pub unchanged: Vec<String>,
}

fn reason_of(one: &One) -> String {
    let parts = [&one.against, &one.doubts].into_iter().find(|all| !all.is_empty());
    let less = if one.is_same() { "gives its result too, but less of the work happens in it" } else { "less likely" };
    parts.map_or(less.into(), |all| all.join("; "))
}
pub fn reading_of(choice: &Choice) -> Reading {
    let candidate = |(n, one): (usize, &One)| Candidate {
        kind: one.picker.kind,
        times: one.picker.count,
        opcodes: one.picker.opcodes,
        site: one.picker.site.clone(),
        number: one.number,
        dropped: (Some(n) != choice.chosen).then(|| reason_of(one)),
        detail: one.tried.as_ref().and_then(|tried| tried.detail.clone()),
    };
    let candidates = choice.all.iter().enumerate().map(candidate).collect();
    let chosen = choice.chosen.map(|n| &choice.all[n]);
    let tried = chosen.and_then(|one| one.tried.as_ref());
    let mut reading = Reading {
        state: State::None,
        why: vec!["no place was found whose program gives what the script got".into()],
        detail: tried.and_then(|tried| tried.detail.clone()),
        compared: tried.and_then(|tried| tried.compared),
        candidates,
        trial: None,
        assumed: Vec::new(),
        differs: None,
        unchanged: Vec::new(),
    };
    let Some(one) = chosen else { return reading };
    let mut doubts = one.doubts.clone();
    if one.is_answer.is_none() {
        doubts.push(if one.has_left { OTHER_THAN_LEFT } else { NO_ANSWER }.into());
    }
    if !one.against.is_empty() {
        (reading.state, reading.why) = (State::Wrong, one.against.clone());
        return reading;
    }
    // One that was not run, as in a page, rests on the same things.
    reading.assumed = one.rests.iter().take(MOST_NAMED).cloned().collect();
    if one.outcome() != Some(Outcome::Same) {
        (reading.state, reading.why) = (State::Open, doubts);
        return reading;
    }
    let same = tried.map_or(String::new(), |tried| tried.why.clone());
    let why = why_of(one);
    let trial = one.trial.as_ref().and_then(|trial| trial.as_ref().ok());
    reading.trial = trial.filter(|trial| trial.tried > 0).map(|trial| Counts {
        tried: trial.tried,
        same: trial.stayed,
        answers: trial.answers,
        left: trial.left,
        other: trial.beside,
    });
    let with = |first: Vec<String>, last: Vec<String>| [first, last].concat();
    if let Some(differs) = trial.and_then(|trial| trial.differs.as_ref()) {
        let [script, program] = [&differs.script, &differs.program].map(|text| String::from_utf16_lossy(text));
        let unused = if differs.is_unused { ". The program does not use that input" } else { "" };
        let text = format!("with {} the script gives {script}, and the program {program}{unused}", differs.input);
        reading.differs = Some(text);
        (reading.state, reading.why) = (State::Differs, with(vec![why, same], doubts));
        return reading;
    }
    if one.is_small() {
        (reading.state, reading.why) = (State::Open, with(doubts, vec![same, why]));
        return reading;
    }
    if !one.rests.is_empty() {
        (reading.state, reading.why) = (State::Assumed, with(vec![RESTS.into(), same, why], doubts));
        return reading;
    }
    // As a parameter of the program it is right for each choice. Where the program has none, the choice is in its code.
    let is_picked = matches!(&one.trial, Some(Err(why)) if why.is_picked);
    if one.takes_nothing && is_picked {
        (reading.state, reading.why) = (State::Open, with(vec![PICKED.into(), same, why], doubts));
        return reading;
    }
    if one.takes_nothing {
        (reading.state, reading.why) = (State::Fixed, with(vec![SAME_EACH_TIME.into(), same], doubts));
        reading.trial = None;
        return reading;
    }
    let is_enough = trial.is_some_and(|trial| trial.is_enough);
    reading.state = if is_enough { State::Checked } else { State::Fits };
    let mut first = vec![same, why];
    first.extend(is_picked.then(|| PICKED.into()));
    reading.why = with(first, doubts);
    let unchanged = match &one.trial {
        Some(Ok(tried)) => &tried.unchanged[..],
        Some(Err(why)) => &why.unchanged[..],
        None => &[],
    };
    reading.unchanged = unchanged.iter().map(|one| format!("{}: {}", one.name, one.why)).collect();
    reading
}
// What the trial says. Never holds text of the page.
fn why_of(one: &One) -> String {
    match &one.trial {
        None => ONLY_THAT.into(),
        Some(Err(why)) => format!("{ONLY_THAT}: {}", why.why),
        Some(Ok(trial)) => tried_text(trial),
    }
}
fn tried_text(trial: &Tried) -> String {
    let Tried { tried, stayed, left, beside, answers, .. } = trial;
    if let Some(differs) = &trial.differs {
        if differs.is_unused {
            return "it does not use an input that decides about the result".into();
        }
        // The script can also have changed what it took out of the memory of the VM.
        let or_after = if trial.is_left { format!(", {BEHIND}") } else { String::new() };
        let count = differs.count;
        return format!("for {count} of {tried} other inputs it gives something else than the script{or_after}");
    }
    if *tried == 0 {
        return "nothing that it takes could be changed".into();
    }
    let plural = if *answers == 1 { "" } else { "s" };
    let mut said = format!(
        "for {stayed} of {tried} other inputs it gives the same as the script, {answers} different answer{plural}"
    );
    if *left > 0 {
        said += &format!(", {left} led to something nobody recorded");
    }
    if *beside > 0 {
        said += &format!(", {beside} say nothing");
    }
    let small = trial.largest.map_or(String::new(), |largest| {
        let largest = text_of_number(largest);
        format!(". No number beyond {largest} was tried, because it makes something that large")
    });
    if trial.is_enough {
        return said + &small;
    }
    if *stayed < LEAST {
        return format!("{said}. {LEAST} would have to{small}");
    }
    let but = if trial.is_constant {
        "every one gave the recorded answer"
    } else {
        "a part of the input was changed in none of them"
    };
    format!("{said}. But {but}{small}")
}
/// What to say when no place stands
pub fn no_program(reading: &Reading) -> String {
    let place = |one: &Candidate| {
        let dropped = one.dropped.as_deref().unwrap_or("undefined");
        format!("{}. {}, {} times, {} numbers: {dropped}", one.number, one.site, one.times, one.opcodes)
    };
    let places = reading.candidates.iter().map(place).collect::<Vec<_>>().join(". ");
    format!(
        "No program was found. These places pick code with numbers from memory, but: {places}. To see one all the \
         same, give its number as dispatcher"
    )
}
