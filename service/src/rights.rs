//! What the person allows agents, as the browser writes it into its profile (docs/AGENTS.md, "Rights"). It fails
//! closed: a file that is there but can not be read, or is gone since it was read, allows nothing, because the sites in
//! it that an agent must not see are not known then.

use crate::json::Json;
use c1_core::recording::address::{as_host, covers};
use std::io::ErrorKind;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU8, Ordering};
use std::time::Duration;

const FILE: &str = "C1 agents.json";
const AGAIN: &str = "so nothing is told to agents. The person can choose again in C1 under Agents";
pub const CHANGED: &str = "The person hid a site from agents while this answer was made, so it is not given. What was done is done. Ask again";

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Level {
    Off,
    Structure,
    Read,
    Ask,
    Act,
}
#[derive(Clone, Debug, PartialEq)]
pub struct Rights {
    pub level: Level,
    /// Where an agent may act
    pub sites: Vec<String>,
    pub hidden: Vec<String>,
    /// Whether cookies, tokens, passwords and the like are hidden in answers
    pub redacts: bool,
}

/// Windows puts a new file in the place of the old one in several steps. In between it is busy or not there.
const TRIES: u32 = 25;
const TRIES_AT_FIRST: u32 = 4;
const PAUSE: Duration = Duration::from_millis(10);

const NEVER_READ: u8 = 0;
const WAS_THERE: u8 = 1;
const NOT_THERE: u8 = 2;
pub struct Profile {
    pub folder: PathBuf,
    /// Whether this program ever read the file
    seen: AtomicU8,
}
impl Profile {
    pub fn at(folder: PathBuf) -> Profile {
        Profile { folder, seen: AtomicU8::new(NEVER_READ) }
    }
    /// What is allowed now, or why nothing is
    pub fn rights(&self) -> Result<Rights, String> {
        let file = self.folder.join(FILE);
        let broken = self.folder.join(format!("{FILE}.broken"));
        let lost = || Err(format!("A damaged list of hidden sites was put aside as \"{FILE}.broken\", {AGAIN}"));
        let tries = if self.seen.load(Ordering::SeqCst) == WAS_THERE { TRIES } else { TRIES_AT_FIRST };
        let mut is_gone = false;
        for n in 1..=TRIES {
            if n > 1 {
                std::thread::sleep(PAUSE);
            }
            let text = std::fs::read(&file);
            is_gone = text.as_ref().is_err_and(|e| e.kind() == ErrorKind::NotFound);
            let rights = text.ok().and_then(|bytes| rights_in(&String::from_utf8(bytes).ok()?));
            if !is_gone {
                self.seen.store(WAS_THERE, Ordering::SeqCst);
            }
            if let Some(rights) = rights {
                let is_lost = rights.level == Level::Off && rights.hidden.is_empty() && broken.exists();
                return if is_lost { lost() } else { Ok(rights) };
            }
            if !is_gone || self.seen.load(Ordering::SeqCst) == WAS_THERE {
                continue;
            }
            if broken.exists() {
                return lost();
            }
            if self.seen.load(Ordering::SeqCst) == NOT_THERE || n >= tries || !self.folder.exists() {
                self.seen.store(NOT_THERE, Ordering::SeqCst);
                return Ok(Rights { level: Level::Read, sites: Vec::new(), hidden: Vec::new(), redacts: true });
            }
        }
        // What is wrong with it could quote the file, and so a hidden site.
        let what = if is_gone { "is gone" } else { "can not be read, or is damaged" };
        Err(format!("\"{FILE}\" in the profile of C1 {what}, {AGAIN}"))
    }
}
fn rights_in(text: &str) -> Option<Rights> {
    let all = Json::read(text).ok().filter(|all| matches!(all, Json::Object(_)))?;
    let names = |field: &str| -> Option<Vec<String>> {
        let Some(list) = all.get(field) else { return Some(Vec::new()) };
        let mut names = Vec::new();
        for name in list.as_list()? {
            // A name in letters that are not read here would hide nothing, so the file counts as damaged.
            let name = as_host(name.as_text()?).ok()??;
            if !names.contains(&name) {
                names.push(name);
            }
        }
        Some(names)
    };
    let level = match all.get("level").and_then(Json::as_text) {
        Some("structure") => Level::Structure,
        Some("read") => Level::Read,
        Some("ask") => Level::Ask,
        Some("act") => Level::Act,
        _ => Level::Off,
    };
    // Files from before there was a choice do not say.
    let redacts = all.get("redact") != Some(&Json::Bool(false));
    Some(Rights { level, sites: names("sites")?, hidden: names("hidden")?, redacts })
}

