//! Everything a recording says, as one growing list of what each page did. It is fed with the bytes as they are
//! written, and says which events are new or changed.

use super::address::{readdressed, HIDDEN};
use super::ahead::{Ahead, Piece};
use super::cause::Causes;
use super::cookies::{without_hash, Hop, Rules, Unnamed};
use super::counts::Mark;
use super::deeds::{deed_of, how_it_ended, Deed, Ending};
use super::format::{Id, Kind};
use super::hidden::{Hidden, RealmPlaces};
use super::inflate::Unpack;
use super::items::{By, Compiled, EngineItems, Event, Host, Odd, Pause, Raw, Sender, Store, Take, What, MOST_ODD};
use super::lines::{loads_itself, Lines, LOAD_NEAR};
use super::net_errors;
use super::ordered::Ordered;
use super::peers::{Key as PeerKey, Peers, Talk};
use super::reader::{Record, Value};
use super::realm::{Home, Realm};
use super::style::after_style;
use super::text::Text;
use super::wasm::Call;
use super::who::{Callers, Step, Who, Why};
pub use super::wire::Closed;
use super::wire::{header, is_same, lines, Finished, Wire};
use super::Thread;
use crate::text;
use std::collections::{BTreeSet, HashMap, HashSet, VecDeque};
use std::sync::{Arc, OnceLock};

const MOVE_TIME: f64 = 5000.0; // Between a script asking for a new document and the network hearing of it, in ms.
const DOCUMENT_TIME: f64 = 30_000.0; // Between a request for a document and the frame with it
const KEPT_ANSWERS: usize = 2000;
const KEPT_ASKERS: usize = 2000;
const KEPT_FORGOTTEN: usize = 50_000;
const KEPT_LONELY: usize = 200;
const NEAR: usize = 500; // Events among which the socket of a page is looked for
const FORGET: f64 = 60_000.0; // How long the number of a request that is over is known, in ms

/// How many bytes may be kept of each
#[derive(Clone, Copy, Debug)]
pub struct Room {
    pub bodies: usize,
    pub values: usize,
}
#[derive(Clone, Debug)]
pub struct Page {
    /// Its outermost frame
    pub id: Text,
    pub url: Text,
    pub process: u32,
    pub since: f64,
    pub is_private: bool,
    pub closed: Option<f64>,
}
#[derive(Clone, Debug)]
pub struct Visit {
    pub page: Text,
    pub url: Text,
    pub since: f64,
    pub process: u32,
    pub is_private: bool,
}
#[derive(Debug, Default)]
pub struct Script {
    pub id: usize,
    pub url: Text,
    pub kind: &'static str,
    pub source: Option<Value>,
    pub line: Option<u64>,
    pub column: Option<u64>,
    pub is_inline: bool,
    pub page: Option<Text>,
    pub at: f64,
    pub maker: Option<Arc<Who>>,
    pub has_failed: bool,
    pub world: Option<Text>,
    /// Of a hidden site: only its number and kind are left.
    pub is_veiled: bool,
    lines: OnceLock<Lines>,
}
/// Calls of an API by the engine's counter, without who made them
#[derive(Clone, Debug)]
pub struct Total {
    pub name: Text,
    pub group: &'static str,
    pub n: f64,
    pub at: f64,
    pub since: Option<f64>,
    pub page: Option<Text>,
    pub url: Option<Text>,
    pub pid: u32,
    pub worker: Option<Text>,
    pub world: Option<Text>,
}

#[derive(Clone, Debug, Default)]
pub struct Send {
    pub method: Option<Text>,
    pub kind: Option<Text>,
    pub sent: f64,
    pub received: f64,
    pub status: Option<u64>,
    pub waited: Option<f64>,
    pub took: Option<f64>,
    pub is_cached: bool,
    pub is_done: bool,
    pub is_unfinished: bool,
    /// Not all of the answer was recorded, and how much is missing where that is known
    pub is_cut: bool,
    pub missing: Option<u64>,
    /// Not all of what was sent was recorded
    pub is_sent_cut: bool,
    pub error: Option<Text>,
    pub redirected: Option<Text>,
    pub headers: Option<Rules>,
    pub sent_headers: Option<Rules>,
    pub closed: Option<Closed>,
    pub messages: Option<usize>,
    /// Of the record of who asked
    pub asked: Option<Mark>,
    /// The address of a socket whose asker is still to come
    wanted: Option<Text>,
    pub talk: Option<Talk>,
}
#[derive(Clone, Debug)]
pub struct Crash {
    pub ending: Ending,
    /// It was the process of a part of the page.
    pub is_part: bool,
    pub is_over: bool,
    /// The event that came last, and how many others can have come later
    pub last: Option<usize>,
    pub maybe_later: usize,
}
#[derive(Clone, Debug)]
pub enum Doing {
    Take(Take),
    Run {
        count: f64,
        ms: f64,
    },
    Store {
        store: Store,
        from: Option<Text>,
    },
    Message {
        name: Text,
        value: Text,
        from: Option<Arc<Sender>>,
    },
    Wasm(Call),
    Send(Box<Send>),
    Pause {
        pause: Pause,
        is_over: bool,
    },
    Crash(Crash),
    Agent(Deed),
    /// Of a hidden site or a private window: only its place in the list and its kind are left.
    Veiled(&'static str),
}
impl Doing {
    pub fn kind(&self) -> &'static str {
        match self {
            Doing::Take(_) => "take",
            Doing::Run { .. } => "run",
            Doing::Store { .. } => "store",
            Doing::Message { .. } => "message",
            Doing::Wasm(_) => "wasm",
            Doing::Send(_) => "send",
            Doing::Pause { .. } => "pause",
            Doing::Crash(_) => "crash",
            Doing::Agent(_) => "agent",
            Doing::Veiled(kind) => kind,
        }
    }
}
/// The line of an event did the same again and nothing was written each time
#[derive(Clone, Copy, Debug)]
pub struct Again {
    pub n: f64,
    pub until: f64,
}
/// The number of a reason, which everything one piece of the page's work did has in common
pub type Task = (Thread, Option<u64>);
#[derive(Clone, Debug)]
pub struct Item {
    /// Its number, from 1
    pub id: usize,
    pub at: f64,
    pub doing: Doing,
    pub page: Option<Text>,
    pub pid: Option<u32>,
    pub url: Option<Text>,
    pub worker: Option<Text>,
    pub world: Option<Text>,
    pub mark: Option<Mark>,
    pub task: Option<Task>,
    pub again: Option<Again>,
    /// The browser did it for itself.
    pub is_own: bool,
    pub who: Option<Arc<Who>>,
    pub stack: Callers,
    pub has_more_callers: bool,
    pub why: Why,
    /// A field that was not read, and why
    pub unread: Option<Text>,
}
impl Item {
    fn new(doing: Doing, at: f64) -> Item {
        Item {
            id: 0,
            at,
            doing,
            page: None,
            pid: None,
            url: None,
            worker: None,
            world: None,
            mark: None,
            task: None,
            again: None,
            is_own: false,
            who: None,
            stack: Callers::default(),
            has_more_callers: false,
            why: Why::default(),
            unread: None,
        }
    }
    fn veiled(&self) -> Item {
        Item { id: self.id, is_own: true, ..Item::new(Doing::Veiled(self.doing.kind()), self.at) }
    }
    pub fn is_veiled(&self) -> bool {
        matches!(self.doing, Doing::Veiled(_))
    }
    pub fn send(&self) -> Option<&Send> {
        match &self.doing {
            Doing::Send(send) => Some(send),
            _ => None,
        }
    }
    fn send_mut(&mut self) -> Option<&mut Send> {
        match &mut self.doing {
            Doing::Send(send) => Some(send),
            _ => None,
        }
    }
}

/// A request or a cookie of which no record says who asked: only the network told it, or the record of the page is
/// still to come. Nobody knows whose it is, so while a site is hidden something empty stands for it, until its page is
/// known. What came with one, such as a cookie or the next address of the server, waits with it.
struct Waiting {
    is_held: bool,
    is_alone: bool,
    after: Vec<usize>,
    body: usize,
}
struct Lonely {
    hops: Vec<usize>,
    begun: f64,
}
struct Born {
    at: f64,
    top: Text,
    realm: Arc<Realm>,
}
type Asker = Arc<Event>;
type AskerKey = (Option<u64>, Option<Text>);

