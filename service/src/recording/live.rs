//! The browser that is open now, and what it has recorded so far. Only new bytes are read for each question. Nothing in
//! its profile is ever changed or locked: files are opened for reading, for as long as one read takes.

use super::open::{book_of, new_session, part_of, steady, Opened};
use super::saved::days_of;
use super::Row;
use crate::rights::{Level, Profile};
use crate::told::Making;
use c1_core::recording::batches::{Batches, PIECE_MS};
use std::fs::File;
use std::io::{ErrorKind, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

pub const LIVE: &str = "live";
const PIECE: u64 = 8 << 20;
const SETTLED: f64 = 1000.0; // The browser writes 20 times a second, so nothing older than this is still on its way,
const STILL: f64 = 150.0; // unless it writes at this moment: then the file grows within so many milliseconds.
const EARLY: f64 = 2000.0; // The clock of a file system can be a little behind.

fn milliseconds(at: SystemTime) -> f64 {
    at.duration_since(UNIX_EPOCH).unwrap_or_default().as_secs_f64() * 1000.0
}
/// How long the computer runs
#[cfg(windows)]
fn uptime() -> f64 {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetTickCount64() -> u64;
    }
    // SAFETY: it takes nothing and can not fail.
    unsafe { GetTickCount64() as f64 }
}
#[cfg(not(windows))]
fn uptime() -> f64 {
    let text = std::fs::read_to_string("/proc/uptime").unwrap_or_default();
    text.split(' ').next().and_then(|seconds| seconds.parse::<f64>().ok()).unwrap_or(f64::MAX / 2000.0) * 1000.0
}
/// When the browser with this profile started. Chromium holds this file open for as long as it runs, and Windows
/// removes it with the process, also after a crash. Only a power cut can leave it.
fn running_since(profile: &Path) -> Option<f64> {
    let locked = milliseconds(profile.join("lockfile").metadata().ok()?.modified().ok()?);
    (locked > milliseconds(SystemTime::now()) - uptime() - EARLY).then_some(locked)
}
/// Of a name such as 20270115-080000-123, in UTC
fn date_of(name: &str) -> f64 {
    let part = |from: usize, to: usize| name.get(from..to).and_then(|text| text.parse().ok()).unwrap_or(0);
    let days: i64 = days_of(part(0, 4), part(4, 6), part(6, 8));
    (((days * 24 + part(9, 11)) * 60 + part(11, 13)) * 60 + part(13, 15)) as f64 * 1000.0 + part(16, 19) as f64
}

