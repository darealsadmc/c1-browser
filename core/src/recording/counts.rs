//! How often something was called. An ApiCall record says how often its API and its line were called by then, at the
//! 1st, 2nd, 4th, 8th... call. In newer recordings Counts records say the rest within a second, so the numbers of a
//! thread are exact once it has said everything. docs/RECORDING.md, "API calls".

use super::ordered::Ordered;
use super::packed::{Packed, Unreadable};
use super::realm::Home;
use super::text::Text;
use super::Thread;
use crate::text;
use std::collections::HashMap;
use std::sync::Arc;

/// In the flags of StreamBegin: this thread writes Counts.
const COUNTS: u64 = 1;

/// What is counted
#[derive(Debug, PartialEq)]
pub struct Counted {
    /// Of the engine, such as `Storage.getItem`
    pub api: Text,
    pub name: Text,
    pub group: &'static str,
}
/// Where calls were made
#[derive(Clone, Debug)]
pub struct Where {
    pub time: f64,
    pub since: Option<f64>,
    pub home: Home,
    /// Of code that a separate world put into the page too
    pub world: Option<Text>,
    pub mark: Mark,
}
/// Process, thread and number of a record
pub type Mark = (u32, u32, f64);
pub struct Calls {
    pub counted: Arc<Counted>,
    pub n: f64,
}
pub struct Unsaid {
    pub counted: Arc<Counted>,
    pub n: f64,
    pub at: Where,
}

/// An event holds only the calls since the record before it, so that adding events up is right wherever a file was cut.
pub fn new_calls(count: u64) -> u64 {
    if count > 1 && count.is_power_of_two() {
        count / 2
    } else {
        count
    }
}

/// Older recordings have nothing more than ApiCall records, so what is known is a least number, and more than half of
/// the true one. These become short notes: how many calls of an API a page made in a tenth of a second.
const STEP: f64 = 100.0;
#[derive(Default)]
pub struct Totals(HashMap<(Thread, Text), f64>);
impl Totals {
    /// How many calls are new, and when they were, or nothing when the record brings none
    pub fn add(&mut self, at: Thread, api: &Text, total: Option<f64>, time: f64) -> Option<(f64, f64)> {
        let last = self.0.entry((at, api.clone())).or_default();
        let n = total? - *last;
        if n <= 0.0 {
            return None;
        }
        *last += n;
        Some((n, (time / STEP).floor() * STEP))
    }
}

