//! Why did this happen? The recorder gives every reason a number, and every record the number of its reason
//! (engine/causes.h). This follows those numbers back: an answer was sent by a function, which a timer started, which
//! another function set, and so on. Where the recording cannot say, the chain ends in a gap instead of a guess.

use super::text::Text;
use super::who::{Callers, Step, Who};
use super::worker_starts::{Asked, Starter, WorkerStarts};
use super::Thread;
use crate::text;
use std::collections::HashMap;
use std::sync::Arc;

const LOST: &str = "the record of what started this was lost";
const UNSURE: &str =
    "workers with this address were started at several places; which of them started this one is not known";
const UNSURE_WHY: &str = "this line started several workers with this address, for different reasons; which of them \
                          led to this one is not known";
const DEEPEST: usize = 24; // Steps that are told
const FARTHEST: usize = 2000; // Records that are followed, for the beginning of a page that polls
pub const GOES_ON: &str = "the chain goes on from here, longer than what is told";
const MODULE: &str = "ModuleTreeLinker";
const HTML: &str = "the HTML asked for it";

const EVENT: u64 = 2;
const CALLBACK: u64 = 3;
const ANSWER: u64 = 4;
const MESSAGE: u64 = 5;
const SEVERAL: u64 = 6;
const SCRIPT: u64 = 7;

/// What a task did when its time came, and what asking for it is called
fn task(name: &Text) -> Option<(&'static str, &'static str)> {
    Some(match name.as_str()? {
        "setTimeout" => ("a timer went off", "set the timer"),
        "setInterval" => ("a repeating timer went off", "set the timer"),
        "requestAnimationFrame" => ("the screen was about to redraw", "asked to be called then"),
        "requestIdleCallback" => ("the browser was idle", "asked to be called then"),
        "postTask" => ("a scheduled task began", "scheduled it"),
        "yield" => ("it went on after letting others go first", "let others go first"),
        "PendingScript" => ("a script had been fetched", "put the script into the page"),
        MODULE => ("the script and what it imports had been fetched", "asked for it"),
        "XMLHttpRequest.send" => ("the answer to a request came", "sent the request"),
        _ => return None,
    })
}

/// A reason as its record tells it
pub struct Reason {
    pub kind: u64,
    pub name: Text,
    pub edge: Option<u64>,
    pub cause: Option<u64>,
    pub stack: Callers,
    /// The address of its first script, or nothing if that one is hidden
    pub script: Option<Text>,
    pub in_worker: bool,
    /// How many milliseconds a timer was set for
    pub delay: Option<f64>,
    pub is_hidden: bool,
}
struct Known {
    at: Thread,
    reason: Reason,
    /// The last chain it was seen in
    walk: u64,
    /// What it says, and the number of its own reason. Kept, because a page that polls has all of them in the chain of
    /// each event.
    told: Option<(Steps, Option<usize>)>,
}
struct Sent {
    at: Thread,
    cause: Option<u64>,
    stack: Callers,
}

/// The steps of one record, and a number that is the same for those alike apart from times to wait
#[derive(Clone)]
struct Steps {
    steps: Arc<[Step]>,
    number: usize,
    like: usize,
}
#[derive(Default)]
struct KnownSteps {
    known: HashMap<Arc<[Step]>, Steps>,
    likes: HashMap<Vec<Step>, usize>,
}
fn without_delay(what: &Text) -> Text {
    let bytes = what.bytes();
    let rest = bytes.strip_suffix(b" ms").unwrap_or_default();
    let digits = rest.iter().rev().take_while(|b| b.is_ascii_digit()).count();
    let begun = rest[..rest.len() - digits].strip_suffix(b", first for ").filter(|_| digits > 0);
    begun.map_or(what.clone(), Text::utf8)
}
impl KnownSteps {
    /// What is equal in all that is told of it, so not where a function ends or whether a script is inline
    fn line(step: &Step, what: Option<Text>) -> Step {
        let who = step.who.as_ref().map(|who| {
            let (url, function) = (who.url.clone(), who.function.clone());
            Arc::new(Who { url, line: who.line, column: who.column, function, ..Who::default() })
        });
        Step { what, gap: step.gap.clone(), who }
    }
    fn of(&mut self, steps: Vec<Step>) -> Steps {
        let key: Arc<[Step]> = steps.iter().map(|step| Self::line(step, step.what.clone())).collect();
        if let Some(known) = self.known.get(&key) {
            return known.clone();
        }
        let like = steps.iter().map(|step| Self::line(step, step.what.as_ref().map(without_delay))).collect();
        let count = self.likes.len();
        let like = *self.likes.entry(like).or_insert(count);
        let made = Steps { steps: steps.into(), number: self.known.len(), like };
        self.known.insert(key, made.clone());
        made
    }
}