/// What is left out because it is of a private window
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Left {
    pub pages: usize,
    pub requests: usize,
    pub cookies: usize,
}
/// Of a shown page, but left out, because its tab was at a hidden site when they were understood
#[derive(Clone, Copy, Debug, Default)]
pub struct JustBefore {
    pub events: usize,
    pub scripts: usize,
}
#[derive(Clone, Copy, Debug, Default)]
pub struct Dropped {
    pub bodies: usize,
    pub values: usize,
}

struct State {
    items: Vec<Item>,
    pages: Ordered<Text, Page>,
    visits: Vec<Visit>,
    finished: Vec<usize>,
    late: Vec<usize>,
    ended: HashSet<u32>,
    totals: Vec<Total>,
    scripts: Vec<Script>,
    /// By event, the size of what is kept
    bodies: Ordered<usize, usize>,
    raws: Ordered<usize, Raw>,
    dropped: Dropped,
    body_size: usize,
    raw_size: usize,
    room: Room,
    just_before: JustBefore,
    /// What was not read of an event that is told all the same
    odd: Vec<String>,

    causes: Causes,
    hidden: Hidden,
    places: RealmPlaces,
    /// Pages that show a hidden site now
    veiled: HashSet<Text>,
    /// The place an event happened in
    homes: HashMap<usize, Home>,
    /// Hidden for no other reason than where their tab was
    with_tab: HashSet<usize>,
    /// The page of a request that is left out itself, for the next address the server sends it on to
    hidden_pages: HashMap<usize, Text>,
    private_pages: HashSet<Text>,
    private_sent: HashSet<usize>,
    private_tasks: HashSet<u64>,
    left: Left,

    clock: Option<f64>,
    newest: f64,
    changed: BTreeSet<usize>,
    doubts: Vec<(usize, Asker)>,
    wire: Wire,
    peers: Peers,
    peer_items: Ordered<PeerKey, usize>,
    pauses: Ordered<(Thread, u64), usize>,
    crashes: HashMap<Text, usize>,
    /// Events of API calls by thread and number of their record
    calls: HashMap<(Thread, u64), usize>,

    /// By number of the network service
    sends: HashMap<Option<u64>, usize>,
    by_request: HashMap<Text, usize>,
    expiring: VecDeque<(f64, Text)>,
    /// For cookies
    by_answer: Ordered<Hop, usize>,
    hops: HashMap<usize, usize>,
    /// Request -> the one that the server redirected to it
    before: HashMap<usize, usize>,
    /// Request -> the same one, which the browser had sent already
    sent_before: HashMap<usize, usize>,
    /// Request -> the cookies that came with it, until its page is known
    gave: HashMap<usize, Vec<usize>>,
    unasked: Ordered<usize, Waiting>,
    askers: Ordered<AskerKey, Asker>,
    /// Those that had to make room
    forgotten: Ordered<AskerKey, ()>,
    moves: VecDeque<Asker>,
    /// Requests whose asker came before the kind of thing they ask for
    untyped: HashMap<usize, Asker>,
    /// Requests of the browser process that no page is known for yet
    lonely: VecDeque<Lonely>,
    /// Frames whose document no such request is known for
    unasking: VecDeque<Born>,
    tops: HashMap<Text, Text>,
    process_pages: HashMap<u32, HashSet<Text>>,
    worker_pages: HashMap<Text, Option<Text>>,
}

fn is_own(url: Option<&Text>) -> bool {
    let url = url.map_or(&[][..], Text::bytes);
    ["chrome:", "devtools:", "brave:"].iter().any(|one| url.starts_with(one.as_bytes()))
}
fn is_page(url: &Text) -> bool {
    ["http:", "https:", "file:"].iter().any(|one| url.bytes().starts_with(one.as_bytes()))
}
fn unread_of(event: &Event) -> Option<Text> {
    event.unread.map(|(field, why)| text![field, ": ", why])
}
/// What a request asks for, by its header `sec-fetch-dest`
fn type_of(headers: &Rules) -> Option<Text> {
    let kind = match header(headers, "sec-fetch-dest")?.as_str()? {
        "document" | "iframe" | "frame" => "page",
        "script" | "worker" | "sharedworker" | "serviceworker" => "script",
        "style" => "style",
        "image" => "image",
        "font" => "font",
        "audio" | "video" => "media",
        "empty" => "data",
        _ => return None,
    };
    Some(Text::from(kind))
}
fn is_hidden_by(private: bool, hidden: &Hidden) -> bool {
    private && hidden.has_private()
}

