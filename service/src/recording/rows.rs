//! One event in the shape in which questions ask about it, whether it comes from an open recording or from the table of
//! a saved session.

use super::filtered::holds_what;
use c1_core::ir::json::{self, Json};
use c1_core::recording::cookies::Rules;
use c1_core::recording::counts::Mark;
use c1_core::recording::deeds::Ending;
use c1_core::recording::items::By;
use c1_core::recording::session::{Doing, Item, Send};
use c1_core::recording::text::Text;
use c1_core::recording::wasm::Call;
use c1_core::recording::who::Who;
use std::borrow::Cow;
use std::sync::Arc;

pub type Word = Cow<'static, str>;
#[derive(Clone, Debug)]
pub struct Row {
    /// Its number for whoever asks. A saved session can lack one for what its recording holds.
    pub event: Option<f64>,
    pub at: f64,
    pub page: Option<Text>,
    /// Of a worker that serves a whole site
    pub site: Option<Text>,
    pub worker: Option<Text>,
    pub url: Option<Text>,
    pub world: Option<Text>,
    pub pid: Option<f64>,
    /// The record it came from. What only the network saw has none.
    pub mark: Option<Mark>,
    pub who: Option<Arc<Who>>,
    /// A field that was not read, and why
    pub unread: Option<Text>,
    pub what: What,
}
#[derive(Clone, Debug)]
pub enum What {
    Run {
        count: f64,
        ms: f64,
    },
    Take {
        group: Word,
        name: Text,
        how: Option<Word>,
        count: Option<f64>,
        value: Option<Text>,
        args: Arc<[Text]>,
    },
    Store(Stored),
    Message {
        name: Option<Text>,
        value: Option<Text>,
        from: Option<From>,
    },
    Wasm(Wasm),
    Send(Sent),
    Pause {
        name: Text,
        is_over: bool,
    },
    /// Nothing is known of how for one from a saved session
    Crash {
        ending: Option<Ending>,
        is_part: bool,
    },
    Agent {
        name: Text,
        value: Option<Text>,
    },
}
#[derive(Clone, Debug)]
pub struct Stored {
    pub by: Word,
    pub api: Option<Text>,
    pub name: Text,
    pub domain: Option<Text>,
    pub removes: bool,
    pub changed: bool,
    pub count: f64,
    pub is_refused: bool,
    pub because: Option<Text>,
    pub is_stored: Option<bool>,
}
/// Who sent a message that somebody received
#[derive(Clone, Debug)]
pub struct From {
    pub who: Option<Arc<Who>>,
    pub url: Option<Text>,
}
#[derive(Clone, Debug)]
pub struct Sent {
    pub method: Option<Text>,
    /// What the browser wanted it for
    pub kind: Option<Text>,
    /// What came back, in a word
    pub holds: Option<String>,
    /// Its row in the saved session, which has the headers
    pub request: Option<f64>,
    pub url: Text,
    pub status: Option<f64>,
    pub error: Option<Text>,
    pub is_unfinished: bool,
    pub sent: f64,
    pub received: f64,
    /// How many bytes of the answer were lost
    pub missing: f64,
    pub took: Option<f64>,
}
#[derive(Clone, Debug)]
pub struct Wasm {
    pub is_into: bool,
    pub name: Text,
    pub module: Text,
    pub function: f64,
    pub total: f64,
    pub count: Option<f64>,
    pub args: Option<Arc<[Text]>>,
    pub value: Option<Text>,
    pub threw: bool,
    pub is_cut: bool,
    /// Which argument names it, how long it is, and its text, or its bytes as hex
    pub memory: Option<(f64, f64, Option<Text>, Text)>,
}

impl What {
    pub fn kind(&self) -> &'static str {
        match self {
            What::Run { .. } => "run",
            What::Take { .. } => "take",
            What::Store(_) => "store",
            What::Message { .. } => "message",
            What::Wasm(_) => "wasm",
            What::Send(_) => "send",
            What::Pause { .. } => "pause",
            What::Crash { .. } => "crash",
            What::Agent { .. } => "agent",
        }
    }
}

