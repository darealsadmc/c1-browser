//! Turns records into events: which script, on which page, read or wrote what.

use super::address::name_of_host;
use super::api::{group_of, listening, show, TOOK_AWAY};
use super::by_name::{New, PropertyReads, Unsaid as Uncounted, API};
use super::cause::Reason;
use super::cookies::{parse_cookie, refusal, Cookie, CookieAnswers, Hop, Rules, Unnamed};
use super::counts::{counted_name, new_calls, Call as Counting, Counted, LastCounts, Mark, Totals, Unsaid, Where};
use super::format::{Id, Kind};
use super::lines::{name_at, NAME_NEAR};
use super::ordered::Ordered;
use super::packed::Unreadable;
use super::peers::Said;
use super::reader::{Frame, Record, Value, Wrong};
use super::realm::{Home, Realm};
use super::style::Style;
use super::text::Text;
use super::wasm::{read_call, Call};
use super::who::{Callers, Who};
use super::worker_starts::Asked;
use super::Thread;
use crate::text;
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;

/// Why a record could not be understood
#[derive(Debug)]
pub enum Odd {
    Wrong(Id),
    Unreadable(Unreadable),
}
impl From<Wrong> for Odd {
    fn from(Wrong(id): Wrong) -> Odd {
        Odd::Wrong(id)
    }
}
impl From<Unreadable> for Odd {
    fn from(why: Unreadable) -> Odd {
        Odd::Unreadable(why)
    }
}
impl std::fmt::Display for Odd {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        match self {
            Odd::Wrong(id) => write!(f, "its {} is missing or of another type", id.name()),
            Odd::Unreadable(why) => f.write_str(why),
        }
    }
}
type Known<T> = Result<T, Odd>;
const NO_ADDRESS: Odd = Odd::Unreadable("it holds no address of a page");
/// A field that is not read here, and why. Its event is told without it.
pub type Unread = (&'static str, &'static str);

/// What was read, whole
#[derive(Clone, Debug)]
pub struct Raw {
    pub value: Option<Value>,
    pub kind: Option<Text>,
    pub args: Vec<Value>,
    pub kinds: Vec<Option<Text>>,
}
#[derive(Clone, Debug)]
pub struct Take {
    pub group: &'static str,
    pub name: Text,
    pub how: &'static str,
    /// How many calls it stands for
    pub count: Option<f64>,
    pub value: Option<Text>,
    pub args: Option<Vec<Text>>,
    /// Values of this line beyond those that are told one by one
    pub is_rest: bool,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum By {
    Script,
    Server,
    Unknown,
}
#[derive(Clone, Debug)]
pub struct Store {
    pub by: By,
    pub api: Option<Text>,
    pub name: Text,
    pub size: usize,
    pub domain: Text,
    pub rules: Rules,
    pub removes: bool,
    pub count: u64,
    pub is_stored: bool,
    pub refused: Option<Text>,
    pub http_only: bool,
}
/// What only a cookie of a server has
#[derive(Clone, Debug, Default)]
pub struct Served {
    pub url: Option<Text>,
    pub request: Option<Text>,
    pub answer: Option<Hop>,
    pub unsure: Option<Unnamed>,
    pub is_private: bool,
}
#[derive(Clone, Debug)]
pub struct Sender {
    pub who: Option<Arc<Who>>,
    pub url: Option<Text>,
    pub mark: Mark,
    pub stack: Callers,
    pub cause: Option<u64>,
    pub home: Home,
}
#[derive(Clone, Debug)]
pub struct Pause {
    pub key: (Thread, u64),
    pub name: Text,
    /// JSON as the browser wrote it
    pub vars: Text,
    pub before: Option<Text>,
    pub tape: Option<(Option<u64>, Text, u64)>,
}
#[derive(Clone, Debug)]
pub enum What {
    Take(Take),
    Run {
        count: f64,
        ms: f64,
        is_first: bool,
    },
    Store(Store, Served),
    Message {
        name: Text,
        value: Text,
        from: Option<Arc<Sender>>,
    },
    Wasm(Call),
    Request {
        request: Option<Text>,
        address: Text,
        target: Option<Text>,
        style: Option<Style>,
    },
    Peer {
        channel: Option<u64>,
        said: Arc<Said>,
    },
    Pause(Pause),
    GoesOn((Thread, u64)),
    Count {
        counted: Arc<Counted>,
        n: f64,
        since: Option<f64>,
    },
    /// The line of an event did the same again.
    Later {
        of: Mark,
        n: f64,
    },
}
#[derive(Clone, Debug)]
pub struct Event {
    pub what: What,
    pub at: Where,
    pub who: Option<Arc<Who>>,
    pub stack: Callers,
    pub has_more_callers: bool,
    /// The number of its reason. Nothing for what no thread of a page did.
    pub cause: Option<(Thread, Option<u64>)>,
    pub raw: Option<Raw>,
    pub unread: Option<Unread>,
}
impl Event {
    fn new(what: What, at: Where) -> Event {
        Event {
            what,
            at,
            who: None,
            stack: Callers::default(),
            has_more_callers: false,
            cause: None,
            raw: None,
            unread: None,
        }
    }
}

/// A script as its record tells it
pub struct Compiled {
    pub url: Text,
    pub kind: &'static str,
    pub is_inline: bool,
    pub source: Option<Value>,
    pub line: Option<u64>,
    pub column: Option<u64>,
    pub has_failed: bool,
}
/// What decides whose something is, and keeps the scripts
pub trait Host {
    /// Hears every record before it is understood
    fn seen(&mut self, r: &Record, realm: Option<&Arc<Realm>>, now: f64) -> Known<()>;
    /// Gives the number of the script.
    fn keep(&mut self, script: Compiled, event: &Event) -> usize;
    fn near(&self, script: usize, line: u32, column: u32, most: (usize, usize)) -> Option<[String; 2]>;
    fn hides(&mut self, url: Option<&Text>, home: &Home, process: u32) -> bool;
    fn causes(&mut self) -> &mut super::cause::Causes;
    /// The date of a moment on the recorder's clock
    fn date(&self, ms: f64) -> f64;
}

const AT_ONCE: f64 = 20.0;
const BY_NAME: u64 = 1; // In the flags of ApiCall: no function was called, a property was named
const BUSY: u64 = 2; // The same: it builds or moves the page, so only its first calls are told
const MORE: u64 = 1; // In the flags of ApiAnswer: a stream is read in parts
const PATIENCE: f64 = 3000.0; // The verdict comes from another process, some 100 ms after the write.
pub const MOST_ODD: usize = 100;

fn done_by_name(name: &Text) -> &'static str {
    match name.as_str().unwrap_or_default() {
        "setItem" | "setProperty" => "set by name",
        "removeItem" => "deleted by name",
        "in" => "looked for by name",
        "item" => "read by index",
        "keys" | "values" => "listed",
        _ => "read by name",
    }
}
fn is_stored(counted: &Counted) -> bool {
    counted.api.is(API) || counted.api.is("Storage.getItem by name")
}