impl State {
    fn problems(&self) -> impl Iterator<Item = String> + '_ {
        let left_out = self.hidden.unread();
        let why = "addresses whose name has letters that are not read here count as hidden";
        self.odd.iter().cloned().chain((left_out > 0).then(|| format!("{left_out} {why}")))
    }
    /// The date of a moment on the recorder's clock, in ms with one digit
    fn at(&self, ms: f64) -> f64 {
        ((ms + self.clock.unwrap_or(0.0)) * 10.0 + 0.5).floor() / 10.0
    }
    fn item(&self, id: usize) -> &Item {
        &self.items[id - 1]
    }
    fn is_held(&self, id: usize) -> bool {
        self.unasked.get(&id).is_some_and(|one| one.is_held)
    }
    fn add(&mut self, mut item: Item, home: Home) -> usize {
        item.id = self.items.len() + 1;
        let id = item.id;
        self.items.push(item);
        self.changed.insert(id);
        self.veil(id, home);
        id
    }
    fn change(&mut self, id: usize, change: impl FnOnce(&mut Item)) {
        if self.item(id).is_veiled() {
            return;
        }
        change(&mut self.items[id - 1]);
        self.changed(id);
    }
    fn changed(&mut self, id: usize) {
        if !self.is_held(id) {
            self.changed.insert(id);
        }
        self.veil(id, Home::None);
        let Some(page) = self.item(id).page.clone() else { return };
        // No cookie has others that came with it.
        for cookie in self.gave.remove(&id).unwrap_or_default() {
            if !self.item(cookie).is_veiled() {
                self.items[cookie - 1].page = Some(page.clone());
                self.changed(cookie);
            }
        }
    }
    fn change_send(&mut self, id: usize, change: impl FnOnce(&mut Send)) {
        self.change(id, |item| {
            if let Some(send) = item.send_mut() {
                change(send);
            }
        });
    }
    fn is_out(&mut self, home: &Home, process: Option<u32>) -> bool {
        let place = self.places.of(home, process);
        self.hidden.is_out(&place)
    }
    fn is_veiled_page(&self, page: Option<&Text>) -> bool {
        page.is_some_and(|page| self.veiled.contains(page))
    }
    /// Leaves an event out if something of it is of a hidden site or a private window.
    fn veil(&mut self, id: usize, home: Home) {
        let item = self.item(id);
        // An agent may have opened a site that was hidden only later.
        let address = match &item.doing {
            Doing::Agent(deed) => deed.value.clone(),
            _ => item.url.clone(),
        };
        let (is_veiled, pid, page) = (item.is_veiled(), item.pid, item.page.clone());
        let has_home = !matches!(home, Home::None);
        if has_home {
            self.homes.insert(id, home.clone());
        }
        if is_veiled || self.hidden.is_empty() {
            return;
        }
        let is_itself = self.hidden.hides(address.as_ref())
            || self.is_out(&home, pid)
            || is_hidden_by(self.private_sent.contains(&id), &self.hidden);
        if !is_itself {
            if !self.is_veiled_page(page.as_ref()) {
                return;
            }
            if let Some(home) = self.homes.get(&id).cloned() {
                self.just_before.events += usize::from(!self.is_out(&home, None));
            }
            self.with_tab.insert(id);
        }
        self.hide(id);
    }
    fn hide(&mut self, id: usize) {
        let item = &mut self.items[id - 1];
        *item = item.veiled();
        self.bodies.remove(&id);
        self.raws.remove(&id);
    }
    /// No record says who asked for it. `first`: what it came with
    fn withhold(&mut self, id: usize, first: Option<usize>) {
        let is_held = self.hidden.has_sites() && !self.item(id).is_veiled();
        self.unasked.set(id, Waiting { is_held, is_alone: first.is_none(), after: Vec::new(), body: 0 });
        if let Some(first) = first.and_then(|first| self.unasked.get_mut(&first)) {
            first.after.push(id);
        }
        if is_held {
            self.changed.insert(id);
        }
    }
    /// Whoever asked is known now, and with that the place of everything that came with it.
    fn is_asked(&mut self, id: usize, home: &Home) {
        let mut all = vec![id];
        while let Some(id) = all.pop() {
            let Some(known) = self.unasked.remove(&id) else { continue };
            all.extend(known.after.iter().rev());
            if known.is_held {
                self.changed.insert(id);
                self.late.push(id);
                // It was hidden while nobody knew who asked, and counted as that. Now it is known to be of a shown
                // page.
                let has_home = !matches!(home, Home::None);
                if self.with_tab.contains(&id) && has_home && !self.is_out(home, None) {
                    self.just_before.events += 1;
                }
            }
            self.veil(id, home.clone());
            self.keep_body(id, known.body);
        }
    }
    fn page_of(&self, frame: Option<&Text>, process: u32) -> Option<Text> {
        if let Some(frame) = frame.filter(|frame| !frame.is_empty()) {
            return Some(self.tops.get(frame).unwrap_or(frame).clone());
        }
        let mut all = self.process_pages.get(&process)?.iter();
        all.next().filter(|_| all.next().is_none()).cloned()
    }
    fn page_of_event(&self, event: &Event) -> Option<Text> {
        let realm = event.at.home.realm();
        let frame = realm.and_then(|realm| realm.frame.as_ref());
        self.page_of(frame, event.at.mark.0).or_else(|| self.page_of_worker(realm))
    }
    fn page_of_worker(&self, realm: Option<&Arc<Realm>>) -> Option<Text> {
        self.worker_pages.get(realm?.worker()?)?.clone()
    }
    /// A request or a cookie that says itself that it is of a private window. No page need be known for that.
    fn add_sent(&mut self, item: Item, is_private: bool, task: Option<Option<u64>>) -> usize {
        if is_private {
            self.private_sent.insert(self.items.len() + 1);
        }
        let id = self.add(item, Home::None);
        if is_private && self.item(id).is_veiled() {
            match task {
                Some(Some(task)) => self.left.requests += usize::from(self.private_tasks.insert(task)),
                Some(None) => {}
                None => self.left.cookies += 1,
            }
        }
        id
    }

    fn record(&mut self, r: &Record, realm: Option<&Arc<Realm>>, now: f64) -> Result<(), Odd> {
        let ms = r.time / 1e6;
        if matches!(r.kind, Kind::StreamBegin | Kind::RealmBegin) {
            let flags = r.whole(Id::Flags).ok().map(|flags| flags.unwrap_or(0));
            self.places.began(r.kind, r.process, flags);
        }
        if r.kind == Kind::RealmBegin {
            // Its fields are of another type than they are written with. What runs there is of an unknown place.
            let realm = realm.ok_or(Odd::Wrong(Id::Url))?;
            self.places.add(&mut self.hidden, r.process, realm, r.time);
        }
        self.newest = self.newest.max(ms);
        match r.kind {
            Kind::PartBegin if self.clock.is_none() => {
                self.clock = r.number(Id::Value)?.map(|date| date - ms).filter(|clock| clock.is_finite());
            }
            Kind::RealmBegin => {
                if let Some(realm) = realm.filter(|realm| realm.frame.is_some()) {
                    self.realm(r.process, realm, ms);
                }
            }
            Kind::RingEnd => self.gone(r.process),
            Kind::AgentDid => {
                let name = r.text(Id::Name)?.cloned().unwrap_or_default();
                if let Some(deed) = deed_of(&name, r.text(Id::Value)?) {
                    let page = self.page_of(r.text(Id::Frame)?, 0);
                    self.add(Item { page, ..Item::new(Doing::Agent(deed), self.at(ms)) }, Home::None);
                }
            }
            Kind::PageClosed => {
                let at = self.at(ms);
                let page = self.page_of(r.text(Id::Frame)?, 0);
                if let Some(page) = page.and_then(|page| self.pages.get_mut(&page)) {
                    page.closed = Some(at);
                }
            }
            Kind::ProcessGone => {
                let (result, code) = (r.whole(Id::Result)?, r.whole(Id::Value)?.ok_or(Odd::Wrong(Id::Value))?);
                self.crash(r.process, how_it_ended(result, code), self.at(ms));
            }
            Kind::NetworkRequest | Kind::NetworkResponse | Kind::NetworkData | Kind::NetworkEnd | Kind::SocketData => {
                self.network(r, now)?;
            }
            _ => {}
        }
        Ok(())
    }

    fn realm(&mut self, process: u32, realm: &Arc<Realm>, ms: f64) {
        let (Some(frame), Some(top)) = (realm.frame.clone(), realm.top().cloned()) else { return };
        let url = realm.url.clone().unwrap_or_default();
        self.tops.insert(frame.clone(), top.clone());
        let is_private = self.places.is_private(process);
        // Every document of a private window is private, also an empty one, and it stays so.
        if is_private {
            self.private_pages.insert(top.clone());
            if self.hidden.has_private() {
                self.veiled.insert(top.clone());
            }
        }
        let is_document = frame == top && is_page(&url);
        if is_document && realm.world.is_none_or(|world| world == 0) {
            if self.hidden.hides(Some(&url)) || is_hidden_by(is_private, &self.hidden) {
                self.veiled.insert(top.clone());
                self.pages.remove(&top);
            } else {
                self.veiled.remove(&top);
            }
        }
        if self.veiled.contains(&top) || is_own(Some(&url)) {
            return;
        }
        self.process_pages.entry(process).or_default().insert(top.clone());
        // Isolated worlds of extensions come later and are not a new visit.
        let is_visit = realm.world.is_none_or(|world| world == 0);
        if is_document {
            let (since, page) = (self.at(ms), top.clone());
            if is_visit {
                self.back_again(&top);
                self.visits.push(Visit { page: page.clone(), url: url.clone(), since, process, is_private });
            }
            let since = self.pages.get(&top).filter(|_| !is_visit).map_or(since, |known| known.since);
            self.pages.set(top.clone(), Page { id: page, url: url.clone(), process, since, is_private, closed: None });
        }
        // The document of a frame is asked for before the frame can say anything. Two processes write these records,
        // so that of the frame can come first all the same.
        let born = Born { at: ms, top, realm: realm.clone() };
        if let Some(asked) = self.lonely.iter().position(|request| self.is_document_of(request, &born)) {
            if let Some(request) = self.lonely.remove(asked) {
                self.is_document(&request, &born);
            }
        } else if is_visit && is_page(&url) {
            self.unasking.push_back(born);
            if self.unasking.len() > KEPT_LONELY {
                self.unasking.pop_front();
            }
        }
    }
    fn is_document_of(&self, request: &Lonely, born: &Born) -> bool {
        let last = request.hops.last().and_then(|last| self.item(*last).url.as_ref());
        is_same(last, born.realm.url.as_ref()) && born.at >= request.begun && born.at < request.begun + DOCUMENT_TIME
    }
    fn is_document(&mut self, request: &Lonely, born: &Born) {
        self.is_asked(request.hops[0], &Home::Known(born.realm.clone()));
        for hop in &request.hops {
            self.change(*hop, |item| (item.page, item.is_own) = (Some(born.top.clone()), false));
        }
    }
    /// The same for a request that came after its frame
    fn find_document(&mut self, request: Lonely) {
        let born = self.unasking.iter().position(|born| self.is_document_of(&request, born));
        match born.and_then(|born| self.unasking.remove(born)) {
            Some(born) => self.is_document(&request, &born),
            None => self.lonely.push_back(request),
        }
    }

    /// A server names the next address in its answer, and a browser the last one in what it asks.
    fn headers(&mut self, text: Option<&Text>) -> Rules {
        let all = lines(text).into_iter();
        let one = |(name, value): (Text, Text)| {
            let hides = |address: &Text| Ok::<_, std::convert::Infallible>(self.hidden.hides(Some(address)));
            let shown = readdressed(&value, hides);
            (name, shown.unwrap_or(value))
        };
        all.map(one).collect()
    }
    fn network(&mut self, r: &Record, now: f64) -> Result<(), Odd> {
        let ms = r.time / 1e6;
        let task = r.whole(Id::Task)?;
        let known = self.sends.get(&task).copied();
        let text = |id| r.text(id).map(Option::<&Text>::cloned);
        let flags = r.whole(Id::Flags)?;
        match (r.kind, known) {
            (Kind::NetworkRequest, _) if r.has(Id::Url) => {
                let url = text(Id::Url)?.ok_or(Odd::Wrong(Id::Url))?;
                let (method, request) = (text(Id::Method)?, text(Id::Request)?);
                let process = r.whole(Id::Process)?;
                self.request(task, known, ms, [Some(url), method, request], process, flags.unwrap_or(0) & 1 > 0);
            }
            (Kind::NetworkRequest, Some(id)) => {
                let headers = self.headers(r.text(Id::Headers)?);
                let (method, kind) = (text(Id::Method)?, type_of(&headers));
                self.change(id, |item| {
                    item.is_own &= kind.is_none() && item.page.is_none() && item.stack.raw.is_empty();
                    if let Some(send) = item.send_mut() {
                        let is_socket = |one: &Text| one.is("WebSocket") || one.is("WebTransport");
                        if send.wanted.is_none() && !send.method.as_ref().is_some_and(is_socket) {
                            send.method = method;
                        }
                        (send.sent_headers, send.kind) = (Some(headers), kind.clone());
                    }
                });
                let asker = self.untyped.remove(&id).filter(|_| kind.is_some());
                let asker = asker.filter(|asker| !matches!(&asker.what, What::Request { style: Some(_), .. }));
                if let Some(asker) = asker {
                    let stack = self.item(id).stack.clone();
                    if self.measured(kind.as_ref(), &stack) {
                        self.who_asked(id, &asker, &stack);
                    }
                }
            }
            (Kind::NetworkResponse, Some(id)) if !r.has(Id::Encoding) => {
                let headers = self.headers(r.text(Id::Headers)?);
                let (status, at) = (r.whole(Id::Result)?, self.at(ms));
                self.change(id, |item| {
                    let waited = (at - item.at).max(0.0);
                    if let Some(send) = item.send_mut() {
                        (send.status, send.waited, send.headers) = (status, Some(waited), Some(headers));
                        send.is_cached = flags.is_some_and(|flags| flags != 0);
                    }
                });
            }
            (Kind::NetworkData, Some(id)) if flags.is_some_and(|flags| flags != 0) => {
                let size = r.bytes(Id::Value)?.ok_or(Odd::Wrong(Id::Value))?.len() as f64;
                if let Some(send) = self.items[id - 1].send_mut() {
                    send.sent += size;
                }
            }
            (Kind::SocketData, Some(id)) => {
                let size = r.bytes(Id::Value)?.ok_or(Odd::Wrong(Id::Value))?.len() as f64;
                let is_sent = flags.unwrap_or(0) & 1 > 0;
                self.change_send(id, |send| *(if is_sent { &mut send.sent } else { &mut send.received }) += size);
            }
            _ => {}
        }
        if let Some(done) = self.wire.feed(r)? {
            self.finished(done, self.at(ms), false, now);
        }
        Ok(())
    }
    /// A request starts, or is sent on to another address.
    fn request(
        &mut self,
        task: Option<u64>,
        before: Option<usize>,
        ms: f64,
        names: [Option<Text>; 3],
        process: Option<u64>,
        is_private: bool,
    ) {
        let [url, method, request] = names;
        let url = url.unwrap_or_default();
        if let Some(before) = before {
            let shown = if self.hidden.hides(Some(&url)) { Text::from(HIDDEN) } else { url.clone() };
            self.change_send(before, |send| send.redirected = Some(shown));
        }
        let begins = |word: &str| url.bytes().starts_with(word.as_bytes());
        let is_transport = method.as_ref().is_some_and(|method| method.is("WebTransport"));
        let is_socket = begins("ws:") || begins("wss:") || is_transport;
        let usual = if is_socket { "WebSocket" } else { "GET" };
        let doing = Send { method: Some(method.unwrap_or_else(|| Text::from(usual))), ..Send::default() };
        let why = match before.map(|before| self.item(before)) {
            None => Step::gap("no script initiator: parser, browser or user"),
            Some(before) if before.is_veiled() => Step::hidden(),
            Some(before) => Step::by("the server redirected here", Who::server(before.url.clone())),
        };
        let item = Item {
            page: before.and_then(|before| self.item(before).page.as_ref().or(self.hidden_pages.get(&before)).cloned()),
            pid: process.filter(|process| *process != 0).map(|process| process as u32),
            url: Some(url.clone()),
            why: vec![why].into(),
            ..Item::new(Doing::Send(Box::new(doing)), self.at(ms))
        };
        let id = self.add_sent(item, is_private, Some(task));
        self.sends.insert(task, id);
        let hop = before.and_then(|before| self.hops.get(&before)).map_or(0, |hop| hop + 1);
        self.hops.insert(id, hop);
        self.by_answer.set((task.unwrap_or(0), hop), id);
        if self.by_answer.count() > KEPT_ANSWERS {
            self.by_answer.shift();
        }
        if let Some(before) = before {
            self.redirected(before, id);
        }
        if let Some(request) = &request {
            if let Some(same) = self.by_request.insert(request.clone(), id).filter(|same| Some(*same) != before) {
                if self.item(same).pid == self.item(id).pid {
                    self.sent_before.insert(id, same);
                }
            }
        }
        if before.is_none() {
            self.find_asker(id, (process, request), &url, ms, [is_socket, is_transport]);
        }
    }
    fn redirected(&mut self, before: usize, id: usize) {
        self.before.insert(id, before);
        if let Some(lonely) = self.lonely.iter().position(|one| one.hops.last() == Some(&before)) {
            self.lonely[lonely].hops.push(id);
            // It keeps its place in the row when no frame is known for it.
            let born = self.unasking.iter().position(|born| self.is_document_of(&self.lonely[lonely], born));
            if let Some(born) = born.and_then(|born| self.unasking.remove(born)) {
                if let Some(request) = self.lonely.remove(lonely) {
                    self.is_document(&request, &born);
                }
            }
        }
        if self.unasked.has(&before) {
            self.withhold(id, Some(before));
        } else {
            let home = self.homes.get(&before).cloned().unwrap_or_default();
            self.veil(id, home);
        }
    }
    fn find_asker(&mut self, id: usize, key: AskerKey, url: &Text, ms: f64, [is_socket, is_transport]: [bool; 2]) {
        let is_near = |one: &Asker| match &one.what {
            What::Request { address, .. } => {
                without_hash(address) == without_hash(url) && (one.at.time - ms).abs() < MOVE_TIME
            }
            _ => false,
        };
        // It stays: the browser can send the same request again. A socket is sent once, and others are looked for by
        // their address.
        let mut asker = if is_socket { self.askers.remove(&key) } else { self.askers.get(&key).cloned() };
        let has_process = key.0.is_some_and(|process| process != 0);
        if asker.is_none() && is_socket {
            // The network service does not know which page process a WebTransport connection is for.
            let is_from = |one: &AskerKey| match is_transport {
                true => one.1.as_ref().is_some_and(|request| request.bytes().starts_with(b"webtransport ")),
                false => one.0 == key.0,
            };
            let found = self.askers.iter().find(|(key, one)| is_from(key) && is_near(one)).map(|(key, _)| key.clone());
            asker = found.and_then(|found| self.askers.remove(&found));
        } else if asker.is_none() && !has_process {
            asker = self.moves.iter().position(is_near).and_then(|n| self.moves.remove(n));
        }
        if let Some(asker) = asker {
            self.asked(id, &asker);
            return;
        }
        self.withhold(id, None);
        if self.items[id - 1].is_veiled() {
            // Nothing of it is told, but its place in the lists is the same.
        } else if self.forgotten.has(&key) {
            self.items[id - 1].why = vec![Step::gap("its script asked too long ago to be known here")].into();
        }
        if has_process || is_socket {
            let page = self.page_of(None, key.0.unwrap_or(0) as u32);
            let item = &mut self.items[id - 1];
            if item.is_veiled() {
                self.hidden_pages.extend(page.map(|page| (id, page)));
            } else {
                item.page = page;
            }
            if let Some(send) = item.send_mut().filter(|_| is_socket) {
                send.wanted = Some(without_hash(url));
            }
            return;
        }
        // The browser asks for documents, but also for itself: updates, lists, its start page.
        self.items[id - 1].is_own = true;
        self.find_document(Lonely { hops: vec![id], begun: ms });
        if self.lonely.len() > KEPT_LONELY {
            self.lonely.pop_front();
        }
    }

    fn asked(&mut self, id: usize, asker: &Asker) {
        let What::Request { target, style, .. } = &asker.what else { return };
        self.is_asked(id, &asker.at.home);
        self.veil(id, asker.at.home.clone());
        let (realm, pid) = (asker.at.home.realm(), asker.at.mark.0);
        let frame = target.as_ref().or(realm.and_then(|realm| realm.frame.as_ref()));
        let page = self.page_of(frame, pid).or_else(|| self.page_of_worker(realm));
        let has_stack = !asker.stack.raw.is_empty();
        let names_somebody = has_stack || style.is_some_and(|style| style.sure != 0);
        let worker = realm.and_then(|realm| realm.worker()).cloned();
        if names_somebody && !self.item(id).is_veiled() {
            self.set_who_asked(id, asker, &asker.stack);
        }
        self.change(id, |item| {
            (item.is_own, item.page, item.pid, item.task) = (false, page, Some(pid), asker.cause);
            item.worker = worker.or(item.worker.take());
            item.world = asker.at.world.clone().or(item.world.take());
            if let Some(send) = item.send_mut() {
                (send.wanted, send.asked) = (None, Some(asker.at.mark));
            }
        });
        if has_stack && self.item(id).send().is_none_or(|send| send.kind.is_none()) {
            self.untyped.insert(id, asker.clone());
        }
        self.doubt(id, asker);
    }
    /// Whether a request names a line that perhaps only measured the page
    fn measured(&self, kind: Option<&Text>, stack: &Callers) -> bool {
        after_style(kind, stack, None, |who| self.loads(who)).is_some()
    }
    fn loads(&self, who: &Who) -> bool {
        let near = who.script.and_then(|script| self.near(script, who.line, who.column, LOAD_NEAR));
        near.is_some_and(|near| loads_itself(&near))
    }
    fn who_asked(&mut self, id: usize, asker: &Asker, stack: &Callers) {
        self.set_who_asked(id, asker, stack);
        self.change(id, |_| {});
    }
    fn set_who_asked(&mut self, id: usize, asker: &Asker, stack: &Callers) {
        let What::Request { style, .. } = &asker.what else { return };
        let kind = self.item(id).send().and_then(|send| send.kind.clone());
        let (stack, why) = match after_style(kind.as_ref(), stack, *style, |who| self.loads(who)) {
            Some(late) => {
                let behind = self.why_event(asker);
                (late.stack, Why { own: late.why.into(), callers: None, has_more_callers: false, behind })
            }
            None => (stack.clone(), self.why_asked(asker)),
        };
        let item = &mut self.items[id - 1];
        item.who = stack.named.first().cloned();
        (item.stack, item.why) = (stack, why);
    }
    /// What started the code an event came from, from the inside out
    fn why_event(&mut self, event: &Event) -> Arc<[Step]> {
        if let What::Message { from: Some(sender), .. } = &event.what {
            let called = sender.stack.raw.iter().skip(1).map(|who| Step::by("called from", who.clone()));
            let mut all: Vec<Step> = called.collect();
            all.extend_from_slice(&self.causes.why((sender.mark.0, sender.mark.1), sender.cause));
            return all.into();
        }
        let is_first = matches!(event.what, What::Run { is_first: true, .. });
        match event.cause {
            Some((_, cause)) if is_first && cause.is_none_or(|cause| cause == 0) => Arc::new([]),
            Some((at, cause)) => self.causes.why(at, cause),
            None => Arc::new([]),
        }
    }
    fn why_asked(&mut self, event: &Event) -> Why {
        let first = event.stack.named.first().map(|who| Step::by("a script asked for it", who.clone()));
        let callers = Some(event.stack.named.clone());
        Why { own: first.into_iter().collect(), callers, has_more_callers: false, behind: self.why_event(event) }
    }
    /// An event the way it is shown: with what happened, who did it, and everything that led to it
    fn why_told(&mut self, event: &Event) -> Why {
        let behind = self.why_event(event);
        let did = match &event.what {
            What::Run { .. } => return Why { behind, ..Why::default() },
            What::Wasm(call) if call.is_into => text!["a script called into WASM: ", call.name],
            What::Wasm(call) => text!["WASM called out to JavaScript: ", call.name],
            What::Message { name, from: None, .. } => text!["a script sent a message with ", name],
            What::Message { .. } => Text::from("a message arrived"),
            What::Store(store, _) => text!["a script used ", store.api.clone().unwrap_or_default()],
            What::Take(take) if take.how.starts_with("was") => {
                text![take.name, " ", take.how, "; a script had asked"]
            }
            What::Take(take) => text!["a script ", take.how, " ", take.name],
            _ => Text::default(),
        };
        let mut own = vec![Step { what: Some(did), gap: None, who: event.who.clone() }];
        if let What::Message { from: Some(from), .. } = &event.what {
            own.push(Step::by("sent by", from.who.clone().unwrap_or_else(|| Who::server(from.url.clone()))));
        }
        let (callers, has_more_callers) = (Some(event.stack.raw.clone()), event.has_more_callers);
        Why { own: own.into(), callers, has_more_callers, behind }
    }
    /// The sender of a message can be a process whose records arrive a moment later. Such a chain is looked at once
    /// more.
    fn doubt(&mut self, id: usize, event: &Arc<Event>) {
        let Why { own, behind, .. } = &self.item(id).why;
        let is_open = |step: &Step| step.gap.as_ref().is_some_and(|gap| gap.bytes().starts_with(b"who sent"));
        if own.iter().chain(&**behind).any(is_open) {
            self.doubts.push((id, event.clone()));
        }
    }
    fn settle(&mut self, id: usize, event: &Arc<Event>) {
        if self.item(id).is_veiled() {
            return;
        }
        if self.item(id).send().is_some() {
            self.who_asked(id, event, &event.stack);
        } else {
            let why = self.why_told(event);
            self.change(id, |item| item.why = why);
        }
    }

    fn finished(&mut self, done: Finished, at: f64, is_unfinished: bool, now: f64) {
        let Some(id) = self.sends.remove(&done.task) else { return };
        self.finished.push(id);
        if let Some(why) = done.unread.as_ref().filter(|_| !self.item(id).is_veiled()) {
            self.items[id - 1].unread = Some(text!["body: ", why]);
            if self.odd.len() < MOST_ODD {
                self.odd.push(format!("the body of event {id} was not read: {}", String::from_utf8_lossy(why.bytes())));
            }
        }
        let error = (done.error != 0).then(|| match net_errors::name_of(done.error) {
            Some(name) => text!["net::ERR_", name],
            None => text!["net error -", done.error],
        });
        self.change(id, |item| {
            let took = (at - item.at).max(0.0);
            let Some(send) = item.send_mut() else { return };
            (send.is_done, send.took, send.error, send.is_unfinished) = (true, Some(took), error, is_unfinished);
            send.status = done.refused.or(send.status);
            match &done.socket {
                Some((messages, _, closed)) => (send.messages, send.closed) = (Some(*messages), closed.clone()),
                None => {
                    send.received = done.received as f64;
                    (send.is_cut, send.missing) = (!done.is_whole, done.missing.filter(|_| !done.is_whole));
                }
            }
        });
        if let Some(request) = done.id {
            self.expiring.push_back((now + FORGET, request));
        }
        let last = done.uploads.len().wrapping_sub(1);
        let upload = |hop: usize| if done.uploads.get(hop) == Some(&false) { 0 } else { done.sent };
        let size = done.received + upload(last) + done.socket.as_ref().map_or(0, |(_, size, _)| *size);
        self.body_of(id, size);
        let mut hop = Some(id);
        for n in (0..done.uploads.len()).rev() {
            let Some(here) = hop else { break };
            if here != id {
                self.body_of(here, upload(n));
            }
            if done.uploads[n] && done.socket.is_none() {
                self.change_send(here, |send| send.sent = done.sent as f64);
            }
            if done.uploads[n] && !done.is_sent_whole {
                self.change_send(here, |send| send.is_sent_cut = true);
            }
            hop = self.before.get(&here).copied();
        }
    }
    fn body_of(&mut self, id: usize, size: usize) {
        match self.unasked.get_mut(&id) {
            Some(waiting) if waiting.is_held => waiting.body = size,
            _ => self.keep_body(id, size),
        }
    }
    // The oldest bodies go first. The recording still has them.
    fn keep_body(&mut self, id: usize, size: usize) {
        if size == 0 || self.item(id).is_veiled() {
            return;
        }
        self.body_size = (self.body_size + size).saturating_sub(self.bodies.get(&id).copied().unwrap_or(0));
        self.bodies.set(id, size);
        while self.body_size > self.room.bodies && self.bodies.first().is_some_and(|old| *old != id) {
            let Some((_, size)) = self.bodies.shift() else { break };
            self.dropped.bodies += 1;
            self.body_size = self.body_size.saturating_sub(size);
        }
    }
    // The oldest values go first, like bodies.
    fn keep_raw(&mut self, id: usize, raw: Option<Raw>) {
        let Some(raw) = raw.filter(|_| !self.item(id).is_veiled()) else { return };
        let size_of =
            |raw: &Raw| raw.value.as_ref().map_or(8, Value::size) + raw.args.iter().map(Value::size).sum::<usize>();
        self.raw_size += size_of(&raw);
        self.raws.set(id, raw);
        while self.raw_size > self.room.values && self.raws.first().is_some_and(|old| *old != id) {
            let Some((_, raw)) = self.raws.shift() else { break };
            self.dropped.values += 1;
            self.raw_size = self.raw_size.saturating_sub(size_of(&raw));
        }
    }

    fn event(&mut self, event: Event) {
        let realm = event.at.home.realm().cloned();
        let url = match &event.what {
            What::Store(store, served) if store.by == By::Server => served.url.clone(),
            _ => realm.as_ref().and_then(|realm| realm.url.clone()),
        };
        if is_own(url.as_ref()) {
            return;
        }
        let at = self.at(event.at.time);
        let Event { at: place, .. } = &event;
        let pid = place.mark.0;
        let doing = match &event.what {
            What::Request { .. } => return self.ask(Arc::new(event)),
            What::Peer { .. } => return self.peer(&event),
            What::Pause(pause) => Doing::Pause { pause: pause.clone(), is_over: false },
            What::GoesOn(key) => {
                if let Some(id) = self.pauses.remove(key) {
                    self.goes_on(id);
                }
                return;
            }
            What::Count { .. } => return self.count(&event),
            What::Later { of, n } => {
                let id = self.calls.get(&((of.0, of.1), of.2.to_bits())).copied();
                if let Some(id) = id {
                    let n = *n;
                    self.change(id, |item| {
                        item.again = Some(Again { n: item.again.map_or(0.0, |again| again.n) + n, until: at });
                    });
                }
                return;
            }
            What::Store(store, _) if store.by == By::Server => return self.server_cookie(&event),
            What::Store(store, _) => Doing::Store { store: store.clone(), from: None },
            What::Take(take) => Doing::Take(take.clone()),
            What::Run { count, ms, .. } => Doing::Run { count: *count, ms: *ms },
            What::Message { name, value, from } => {
                Doing::Message { name: name.clone(), value: value.clone(), from: from.clone() }
            }
            What::Wasm(call) => Doing::Wasm(call.clone()),
        };
        let stack = match (&event.what, &event.who) {
            (What::Run { .. }, Some(who)) => Callers { raw: Arc::new([who.clone()]), named: Arc::new([who.clone()]) },
            _ => event.stack.clone(),
        };
        let is_pause = matches!(event.what, What::Pause(_));
        let why = if is_pause { self.why_asked(&event) } else { self.why_told(&event) };
        let who = if is_pause { stack.named.first().cloned() } else { event.who.clone() };
        let (home, mark) = (place.home.clone(), place.mark);
        let item = Item {
            page: self.page_of_event(&event),
            pid: Some(pid),
            url: url.filter(|_| !is_pause),
            worker: realm.as_ref().and_then(|realm| realm.worker()).filter(|_| !is_pause).cloned(),
            world: place.world.clone().filter(|_| !is_pause),
            mark: (!is_pause).then_some(mark),
            task: event.cause.filter(|_| !is_pause),
            who,
            stack,
            has_more_callers: event.has_more_callers,
            why,
            unread: unread_of(&event),
            ..Item::new(doing, at)
        };
        let id = self.add(item, home);
        if let What::Pause(pause) = &event.what {
            self.pauses.set(pause.key, id);
            return;
        }
        // What a hidden frame said is told nowhere.
        let sender = match &event.what {
            What::Message { from: Some(from), .. } => from.home.clone(),
            _ => Home::None,
        };
        self.veil(id, sender);
        if let What::Take(take) = &event.what {
            if take.count.is_some_and(|count| count != 0.0) {
                self.calls.insert(((mark.0, mark.1), mark.2.to_bits()), id);
            }
        }
        let mut event = event;
        let raw = event.raw.take();
        self.keep_raw(id, raw);
        self.doubt(id, &Arc::new(event));
    }
    fn goes_on(&mut self, id: usize) {
        self.change(id, |item| match &mut item.doing {
            Doing::Pause { is_over, .. } => *is_over = true,
            Doing::Crash(crash) => crash.is_over = true,
            _ => {}
        });
    }
    fn count(&mut self, event: &Event) {
        let What::Count { counted, n, since } = &event.what else { return };
        let realm = event.at.home.realm().cloned();
        let (page, pid) = (self.page_of_event(event), event.at.mark.0);
        let worker = realm.as_ref().and_then(|realm| realm.worker());
        let is_hidden = self.is_veiled_page(page.as_ref()) || self.hidden.hides(worker);
        if is_hidden || self.is_out(&event.at.home, Some(pid)) {
            return;
        }
        self.totals.push(Total {
            name: counted.name.clone(),
            group: counted.group,
            n: *n,
            at: self.at(event.at.time),
            since: since.map(|since| self.at(since)),
            page,
            url: realm.as_ref().and_then(|realm| realm.url.clone()),
            pid,
            worker: worker.cloned(),
            world: event.at.world.clone(),
        });
    }
    /// What a server's answer, or somebody nobody saw, did to a cookie
    fn server_cookie(&mut self, event: &Event) {
        let What::Store(store, served) = &event.what else { return };
        let of = served.request.as_ref().and_then(|request| self.by_request.get(request)).copied();
        let of = of.or_else(|| self.by_answer.get(&served.answer?).copied());
        let url = of.and_then(|of| self.item(of).url.clone());
        let why = match of {
            Some(_) => Step::by("a server sent it with its answer", Who::server(url.clone())),
            None => Step::gap(served.unsure.unwrap_or(Unnamed::Request).said()),
        };
        let mut store = store.clone();
        if served.unsure == Some(Unnamed::Writer) {
            store.by = By::Unknown;
        }
        let item = Item {
            page: match of {
                Some(of) => self.item(of).page.clone(),
                None => self.page_of(None, event.at.mark.0),
            },
            why: vec![why].into(),
            unread: unread_of(event),
            ..Item::new(Doing::Store { store, from: url.or(served.url.clone()) }, self.at(event.at.time))
        };
        let id = self.add_sent(item, served.is_private, None);
        if of.is_some_and(|of| self.item(of).is_veiled()) || self.hidden.hides(served.url.as_ref()) {
            self.hide(id);
        }
        if of.is_none_or(|of| self.unasked.has(&of)) {
            self.withhold(id, of);
        }
        if let Some(of) = of.filter(|of| self.item(*of).page.is_none()) {
            self.gave.entry(of).or_default().push(id);
        }
    }

    /// A page process ended although nobody asked it to. What it did last is where to look.
    fn crash(&mut self, pid: u32, ending: Ending, at: f64) {
        let last = self.items.iter().rfind(|one| one.pid == Some(pid) && !self.is_held(one.id));
        let Some(page) = self.page_of(None, pid).or_else(|| last.and_then(|last| last.page.clone())) else {
            return; // It never showed a page.
        };
        let is_part = self.pages.get(&page).is_none_or(|known| known.process != pid);
        let crash = Crash { ending, is_part, is_over: false, last: None, maybe_later: 0 };
        let item = Item { page: Some(page.clone()), pid: Some(pid), ..Item::new(Doing::Crash(crash), at) };
        let id = self.add(item, Home::None);
        self.crashes.insert(page, id);
        self.last_deed(id);
    }
    fn last_deed(&mut self, id: usize) {
        let pid = self.item(id).pid;
        if self.item(id).is_veiled() {
            return;
        }
        let is_mine = |one: &&Item| {
            one.pid == pid && pid.is_some() && !matches!(one.doing, Doing::Crash(_)) && !self.is_held(one.id)
        };
        let all: Vec<&Item> = self.items.iter().filter(is_mine).collect();
        // That a script ran is written when it has ended, so after everything it did. It says nothing about the end.
        let did: Vec<&Item> = all.iter().filter(|one| !matches!(one.doing, Doing::Run { .. })).copied().collect();
        let deeds = if did.is_empty() { all } else { did };
        // Threads are read one after the other, so the time counts and not the order here.
        fn latest<'a>(all: impl Iterator<Item = &'a Item>) -> Option<&'a Item> {
            all.reduce(|a, b| if a.at > b.at { a } else { b })
        }
        // Brave's own scripts and extensions also run in the page, often last. Where the site was matters more.
        let of_page = deeds.iter().copied().filter(|one| one.world.is_none());
        let Some(last) = latest(of_page).or_else(|| latest(deeds.iter().copied())) else {
            return self.change(id, |item| item.why = vec![Step::gap("it had done nothing that is recorded")].into());
        };
        // Of what is done again and again only the number is written, about once a second: which of them was last is
        // not known.
        let maybe = deeds.iter().filter(|one| {
            let is_alike = one.id != last.id && one.world.is_none() == last.world.is_none();
            is_alike && one.again.is_some_and(|again| again.until >= last.at)
        });
        let (maybe, last) = (maybe.count(), last.clone());
        self.change(id, |item| {
            if let Doing::Crash(crash) = &mut item.doing {
                (crash.last, crash.maybe_later) = (Some(last.id), maybe);
            }
            (item.who, item.stack, item.why) = (last.who, last.stack, last.why);
        });
    }
    fn back_again(&mut self, page: &Text) {
        if let Some(id) = self.crashes.remove(page) {
            self.goes_on(id);
        }
    }
    fn gone(&mut self, process: u32) {
        // The rest of what it did is read when it is gone, which can be after the news of its end.
        let mut crashes: Vec<usize> = self.crashes.values().copied().collect();
        crashes.sort_unstable();
        for id in crashes.into_iter().filter(|id| self.item(*id).pid == Some(process)).collect::<Vec<_>>() {
            self.last_deed(id);
        }
        self.ended.insert(process);
        let paused = self.pauses.iter().filter(|(_, id)| self.item(**id).pid == Some(process));
        for (key, id) in paused.map(|(key, id)| (*key, *id)).collect::<Vec<_>>() {
            self.pauses.remove(&key);
            self.goes_on(id);
        }
    }

    fn peer(&mut self, event: &Event) {
        let What::Peer { channel, said } = &event.what else { return };
        let key = (event.at.mark.0, *channel);
        let (talk, size, is_new) = self.peers.add(key, said);
        let send = Send {
            method: Some(Text::from("WebRTC")),
            kind: Some(Text::from(if talk.is_setup { "connection" } else { "data channel" })),
            sent: talk.sent,
            received: talk.received,
            messages: Some(talk.messages),
            talk: Some(talk.clone()),
            ..Send::default()
        };
        if is_new {
            let item = Item {
                page: self.page_of_event(event),
                pid: Some(event.at.mark.0),
                url: Some(talk.url.clone()),
                who: event.stack.named.first().cloned(),
                stack: event.stack.clone(),
                why: self.why_asked(event),
                ..Item::new(Doing::Send(Box::new(send.clone())), self.at(event.at.time))
            };
            let id = self.add(item, event.at.home.clone());
            self.peer_items.set(key, id);
        }
        let Some(id) = self.peer_items.get(&key).copied() else { return };
        self.change(id, |item| item.doing = Doing::Send(Box::new(send)));
        self.keep_body(id, size);
    }

    /// A page asked for something.
    fn ask(&mut self, asker: Asker) {
        let What::Request { request, address, .. } = &asker.what else { return };
        let pid = asker.at.mark.0;
        let Some(request) = request else {
            let lonely = self.lonely.iter().position(|one| {
                let url = self.item(one.hops[0]).url.as_ref();
                is_same(url, Some(address)) && (one.begun - asker.at.time).abs() < MOVE_TIME
            });
            let frame = asker.at.home.realm().and_then(|realm| realm.frame.as_ref());
            self.worker_pages.insert(address.clone(), self.page_of(frame, pid));
            if let Some(lonely) = lonely.and_then(|n| self.lonely.remove(n)) {
                self.asked(lonely.hops[0], &asker);
                return;
            }
            self.moves.push_back(asker);
            if self.moves.len() > KEPT_LONELY {
                self.moves.pop_front();
            }
            return;
        };
        let known = self.by_request.get(request).copied();
        let mut next = known;
        while let Some(id) = next {
            self.asked(id, &asker);
            next = self.sent_before.get(&id).copied();
        }
        let begins = |text: &Text, word: &str| text.bytes().starts_with(word.as_bytes());
        let is_transport = begins(request, "webtransport ");
        let is_socket = is_transport || ["ws:", "wss:", "webtransport "].iter().any(|word| begins(address, word));
        if known.is_none() && is_socket {
            let wanted = without_hash(address);
            let fits = |id: &usize| {
                let item = self.item(*id);
                let is_it = |send: &Send| {
                    let is_transport = send.method.as_ref().is_some_and(|method| method.is("WebTransport"));
                    send.wanted.as_ref() == Some(&wanted) && (item.pid == Some(pid) || is_transport)
                };
                *id + NEAR > self.items.len() && item.send().is_some_and(is_it)
            };
            let socket = self.unasked.iter().map(|(id, _)| *id).find(fits);
            if let Some(socket) = socket {
                self.asked(socket, &asker);
                return;
            }
        }
        let key = (Some(u64::from(pid)), Some(request.clone()));
        self.askers.remove(&key); // The newest stands last
        self.askers.set(key, asker.clone());
        // Answers from a page's own memory never reach the network, so their askers wait for nothing.
        if self.askers.count() <= KEPT_ASKERS {
            return;
        }
        if let Some((oldest, _)) = self.askers.shift() {
            self.forgotten.set(oldest, ());
            if self.forgotten.count() > KEPT_FORGOTTEN {
                self.forgotten.shift();
            }
        }
    }
}