/// A place is a list of sites: none when it is of none, and with UNKNOWN in it when nothing says whose it is. It does
/// not depend on what is hidden, so it is saved with a session.
const UNKNOWN: &str = "unknown";
/// In the place of a request of which no record says who asked
const NO_ASKER: &str = "no asker";
/// Agents never see these, whatever the person chose.
const PRIVATE: [&str; 2] = ["private window", "sent in a private window"];

pub fn is_private(place: &[String]) -> bool {
    place.iter().any(|site| PRIVATE.contains(&site.as_str()))
}
/// The one decision about saved rows: whether an agent may be told nothing of this place while these sites are hidden.
/// A place that was never written down is not told either, while a site is hidden.
pub fn is_out(place: Option<&[String]>, hidden: &[String]) -> bool {
    if place.is_some_and(is_private) {
        return true;
    }
    let is_hidden = |site: &String| site == UNKNOWN || site == NO_ASKER || covers(hidden, site);
    !hidden.is_empty() && place.is_none_or(|place| place.iter().any(is_hidden))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn profile(name: &str) -> Profile {
        let folder = std::env::temp_dir().join(format!("rights-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&folder);
        fs::create_dir_all(&folder).unwrap();
        Profile::at(folder)
    }
    #[test]
    fn what_can_not_be_read_allows_nothing() {
        let of = profile("damaged");
        let write = |text: &str| fs::write(of.folder.join(FILE), text).unwrap();
        assert_eq!(of.rights().unwrap().level, Level::Read);
        write(r#"{"level":"act","hidden":["*.Bank.example","bank.example"],"sites":["a.example"],"redact":false}"#);
        let rights = of.rights().unwrap();
        assert_eq!((rights.level, rights.redacts), (Level::Act, false));
        assert_eq!((rights.hidden, rights.sites), (vec!["bank.example".to_string()], vec!["a.example".to_string()]));
        write(r#"{"level":"everything"}"#);
        assert_eq!(of.rights().unwrap().level, Level::Off);
        let bad =
            ["{", "[]", r#"{"hidden":"bank.example"}"#, r#"{"hidden":[7]}"#, r#"{"hidden":["b\u00e4nk.example"]}"#];
        for text in bad {
            write(text);
            assert!(of.rights().unwrap_err().contains("can not be read"), "{text}");
        }
        fs::remove_file(of.folder.join(FILE)).unwrap();
        assert!(of.rights().unwrap_err().contains("is gone"));
        fs::remove_dir_all(&of.folder).unwrap();
    }
    #[test]
    fn a_list_that_was_put_aside_allows_nothing() {
        let of = profile("aside");
        fs::write(of.folder.join(format!("{FILE}.broken")), "x").unwrap();
        assert!(of.rights().unwrap_err().contains("put aside"));
        fs::write(of.folder.join(FILE), r#"{"level":"off"}"#).unwrap();
        assert!(of.rights().unwrap_err().contains("put aside"));
        fs::write(of.folder.join(FILE), r#"{"level":"read"}"#).unwrap();
        assert!(of.rights().is_ok());
        fs::remove_dir_all(&of.folder).unwrap();
    }
    #[test]
    fn a_place_that_nobody_wrote_down_is_hidden_with_any_site() {
        let [bank, none] = [vec!["bank.example".to_string()], Vec::new()];
        let of = |sites: &[&str]| sites.iter().map(|site| site.to_string()).collect::<Vec<_>>();
        for (place, with_site, without) in [
            (Some(of(&["shop.example"])), false, false),
            (Some(of(&["shop.example", "login.bank.example:8443"])), true, false),
            (Some(of(&[])), false, false),
            (Some(of(&["unknown"])), true, false),
            (Some(of(&["no asker"])), true, false),
            (Some(of(&["private window"])), true, true),
            (Some(of(&["shop.example", "sent in a private window"])), true, true),
            (None, true, false),
        ] {
            let place = place.as_deref();
            assert_eq!((is_out(place, &bank), is_out(place, &none)), (with_site, without), "{place:?}");
        }
    }
}
