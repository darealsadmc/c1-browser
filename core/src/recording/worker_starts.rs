//! Who started a worker. A page asks for the address of a worker, and the worker, a thread of its own, only knows its
//! own address and its place: `0/2/w3` is the third worker that the frame `0/2` started. Two workers can run the same
//! file, so what does not fit is taken away until one start is left, or it is said that several are.

use super::ordered::Ordered;
use super::text::Text;
use super::who::Callers;
use super::Thread;
use std::collections::HashMap;

const MOST: usize = 500; // Workers of one frame that are compared with each other
const PASSES: usize = 8;

/// A realm of a thread, unique in the recording
pub type Place = (Thread, u32);
pub struct Asked {
    pub at: Thread,
    pub cause: Option<u64>,
    pub stack: Callers,
    pub realm: Place,
    /// Where the realm is, such as `0/2`
    pub place: Option<Text>,
    pub time: f64,
    /// It asked for a frame and not for a worker.
    pub is_frame: bool,
}
struct Start {
    asked: Asked,
    /// Which of `mates` it is among, and how many of them came before it
    mates: usize,
    before: usize,
}
struct Worker {
    url: Text,
    maker: Option<Text>,
    number: f64,
    time: f64,
}
/// What is known of who started a worker
#[derive(Clone)]
pub enum Starter {
    One {
        at: Thread,
        cause: Option<u64>,
        stack: Callers,
    },
    /// Several starts by the same line, for different reasons
    Line(Callers),
    Unsure,
}
#[derive(Default)]
pub struct WorkerStarts {
    /// In their order; everything else names them by their number here.
    all: Vec<Start>,
    starts: HashMap<Text, Vec<usize>>,
    /// Workers of the same address and realm
    mates: Vec<Vec<usize>>,
    workers: Ordered<Thread, Worker>,
    /// The starts that fit, until something new is heard
    known: Option<HashMap<Thread, Vec<usize>>>,
}
impl WorkerStarts {
    /// An address was asked for without a request: that of a worker or of a frame.
    pub fn asked(&mut self, url: Text, asked: Asked) {
        self.known = None;
        let (all, number) = (self.starts.entry(url).or_default(), self.all.len());
        let mate = all.iter().map(|n| &self.all[*n]).find(|one| one.asked.realm == asked.realm && !one.asked.is_frame);
        let mates = mate.map_or(self.mates.len(), |one| one.mates);
        if mate.is_none() {
            self.mates.push(Vec::new());
        }
        let before = self.mates[mates].len();
        if !asked.is_frame {
            self.mates[mates].push(number);
        }
        all.push(number);
        self.all.push(Start { asked, mates, before });
    }
    /// A worker began, on the thread `at`.
    pub fn began(&mut self, at: Thread, url: Text, place: Option<&Text>, time: f64) {
        if self.workers.has(&at) {
            return;
        }
        self.known = None;
        let place = place.and_then(Text::as_str).filter(|place| !place.contains(['\n', '\r', '\u{2028}', '\u{2029}']));
        let parts = place.and_then(|place| place.rsplit_once("/w"));
        let parts = parts.filter(|(_, n)| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
        let number = parts.and_then(|(_, n)| n.parse().ok()).unwrap_or(f64::NAN);
        self.workers.set(at, Worker { url, maker: parts.map(|(maker, _)| Text::from(maker)), number, time });
    }
    /// What started the worker on the thread `at`, whose first script has this address. On any other thread, what
    /// asked for this address.
    pub fn of(&mut self, at: Option<Thread>, url: &Text) -> Option<Starter> {
        // A recording of an older browser has no places.
        let Some((at, worker)) = at.and_then(|at| Some((at, self.workers.get(&at)?))) else {
            return self.said(self.starts.get(url).map_or(&[], Vec::as_slice));
        };
        if worker.maker.is_none() || worker.url != *url {
            return self.said(&self.before(url, worker.time));
        }
        if self.known.is_none() {
            self.known = Some(self.compared());
        }
        self.said(self.known.as_ref()?.get(&at).map_or(&[], Vec::as_slice))
    }
    fn before(&self, url: &Text, time: f64) -> Vec<usize> {
        let fits = |n: &&usize| !self.all[**n].asked.is_frame && self.all[**n].asked.time <= time;
        self.starts.get(url).into_iter().flatten().filter(fits).copied().collect()
    }
    fn compared(&self) -> HashMap<Thread, Vec<usize>> {
        let mut groups: Ordered<(u32, &Text), Vec<(Thread, f64, Vec<usize>)>> = Ordered::default();
        for (at, worker) in self.workers.iter() {
            let Some(maker) = &worker.maker else { continue };
            // Those of its address that a realm at the right place asked for before it began, no more of them than its
            // number
            let mut possible = self.before(&worker.url, worker.time);
            possible.retain(|n| {
                let one = &self.all[*n];
                let is_here = one.asked.at.0 == at.0 && one.asked.place.as_ref() == Some(maker);
                is_here && (one.before as f64) < worker.number
            });
            groups.of((at.0, maker), Vec::new).push((*at, worker.number, possible));
        }
        let mut known = HashMap::new();
        for mut ones in groups.into_values() {
            if ones.len() <= MOST {
                self.compare(&mut ones);
            }
            known.extend(ones.into_iter().map(|(at, _, starts)| (at, starts)));
        }
        known
    }
    fn said(&self, all: &[usize]) -> Option<Starter> {
        let all = || all.iter().map(|n| &self.all[*n].asked);
        let first = all().next()?;
        if !all().all(|one| one.stack.raw == first.stack.raw) {
            return Some(Starter::Unsure);
        }
        let stack = first.stack.clone();
        let is_same = all().all(|one| (one.at, one.cause) == (first.at, first.cause));
        Some(if is_same { Starter::One { at: first.at, cause: first.cause, stack } } else { Starter::Line(stack) })
    }
    fn compare(&self, ones: &mut [(Thread, f64, Vec<usize>)]) {
        for _ in 0..PASSES {
            let mut is_new = false;
            for i in 0..ones.len() {
                let (number, [known]) = (ones[i].1, &ones[i].2[..]) else { continue };
                let known = *known;
                for (_, (_, other, starts)) in ones.iter_mut().enumerate().filter(|(at, _)| *at != i) {
                    let before = starts.len();
                    starts.retain(|start| self.fits(*start, *other, known, number));
                    is_new |= starts.len() != before;
                }
            }
            if !is_new {
                return;
            }
        }
    }
    /// Whether a start of the worker with `number` goes with that of the other one, which is known
    fn fits(&self, start: usize, number: f64, known: usize, other: f64) -> bool {
        if self.all[start].asked.realm != self.all[known].asked.realm {
            return true;
        }
        // The same number is given once by each realm, and a later one was started later.
        let order = number.partial_cmp(&other);
        if order != Some(start.cmp(&known)) || start == known {
            return false;
        }
        // Every start of the same address in between is a worker with a number in between.
        let between = start.min(known) + 1..start.max(known);
        let inside = self.mates[self.all[start].mates].iter().filter(|one| between.contains(one)).count();
        (inside as f64) < (number - other).abs()
    }
}