/// What in one piece becomes one event
#[derive(Clone, PartialEq, Eq, Hash)]
enum Key {
    Answer(Thread, Option<u64>),
    Request(Option<Text>, u64, Thread),
    Peer(Thread, u64),
    GoesOn(Thread, u64),
    Pause(Thread, u64),
    Wasm(Box<WasmKey>),
    Run(Thread, u32, [Option<u64>; 5]),
    Sent(Option<u64>),
    Arrived(Option<u64>, Thread, u64),
    Kept(Thread, Text),
    Call(Thread, u64),
    Count(Box<CountKey>),
    Later(Thread, u64, u64),
    Cookie(Box<CookieKey>),
}
type WasmKey = (Thread, u32, bool, Option<u64>, u64, Option<(Option<Arc<Who>>, Vec<Text>, Option<Text>, bool)>);
type CountKey = (Thread, Option<Text>, Option<Text>, Option<Text>, Text, u64);
#[derive(Clone, PartialEq, Eq, Hash)]
struct CookieKey {
    thread: Thread,
    url: Option<Text>,
    request: Option<Text>,
    answer: Option<Hop>,
    name: Text,
    domain: Text,
    path: Option<Text>,
    is: (bool, bool),
    because: Option<Text>,
    who: Option<Arc<Who>>,
}
type Out = Ordered<Key, Event>;

enum Seen {
    Hidden,
    Script { url: Text, number: Option<usize>, is_inline: bool },
}
struct Waiting {
    name: Text,
    value: Text,
    event: Event,
    since: f64,
}
/// What the browser process says became of a cookie
#[derive(Clone)]
struct Told {
    process: u32,
    name: Text,
    value: Text,
    url: Option<Text>,
    task: Option<u64>,
    time: f64,
    is_stored: bool,
    refused: Option<Text>,
    since: f64,
}
impl Told {
    /// Every page of a service worker's site is told the same at once.
    fn is_same(&self, other: &Told) -> bool {
        // One request can set the same cookie at two of its hops.
        let is_twice = self.task.is_some() && self.process == other.process;
        (&self.name, &self.value, &self.url, self.task) == (&other.name, &other.value, &other.url, other.task)
            && !is_twice
            && (self.time - other.time).abs() < AT_ONCE
    }
}
struct Asking {
    event: Event,
    /// The parts of an answer that came already, and the number of the first one
    before: Option<(Vec<u8>, Mark)>,
}

#[derive(Default)]
pub struct EngineItems {
    odd: Vec<String>,
    scripts: HashMap<(Thread, u32), Seen>,
    functions: HashMap<(Thread, Frame), (Text, Option<(u64, u64)>)>,
    realms: HashMap<(Thread, u32), Arc<Realm>>,
    /// Scripts that a separate world put into the page
    outside: HashMap<(Thread, u32), Text>,
    /// Places and stacks as they are told, and the scripts in them
    people: HashMap<(Thread, Frame), Arc<Who>>,
    stacks: HashMap<(Thread, Arc<[Frame]>), Callers>,
    told_scripts: HashSet<(Thread, u32)>,
    asked: HashMap<(Thread, u64), Asking>,
    sampled: HashSet<(Thread, Text)>,
    sent: HashMap<Option<u64>, (Arc<Sender>, Text)>,
    early: HashMap<Option<u64>, Vec<(Text, Event)>>,
    undecided: VecDeque<(u32, Waiting)>,
    strays: VecDeque<(Told, Event)>,
    decided: Option<Told>,
    answers: CookieAnswers,
    newest: f64,
    workers: HashSet<Thread>,
    totals: Totals,
    pub last: LastCounts,
    by_name: PropertyReads,
    /// Threads of an older browser, whose last numbers of calls are not written
    uncounted: HashSet<Thread>,
    names_read: HashMap<(Option<usize>, u32, u32), Option<Text>>,
}

impl EngineItems {
    pub fn problems(&self) -> &[String] {
        &self.odd
    }
    /// The same line doing the same thing again in one piece becomes a count.
    pub fn feed(&mut self, records: &[(Record, Option<Arc<Realm>>)], host: &mut dyn Host, now: f64) -> Vec<Event> {
        let mut out = Out::default();
        // One record that cannot be understood must not take the others down with it.
        for (r, realm) in records {
            self.newest = self.newest.max(r.time / 1e6);
            let realm = realm.as_ref();
            let done = host.seen(r, realm, now).and_then(|()| self.one(r, realm, &mut out, host, now));
            let Err(why) = done else { continue };
            self.say_odd(r, &format!("was not understood: {why}"));
        }
        self.release(&mut out, false, now);
        out.into_values().collect()
    }
    fn say_odd(&mut self, r: &Record, what: &str) {
        if self.odd.len() < MOST_ODD {
            let Record { kind, process, stream, sequence, .. } = r;
            self.odd.push(format!("{} {process}:{stream}:{sequence} {what}", kind.name()));
        }
    }
    /// The domain of a cookie that names none: that of an address
    fn domain_of(&mut self, r: &Record, domain: Option<Text>, url: &Text) -> Known<(Text, Option<Unread>)> {
        if let Some(domain) = domain.filter(|domain| !domain.is_empty()) {
            return Ok((domain, None));
        }
        match name_of_host(url) {
            Ok(Some(name)) => Ok((name.into(), None)),
            Ok(None) => Err(NO_ADDRESS),
            Err(_) => {
                let unread = ("domain", "the name in its address has letters that are not read here");
                self.say_odd(r, &format!("is told without its {}: {}", unread.0, unread.1));
                Ok((Text::default(), Some(unread)))
            }
        }
    }
    /// What was still waiting for a verdict when the recording ended
    pub fn rest(&mut self, now: f64) -> Vec<Event> {
        let mut out = Out::default();
        self.release(&mut out, true, now);
        let left = self.last.rest();
        self.untold(&mut out, &left);
        for at in self.by_name.threads() {
            self.thread_over(&mut out, at, &[], None, Some(&left));
        }
        out.into_values().collect()
    }
    // Time is measured in the recording: a busy computer can hand us the verdict late, although it came at once. When
    // the recording says nothing more, our own clock decides.
    fn release(&mut self, out: &mut Out, all: bool, now: f64) {
        let newest = self.newest;
        let is_late = |time: f64, since: f64| all || newest - time > PATIENCE || now - since > 5.0 * PATIENCE;
        while self.strays.front().is_some_and(|(told, _)| is_late(told.time, told.since)) {
            if let Some((told, event)) = self.strays.pop_front() {
                self.stray(out, told, event);
            }
        }
        while self.undecided.front().is_some_and(|(_, one)| is_late(one.event.at.time, one.since)) {
            if let Some((_, Waiting { event, .. })) = self.undecided.pop_front() {
                cookie(out, event);
            }
        }
    }