impl Row {
    /// Nothing for what is left out, and for what the browser did for itself
    pub fn of(item: &Item) -> Option<Row> {
        (!item.is_own).then(|| Row::with_own(item)).flatten()
    }
    /// Nothing for what is left out
    pub fn with_own(item: &Item) -> Option<Row> {
        let what = match &item.doing {
            Doing::Veiled(_) => return None,
            Doing::Run { count, ms } => What::Run { count: *count, ms: *ms },
            Doing::Take(take) => What::Take {
                group: take.group.into(),
                name: take.name.clone(),
                how: Some(take.how.into()),
                count: take.count,
                value: take.value.clone(),
                args: take.args.as_deref().unwrap_or_default().into(),
            },
            Doing::Store { store, .. } => What::Store(Stored {
                by: match store.by {
                    By::Script => "script".into(),
                    By::Server => "server".into(),
                    By::Unknown => "unknown".into(),
                },
                api: store.api.clone(),
                name: store.name.clone(),
                domain: Some(store.domain.clone()),
                removes: store.removes,
                changed: false,
                count: store.count as f64,
                is_refused: store.refused.is_some(),
                because: store.refused.clone(),
                is_stored: Some(store.is_stored),
            }),
            Doing::Message { name, value, from } => What::Message {
                name: Some(name.clone()).filter(|name| !name.is_empty()),
                value: Some(value.clone()),
                from: from.as_ref().map(|from| From { who: from.who.clone(), url: from.url.clone() }),
            },
            Doing::Wasm(call) => What::Wasm(Wasm::of(call)),
            Doing::Send(send) => What::Send(Sent {
                method: send.method.clone(),
                kind: send.kind.clone(),
                holds: Some(holds_of(item, send)),
                request: None,
                url: item.url.clone().unwrap_or_default(),
                status: send.status.map(|n| n as f64),
                error: send.error.clone(),
                is_unfinished: send.is_unfinished,
                sent: send.sent,
                received: send.received,
                missing: send.missing.unwrap_or_default() as f64,
                took: send.took,
            }),
            Doing::Pause { pause, is_over } => What::Pause { name: pause.name.clone(), is_over: *is_over },
            Doing::Crash(crash) => What::Crash { ending: Some(crash.ending.clone()), is_part: crash.is_part },
            Doing::Agent(deed) => What::Agent { name: deed.name.clone(), value: deed.value.clone() },
        };
        Some(Row {
            event: Some(item.id as f64),
            at: item.at,
            page: item.page.clone(),
            site: None,
            worker: item.worker.clone(),
            url: item.url.clone(),
            world: item.world.clone(),
            pid: item.pid.map(f64::from),
            mark: item.mark,
            who: item.who.clone(),
            unread: item.unread.clone(),
            what,
        })
    }
    /// As the program that saved the session wrote it, or what is wrong with it
    pub fn saved(event: i64, data: &str) -> Result<Row, String> {
        // The ways to an event are most of what is saved of it, and no question here asks for them.
        let all = json::read_without(data, DEEPEST, &["why", "stack", "raw"]);
        let all = Saved(all.map_err(|why| format!("event {event}: {why}"))?);
        let wrong = |field: &str| format!("event {event} has no {field}");
        let need = |field: &str| all.text(field).ok_or_else(|| wrong(field));
        let count = |field: &str| all.number(field);
        let word = |field: &str| all.text(field).map(|text| -> Word { lossy(&text).into() });
        let what = match all.text("kind").ok_or_else(|| wrong("kind"))?.as_str().unwrap_or_default() {
            "run" => What::Run {
                count: count("count").ok_or_else(|| wrong("count"))?,
                ms: count("ms").ok_or_else(|| wrong("ms"))?,
            },
            "take" => What::Take {
                group: word("group").ok_or_else(|| wrong("group"))?,
                name: need("name")?,
                how: word("how").filter(|how| !how.is_empty()),
                count: count("count"),
                value: all.text("value"),
                args: all.texts("args").unwrap_or_default().into(),
            },
            "store" => What::Store(Stored {
                by: word("by").ok_or_else(|| wrong("by"))?,
                api: all.text("api"),
                name: all.text("name").unwrap_or_default(),
                domain: all.text("domain"),
                removes: all.is("removes"),
                changed: all.is("changed"),
                count: count("count").unwrap_or(1.0),
                is_refused: all.is("refused"),
                because: all.text("because").filter(|because| !because.is_empty()),
                is_stored: matches!(all.0.get("stored"), Some(Json::Bool(_))).then(|| all.is("stored")),
            }),
            "message" => What::Message {
                name: all.text("name"),
                value: all.text("value"),
                from: match all.text("how") {
                    Some(how) if how.is("sent") => None,
                    _ => {
                        let from = Saved(all.0.get("from").cloned().ok_or_else(|| wrong("from"))?);
                        Some(From { who: from.who("who"), url: from.text("url") })
                    }
                },
            },
            "wasm" => What::Wasm(Wasm {
                is_into: all.text("how").is_some_and(|how| how.is("called into")),
                name: need("name")?,
                module: need("module")?,
                function: count("function").unwrap_or_default(),
                total: count("total").unwrap_or_default(),
                count: count("count"),
                args: all.texts("args").map(Arc::from),
                value: all.text("value"),
                threw: all.is("threw"),
                is_cut: all.is("cut"),
                memory: all.0.get("memory").map(|memory| {
                    let memory = Saved(memory.clone());
                    let number = |field| memory.number(field).unwrap_or_default();
                    (number("argument"), number("size"), memory.text("text"), memory.text("hex").unwrap_or_default())
                }),
            }),
            "send" => What::Send(Sent {
                method: all.text("method"),
                kind: all.text("type"),
                holds: None,
                request: count("request"),
                url: need("url")?,
                status: count("status"),
                error: all.text("error").filter(|error| !error.is_empty()),
                is_unfinished: all.is("unfinished"),
                sent: count("sent").unwrap_or_default(),
                received: count("received").unwrap_or_default(),
                missing: count("missing").unwrap_or_default(),
                took: count("took"),
            }),
            "pause" => What::Pause { name: need("name")?, is_over: all.is("over") },
            "crash" => What::Crash { ending: None, is_part: all.is("part") },
            "agent" => What::Agent { name: need("name")?, value: all.text("value") },
            _ => return Err(format!("event {event} is of a kind that is not known here")),
        };
        let text = |field| all.text(field).filter(|text| !text.is_empty());
        Ok(Row {
            event: Some(event as f64),
            at: count("at").ok_or_else(|| wrong("at"))?,
            page: all.text("page"),
            site: all.text("site"),
            worker: text("worker"),
            url: all.text("url"),
            world: text("world"),
            pid: count("pid"),
            mark: all.0.get("mark").and_then(Json::list).and_then(|mark| {
                let part = |n: usize| mark.get(n).and_then(Json::count).and_then(|part| u32::try_from(part).ok());
                let Some(Json::Number(at)) = mark.get(2) else { return None };
                Some((part(0)?, part(1)?, *at))
            }),
            who: all.who("who"),
            unread: None,
            what,
        })
    }
}
fn holds_of(item: &Item, send: &Send) -> String {
    let none = Rules::new();
    let text = |text: &Option<Text>| text.as_ref().map(lossy).unwrap_or_default();
    let (sent, got) = (send.sent_headers.as_ref().unwrap_or(&none), send.headers.as_ref().unwrap_or(&none));
    holds_what(sent, got, &text(&send.method), &text(&item.url), &text(&send.kind))
}
impl Wasm {
    fn of(call: &Call) -> Wasm {
        Wasm {
            is_into: call.is_into,
            name: call.name.clone(),
            module: call.module.as_str().into(),
            function: call.function as f64,
            total: call.total as f64,
            count: Some(call.count as f64),
            args: call.args.as_deref().map(Arc::from),
            value: call.value.clone(),
            threw: call.threw,
            is_cut: call.is_cut,
            memory: call.memory.as_ref().map(|memory| {
                let hex = memory.bytes.iter().map(|byte| format!("{byte:02x}")).collect::<String>();
                (memory.argument as f64, memory.size as f64, memory.text.clone(), hex.into())
            }),
        }
    }
}