struct Api {
    counted: Arc<Counted>,
    /// Its calls in all realms, as far as Counts records said
    told: f64,
    least: f64,
    at: Where,
}
#[derive(Default)]
struct Counting {
    /// By number of the record that named it, what is counted
    names: HashMap<u64, Arc<Counted>>,
    /// By number of the record, how often its line has done this by now
    lines: HashMap<u64, f64>,
    realms: HashMap<(u32, Text), f64>,
    apis: Ordered<Text, Api>,
}
#[derive(Default)]
pub struct LastCounts {
    threads: Ordered<Thread, Counting>,
    /// Processes whose numbers stay least numbers, and why: old, ended or lost
    pub least: Ordered<u32, &'static str>,
    /// By process, the names of what it can have called more often than it could say. A call is written at once when
    /// it is the 1st, 2nd, 4th, 8th... of its thread, so after 1, 3 or 7 calls one more would be known.
    pub untold: Ordered<u32, Ordered<Text, ()>>,
}
/// An ApiCall record
pub struct Call {
    pub sequence: u64,
    pub count: Option<f64>,
    pub before: f64,
    pub total: Option<f64>,
}
/// What a Counts record adds
#[derive(Default)]
pub struct Added {
    pub calls: Vec<Calls>,
    pub lines: Vec<(u64, f64)>,
}
fn pairs(bytes: &[u8]) -> Result<Vec<(f64, f64)>, Unreadable> {
    let (mut from, mut out) = (Packed::new(bytes), Vec::new());
    while !from.is_done() {
        out.push((from.number()?, from.number()?));
    }
    Ok(out)
}
impl LastCounts {
    pub fn begin(&mut self, at: Thread, flags: u64) {
        if flags & COUNTS > 0 {
            self.threads.set(at, Counting::default());
        } else {
            self.least.set(at.0, "old");
        }
    }
    pub fn knows(&self, at: Thread) -> bool {
        self.threads.has(&at)
    }
    /// How many calls of its line a record adds to those that were told before
    pub fn call(&mut self, at: Thread, call: &Call, counted: Counted, place: &Where) -> Option<f64> {
        let thread = self.threads.get_mut(&at)?;
        let new = Api { counted: Arc::new(counted), told: 0.0, least: 0.0, at: place.clone() };
        let of = thread.apis.of(new.counted.api.clone(), || new);
        of.least = call.total.unwrap_or(f64::NAN);
        of.at = place.clone();
        thread.names.insert(call.sequence, of.counted.clone());
        let count = call.count?;
        thread.lines.insert(call.sequence, count);
        Some(count - call.before)
    }
    /// A Counts record. What it names can be in a part of the recording that was removed.
    pub fn counts(&mut self, at: Thread, realm: u32, total: &[u8], count: &[u8]) -> Result<Added, Unreadable> {
        let mut out = Added::default();
        let Some(thread) = self.threads.get_mut(&at) else { return Ok(out) };
        let (total, count) = (pairs(total)?, pairs(count)?);
        for (sequence, now) in total {
            let Some(counted) = thread.names.get(&(sequence as u64)) else { continue };
            let last = thread.realms.entry((realm, counted.api.clone())).or_default();
            let n = now - *last;
            *last = now;
            if let Some(api) = thread.apis.get_mut(&counted.api) {
                api.told += n;
            }
            out.calls.push(Calls { counted: counted.clone(), n });
        }
        for (sequence, now) in count {
            let sequence = sequence as u64;
            let Some(last) = thread.lines.get_mut(&sequence) else { continue };
            out.lines.push((sequence, now - *last));
            *last = now;
        }
        Ok(out)
    }
    /// The thread is over, or nothing more comes. What ApiCall records say beyond the last Counts is still true.
    pub fn end(&mut self, at: Thread) -> Vec<Unsaid> {
        let Some(thread) = self.threads.remove(&at) else { return Vec::new() };
        let untold = self.untold.of(at.0, Ordered::default);
        let mut out = Vec::new();
        for Api { counted, told, least, at } in thread.apis.into_values() {
            let most = if least.is_nan() { least } else { told.max(least) };
            if !(most >= 0.0 && (most as u64).saturating_add(1).is_power_of_two()) {
                untold.set(counted.name.clone(), ());
            }
            if least > told {
                out.push(Unsaid { counted, n: least - told, at });
            }
        }
        out
    }
    /// The process is gone. `counting` is how many of its threads had counted calls that they could not write any more.
    pub fn gone(&mut self, process: u32, counting: u64, lost: u64) -> Vec<Unsaid> {
        if lost > 0 || counting > 0 {
            self.least.set(process, if lost > 0 { "lost" } else { "ended" });
        }
        let threads: Vec<Thread> = self.threads.iter().map(|(at, _)| *at).filter(|at| at.0 == process).collect();
        threads.into_iter().flat_map(|at| self.end(at)).collect()
    }
    /// The recording is over while these still ran.
    pub fn rest(&mut self) -> Vec<Unsaid> {
        let threads: Vec<Thread> = self.threads.iter().map(|(at, _)| *at).collect();
        threads.into_iter().flat_map(|at| self.end(at)).collect()
    }
}
/// The name by which the engine counts
pub fn counted_name(api: Option<&Text>, name: &Text, is_by_name: bool) -> Text {
    let none = Text::from("undefined");
    text![api.unwrap_or(&none), ".", name, if is_by_name { " by name" } else { "" }]
}
