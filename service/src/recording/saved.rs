//! Saved sessions: the tables that `import`, `watch` and `capture` of the JavaScript write (src/store.js). They are only
//! read here, also while another program writes them.

use super::filtered::holds_what;
use super::rows::{lossy, What};
use super::{Book, Page, Row};
use crate::json::Json;
use crate::rights::{is_out, is_private};
use crate::told::Making;
use c1_core::recording::cookies::Rules;
use c1_core::recording::text::Text;
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use std::borrow::Cow;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

const WAIT: Duration = Duration::from_secs(10); // For another program that writes
/// A recording that did not say when it was made was once saved with the time 0 for every event.
const WITHOUT_TIMES: &str = "1970-01-01T00:00:00.000Z";
const NO_TIMES: &str =
    "saved without times: times and order of its events are wrong. Saving the recording again repairs it";

/// What is said of a session in the list of them
pub struct Session {
    pub id: i64,
    /// Every site in it. Nothing when it was saved before that was written down.
    pub places: Option<Vec<String>>,
    pub started: f64,
    pub is_replay: bool,
    is_complete: bool,
    is_untimed: bool,
    config: Json,
}
impl Session {
    /// Whether its rows can not answer, and only its recording can
    pub fn holds_hidden(&self, hidden: &[String]) -> bool {
        is_out(self.places.as_deref(), hidden)
    }
}

pub struct Store {
    pub folder: PathBuf,
    db: Mutex<Option<Connection>>,
}
type Read<T> = Result<T, String>;
fn failed(e: rusqlite::Error) -> String {
    format!("The saved sessions can not be read: {e}")
}