    fn who(&mut self, at: Thread, place: Frame) -> Arc<Who> {
        if let Some(known) = self.people.get(&(at, place)) {
            return known.clone();
        }
        let Frame { script, line, column } = place;
        let who = match self.scripts.get(&(at, script)) {
            Some(Seen::Hidden) => Who::nobody(),
            seen => {
                let (url, script, is_inline) = match seen {
                    Some(Seen::Script { url, number, is_inline }) => (url.clone(), *number, *is_inline),
                    _ => Default::default(),
                };
                let (function, range) = self.functions.get(&(at, place)).cloned().unwrap_or_default();
                Who { url, script, is_inline, line, column, function, range, ..Who::default() }
            }
        };
        let who = Arc::new(who);
        self.told_scripts.insert((at, script));
        self.people.insert((at, place), who.clone());
        who
    }
    fn callers(&mut self, at: Thread, stack: Option<&Arc<[Frame]>>) -> Callers {
        let Some(stack) = stack.filter(|stack| !stack.is_empty()) else { return Callers::default() };
        let key = (at, stack.clone());
        if let Some(known) = self.stacks.get(&key) {
            return known.clone();
        }
        let made = Callers::new(stack.iter().map(|place| self.who(at, *place)).collect());
        self.stacks.insert(key, made.clone());
        made
    }
    fn set_script(&mut self, at: Thread, script: u32, seen: Seen) {
        self.scripts.insert((at, script), seen);
        if self.told_scripts.contains(&(at, script)) {
            self.told_scripts.clear();
            self.people.clear();
            self.stacks.clear();
        }
    }
    fn home(&self, r: &Record) -> Home {
        self.realms.get(&((r.process, r.stream), r.realm)).cloned().into()
    }

    fn one(
        &mut self,
        r: &Record,
        realm: Option<&Arc<Realm>>,
        out: &mut Out,
        host: &mut dyn Host,
        now: f64,
    ) -> Known<()> {
        self.answers.feed(r)?;
        let at: Thread = (r.process, r.stream);
        // Without a record of its realm nothing is known to have run there.
        let hides = |this: &Self, host: &mut dyn Host, url: Option<&Text>| {
            let home = this.realms.get(&(at, r.realm)).cloned().map_or(Home::None, Home::Known);
            host.hides(url, &home, r.process)
        };
        let script = |id: Id| r.whole(id).map(|n| n.unwrap_or(0) as u32);
        match r.kind {
            Kind::ScriptSeen => {
                let url = r.text(Id::Url)?;
                let seen = match hides(self, host, url) {
                    true => Seen::Hidden,
                    false => Seen::Script { url: url.cloned().unwrap_or_default(), number: None, is_inline: false },
                };
                self.set_script(at, script(Id::Script)?, seen);
            }
            Kind::FunctionSeen => {
                let (script, line, column) = (script(Id::Script)?, script(Id::Line)?, script(Id::Column)?);
                let end = r.whole(Id::End)?.filter(|end| *end > 0);
                let range = end.map(|end| Ok::<_, Wrong>((r.whole(Id::Offset)?.unwrap_or(0), end))).transpose()?;
                let key = (at, Frame { script, line, column });
                self.functions.insert(key, (r.text(Id::Name)?.cloned().unwrap_or_default(), range));
                if self.people.remove(&key).is_some() {
                    self.stacks.clear();
                }
            }
            _ => {}
        }
        if let Some(realm) = realm {
            self.realms.insert((at, r.realm), realm.clone());
        }
        let home = self.home(r);
        if home.realm().is_some_and(|realm| realm.is_of_browser()) {
            return Ok(());
        }
        match r.kind {
            Kind::RealmBegin => {
                if let Some(realm) = realm.filter(|_| self.workers.contains(&at)) {
                    let url = realm.url.clone().unwrap_or_default();
                    host.causes().worker_began(at, url, realm.path.as_ref(), r.time);
                }
            }
            Kind::StreamBegin => {
                if r.text(Id::Type)?.is_some_and(|kind| kind.is("worker")) {
                    self.workers.insert(at);
                }
                self.last.begin(at, r.whole(Id::Flags)?.unwrap_or(0));
                if !self.last.knows(at) {
                    self.uncounted.insert(at);
                }
            }
            Kind::StreamEnd => {
                let left = self.last.end(at);
                self.thread_over(out, at, &left, Some(r), None);
            }
            Kind::RingEnd => {
                let (counting, lost) = (r.whole(Id::Total)?.unwrap_or(0), r.whole(Id::Count)?.unwrap_or(0));
                let left = self.last.gone(r.process, counting, lost);
                self.untold(out, &left);
                for at in self.by_name.threads().into_iter().filter(|at| at.0 == r.process) {
                    self.thread_over(out, at, &[], Some(r), Some(&left));
                }
            }
            Kind::AnswerText => {
                let (number, kind) = (r.whole(Id::Object)?.unwrap_or(0), r.whole(Id::Type)?.unwrap_or(0));
                self.by_name.text(at, r.realm, number, kind, r.bytes(Id::Value)?);
            }
            Kind::Answers => self.read_by_name(out, r, home, host)?,
            Kind::Counts => self.counts(out, r, home)?,
            Kind::Cause => {
                let text = |id| r.text(id).map(Option::<&Text>::cloned);
                let first = self.scripts.get(&(at, script(Id::Script)?));
                let reason = Reason {
                    kind: r.whole(Id::Type)?.unwrap_or(0),
                    name: text(Id::Name)?.unwrap_or_default(),
                    edge: r.whole(Id::Edge)?,
                    cause: r.whole(Id::Cause)?,
                    script: match first {
                        Some(Seen::Hidden) => None,
                        Some(Seen::Script { url, .. }) => Some(url.clone()),
                        None => Some(Text::default()),
                    },
                    stack: self.callers(at, r.stack.as_ref()),
                    in_worker: self.workers.contains(&at),
                    delay: r.number(Id::Value)?,
                    is_hidden: hides(self, host, None),
                };
                host.causes().add(at, r.whole(Id::Task)?, reason);
            }
            Kind::CookieOutcome => self.verdict(out, r, host.date(r.time / 1e6), now)?,
            Kind::ApiAnswer => self.answer(out, r, at)?,
            Kind::CookieWrite
            | Kind::ApiCall
            | Kind::ScriptCompiled
            | Kind::MessageSend
            | Kind::MessageReceive
            | Kind::RequestStart
            | Kind::PeerData
            | Kind::Run
            | Kind::Pause
            | Kind::WasmCall => self.of_script(out, r, home, host, now)?,
            _ => {}
        }
        Ok(())
    }

