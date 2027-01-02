//! Opens recordings to ask questions about them: a file, a folder of parts, the one of a saved session, or "live".
//! Opening takes its time and questions come in rows, so the last ones stay open.

use super::live::{Running, LIVE};
use super::overview::note_of_folder;
use super::saved::{Session as Saved, Store};
use super::{blind, grouped, numbers, Book, Page, Row};
use crate::rights::Profile;
use crate::told::{Fields, Making};
use crate::unpack::unpack;
use c1_core::recording::batches::Batches;
use c1_core::recording::session::{Room, Session};
use std::borrow::Cow;
use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};
use std::time::{Instant, UNIX_EPOCH};

const PIECE: usize = 8 << 20;
const KEPT: usize = 2; // The second one is there to compare with.

pub fn new_session(hidden: &[String]) -> Session {
    Session::new(hidden, true, Room { bodies: 500 << 20, values: 300 << 20 }, unpack)
}
/// Milliseconds on a clock that only goes forward
pub fn steady() -> f64 {
    static BEGUN: OnceLock<Instant> = OnceLock::new();
    BEGUN.get_or_init(Instant::now).elapsed().as_secs_f64() * 1000.0
}
pub(super) fn held<T>(of: &Mutex<T>) -> MutexGuard<'_, T> {
    of.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The name and the number of a part that the browser wrote: c1-20270115-080000-123-00001.c1rec
pub fn part_of(file: &str) -> Option<(&str, u32)> {
    let name = file.strip_prefix("c1-")?.strip_suffix(".c1rec")?;
    let form = |text: &str| -> String { text.chars().map(|c| if c.is_ascii_digit() { '0' } else { c }).collect() };
    let (name, number) = name.rsplit_once('-')?;
    (form(name) == "00000000-000000-000" && form(number) == "00000").then(|| Some((name, number.parse().ok()?)))?
}
fn names_in(folder: &Path) -> Vec<String> {
    let all = std::fs::read_dir(folder).into_iter().flatten().flatten();
    let mut names: Vec<String> = all.filter_map(|entry| entry.file_name().into_string().ok()).collect();
    names.sort();
    names
}
/// The recordings in a folder the browser records into, oldest first, each with its files
pub fn parts_in(folder: &Path) -> Vec<(String, Vec<PathBuf>)> {
    let names = names_in(folder);
    grouped(names.iter().filter_map(|file| Some((part_of(file)?.0.to_string(), folder.join(file)))))
}

struct Found {
    files: Vec<PathBuf>,
    instance: Option<i64>,
    /// How many older recordings lie beside it
    older: usize,
}
/// `source` is the number of a saved session, the name of a recording made by "browse", or a path.
fn find(store: &Store, source: &str) -> Result<Found, String> {
    if let Some(id) = number_in(source) {
        store.session(id)?;
        let files = store.files_of(id);
        if files.is_empty() {
            let why = "has no recording of the engine, so it holds no readings. Use show or search";
            return Err(format!("Instance {source} {why}"));
        }
        return Ok(Found { files, instance: Some(id), older: 0 });
    }
    let browsed = parts_in(&store.recordings()).into_iter().find(|(name, _)| name == source);
    if let Some((_, files)) = browsed {
        return Ok(Found { files, instance: None, older: 0 });
    }
    // An address of another computer would make Windows log in there, and a page may have suggested it.
    if source.starts_with(['/', '\\']) && source[1..].starts_with(['/', '\\']) {
        return Err("A recording must be on this computer".into());
    }
    let path = Path::new(source);
    if !path.exists() {
        return Err(format!("No recording {source}. recordings lists what there is; \"live\" is the open browser"));
    }
    if !path.is_dir() {
        return Ok(Found { files: vec![path.into()], instance: None, older: 0 });
    }
    let mut all = parts_in(path);
    if let Some((_, files)) = all.pop() {
        return Ok(Found { files, instance: None, older: all.len() });
    }
    let single: Vec<String> = names_in(path).into_iter().filter(|name| name.ends_with(".c1rec")).collect();
    match &single[..] {
        [one] => Ok(Found { files: vec![path.join(one)], instance: None, older: 0 }),
        [] => Err("This folder has no recordings; name one file".into()),
        all => Err(format!("This folder has {} recordings; name one file", all.len())),
    }
}
pub fn number_in(source: &str) -> Option<i64> {
    source.parse().ok().filter(|_| source.bytes().all(|b| b.is_ascii_digit()))
}

