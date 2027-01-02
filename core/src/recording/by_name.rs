//! Values a page read from its storage by name: localStorage.id. No function runs there, so the counter of calls does
//! not see it. The answers kept for a replay do (engine/answers.h): what they hold more than the counter was not a
//! call.

use super::ordered::Ordered;
use super::packed::{meant, AnswerReader, Said, Unreadable, LATIN1, UTF16};
use super::reader::{Frame, Value};
use super::text::Text;
use super::Thread;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

pub const API: &str = "Storage.getItem";
const LOOKED_AT: f64 = 2000.0; // kLookClosely in engine/api_calls.h: later calls do not say where they came from.
pub const MOST_VALUES: usize = 5000; // Different values of one place that are told one by one
                                     // Many reads come in one record. Each gets a number of its own between those of two records.
const PART: f64 = 1.0 / (1 << 20) as f64;

type Place = (u32, u32, u32);
#[derive(PartialEq, Eq, Hash)]
enum Key {
    Nothing,
    Text(Text),
    Bytes(Arc<[u8]>),
}
#[derive(Default)]
struct Values {
    values: HashMap<Key, f64>,
    rest: Option<f64>,
}
#[derive(Default)]
struct Reads {
    reader: AnswerReader,
    /// Places that called getItem(), or whose read by name has a record of its own
    calls: HashSet<Place>,
    given: f64,
    /// Calls of getItem(), as far as the counter was written
    called: f64,
    told: f64,
    /// Of the reads by name, those that are known by their place
    sure: f64,
    /// Where a name was read, with the numbers of the reads
    places: HashMap<Place, Values>,
}
impl Reads {
    fn fresh(&mut self, unsaid: f64) -> f64 {
        let n = (self.given - self.called - self.told - unsaid).max(0.0);
        self.told += n;
        n
    }
}
#[derive(Default)]
struct Reading {
    realms: Ordered<u32, Reads>,
    /// How often it called getItem()
    total: f64,
    /// It writes reads by name down itself.
    tells: bool,
}
/// A read that surely was no call
pub struct Read {
    pub id: f64,
    /// Nothing when only the number of a value told before grows
    pub new: Option<New>,
}
pub struct New {
    pub place: Frame,
    /// Nothing when there was none, or for all values of a place after the first MOST_VALUES
    pub value: Option<Value>,
    pub is_rest: bool,
}
/// What a thread had read when it was over
pub struct Unsaid {
    /// Calls it had not counted in any realm
    pub calls: f64,
    /// False for an older browser, which did not write the last numbers: then only reads known by their place count
    pub counts: bool,
}

#[derive(Default)]
pub struct PropertyReads(Ordered<Thread, Reading>);
impl PropertyReads {
    fn realm(&mut self, at: Thread, realm: u32) -> &mut Reads {
        self.0.of(at, Reading::default).realms.of(realm, Reads::default)
    }
    /// A call of `API`
    pub fn call(&mut self, at: Thread, realm: u32, place: Option<&Frame>, flags: u64, total: f64) {
        let thread = self.0.of(at, Reading::default);
        thread.tells |= flags != 0;
        thread.total = thread.total.max(total);
        if let Some(place) = place {
            self.realm(at, realm).calls.insert((place.script, place.line, place.column));
        }
    }
    /// A long text, by the number that later answers use for it
    pub fn text(&mut self, at: Thread, realm: u32, number: u64, kind: u64, value: Option<&Arc<[u8]>>) {
        let kind = u8::try_from(kind).unwrap_or(u8::MAX);
        let text = value.filter(|_| kind == LATIN1 || kind == UTF16).cloned().unwrap_or_else(|| Arc::new([]));
        self.realm(at, realm).reader.text(number, Said { kind, text: Some(text) });
    }
    /// An Answers record. A run of equal answers can hold calls and reads of other lines too, so it counts once.
    pub fn answers(&mut self, at: Thread, realm: u32, bytes: &[u8], sequence: u64) -> Result<Vec<Read>, Unreadable> {
        let thread = self.0.of(at, Reading::default);
        let (total, mut out) = (thread.total, Vec::new());
        if thread.tells {
            return Ok(out);
        }
        let of = self.realm(at, realm);
        for run in of.reader.read(bytes)? {
            if *run.api != *API.as_bytes() {
                continue;
            }
            of.given += run.count;
            let is_read = |place: &(u32, u32, u32)| total < LOOKED_AT && !of.calls.contains(place);
            let Some(place) = run.place.filter(is_read) else { continue };
            of.sure += 1.0;
            let id = sequence as f64 + (out.len() + 1) as f64 * PART;
            let value = run.said.text.as_ref().map(|text| meant(run.said.kind, text));
            let key = match &value {
                Some(Value::Text(text)) => Key::Text(text.clone()),
                Some(Value::Bytes(bytes)) => Key::Bytes(bytes.clone()),
                _ => Key::Nothing,
            };
            let known = of.places.entry(place).or_default();
            let is_rest = known.values.len() >= MOST_VALUES;
            let same = known.values.get(&key).copied().or(known.rest.filter(|_| is_rest));
            out.push(match same {
                Some(id) => Read { id, new: None },
                None => {
                    if is_rest {
                        known.rest = Some(id);
                    } else {
                        known.values.insert(key, id);
                    }
                    let place = Frame { script: place.0, line: place.1, column: place.2 };
                    Read { id, new: Some(New { place, value: value.filter(|_| !is_rest), is_rest }) }
                }
            });
        }
        Ok(out)
    }
    /// The counter says how often getItem() was called since, or 0 when it was not. Gives new reads.
    pub fn counted(&mut self, at: Thread, realm: u32, calls: f64) -> f64 {
        let Some(thread) = self.0.get_mut(&at).filter(|thread| !thread.tells) else { return 0.0 };
        let Some(of) = thread.realms.get_mut(&realm) else { return 0.0 };
        of.called += calls;
        of.fresh(0.0)
    }
    /// The thread is over. Gives the realms with new reads.
    pub fn end(&mut self, at: Thread, unsaid: &Unsaid) -> Vec<(u32, f64)> {
        let Some(mut thread) = self.0.remove(&at).filter(|thread| !thread.tells) else { return Vec::new() };
        let left = |of: &mut Reads| if unsaid.counts { of.fresh(unsaid.calls) } else { of.sure };
        let all = thread.realms.iter_mut().map(|(realm, of)| (*realm, left(of)));
        all.filter(|(_, n)| *n > 0.0).collect()
    }
    pub fn threads(&self) -> Vec<Thread> {
        self.0.iter().map(|(at, _)| *at).collect()
    }
}