    /// What code of a page did, with who did it
    fn of_script(&mut self, out: &mut Out, r: &Record, home: Home, host: &mut dyn Host, now: f64) -> Known<()> {
        let at: Thread = (r.process, r.stream);
        let first = r.stack.as_ref().and_then(|stack| stack.first());
        // Code put into the page by a separate world still belongs to that world, and so does what it makes.
        let maker = r.whole(Id::ParentRealm)?.filter(|maker| *maker != 0);
        let maker = maker.and_then(|maker| self.realms.get(&(at, u32::try_from(maker).ok()?)));
        let outside = match (maker, first) {
            (Some(maker), _) => Some(text![maker.world_name(), ", inside the page"]),
            _ if r.is(Id::Native) => Some(Text::from("the browser or an extension, running as the page")),
            (_, Some(first)) => self.outside.get(&(at, first.script)).cloned(),
            _ => None,
        };
        let world = home.realm().and_then(|realm| realm.world()).or_else(|| outside.clone());
        let mark = (r.process, r.stream, r.sequence as f64);
        let place = Where { time: r.time / 1e6, since: None, home: home.clone(), world, mark };
        let stack = self.callers(at, r.stack.as_ref());
        let cause = r.whole(Id::Cause)?;
        let event = |what: What| Event {
            who: stack.raw.first().cloned(),
            stack: stack.clone(),
            cause: Some((at, cause)),
            ..Event::new(what, place.clone())
        };
        let text = |id| r.text(id).map(Option::<&Text>::cloned);
        let named = |id| text(id).map(|one| one.filter(|one| !one.is_empty()));
        match r.kind {
            Kind::RequestStart => {
                let (request, address, target) = (text(Id::Name)?, text(Id::Url)?, text(Id::Frame)?);
                let address = address.ok_or(Wrong(Id::Url))?;
                if request.is_none() {
                    let realm = home.realm();
                    let frame = target.as_ref().filter(|frame| !frame.is_empty());
                    let asked = Asked {
                        at,
                        cause,
                        stack: stack.clone(),
                        realm: (at, r.realm),
                        place: realm.and_then(|realm| realm.path.clone()),
                        time: r.time,
                        is_frame: frame.is_some() && frame != realm.and_then(|realm| realm.frame.as_ref()),
                    };
                    host.causes().worker(address.clone(), asked);
                }
                let lines = r.whole(Id::Count)?.unwrap_or(0);
                let style = r.whole(Id::Flags)?.map(|sure| Style { sure, lines });
                let number = if request.is_some() { 0 } else { r.sequence + 1 };
                let key = Key::Request(request.clone(), number, at);
                out.set(key, event(What::Request { request, address, target, style }));
            }
            Kind::PeerData => {
                let said = Said {
                    label: text(Id::Name)?.unwrap_or_default(),
                    kind: r.whole(Id::Type)?.unwrap_or(0),
                    is_sent: r.is(Id::Flags),
                    size: r.whole(Id::Total)?.ok_or(Wrong(Id::Total))?,
                    bytes: r.bytes(Id::Value)?.cloned().ok_or(Wrong(Id::Value))?,
                };
                let what = What::Peer { channel: r.whole(Id::Channel)?, said: Arc::new(said) };
                out.set(Key::Peer(at, r.sequence), event(what));
            }
            Kind::Pause => {
                let key = (at, r.whole(Id::Task)?.unwrap_or(0));
                if r.whole(Id::Type)? == Some(2) {
                    out.set(Key::GoesOn(key.0, key.1), event(What::GoesOn(key)));
                    return Ok(());
                }
                let json = |text: Text| match crate::ir::json::read_to(&String::from_utf8_lossy(text.bytes()), 200) {
                    Ok(_) => Ok(text),
                    Err(_) => Err(Odd::Unreadable("its variables are no JSON")),
                };
                let (api, name) = (named(Id::Api)?, text(Id::Name)?.unwrap_or_default());
                let vars = json(Text::utf8(r.bytes(Id::Locals)?.ok_or(Wrong(Id::Locals))?))?;
                let before = named(Id::Reason)?.map(json).transpose()?;
                let api = api.filter(|api| *api != name);
                let bare = name.behind("get ").or_else(|| name.behind("set ")).unwrap_or_else(|| name.clone());
                let full = api.as_ref().map_or(name.clone(), |api| text![api, ".", name]);
                let count = r.whole(Id::Count)?;
                let pause = Pause {
                    key,
                    name: api.map_or_else(|| text!["new ", name], |api| text![api, ".", bare]),
                    vars,
                    before,
                    tape: r.whole(Id::Offset)?.map(|call| (count, full, call)),
                };
                out.set(Key::Pause(key.0, key.1), event(What::Pause(pause)));
            }
            Kind::WasmCall => {
                let call = read_call(r)?;
                let (who, kind, script) = (stack.raw.first().cloned(), call.is_into, r.whole(Id::Script)?);
                let told = call.args.clone().map(|args| (who, args, call.value.clone(), call.threw));
                let key = Key::Wasm(Box::new((at, r.realm, kind, script, call.function, told)));
                match out.get_mut(&key) {
                    Some(Event { what: What::Wasm(same), .. }) => (same.count, same.total) = (call.count, call.total),
                    _ => out.set(key, event(What::Wasm(call))),
                }
            }
            Kind::Run => {
                let [script, line, column, kind] = [Id::Script, Id::Line, Id::Column, Id::Type].map(|id| r.whole(id));
                let (script, line, column, kind) = (script?, line?, column?, kind?);
                let key = Key::Run(at, r.realm, [cause, script, line, column, kind]);
                let (more, time) = (r.number(Id::Count)?.unwrap_or(0.0), r.number(Id::Total)?.unwrap_or(0.0) / 1e6);
                if let Some(Event { what: What::Run { count, ms, .. }, .. }) = out.get_mut(&key) {
                    *count += more;
                    *ms += time;
                    return Ok(());
                }
                let is_first = kind.is_some_and(|kind| kind != 0);
                let n = |n: Option<u64>| n.unwrap_or(0) as u32;
                let mut who = Who { line: n(line), column: n(column), ..Who::default() };
                who.function = match r.get(Id::Name) {
                    Some(Value::Bytes(name)) => Text::utf8(name),
                    _ => Text::from(if is_first { "(top level)" } else { "(no name)" }),
                };
                match self.scripts.get(&(at, n(script))) {
                    Some(Seen::Hidden) => who = Who::nobody(),
                    Some(Seen::Script { url, number, is_inline }) => {
                        (who.url, who.script, who.is_inline) = (url.clone(), *number, *is_inline);
                    }
                    None => {}
                }
                let what = What::Run { count: more, ms: time, is_first };
                out.set(key, Event { who: Some(Arc::new(who)), ..event(what) });
            }
            Kind::MessageSend => {
                let (edge, name) = (r.whole(Id::Edge)?, text(Id::Api)?.unwrap_or_default());
                let kind = text(Id::ValueKind)?;
                let value = show(r.get(Id::Value), kind.as_ref());
                let mut sent = event(What::Message { name, value: value.clone(), from: None });
                sent.raw = Some(Raw { value: r.get(Id::Value).cloned(), kind, args: vec![], kinds: vec![] });
                let url = home.realm().and_then(|realm| realm.url.clone());
                let (who, stack, home) = (sent.who.clone(), stack.clone(), home.clone());
                let from = Arc::new(Sender { who, url, mark, stack: stack.clone(), cause, home });
                self.sent.insert(edge, (from.clone(), value.clone()));
                host.causes().sent(edge, at, cause, stack);
                out.set(Key::Sent(edge), sent);
                // A broadcast has many receivers.
                for (name, event) in self.early.remove(&edge).unwrap_or_default() {
                    arrived(out, edge, name, event, &from, &value);
                }
            }
            Kind::MessageReceive => {
                let (edge, name) = (r.whole(Id::Edge)?, text(Id::Api)?.unwrap_or_default());
                let event = event(What::Message { name: Text::default(), value: Text::default(), from: None });
                // Sender and receiver write into different streams, so the arrival can be read first.
                match self.sent.get(&edge) {
                    Some((from, value)) => arrived(out, edge, name, event, from, value),
                    None => self.early.entry(edge).or_default().push((name, event)),
                }
            }
            Kind::ScriptCompiled => {
                let url = named(Id::Url)?.or(named(Id::Name)?).unwrap_or_default();
                let (line, column) = (r.whole(Id::Line)?, r.whole(Id::Column)?);
                let begins = |word: &str| url.bytes().starts_with(word.as_bytes());
                let kind = match r.whole(Id::Type)? {
                    Some(2) => "wasm",
                    Some(1) => "eval",
                    _ if begins("blob:") => "blob",
                    _ if begins("data:") => "data",
                    _ if url.is_empty() => "anonymous",
                    _ => "url",
                };
                // It begins somewhere in a file, which is HTML.
                let is_inline = kind == "url" && (line.unwrap_or(0), column.unwrap_or(0)) != (0, 0);
                let has_failed = r.number(Id::Result)? == Some(0.0);
                let source = r.get(Id::Source).filter(|source| !matches!(source, Value::Lost)).cloned();
                let script = Compiled { url: url.clone(), kind, is_inline, source, line, column, has_failed };
                let number = r.whole(Id::Script)?.unwrap_or(0) as u32;
                let event = event(What::GoesOn((at, 0)));
                let kept = host.keep(script, &event);
                let home = self.realms.get(&(at, r.realm)).cloned().map_or(Home::None, Home::Known);
                let seen = match host.hides(Some(&url), &home, r.process) {
                    true => Seen::Hidden,
                    false => Seen::Script { url, number: Some(kept), is_inline },
                };
                self.set_script(at, number, seen);
                if let Some(outside) = outside {
                    self.outside.insert((at, number), outside);
                }
            }
            Kind::ApiCall => self.call(out, r, &place, &event)?,
            _ => {
                let api = text(Id::Api)?;
                let value = r.text(Id::Value)?;
                let cookie = if api.as_ref().is_some_and(|api| api.is("document.cookie")) {
                    let value = value.ok_or(Wrong(Id::Value))?;
                    parse_cookie(value, host.date(r.time / 1e6))
                } else {
                    let (path, domain) = (named(Id::Path)?, named(Id::Domain)?);
                    let path = path.map(|path| (Text::from("path"), path));
                    Cookie {
                        name: text(Id::Name)?.unwrap_or_default(),
                        value: value.cloned().unwrap_or_default(),
                        rules: path.into_iter().chain(domain.clone().map(|one| (Text::from("domain"), one))).collect(),
                        domain,
                        removes: api.as_ref().is_some_and(|api| api.is("cookieStore.delete")),
                    }
                };
                let here = home.realm().and_then(|realm| realm.url.clone());
                let here = here.unwrap_or_else(|| Text::from("about:blank"));
                let (domain, unread) = self.domain_of(r, cookie.domain, &here)?;
                let given = r.stack.as_ref().ok_or(Wrong(Id::Stack))?.len() as u64;
                let is_refused = r.number(Id::Result)? == Some(0.0);
                let store = Store {
                    by: By::Script,
                    api,
                    name: cookie.name.clone(),
                    size: cookie.value.length(),
                    domain,
                    rules: cookie.rules,
                    removes: cookie.removes,
                    count: 1,
                    is_stored: false,
                    refused: is_refused.then(|| Text::from("this page may not use cookies")),
                    http_only: false,
                };
                let url = home.realm().and_then(|realm| realm.url.clone());
                let served = Served { url, ..Served::default() };
                let value = Some(Value::Text(cookie.value.clone()));
                let raw = Raw { value, kind: None, args: vec![], kinds: vec![] };
                let mut event = event(What::Store(store, served));
                event.has_more_callers = r.whole(Id::Count)?.is_some_and(|count| count > given);
                (event.raw, event.unread) = (Some(raw), unread);
                if is_refused {
                    self::cookie(out, event);
                } else {
                    let (name, value) = (cookie.name, cookie.value);
                    self.undecided.push_back((r.process, Waiting { name, value, event, since: now }));
                }
            }
        }
        Ok(())
    }