impl Store {
    pub fn at(folder: PathBuf) -> Store {
        Store { folder, db: Mutex::new(None) }
    }
    /// Nothing while nobody has saved anything
    fn with<T>(&self, run: impl FnOnce(&Connection) -> Read<T>) -> Read<Option<T>> {
        let mut db: MutexGuard<Option<Connection>> = self.db.lock().unwrap_or_else(PoisonError::into_inner);
        if db.is_none() {
            let file = self.folder.join("c1.sqlite");
            if !file.exists() {
                return Ok(None);
            }
            let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
            let opened = Connection::open_with_flags(file, flags).map_err(failed)?;
            opened.busy_timeout(WAIT).map_err(failed)?;
            *db = Some(opened);
        }
        db.as_ref().map(run).transpose()
    }
    /// Another number after every change that another program made
    pub fn version(&self) -> Read<i64> {
        let version = self.with(|db| db.query_row("PRAGMA data_version", [], |row| row.get(0)).map_err(failed))?;
        Ok(version.unwrap_or_default())
    }
    pub fn session(&self, id: i64) -> Read<Session> {
        let missing = || format!("No instance {id}; recordings lists the saved sessions");
        self.with(|db| {
            let places = column(db, "instances", "places")?;
            let sql = format!("SELECT started, ended, config, {places} FROM instances WHERE id=?");
            let row = db.query_row(&sql, [id], |row| {
                let text = |n| row.get::<_, Option<String>>(n);
                Ok((text(0)?, text(1)?, text(2)?, text(3)?))
            });
            let (started, ended, config, places) = row.optional().map_err(failed)?.ok_or_else(missing)?;
            let config = config.map_or(Ok(Json::object([])), |config| Json::read(&config))?;
            Ok(Session {
                id,
                places: places.as_deref().map(sites).transpose()?,
                started: started
                    .as_deref()
                    .and_then(date_of)
                    .ok_or(format!("Instance {id} does not say when it began"))?,
                is_replay: config.get("replayOf").is_some_and(is_something),
                is_complete: ended.as_deref().is_some_and(|ended| !ended.is_empty()),
                is_untimed: ended.as_deref() == Some(WITHOUT_TIMES),
                config,
            })
        })?
        .ok_or_else(missing)
    }
    /// What the saved rows say, without those of a place that is hidden
    pub fn book(&self, session: &Session, hidden: &[String]) -> Read<Book> {
        let id = session.id;
        if !session.config.get("live").is_some_and(is_something) {
            return Err(format!("Instance {id} is not a live session; use show"));
        }
        let text = |page: &Json, field| page.get(field).and_then(Json::as_text).map(Text::from);
        let pages = session.config.get("pages").and_then(Json::as_list).unwrap_or_default().iter().map(|page| Page {
            id: text(page, "id").unwrap_or_default(),
            url: text(page, "url").unwrap_or_default(),
            title: text(page, "title"),
        });
        let mut gaps = self.gaps(id)?;
        if session.is_untimed {
            gaps.push(("recording".into(), NO_TIMES.into()));
        }
        let mut lacks_private = false;
        // In the order in which they were saved
        let mut rows = self.all(id, "events", "data", "item", |event, place, data| {
            lacks_private |= place.as_deref().is_some_and(is_private);
            match is_out(place.as_deref(), hidden) {
                true => Ok(None),
                false => Row::saved(event, &data).map(Some),
            }
        })?;
        self.what_came(id, &mut rows)?;
        Ok(Book {
            about: Making::default().add("id", id as f64).add("complete", session.is_complete).0,
            pages: pages.collect(),
            started: session.started,
            is_live: false,
            lacks_private,
            rows,
            scripts: self.scripts(id, hidden)?,
            gaps,
        })
    }
    /// Says of each request what came back. Its event does not have the headers.
    fn what_came(&self, id: i64, rows: &mut [Row]) -> Read<()> {
        let all = self.with(|db| {
            let sql = "SELECT id, req_headers, resp_headers FROM requests WHERE instance=?";
            let mut statement = db.prepare(sql).map_err(failed)?;
            let text = |row: &rusqlite::Row, n| row.get::<_, Option<String>>(n).map(Option::unwrap_or_default);
            let one = |row: &rusqlite::Row| Ok((row.get::<_, i64>(0)?, (text(row, 1)?, text(row, 2)?)));
            let rows = statement.query_map([id], one).map_err(failed)?;
            rows.collect::<Result<HashMap<_, _>, _>>().map_err(failed)
        })?;
        let all = all.unwrap_or_default();
        for row in rows {
            let What::Send(send) = &mut row.what else { continue };
            let Some((sent, got)) = send.request.and_then(|request| all.get(&(request as i64))) else { continue };
            let text = |text: &Option<Text>| text.as_ref().map(lossy).unwrap_or_default();
            let (sent, got) = (headers(sent), headers(got));
            send.holds = Some(holds_what(&sent, &got, &text(&send.method), &lossy(&send.url), &text(&send.kind)));
        }
        Ok(())
    }
    /// All events, also hidden ones: for the numbers they have, and never for an answer
    pub fn all_rows(&self, id: i64) -> Read<Vec<Row>> {
        self.all(id, "events", "data", "item", |event, _, data| Row::saved(event, &data).map(Some))
    }
    fn scripts(&self, id: i64, hidden: &[String]) -> Read<Vec<(Cow<'static, str>, usize)>> {
        const KINDS: [&str; 6] = ["url", "eval", "anonymous", "blob", "data", "wasm"];
        let all = self.all(id, "scripts", "kind", "id", |_, place, kind| {
            let kind = KINDS.into_iter().find(|one| *one == kind).unwrap_or("unknown");
            Ok((!is_out(place.as_deref(), hidden)).then_some((Cow::from(kind), ())))
        })?;
        Ok(super::grouped(all).into_iter().map(|(kind, list)| (kind, list.len())).collect())
    }
    /// One column of the rows of a session, with whose each row is
    fn all<T>(
        &self,
        id: i64,
        table: &str,
        wanted: &str,
        order: &str,
        mut make: impl FnMut(i64, Option<Vec<String>>, String) -> Read<Option<T>>,
    ) -> Read<Vec<T>> {
        let all = self.with(|db| {
            let place = column(db, table, "place")?;
            let sql = format!("SELECT id, {place}, {wanted} FROM {table} WHERE instance=? ORDER BY {order}");
            let mut statement = db.prepare(&sql).map_err(failed)?;
            let mut rows = statement.query([id]).map_err(failed)?;
            let mut out = Vec::new();
            while let Some(row) = rows.next().map_err(failed)? {
                let place: Option<String> = row.get(1).map_err(failed)?;
                let place = place.as_deref().map(sites).transpose()?;
                out.extend(make(row.get(0).map_err(failed)?, place, row.get(2).map_err(failed)?)?);
            }
            Ok(out)
        })?;
        Ok(all.unwrap_or_default())
    }
    fn gaps(&self, id: i64) -> Read<Vec<(Text, Text)>> {
        let all = self.with(|db| {
            let mut statement = db.prepare("SELECT what, detail FROM gaps WHERE instance=?").map_err(failed)?;
            let text =
                |row: &rusqlite::Row, n| row.get::<_, Option<String>>(n).map(|t| Text::from(t.unwrap_or_default()));
            let rows = statement.query_map([id], |row| Ok((text(row, 0)?, text(row, 1)?))).map_err(failed)?;
            rows.collect::<Result<Vec<_>, _>>().map_err(failed)
        })?;
        Ok(all.unwrap_or_default())
    }
    /// The files of its recording, oldest first
    pub fn files_of(&self, id: i64) -> Vec<PathBuf> {
        let folder = self.recordings();
        let single = folder.join(format!("{id}.c1rec"));
        if single.exists() {
            return vec![single];
        }
        super::open::parts_in(&folder.join(id.to_string())).into_iter().flat_map(|(_, files)| files).collect()
    }
    pub fn recordings(&self) -> PathBuf {
        Path::new(&self.folder).join("recordings")
    }
}
/// The name of a column, or nothing in its place in a store of an earlier version, which lacks it
fn column(db: &Connection, table: &str, name: &'static str) -> Read<&'static str> {
    let sql = "SELECT count(*) FROM pragma_table_info(?) WHERE name=?";
    let n: i64 = db.query_row(sql, [table, name], |row| row.get(0)).map_err(failed)?;
    Ok(if n > 0 { name } else { "NULL" })
}
/// A place as it was saved. What can not be read must not count as a place without sites.
fn sites(place: &str) -> Read<Vec<String>> {
    let wrong = || "A saved session does not say whose its events are in a way that is known here".to_string();
    let list = Json::read(place).ok().and_then(|place| {
        place.as_list().map(|all| all.iter().map(|site| site.as_text().map(String::from)).collect::<Option<Vec<_>>>())
    });
    list.flatten().ok_or_else(wrong)
}
/// Saved as an object of names. What is no such object says nothing.
fn headers(text: &str) -> Rules {
    let Ok(Json::Object(all)) = Json::read(text) else { return Rules::new() };
    all.iter().filter_map(|(name, value)| Some((Text::from(name.as_str()), Text::from(value.as_text()?)))).collect()
}
fn is_something(value: &Json) -> bool {
    !matches!(value, Json::Null | Json::Bool(false)) && *value != Json::text("") && *value != Json::number(0)
}
/// Milliseconds since 1970 of a date such as 2027-01-15T08:00:00.123Z
fn date_of(text: &str) -> Option<f64> {
    let digits = |from: usize, to: usize| text.get(from..to)?.parse::<u32>().ok().map(i64::from);
    let signs: String = text.chars().filter(|c| !c.is_ascii_digit()).collect();
    if signs != "--T::.Z" || text.len() != 24 {
        return None;
    }
    let days = days_of(digits(0, 4)?, digits(5, 7)?, digits(8, 10)?);
    let seconds = (digits(11, 13)? * 60 + digits(14, 16)?) * 60 + digits(17, 19)?;
    Some(((days * 86400 + seconds) * 1000 + digits(20, 23)?) as f64)
}
/// Days from 1970-01-01
pub(super) fn days_of(year: i64, month: i64, day: i64) -> i64 {
    let (year, month) = if month > 2 { (year, month - 3) } else { (year - 1, month + 9) }; // From March on
    let century = year.div_euclid(400);
    let of_year = year.rem_euclid(400);
    century * 146_097 + of_year * 365 + of_year / 4 - of_year / 100 + (month * 153 + 2) / 5 + day - 719_469
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates_are_read_as_they_are_saved() {
        for (text, ms) in [
            ("1970-01-01T00:00:00.000Z", Some(0.0)),
            ("2000-02-29T23:59:59.999Z", Some(951_868_799_999.0)),
            ("2027-01-15T08:00:00.123Z", Some(1_800_000_000_123.0)),
            ("2027-01-15", None),
            ("2027-01-15T08:00:00.123+", None),
        ] {
            assert_eq!(date_of(text), ms, "{text}");
        }
    }
    #[test]
    fn a_place_that_is_damaged_is_refused() {
        assert_eq!(sites(r#"["a.example"]"#), Ok(vec!["a.example".to_string()]));
        for text in ["", "null", "{}", r#"["a.example",null]"#, r#"["a.example""#] {
            assert!(sites(text).is_err(), "{text}");
        }
    }
}