impl Host for State {
    fn seen(&mut self, r: &Record, realm: Option<&Arc<Realm>>, now: f64) -> Result<(), Odd> {
        self.record(r, realm, now)
    }
    fn keep(&mut self, script: Compiled, event: &Event) -> usize {
        let Compiled { url, kind, is_inline, source, line, column, has_failed } = script;
        let (id, home, pid) = (self.scripts.len(), &event.at.home, event.at.mark.0);
        let realm = home.realm();
        let page = self.page_of(realm.and_then(|realm| realm.frame.as_ref()), pid);
        let at = self.at(event.at.time);
        // It keeps its number.
        let is_itself = self.hidden.hides(Some(&url)) || self.is_out(home, Some(pid));
        if is_itself || self.is_veiled_page(page.as_ref()) {
            self.just_before.scripts += usize::from(!is_itself);
            self.scripts.push(Script { id, kind, at, is_veiled: true, ..Script::default() });
            return id;
        }
        let (maker, world) = (event.stack.raw.first().cloned(), event.at.world.clone());
        let source = source.or_else(|| Some(Value::Text(Text::default())));
        let lines = OnceLock::new();
        self.scripts.push(Script {
            id,
            url,
            kind,
            source,
            line,
            column,
            is_inline,
            page,
            at,
            maker,
            has_failed,
            world,
            is_veiled: false,
            lines,
        });
        id
    }
    fn near(&self, script: usize, line: u32, column: u32, most: (usize, usize)) -> Option<[String; 2]> {
        let script = self.scripts.get(script)?;
        let Some(Value::Text(source)) = &script.source else { return None };
        let begun = (script.line.unwrap_or(0) as u32, script.column.unwrap_or(0) as u32);
        script.lines.get_or_init(|| Lines::new(source)).around(source, begun, (line, column), most)
    }
    fn hides(&mut self, url: Option<&Text>, home: &Home, process: u32) -> bool {
        if self.hidden.is_empty() {
            return false;
        }
        let page = self.page_of(home.realm().and_then(|realm| realm.frame.as_ref()), process);
        self.hidden.hides(url) || self.is_out(home, Some(process)) || self.is_veiled_page(page.as_ref())
    }
    fn causes(&mut self) -> &mut Causes {
        &mut self.causes
    }
    fn date(&self, ms: f64) -> f64 {
        self.at(ms)
    }
}