    fn call(&mut self, out: &mut Out, r: &Record, place: &Where, event: &dyn Fn(What) -> Event) -> Known<()> {
        let at: Thread = (r.process, r.stream);
        let interface = r.text(Id::Api)?.filter(|api| !api.is_empty());
        let name = r.text(Id::Name)?.ok_or(Wrong(Id::Name))?;
        let (flags, total) = (r.whole(Id::Flags)?.unwrap_or(0), r.number(Id::Total)?);
        if interface.is_some_and(|api| api.is("Storage")) && name.is("getItem") {
            let first = r.stack.as_ref().and_then(|stack| stack.first());
            self.by_name.call(at, r.realm, first, flags, total.unwrap_or(0.0));
        }
        let bare = name.behind("get ").or_else(|| name.behind("set "));
        let owner = interface.filter(|api| *api != name);
        let listens = listening(name, &r.arguments);
        let listener = name.is("addEventListener");
        let api = match (&listens, owner) {
            (Some(listens), _) => listens.name.clone(),
            (None, None) => text!["new ", name],
            (None, Some(owner)) => text![owner, ".", bare.as_ref().unwrap_or(name)],
        };
        let is_idle = listener && listens.is_none() || listens.as_ref().is_some_and(|one| one.how == TOOK_AWAY);
        let group = match is_idle {
            true => "Page events",
            false if flags & BUSY > 0 => "Page building",
            false => {
                let whole = if owner.is_some() { &api } else { name };
                group_of(&String::from_utf8_lossy(whole.bytes()))
            }
        };
        let is_named = flags & BY_NAME > 0;
        let counted = Counted {
            api: counted_name(r.text(Id::Api)?, name, is_named),
            name: if listener { Text::from("EventTarget.addEventListener") } else { api.clone() },
            group,
        };
        let count = r.whole(Id::Count)?;
        let fresh = if self.last.knows(at) {
            let before = r.number(Id::Before)?.unwrap_or(0.0);
            let call = Counting { sequence: r.sequence, count: count.map(|count| count as f64), before, total };
            self.last.call(at, &call, counted, place)
        } else {
            if let Some((n, time)) = self.totals.add(at, &counted.api, total, place.time) {
                counts(out, Arc::new(counted), n, &Where { time, ..place.clone() });
            }
            count.map(|count| new_calls(count) as f64)
        };
        let taken = |how: &'static str, count: Option<f64>| Take {
            group,
            name: api.clone(),
            how,
            count,
            value: None,
            args: None,
            is_rest: false,
        };
        if count.is_none() {
            // Except input: how often it is sampled is the point.
            if group == "Movement and input" && self.sampled.contains(&(at, api.clone())) {
                out.set(Key::Kept(at, api.clone()), event(What::Take(taken("kept reading", total))));
            }
            return Ok(());
        }
        self.sampled.insert((at, api.clone()));
        // Every record is an event of its own: what came between two equal calls is part of the trace.
        let kind_of = |kind: Option<&Value>| match kind {
            Some(Value::Text(kind)) => Some(kind.clone()),
            _ => None,
        };
        let kind = kind_of(r.get(Id::ValueKind));
        let raw = Raw {
            value: r.get(Id::Value).cloned(),
            kind,
            args: r.arguments.iter().map(|one| one.value.clone()).collect(),
            kinds: r.arguments.iter().map(|one| kind_of(one.kind.as_ref())).collect(),
        };
        let edge = r.whole(Id::Edge)?.filter(|edge| *edge != 0);
        if let Some(edge) = edge {
            let event = Event { raw: Some(raw.clone()), ..event(What::Take(taken("", None))) };
            self.asked.insert((at, edge), Asking { event, before: None });
        }
        let how = match &listens {
            _ if is_named => done_by_name(name),
            Some(listens) => listens.how,
            None if name.bytes().starts_with(b"set ") => "set",
            None if bare.is_some() => "read",
            None => "called",
        };
        let mut take = taken(how, fresh);
        if group != "Storage" {
            take.value = Some(show(raw.value.as_ref(), raw.kind.as_ref()));
            let args = raw.args.iter().zip(&raw.kinds);
            take.args = Some(args.map(|(value, kind)| show(Some(value), kind.as_ref())).collect());
        }
        out.set(Key::Call(at, r.sequence), Event { raw: Some(raw), ..event(What::Take(take)) });
        Ok(())
    }
    fn answer(&mut self, out: &mut Out, r: &Record, at: Thread) -> Known<()> {
        let edge = r.whole(Id::Edge)?;
        let (flags, kind) = (r.whole(Id::Flags)?.unwrap_or(0), r.text(Id::ValueKind)?);
        let mut value = r.get(Id::Value).cloned();
        let key = (at, edge.unwrap_or(0));
        let Some(asking) = self.asked.get_mut(&key) else { return Ok(()) };
        let mut mark = (r.process, r.stream, r.sequence as f64);
        if let Some((bytes, first)) = &mut asking.before {
            bytes.extend_from_slice(r.bytes(Id::Value)?.ok_or(Wrong(Id::Value))?);
            value = Some(Value::Bytes(bytes[..].into()));
            mark = *first;
        }
        let mut event = asking.event.clone();
        if flags & MORE > 0 {
            if asking.before.is_none() {
                let bytes = r.bytes(Id::Value)?.ok_or(Wrong(Id::Value))?;
                asking.before = Some((bytes.to_vec(), mark));
            }
        } else {
            self.asked.remove(&key);
        }
        (event.at.time, event.at.mark) = (r.time / 1e6, mark);
        if let What::Take(take) = &mut event.what {
            take.how = if r.is(Id::Result) { "was answered" } else { "was refused" };
            take.count = Some(1.0);
            take.value = (take.group != "Storage").then(|| show(value.as_ref(), kind));
        }
        if let Some(raw) = &mut event.raw {
            (raw.value, raw.kind) = (value, kind.cloned());
        }
        out.set(Key::Answer(at, edge), event);
        Ok(())
    }

    /// How often things were called since the thread said so last. What comes later is for an event that came before:
    /// its line did the same again.
    fn counts(&mut self, out: &mut Out, r: &Record, home: Home) -> Known<()> {
        let (at, time) = ((r.process, r.stream), r.time / 1e6);
        let none: &[u8] = &[];
        let bytes = |id| r.bytes(id).map(|bytes| bytes.map_or(none, |bytes| &bytes[..]));
        let since = (r.time - r.number(Id::Offset)?.unwrap_or(f64::NAN)) / 1e6;
        let added = self.last.counts(at, r.realm, bytes(Id::Total)?, bytes(Id::Count)?)?;
        let world = home.realm().and_then(|realm| realm.world());
        let place = Where { time, since: Some(since), home, world, mark: (at.0, at.1, r.sequence as f64) };
        let mut called = 0.0;
        for one in added.calls {
            if is_stored(&one.counted) {
                called += one.n;
            }
            counts(out, one.counted, one.n, &place);
        }
        let read = self.by_name.counted(at, r.realm, called);
        stored(out, read, &place);
        for (sequence, n) in added.lines {
            let what = What::Later { of: (at.0, at.1, sequence as f64), n };
            out.set(Key::Later(at, (sequence as f64).to_bits(), r.sequence), Event::new(what, place.clone()));
        }
        Ok(())
    }
    /// Values that a page read as localStorage.name. The recording has them among the answers for a replay, with the
    /// line but without what started it, and the time is the one when they were written down.
    fn read_by_name(&mut self, out: &mut Out, r: &Record, home: Home, host: &mut dyn Host) -> Known<()> {
        let at = (r.process, r.stream);
        let bytes = r.bytes(Id::Value)?.ok_or(Wrong(Id::Value))?;
        let world = home.realm().and_then(|realm| realm.world());
        for read in self.by_name.answers(at, r.realm, bytes, r.sequence)? {
            let mark = (at.0, at.1, read.id);
            let place = Where { time: r.time / 1e6, since: None, home: home.clone(), world: world.clone(), mark };
            let Some(New { place: line, value, is_rest }) = read.new else {
                let key = Key::Later(at, read.id.to_bits(), r.sequence);
                match out.get_mut(&key) {
                    Some(Event { what: What::Later { n, .. }, .. }) => *n += 1.0,
                    _ => out.set(key, Event::new(What::Later { of: mark, n: 1.0 }, place)),
                }
                continue;
            };
            let stack = Callers::new(vec![self.who(at, line)]);
            let name = self.name_read(&stack.raw[0], host);
            let take = Take {
                group: "Storage",
                name: Text::from(API),
                how: "read by name",
                count: Some(1.0),
                value: is_rest.then(|| Text::from("(more values of this line, only counted)")),
                args: None,
                is_rest,
            };
            let kind = Text::from(if value.is_some() { "string" } else { "null" });
            let (args, kinds) =
                name.map_or((vec![], vec![]), |name| (vec![Value::Text(name)], vec![Some(Text::from("string"))]));
            let raw = Raw { value, kind: Some(kind), args, kinds };
            let event = Event {
                who: stack.raw.first().cloned(),
                stack,
                cause: Some((at, Some(0))),
                raw: (!is_rest).then_some(raw),
                ..Event::new(What::Take(take), place)
            };
            out.set(Key::Call(at, read.id.to_bits() | 1 << 63), event);
        }
        Ok(())
    }
    /// Written there as .name or ['name'], or nothing when the name was worked out
    fn name_read(&mut self, who: &Who, host: &dyn Host) -> Option<Text> {
        let key = (who.script, who.line, who.column);
        let find = || Some(Text::from(name_at(&host.near(who.script?, who.line, who.column, NAME_NEAR)?)?));
        self.names_read.entry(key).or_insert_with(find).clone()
    }
    /// `all` is what the process had not said when that is known for all its threads together.
    fn thread_over(&mut self, out: &mut Out, at: Thread, left: &[Unsaid], r: Option<&Record>, all: Option<&[Unsaid]>) {
        self.untold(out, left);
        let calls = all.unwrap_or(left).iter().filter(|one| is_stored(&one.counted)).map(|one| one.n).sum();
        let unread = Uncounted { calls, counts: !self.uncounted.contains(&at) };
        for (number, n) in self.by_name.end(at, &unread) {
            let home: Home = self.realms.get(&(at, number)).cloned().into();
            let world = home.realm().and_then(|realm| realm.world());
            let time = r.map_or(self.newest, |r| r.time / 1e6);
            stored(out, n, &Where { time, since: None, home, world, mark: (at.0, at.1, 0.0) });
        }
    }
    /// What a thread could not say itself any more, but its other records do
    fn untold(&self, out: &mut Out, all: &[Unsaid]) {
        for Unsaid { counted, n, at } in all {
            counts(out, counted.clone(), *n, at);
        }
    }

    /// The browser process tells what became of a cookie, but not which line wrote it. The page told that.
    fn verdict(&mut self, out: &mut Out, r: &Record, written: f64, now: f64) -> Known<()> {
        let text = |id| r.text(id).map(Option::<&Text>::cloned);
        let (url, request, task) = (text(Id::Url)?, text(Id::Request)?, r.whole(Id::Task)?);
        let cookie = match r.text(Id::Source)? {
            Some(source) => parse_cookie(source, written),
            None => Cookie {
                name: text(Id::Name)?.unwrap_or_default(),
                value: text(Id::Value)?.ok_or(Wrong(Id::Value))?,
                domain: text(Id::Domain)?,
                rules: text(Id::Path)?
                    .filter(|path| !path.is_empty())
                    .map(|path| ("path".into(), path))
                    .as_slice()
                    .into(),
                removes: r.number(Id::Expires)?.is_some_and(|expires| expires <= written),
            },
        };
        let is_stored = r.is(Id::Result);
        let refused = match is_stored {
            true => None,
            false => Some(refusal(r.text(Id::Reason)?.ok_or(Wrong(Id::Reason))?)),
        };
        let time = r.time / 1e6;
        let Cookie { name, value, domain, rules, removes } = cookie;
        let (process, since) = (r.process, now);
        let size = value.length();
        let told = Told { process, name, value, url, task, time, is_stored, refused, since };
        if request.is_none() && task.is_none() {
            let mine = |(process, one): &(u32, Waiting)| *process == told.process && one.name == told.name;
            let write = self.undecided.iter().position(|one| mine(one) && one.1.value == told.value);
            if let Some(write) = write.or_else(|| self.undecided.iter().position(mine)) {
                self.write(out, write, &told);
                self.strays.retain(|(stray, _)| !stray.is_same(&told));
                self.decided = Some(told);
                return Ok(());
            }
        }
        let flags = r.whole(Id::Flags)?.unwrap_or(0);
        let (domain, unread) = match (domain, &told.url) {
            (Some(domain), _) if !domain.is_empty() => (domain, None),
            (_, url) => self.domain_of(r, None, url.as_ref().ok_or(Wrong(Id::Url))?)?,
        };
        let store = Store {
            by: By::Server,
            api: None,
            name: told.name.clone(),
            size,
            domain,
            rules,
            removes,
            count: 1,
            is_stored,
            refused: told.refused.clone(),
            http_only: flags & 2 > 0,
        };
        let request = request.filter(|request| !request.is_empty());
        let is_named = request.is_some();
        let served = Served { url: told.url.clone(), request, is_private: flags & 8 > 0, ..Served::default() };
        let place = Where { time, since: None, home: Home::None, world: None, mark: (process, 0, 0.0) };
        let event = Event { unread, ..Event::new(What::Store(store, served), place) };
        if is_named {
            self::cookie(out, event);
        // Its answer, or the line of a script that wrote it, can be read a moment later.
        } else if !self.decided.iter().chain(self.strays.iter().map(|(stray, _)| stray)).any(|one| one.is_same(&told)) {
            self.strays.push_back((told, event));
        }
        Ok(())
    }
    /// A script wrote it: now it is known what became of it.
    fn write(&mut self, out: &mut Out, number: usize, told: &Told) {
        let Some((_, Waiting { mut event, .. })) = self.undecided.remove(number) else { return };
        if let What::Store(store, _) = &mut event.what {
            (store.is_stored, store.refused) = (told.is_stored, told.refused.clone());
        }
        cookie(out, event);
    }
    /// A cookie nobody was seen writing. When an answer of its address set it, it is that one. Otherwise it is not
    /// known.
    fn stray(&mut self, out: &mut Out, told: Told, mut event: Event) {
        let is_it = |(process, one): &(u32, Waiting)| {
            *process == told.process && (&one.name, &one.value) == (&told.name, &told.value)
        };
        let write = self.undecided.iter().position(is_it).filter(|_| told.task.is_none());
        if let Some(write) = write {
            self.write(out, write, &told);
            return;
        }
        if let What::Store(store, served) = &mut event.what {
            let url = served.url.clone().unwrap_or_default();
            served.answer = self.answers.find(&url, &told.name, told.time, told.task);
            // Scripts cannot write an HttpOnly cookie, and have no request, so then it was a server all the same.
            let is_server = store.http_only || told.task.is_some();
            let unsure = if is_server { Unnamed::Request } else { Unnamed::Writer };
            served.unsure = served.answer.is_none().then_some(unsure);
        }
        cookie(out, event);
    }
}