const LONGEST: usize = 8; // Records in one round
const FEWEST: usize = 3; // Rounds; two in full are as short as one and a line about it
/// A page that polls sets the same timer again and again, so its chain of causes is one round many times over. Here the
/// rounds are put together, so that what began them still has room. Gives up to `most` steps in one list.
fn without_rounds(records: &[Steps], most: usize) -> Vec<Step> {
    let mut out = Vec::new();
    let mut at = 0;
    while at < records.len() && out.len() < most {
        let round = (1..=LONGEST).find_map(|length| {
            let alike = records[at..].iter().zip(records.get(at + length..)?);
            let end = length + alike.take_while(|(a, b)| a.like == b.like).count();
            Some((length, end / length)).filter(|(_, rounds)| *rounds >= FEWEST)
        });
        let Some((length, rounds)) = round else {
            out.extend_from_slice(&records[at].steps);
            at += 1;
            continue;
        };
        let all = &records[at..at + length * rounds];
        let before = out.len();
        out.extend(all[..length].iter().flat_map(|one| one.steps.iter().cloned()));
        let is_other = all.iter().enumerate().any(|(i, one)| one.number != all[i % length].number);
        let count = out.len() - before;
        let steps = if count == 1 { "step" } else { "steps" };
        let other = if is_other { ", with other times to wait" } else { "" };
        out.push(Step::what(format!("the last {count} {steps}, {} more times{other}", rounds - 1)));
        at += length * rounds;
    }
    out
}

/// Of what ran in a hidden place only that it did is told, however long the way through it was.
fn once(chain: Vec<Step>) -> Vec<Step> {
    let mut out: Vec<Step> = Vec::with_capacity(chain.len());
    let hidden = Step::hidden();
    for step in chain {
        if step.what != hidden.what || out.last().is_none_or(|last| last.what != hidden.what) {
            out.push(step);
        }
    }
    out
}
fn callers(what: impl Into<Text>, stack: &Callers) -> Vec<Step> {
    let what = what.into();
    let one = |(i, who): (usize, &Arc<Who>)| match who.is_hidden {
        true => Step::hidden(),
        false => Step::by(if i > 0 { Text::from("called from") } else { what.clone() }, who.clone()),
    };
    stack.named.iter().enumerate().map(one).collect()
}

#[derive(Default)]
pub struct Causes {
    all: Vec<Known>,
    known: HashMap<(Thread, u64), usize>,
    sent: HashMap<Option<u64>, Sent>,
    workers: WorkerStarts,
    steps: KnownSteps,
    walks: u64,
    /// A script asks for much in one go, and all of it has one reason.
    last: Option<((Thread, u64), Arc<[Step]>)>,
}
impl Causes {
    pub fn add(&mut self, at: Thread, number: Option<u64>, reason: Reason) {
        self.last = None;
        let Some(number) = number else { return };
        self.known.insert((at, number), self.all.len());
        self.all.push(Known { at, reason, walk: 0, told: None });
    }
    /// A message connects two threads: what happens on arrival goes on with the reasons of the sender.
    pub fn sent(&mut self, edge: Option<u64>, at: Thread, cause: Option<u64>, stack: Callers) {
        self.last = None;
        self.sent.insert(edge, Sent { at, cause, stack });
    }
    /// The page asks for a worker's script.
    pub fn worker(&mut self, url: Text, asked: Asked) {
        self.last = None;
        self.workers.asked(url, asked);
    }
    /// A worker begins on the thread `at`.
    pub fn worker_began(&mut self, at: Thread, url: Text, place: Option<&Text>, time: f64) {
        self.last = None;
        self.workers.began(at, url, place, time);
    }

