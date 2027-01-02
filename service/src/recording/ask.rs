//! The commands `events` and `overview`: what an agent sends, and the whole answer it gets.

use super::events::{events, Asked};
use super::filtered::refusal;
use super::live::LIVE;
use super::open::{number_in, Opened, Opener};
use super::shorter::shorter;
use super::{blind, overview, Book};
use crate::filter::Filter;
use crate::json::Json;
use crate::rights::{Level, Rights, CHANGED};
use crate::told::{marked, Making, Told};
use c1_core::recording::session::Session;

const LIST: &str =
    "\"live\" for the open browser, the number of a saved session, or a file; recordings lists what there is";
const RECORDING: &str = "Instead of a saved session: live for the C1 browser that is open now, or any other recording";
const KIND: &str = "agent (what an agent did), run, take, send (to a server), store, message (between windows, frames and workers), wasm (calls between JavaScript and WASM), console (what the page wrote there, and errors nobody caught), or pause (the page was asked to stop there; only in recordings that are not saved)";
const KINDS: [&str; 10] = ["run", "take", "send", "store", "message", "wasm", "console", "pause", "crash", "agent"];
const MOST: f64 = 9_007_199_254_740_991.0;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Command {
    Overview,
    Events,
}
impl Command {
    pub fn named(name: &str) -> Option<Command> {
        match name {
            "overview" => Some(Command::Overview),
            "events" => Some(Command::Events),
            _ => None,
        }
    }
    fn name(self) -> &'static str {
        match self {
            Command::Overview => "overview",
            Command::Events => "events",
        }
    }
}
enum Source {
    Saved(i64),
    Recording(String),
}
struct Question {
    source: Source,
    asked: Asked,
}

/// What the command is asked with. An error says what to do next, because whoever reads it has nothing else to go by.
fn understood(command: Command, input: &Json) -> Result<Question, String> {
    let Json::Object(fields) = input else { return Err("Arguments must be an object".into()) };
    let mut asked = Asked { kind: None, text: None, filter: None, page: None, after: 0.0, limit: 50 };
    let (mut id, mut recording) = (None, None);
    let takes = match command {
        Command::Overview => "recording",
        Command::Events => "recording, kind, text, page, after, limit",
    };
    for (key, _) in fields {
        let value = input.get(key).unwrap_or(&Json::Null);
        let is_known = key == "id" || takes.split(", ").any(|one| one == key);
        if !is_known {
            return Err(format!("Unknown argument {key}. {} takes {takes}", command.name()));
        }
        if value.as_text().is_some_and(is_shortened) {
            let whole = "this address was shortened for you. request, value and source show it whole";
            return Err(format!("Invalid {key}: {whole}"));
        }
        let wrong = |expected: &str| format!("Invalid {key}: expected {expected}");
        let number = |about: &str, least: f64, most: f64| {
            let n = match value {
                Json::Number(text) => text.parse::<f64>().ok(),
                Json::Text(text) if text.len() <= 15 => {
                    text.parse::<i64>().ok().filter(|_| !text.starts_with('+')).map(|n| n as f64)
                }
                _ => None,
            };
            let range = if most < MOST { format!(" ({least} to {most})") } else { String::new() };
            n.filter(|n| n.fract() == 0.0 && (least..=most).contains(n))
                .ok_or_else(|| wrong(&format!("{about}{range}")))
        };
        let text = |about: &str| {
            let text = match value {
                Json::Number(text) => text.parse::<f64>().ok().map(c1_core::value::text_of_number),
                other => other.as_text().map(String::from),
            };
            text.filter(|text| !text.is_empty()).ok_or_else(|| wrong(about))
        };
        match key.as_str() {
            "id" => id = Some(number("Instance id", 1.0, MOST)? as i64),
            "recording" => recording = Some(text(RECORDING)?),
            "kind" => {
                let about = format!("{KIND}; one of {}", KINDS.join(", "));
                asked.kind =
                    Some(text(&about).ok().filter(|kind| KINDS.contains(&kind.as_str())).ok_or(wrong(&about))?);
            }
            "text" => {
                let query = text("Text in the event, its script or its address")?;
                match Filter::is_plain(&query) {
                    true => asked.text = Some(query.into()),
                    false => asked.filter = Some(filter_of(&query).map_err(|why| format!("Invalid text: {why}"))?),
                }
            }
            "page" => asked.page = Some(number("Page number from overview", 1.0, MOST)? as usize),
            "after" => asked.after = number("Continue after this event", 0.0, MOST)?,
            _ => asked.limit = number("Maximum events, default 50", 1.0, 500.0)? as usize,
        }
    }
    let source = match (id, recording) {
        (Some(id), None) => Source::Saved(id),
        (None, Some(recording)) => match number_in(&recording) {
            Some(id) => Source::Saved(id),
            None => Source::Recording(recording),
        },
        (None, None) => return Err(format!("Missing recording: {LIST}")),
        _ => return Err("Give either id or recording, and not both".into()),
    };
    Ok(Question { source, asked })
}
fn filter_of(query: &str) -> Result<Filter, String> {
    let filter = Filter::read(query)?;
    let why = filter.names().find_map(|name| Some(format!("{name}: {}", refusal(name)?)));
    why.map_or(Ok(filter), Err)
}
/// An address as it was cut for a model. Nothing would be found with it.
fn is_shortened(text: &str) -> bool {
    let Some((scheme, rest)) = text.split_once(':') else { return false };
    let is_name = !scheme.is_empty() && scheme.chars().all(|c| c.is_ascii_alphanumeric() || "_-".contains(c));
    let rest = rest.split(c1_core::value::is_space).next().unwrap_or_default();
    let parts: Vec<&str> = rest.split('…').collect();
    let is_count = |part: &&str| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit());
    is_name && parts.len() > 2 && parts[1..parts.len() - 1].iter().any(is_count)
}