fn arrived(out: &mut Out, edge: Option<u64>, name: Text, mut event: Event, from: &Arc<Sender>, value: &Text) {
    event.what = What::Message { name, value: value.clone(), from: Some(from.clone()) };
    let mark = event.at.mark;
    out.set(Key::Arrived(edge, (mark.0, mark.1), mark.2.to_bits()), event);
}
fn stored(out: &mut Out, n: f64, at: &Where) {
    if n > 0.0 {
        let counted = Counted { api: Text::from(API), name: Text::from(API), group: "Storage" };
        counts(out, Arc::new(counted), n, at);
    }
}
fn counts(out: &mut Out, counted: Arc<Counted>, more: f64, at: &Where) {
    let realm = at.home.realm();
    let (frame, url) = (realm.and_then(|realm| realm.frame.clone()), realm.and_then(|realm| realm.url.clone()));
    let thread = (at.mark.0, at.mark.1);
    let key = Key::Count(Box::new((thread, frame, url, at.world.clone(), counted.name.clone(), at.time.to_bits())));
    match out.get_mut(&key) {
        Some(Event { what: What::Count { n, .. }, .. }) => *n += more,
        _ => out.set(key, Event::new(What::Count { counted, n: more, since: at.since }, at.clone())),
    }
}
/// The same line writing the same cookie again in one piece becomes a count.
fn cookie(out: &mut Out, event: Event) {
    let What::Store(store, served) = &event.what else { return };
    let key = CookieKey {
        thread: (event.at.mark.0, event.at.mark.1),
        url: served.url.clone(),
        request: served.request.clone(),
        answer: served.answer,
        name: store.name.clone(),
        domain: store.domain.clone(),
        path: store.rules.iter().find(|(name, _)| name.is("path")).map(|(_, path)| path.clone()),
        is: (store.removes, store.is_stored),
        because: store.refused.clone(),
        who: event.stack.raw.first().cloned(),
    };
    let key = Key::Cookie(Box::new(key));
    let Some(same) = out.get_mut(&key) else { return out.set(key, event) };
    if let What::Store(known, _) = &mut same.what {
        known.count += 1;
        known.size = store.size;
        same.at.mark = event.at.mark;
    }
}