    /// From the reason itself outwards
    pub fn why(&mut self, at: Thread, number: Option<u64>) -> Arc<[Step]> {
        let Some(number) = number.filter(|number| *number != 0) else {
            return Arc::new([Step::gap("what started this was not seen")]);
        };
        match &self.last {
            Some((key, chain)) if *key == (at, number) => chain.clone(),
            _ => {
                let chain: Arc<[Step]> = self.follow(at, number).into();
                self.last = Some(((at, number), chain.clone()));
                chain
            }
        }
    }
    fn follow(&mut self, at: Thread, number: u64) -> Vec<Step> {
        let Some(&first) = self.known.get(&(at, number)) else { return vec![Step::gap(LOST)] };
        self.walks += 1;
        let mut records = Vec::new();
        let (mut next, mut before) = (Some(first), None);
        while let Some(one) = next.filter(|one| self.all[*one].walk != self.walks && records.len() < FARTHEST) {
            self.all[one].walk = self.walks;
            let (told, from) = self.tell(one, before);
            records.push(told);
            (before, next) = (Some(one), from);
        }
        let mut chain = once(without_rounds(&records, 2 * DEEPEST));
        if next.is_some_and(|one| self.all[one].walk != self.walks) || chain.len() > DEEPEST {
            chain.truncate(DEEPEST);
            chain.push(Step::gap(GOES_ON));
        }
        chain
    }
    /// What one record says, and the record of what caused it
    fn tell(&mut self, one: usize, before: Option<usize>) -> (Steps, Option<usize>) {
        let (reason, last) = (&self.all[one].reason, before.map(|before| &self.all[before].reason));
        let is_queued = last.is_some_and(|last| last.kind == EVENT && last.name == reason.name);
        let is_module = last.is_some_and(|last| last.kind == SCRIPT && reason.name.is(MODULE));
        let is_alone = !is_queued && !is_module;
        if let Some(told) = self.all[one].told.as_ref().filter(|_| is_alone) {
            return told.clone();
        }
        let is_script = reason.kind == SCRIPT;
        let (mut steps, at, cause) = self.steps_of(one, before.filter(|_| !is_alone), is_queued);
        let cause = cause.filter(|cause| *cause != 0);
        let from = at.zip(cause).and_then(|key| self.known.get(&key)).copied();
        let is_lost = cause.is_some() && from.is_none();
        let is_whole = steps.last().is_some_and(|last| last.gap.is_none());
        if is_lost {
            steps.push(Step::gap(LOST));
        }
        let told = (self.steps.of(steps), from);
        if is_alone && !is_lost && !is_script && is_whole {
            self.all[one].told = Some(told.clone());
        }
        told
    }
    fn steps_of(
        &mut self,
        one: usize,
        before: Option<usize>,
        is_queued: bool,
    ) -> (Vec<Step>, Option<Thread>, Option<u64>) {
        let Known { at, reason, .. } = &self.all[one];
        if reason.kind == MESSAGE {
            let mut steps = vec![Step::what("a message arrived")];
            let Some(from) = self.sent.get(&reason.edge) else {
                steps.push(Step::gap("who sent the message was not seen"));
                return (steps, None, None);
            };
            steps.extend(callers("sent the message", &from.stack));
            return (steps, Some(from.at), from.cause);
        }
        let mut steps = say(reason, is_queued);
        // The first script of a worker, or the fetching of it when it is a module
        let first = if reason.kind == SCRIPT { Some(one) } else { before.filter(|_| !is_queued) };
        let first = first.map(|first| &self.all[first]).filter(|_| reason.cause.is_none_or(|cause| cause == 0));
        let Some(first) = first.filter(|first| first.reason.in_worker) else { return (steps, Some(*at), reason.cause) };
        let url = first.reason.script.clone().unwrap_or_else(|| Text::from(super::address::HIDDEN));
        let own = (Some(*at), reason.cause);
        match self.workers.of(Some(first.at), &url) {
            None => (steps, own.0, own.1),
            Some(Starter::Unsure) => {
                steps.push(Step::gap(UNSURE));
                (steps, None, None)
            }
            Some(Starter::Line(stack)) => {
                steps.extend(callers("started the worker", &stack));
                steps.push(Step::gap(UNSURE_WHY));
                (steps, None, None)
            }
            Some(Starter::One { at, cause, stack }) => {
                steps.extend(callers("started the worker", &stack));
                (steps, Some(at), cause)
            }
        }
    }
}
/// `is_queued`: many events wait in a queue first. The event itself has already said its name.
fn say(reason: &Reason, is_queued: bool) -> Vec<Step> {
    let Reason { name, stack, .. } = reason;
    if reason.is_hidden || reason.kind == SCRIPT && reason.script.is_none() {
        return vec![Step::hidden()];
    }
    match reason.kind {
        EVENT => return vec![Step::what(text!["the \"", name, "\" event fired"])],
        CALLBACK => return vec![Step::what(text!["the browser called the page back (", name, ")"])],
        SCRIPT => {
            let (url, function) = (reason.script.clone().unwrap_or_default(), Text::from("(top level)"));
            let who = Who { url, line: 1, column: 1, function, ..Who::default() };
            return vec![Step::by("the script ran for the first time", Arc::new(who))];
        }
        SEVERAL => {
            let why = "several answers came at once; which of them let this code go on is not known";
            return vec![Step::gap(why)];
        }
        ANSWER => {
            let what = if name.is_empty() { Text::from("something the script waited for") } else { name.clone() };
            let mut steps = vec![Step::what(text![what, " was answered"])];
            steps.extend(callers("had asked", stack));
            return steps;
        }
        _ if is_queued => return callers("brought it about", stack),
        _ => {}
    }
    let (happened, asked) = match task(name) {
        Some((happened, asked)) => (Text::from(happened), asked),
        None => (text!["the browser got to it (", name, ")"], "asked for it"),
    };
    let asked = match reason.delay {
        Some(delay) => text![asked, ", first for ", (delay + 0.5).floor(), " ms"],
        None => Text::from(asked),
    };
    let mut steps = vec![Step::what(happened)];
    steps.extend(callers(asked, stack));
    steps.extend((name.is("PendingScript") && stack.raw.is_empty()).then(|| Step::what(HTML)));
    steps
}