pub struct Session {
    ahead: Ahead,
    engine: EngineItems,
    state: State,
    /// Everything wrong with a recording that is over
    ending: Option<Vec<String>>,
}
impl Session {
    /// Of `hidden` sites only the places in the list remain, empty, so that the numbers of events stay the same for
    /// everybody. So it is with private windows if `hides_private`, as it must be for agents. `unpack` unpacks answers.
    pub fn new(hidden: &[String], hides_private: bool, room: Room, unpack: Unpack) -> Session {
        let state = State {
            hidden: Hidden::new(hidden, hides_private),
            room,
            items: Vec::new(),
            pages: Ordered::default(),
            visits: Vec::new(),
            finished: Vec::new(),
            late: Vec::new(),
            ended: HashSet::new(),
            totals: Vec::new(),
            scripts: Vec::new(),
            bodies: Ordered::default(),
            raws: Ordered::default(),
            dropped: Dropped::default(),
            body_size: 0,
            raw_size: 0,
            just_before: JustBefore::default(),
            odd: Vec::new(),
            causes: Causes::default(),
            places: RealmPlaces::default(),
            veiled: HashSet::new(),
            homes: HashMap::new(),
            with_tab: HashSet::new(),
            hidden_pages: HashMap::new(),
            private_pages: HashSet::new(),
            private_sent: HashSet::new(),
            private_tasks: HashSet::new(),
            left: Left::default(),
            clock: None,
            newest: 0.0,
            changed: BTreeSet::new(),
            doubts: Vec::new(),
            wire: Wire::new(unpack),
            peers: Peers::default(),
            peer_items: Ordered::default(),
            pauses: Ordered::default(),
            crashes: HashMap::new(),
            calls: HashMap::new(),
            sends: HashMap::new(),
            by_request: HashMap::new(),
            expiring: VecDeque::new(),
            by_answer: Ordered::default(),
            hops: HashMap::new(),
            before: HashMap::new(),
            sent_before: HashMap::new(),
            gave: HashMap::new(),
            unasked: Ordered::default(),
            askers: Ordered::default(),
            forgotten: Ordered::default(),
            moves: VecDeque::new(),
            untyped: HashMap::new(),
            lonely: VecDeque::new(),
            unasking: VecDeque::new(),
            tops: HashMap::new(),
            process_pages: HashMap::new(),
            worker_pages: HashMap::new(),
        };
        Session { ahead: Ahead::default(), engine: EngineItems::default(), state, ending: None }
    }