const LIVE_ONE: &str = "seen live: a page really did this on the network";
const REPLAY: &str = "seen in a replay: offline, with the recorded answers";
const FILE: &str = "read from a recording that is not saved here";
const SHOWN: &str = "off: the person turned redaction off";

struct Found {
    told: Making,
    lacks_private: bool,
}
fn from_recording(command: Command, asked: &Asked, opened: &Opened) -> Result<Found, String> {
    let (session, book) = (&opened.session, &opened.book);
    let told = match command {
        Command::Overview => {
            let told = overview::overview(book).some("cannot_tell", blind::cannot_tell(session));
            told.add("next", overview::OF_RECORDING)
        }
        Command::Events => with_blind(events(book, asked)?, asked, session, book),
    };
    Ok(Found { told, lacks_private: book.lacks_private })
}
/// An answer without events, with what of the recording could hide them
fn with_blind(answer: super::events::Answer, asked: &Asked, session: &Session, book: &Book) -> Making {
    if answer.total > 0 {
        return answer.told;
    }
    let page = asked.page.and_then(|page| book.pages.get(page - 1)).map(|page| &page.id);
    let hides = blind::could_hide(session, asked.kind.as_deref(), asked.text.as_ref(), page);
    answer.told.some("could_hide", hides)
}

/// A person can hide a site while a long answer is made.
fn as_before(before: &Rights, now: &Rights) -> Result<(), String> {
    match now.hidden.iter().any(|site| !before.hidden.contains(site)) || (now.redacts && !before.redacts) {
        true => Err(CHANGED.into()),
        false => Ok(()),
    }
}

impl Opener {
    /// The answer of one of these commands, as `result` of it
    pub fn answer(&self, command: Command, input: &Json) -> Result<Told, String> {
        let before = self.profile.rights()?;
        let answer = self.made(command, input, &before);
        // A site that was hidden at any time of it is hidden in all of it.
        as_before(&before, &self.profile.rights()?)?;
        answer
    }
    fn made(&self, command: Command, input: &Json, rights: &Rights) -> Result<Told, String> {
        let Question { source, asked } = understood(command, input)?;
        if rights.level == Level::Structure || rights.redacts {
            return Err(format!("{} can not hide contents and secrets here yet, so it tells nothing", command.name()));
        }
        let (found, evidence) = self.found(command, &source, &asked, &rights.hidden)?;
        let private = found.lacks_private.then_some("left out, agents never see them");
        let told = found.told.some("private_windows", private);
        let told = marked(told.object(), "");
        let Told::Object(fields) = told else { return Err("The answer has no fields".into()) };
        let told = shorter(Making(fields).add("evidence", evidence).object());
        let Told::Object(fields) = told else { return Err("The answer has no fields".into()) };
        Ok(Making(fields).add("hidden_values", SHOWN).object())
    }
    fn found(
        &self,
        command: Command,
        source: &Source,
        asked: &Asked,
        hidden: &[String],
    ) -> Result<(Found, &'static str), String> {
        let id = match source {
            Source::Recording(name) => {
                let found = self.ask(name, hidden, |opened| from_recording(command, asked, opened))?;
                return Ok((found, if name == LIVE { LIVE_ONE } else { FILE }));
            }
            Source::Saved(id) => *id,
        };
        let session = self.store.session(id)?;
        let evidence = if session.is_replay { REPLAY } else { LIVE_ONE };
        let name = id.to_string();
        if session.holds_hidden(hidden) {
            return Ok((self.ask(&name, hidden, |opened| from_recording(command, asked, opened))?, evidence));
        }
        let book = self.saved(&session, hidden)?;
        let told = match command {
            Command::Overview => overview::overview(&book).add("next", overview::OF_SAVED),
            Command::Events => {
                let answer = events(&book, asked)?;
                let (total, told) = (answer.total, answer.told);
                // Only the recording knows what it could not see. An older session has none, and then nothing is said.
                let blind = (total == 0).then(|| {
                    self.ask(&name, hidden, |opened| {
                        let none = super::events::Answer { total, told: Making::default() };
                        Ok(with_blind(none, asked, &opened.session, &opened.book))
                    })
                });
                told.all(blind.and_then(Result::ok).unwrap_or_default().0)
            }
        };
        Ok((Found { told, lacks_private: book.lacks_private }, evidence))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_answer_is_not_given_when_more_is_hidden_by_then() {
        let rights = |hidden: &[&str], redacts| Rights {
            level: Level::Read,
            sites: Vec::new(),
            hidden: hidden.iter().map(|site| site.to_string()).collect(),
            redacts,
        };
        let before = rights(&["a.example"], false);
        assert_eq!(as_before(&before, &before), Ok(()));
        assert_eq!(as_before(&before, &rights(&[], false)), Ok(()));
        for now in [rights(&["a.example", "b.example"], false), rights(&["b.example"], false), rights(&[], true)] {
            assert!(as_before(&before, &now).is_err());
        }
    }
}