/// A recording with all that questions need of it
pub struct Opened {
    pub session: Session,
    pub book: Book,
}
fn opened(store: &Store, found: &Found, hidden: &[String]) -> Result<Opened, String> {
    let mut session = new_session(hidden);
    let mut batches = Batches::default();
    let mut piece = vec![0; PIECE];
    for (n, path) in found.files.iter().enumerate() {
        if n > 0 {
            session.next_part();
        }
        let unread = |e: std::io::Error| format!("{} can not be read: {e}", path.display());
        let mut file = File::open(path).map_err(unread)?;
        loop {
            let size = file.read(&mut piece).map_err(unread)?;
            if size == 0 {
                break;
            }
            batches.add(&piece[..size], |batch| session.feed(batch, false, steady()).map(drop))?;
        }
        session.feed(&batches.end(), false, steady())?;
    }
    session.end(steady())?;
    // What the browser did for itself is no event of a page, but counts when saved ones are looked for.
    let all = session.items().filter_map(|item| Some((item.is_own, Row::with_own(&item)?)));
    let (is_own, mut rows): (Vec<bool>, Vec<Row>) = all.unzip();
    let (about, started) = match found.instance {
        Some(id) => {
            let saved = store.session(id)?;
            numbers::renumber(&mut rows, &store.all_rows(id)?);
            (Making::default().add("instance", id as f64), saved.started)
        }
        None => {
            let first = session.items().map(|item| item.at).fold(f64::INFINITY, f64::min);
            let about = Making::default().add("about", "Event numbers only count inside this recording.");
            (about, if first.is_finite() { first } else { 0.0 })
        }
    };
    let mut is_own = is_own.into_iter();
    rows.retain(|_| is_own.next() == Some(false));
    let about = about.some("note", note_of_folder(found.older)).0;
    let book = book_of(&session, rows, about, started, &[], false);
    Ok(Opened { session, book })
}
pub(super) fn book_of(
    session: &Session,
    rows: Vec<Row>,
    about: Fields,
    started: f64,
    gaps: &[String],
    is_live: bool,
) -> Book {
    let scripts = session.scripts().iter().filter(|script| !script.is_veiled);
    let scripts = grouped(scripts.map(|script| (Cow::from(script.kind), ())));
    let pages = session.pages().map(|page| Page { id: page.id.clone(), url: page.url.clone(), title: None });
    Book {
        about,
        pages: pages.collect(),
        started,
        is_live,
        rows,
        scripts: scripts.into_iter().map(|(kind, list)| (kind, list.len())).collect(),
        gaps: blind::gaps(session, gaps),
    }
}

/// What a file was when it was read: its name, size and when it was written last
type Seen = Vec<(PathBuf, u64, u128)>;
#[derive(PartialEq)]
struct Key {
    instance: Option<i64>,
    hidden: Vec<String>,
    files: Seen,
}
fn seen(files: &[PathBuf]) -> Result<Seen, String> {
    let all = files.iter().map(|file| {
        let about = file.metadata().map_err(|e| format!("{} can not be read: {e}", file.display()))?;
        let written = about.modified().ok().and_then(|at| at.duration_since(UNIX_EPOCH).ok());
        Ok((file.clone(), about.len(), written.unwrap_or_default().as_nanos()))
    });
    all.collect()
}
fn key_of(found: &Found, hidden: &[String]) -> Result<Key, String> {
    Ok(Key { instance: found.instance, hidden: hidden.to_vec(), files: seen(&found.files)? })
}
type Kept<T> = Mutex<Option<Arc<T>>>;
type SavedKey = (i64, i64, Vec<String>);

pub struct Opener {
    pub store: Store,
    pub profile: Arc<Profile>,
    kept: Mutex<Vec<(Key, Arc<Kept<Opened>>)>>,
    saved: Mutex<Vec<(SavedKey, Arc<Book>)>>,
    running: Mutex<Running>,
}
impl Opener {
    /// `folder` holds the saved sessions.
    pub fn at(folder: PathBuf, profile: Arc<Profile>) -> Opener {
        Opener {
            running: Mutex::new(Running::new(profile.clone(), folder.join("recordings"))),
            store: Store::at(folder),
            profile,
            kept: Mutex::default(),
            saved: Mutex::default(),
        }
    }
    /// Asks a recording by its name, without what is of `hidden` sites or private windows.
    pub fn ask<T>(
        &self,
        source: &str,
        hidden: &[String],
        question: impl FnOnce(&Opened) -> Result<T, String>,
    ) -> Result<T, String> {
        if source == LIVE {
            return question(held(&self.running).look(hidden)?);
        }
        question(&*self.open(source, hidden)?)
    }
    /// A recording that is open already, so that it takes no time
    pub fn known(&self, source: &str, hidden: &[String]) -> Option<Arc<Opened>> {
        let key = key_of(&find(&self.store, source).ok()?, hidden).ok()?;
        let slot = held(&self.kept).iter().find(|(one, _)| *one == key).map(|(_, slot)| slot.clone())?;
        let opened = slot.try_lock().ok()?.clone();
        opened
    }
    fn open(&self, source: &str, hidden: &[String]) -> Result<Arc<Opened>, String> {
        let found = find(&self.store, source)?;
        let key = key_of(&found, hidden)?;
        let slot = {
            let mut kept = held(&self.kept);
            let known = kept.iter().position(|(one, _)| *one == key).map(|at| kept.remove(at));
            let (key, slot) = known.unwrap_or_else(|| (key, Arc::default()));
            kept.push((key, slot.clone()));
            let over = kept.len().saturating_sub(KEPT);
            kept.drain(..over);
            slot
        };
        // Only who asks about the same one waits while it is read.
        let mut slot = held(&slot);
        if slot.is_none() {
            *slot = Some(Arc::new(opened(&self.store, &found, hidden)?));
        }
        slot.clone().ok_or_else(|| "The recording was not opened".into())
    }
    /// The rows of a saved session, read again when another program wrote something
    pub fn saved(&self, session: &Saved, hidden: &[String]) -> Result<Arc<Book>, String> {
        let key = (session.id, self.store.version()?, hidden.to_vec());
        let mut saved = held(&self.saved);
        if let Some((_, book)) = saved.iter().find(|(one, _)| *one == key) {
            return Ok(book.clone());
        }
        let book = Arc::new(self.store.book(session, hidden)?);
        saved.retain(|((id, ..), _)| *id != session.id);
        saved.push((key, book.clone()));
        let over = saved.len().saturating_sub(KEPT);
        saved.drain(..over);
        Ok(book)
    }
}