    /// Gives the numbers of events that are new or changed. The last ones wait until the pages of that time are known;
    /// `is_over` says that nothing more comes for now. An error is a file that nobody can read here.
    pub fn feed(&mut self, bytes: &[u8], is_over: bool, now: f64) -> Result<Vec<usize>, String> {
        let State { places, hidden, expiring, by_request, .. } = &mut self.state;
        while expiring.front().is_some_and(|(at, _)| *at <= now) {
            if let Some((_, request)) = expiring.pop_front() {
                by_request.remove(&request);
            }
        }
        self.ahead.add(bytes, |realm, time| places.ahead(hidden, realm, time))?;
        while let Some(piece) = self.ahead.take(is_over) {
            self.take(&piece, now);
        }
        Ok(std::mem::take(&mut self.state.changed).into_iter().collect())
    }
    fn take(&mut self, piece: &Piece, now: f64) {
        let doubts = std::mem::take(&mut self.state.doubts);
        for event in self.engine.feed(piece, &mut self.state, now) {
            self.state.event(event);
        }
        for (id, event) in doubts {
            self.state.settle(id, &event);
        }
    }
    pub fn next_part(&mut self) {
        self.ahead.reader.next_part();
    }
    /// Nothing more comes. Adds what was still waiting, and requests without an end as far as they were recorded.
    pub fn end(&mut self, now: f64) -> Result<Vec<usize>, String> {
        while let Some(piece) = self.ahead.take(true) {
            self.take(&piece, now);
        }
        for event in self.engine.rest(now) {
            self.state.event(event);
        }
        let newest = self.state.at(self.state.newest);
        for done in self.state.wire.rest() {
            self.state.finished(done, newest, true, now);
        }
        // No record says that a data channel was closed. Nothing more can come now.
        for id in self.state.peer_items.iter().map(|(_, id)| *id).collect::<Vec<_>>() {
            self.state.change_send(id, |send| send.is_done = true);
        }
        let mut problems = self.ahead.reader.finish();
        problems.extend_from_slice(self.engine.problems());
        problems.extend(self.state.problems());
        self.ending = Some(problems);
        self.feed(&[], true, now)
    }