struct Now {
    name: String,
    /// Oldest first
    parts: Vec<(u32, PathBuf)>,
}
struct Reading {
    name: String,
    hidden: Vec<String>,
    batches: Batches,
    /// The part that is read, and how far
    number: u32,
    offset: u64,
    read: u64,
    gaps: Vec<String>,
    /// When something new was read last
    grew: f64,
    opened: Opened,
    /// Whether the events that are kept are those of the session as it is
    is_told: bool,
}
pub struct Running {
    profile: Arc<Profile>,
    /// "browse" records into this folder instead of the profile.
    recordings: PathBuf,
    reading: Option<Reading>,
}
impl Running {
    pub fn new(profile: Arc<Profile>, recordings: PathBuf) -> Running {
        Running { profile, recordings, reading: None }
    }
    /// Which recording it is, without reading it
    fn now(&self) -> Result<Now, String> {
        if self.profile.rights()?.level == Level::Off {
            return Err(
                "The person has turned agents off in this browser. They can change that in C1 under Agents".into()
            );
        }
        let since = running_since(&self.profile.folder).ok_or(
            "No C1 browser is running. Start C1, or name a saved recording. C1_PROFILE chooses another profile",
        )?;
        // A crash leaves the parts of an earlier browser behind, and one that does not record never removes them, so
        // only a recording as young as the browser is its own.
        let mut name = String::new();
        let mut parts = Vec::new();
        for folder in [self.profile.folder.join("C1 session"), self.recordings.clone()] {
            for entry in std::fs::read_dir(&folder).into_iter().flatten().flatten() {
                let Ok(file) = entry.file_name().into_string() else { continue };
                let Some((of, number)) = part_of(&file).filter(|(of, _)| date_of(of) >= since - EARLY) else {
                    continue;
                };
                if of > name.as_str() {
                    name = of.into();
                    parts.clear();
                }
                if of == name {
                    parts.push((number, folder.join(&file)));
                }
            }
        }
        parts.sort();
        match parts.is_empty() {
            true => Err("C1 is running, but it does not record: it was started without its recorder".into()),
            false => Ok(Now { name, parts }),
        }
    }
    /// Everything up to this moment
    pub fn look(&mut self, hidden: &[String]) -> Result<&Opened, String> {
        let now = match self.now() {
            Ok(now) => now,
            Err(why) => {
                self.reading = None;
                return Err(why);
            }
        };
        let is_same = |reading: &Reading| reading.name == now.name && reading.hidden == hidden;
        let mut reading = self.reading.take().filter(is_same).unwrap_or_else(|| Reading::new(&now, hidden));
        // After an error it is not kept: nobody would know how far it was read.
        reading.read_parts(&now.parts)?;
        if reading.is_old() {
            if steady() - reading.grew < STILL {
                // Old records can also mean that the browser is behind with writing. Then a page may still come that is
                // around what was read already, so the end counts as reached only when the file stands still.
                std::thread::sleep(Duration::from_secs_f64((STILL - (steady() - reading.grew)).max(0.0) / 1000.0));
                let before = reading.read;
                reading.read_parts(&self.now()?.parts)?;
                if reading.read == before {
                    reading.settle()?;
                }
            } else {
                reading.settle()?;
            }
        }
        reading.tell();
        Ok(&self.reading.insert(reading).opened)
    }
}
impl Reading {
    fn new(now: &Now, hidden: &[String]) -> Reading {
        let session = new_session(hidden);
        let book = book_of(&session, Vec::new(), Vec::new(), 0.0, &[], true);
        Reading {
            name: now.name.clone(),
            hidden: hidden.to_vec(),
            batches: Batches::default(),
            number: now.parts[0].0,
            offset: 0,
            read: 0,
            gaps: Vec::new(), // Parts that were removed before the first one: the part itself says which one it is
            grew: steady(),
            opened: Opened { session, book },
            is_told: false,
        }
    }
    fn read_parts(&mut self, parts: &[(u32, PathBuf)]) -> Result<(), String> {
        for (number, file) in parts {
            if *number >= self.number {
                self.read_part(*number, file)?;
            }
        }
        Ok(())
    }
    /// The browser only begins a part when it has written the one before to its end.
    fn read_part(&mut self, number: u32, path: &Path) -> Result<(), String> {
        if number != self.number {
            let missed = number - self.number - 1;
            if missed > 0 {
                self.gaps.push(format!("{missed} parts were removed before they were read"));
            }
            self.opened.session.feed(&self.batches.end(), false, steady())?;
            self.opened.session.next_part();
            (self.number, self.offset, self.is_told) = (number, 0, false);
        }
        let unread = |e: std::io::Error| format!("{} can not be read: {e}", path.display());
        let mut file = match File::open(path) {
            Ok(file) => file,
            Err(e) if e.kind() == ErrorKind::NotFound => {
                self.gaps.push("A part was removed before it was read".into());
                self.is_told = false;
                return Ok(());
            }
            Err(e) => return Err(unread(e)),
        };
        // No further than it was at the start, so a busy browser can not keep this going.
        let size = file.metadata().map_err(unread)?.len();
        file.seek(SeekFrom::Start(self.offset)).map_err(unread)?;
        while self.offset < size {
            let mut piece = Vec::new();
            let got = file.by_ref().take(PIECE.min(size - self.offset)).read_to_end(&mut piece).map_err(unread)?;
            if got == 0 {
                break;
            }
            self.offset += got as u64;
            self.read += got as u64;
            self.grew = steady();
            self.is_told = false;
            let session = &mut self.opened.session;
            self.batches.add(&piece, |batch| session.feed(batch, false, steady()).map(drop))?;
        }
        Ok(())
    }
    /// The last quarter of a second waits for the rest of its piece, unless the page has fallen silent.
    fn is_old(&self) -> bool {
        let Some(newest) = self.batches.newest else { return false };
        // Until the first piece is read only the name of the file tells the date, and that is when the piece began.
        let date = self.opened.session.date_at(newest / 1e6).unwrap_or_else(|| date_of(&self.name) + PIECE_MS);
        (milliseconds(SystemTime::now()) - date).abs() >= SETTLED
    }
    fn settle(&mut self) -> Result<(), String> {
        let rest = self.batches.quiet().unwrap_or_default();
        self.is_told &= rest.is_empty();
        let changed = self.opened.session.feed(&rest, true, steady())?;
        self.is_told &= changed.is_empty();
        Ok(())
    }
    fn tell(&mut self) {
        if self.is_told {
            return;
        }
        let session = &self.opened.session;
        let about = "The browser that is open now. Its event numbers count until it closes.";
        let about = Making::default().add("recording", LIVE).add("about", about).0;
        let rows = session.items().filter_map(|item| Row::of(&item)).collect();
        self.opened.book = book_of(session, rows, about, date_of(&self.name), &self.gaps, true);
        self.is_told = true;
    }
}