const DEEPEST: usize = 200;
pub(super) fn lossy(text: &Text) -> String {
    String::from_utf8_lossy(text.bytes()).into_owned()
}
fn text_of(json: &Json) -> Option<Text> {
    let Json::Text(text) = json else { return None };
    Some(match text.as_str() {
        Some(text) => text.into(),
        None => Text::utf16(&text.units().into_iter().flat_map(u16::to_le_bytes).collect::<Vec<u8>>()),
    })
}
/// The fields of an event in the table
struct Saved(Json);
impl Saved {
    fn text(&self, name: &str) -> Option<Text> {
        self.0.get(name).and_then(text_of)
    }
    fn texts(&self, name: &str) -> Option<Vec<Text>> {
        Some(self.0.get(name)?.list()?.iter().filter_map(text_of).collect())
    }
    fn number(&self, name: &str) -> Option<f64> {
        match self.0.get(name) {
            Some(Json::Number(n)) => Some(*n),
            _ => None,
        }
    }
    fn is(&self, name: &str) -> bool {
        match self.0.get(name) {
            None | Some(Json::Null | Json::Bool(false)) => false,
            Some(Json::Text(text)) => text.as_str() != Some(""),
            Some(Json::Number(n)) => *n != 0.0,
            _ => true,
        }
    }
    fn who(&self, name: &str) -> Option<Arc<Who>> {
        let who = Saved(self.0.get(name).filter(|who| matches!(who, Json::Object(_)))?.clone());
        let place = |field| who.number(field).unwrap_or_default() as u32;
        Some(Arc::new(Who {
            url: who.text("url").unwrap_or_default(),
            line: place("line"),
            column: place("column"),
            function: who.text("fn").unwrap_or_default(),
            script: who.0.get("script").and_then(Json::count).map(|script| script as usize),
            is_hidden: who.is("isHidden"),
            ..Who::default()
        }))
    }
}