    pub fn problems(&self) -> Vec<String> {
        let known = self.ahead.reader.problems.iter().chain(self.engine.problems()).cloned();
        let now = || known.chain(self.state.problems()).collect();
        self.ending.clone().unwrap_or_else(now)
    }
    pub fn count(&self) -> usize {
        self.state.items.len()
    }
    /// The event with this number, as it may be told
    pub fn item(&self, id: usize) -> Option<std::borrow::Cow<'_, Item>> {
        let item = self.state.items.get(id.checked_sub(1)?)?;
        Some(match self.state.is_held(id) {
            true => std::borrow::Cow::Owned(item.veiled()),
            false => std::borrow::Cow::Borrowed(item),
        })
    }
    pub fn items(&self) -> impl Iterator<Item = std::borrow::Cow<'_, Item>> {
        (1..=self.count()).filter_map(|id| self.item(id))
    }
    pub fn pages(&self) -> impl Iterator<Item = &Page> {
        self.state.pages.iter().map(|(_, page)| page)
    }
    /// Every document that was opened in a tab
    pub fn visits(&self) -> &[Visit] {
        &self.state.visits
    }
    /// Requests in the order in which their end was read
    pub fn finished(&self) -> &[usize] {
        &self.state.finished
    }
    /// Requests that were told only when their page was known, in that order
    pub fn late(&self) -> &[usize] {
        &self.state.late
    }
    /// Whether a page process is gone
    pub fn has_ended(&self, process: u32) -> bool {
        self.state.ended.contains(&process)
    }
    pub fn scripts(&self) -> &[Script] {
        &self.state.scripts
    }
    pub fn totals(&self) -> &[Total] {
        &self.state.totals
    }
    /// What was read, whole
    pub fn raw(&self, id: usize) -> Option<&Raw> {
        self.state.raws.get(&id)
    }
    /// The size of what was sent and received
    pub fn body(&self, id: usize) -> Option<usize> {
        self.state.bodies.get(&id).copied()
    }
    /// How many of these had to make room
    pub fn dropped(&self) -> Dropped {
        self.state.dropped
    }
    /// Page processes whose numbers of calls are only least numbers, and why. All others are exact.
    pub fn least(&self) -> impl Iterator<Item = (u32, &'static str)> + '_ {
        self.engine.last.least.iter().map(|(process, why)| (*process, *why))
    }
    /// Of those that ended, the APIs that can have been called more often. The others are exact all the same.
    pub fn untold(&self) -> impl Iterator<Item = (u32, Vec<&Text>)> {
        self.engine.last.untold.iter().map(|(process, names)| (*process, names.iter().map(|(name, _)| name).collect()))
    }
    /// Frames and workers that are left out while a site is hidden, because nothing says whose they are
    pub fn unknown_places(&self) -> usize {
        if self.state.hidden.has_sites() {
            self.state.places.unknown()
        } else {
            0
        }
    }
    /// How many requests, and how many cookies without one, are left out while a site is hidden, because no record
    /// says which page they are of
    pub fn unasked(&self) -> (usize, usize) {
        let held = self.state.unasked.iter().filter(|(_, one)| one.is_held);
        let (mut requests, mut alone) = (0, 0);
        for (id, one) in held {
            let is_request = self.state.item(*id).doing.kind() == "send";
            requests += usize::from(is_request);
            alone += usize::from(!is_request && one.is_alone);
        }
        (requests, alone)
    }
    pub fn left_private(&self) -> Left {
        let pages = if self.state.hidden.has_private() { self.state.private_pages.len() } else { 0 };
        Left { pages, ..self.state.left }
    }
    pub fn just_before(&self) -> JustBefore {
        self.state.just_before
    }
    /// The date of the newest record
    pub fn now(&self) -> f64 {
        self.state.at(self.state.newest)
    }
    /// The date of a moment on the recorder's clock, once a record has told it
    pub fn date_at(&self, ms: f64) -> Option<f64> {
        self.state.clock.map(|_| self.state.at(ms))
    }
}
