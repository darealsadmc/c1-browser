//! What the filters of the page look at in an event. interface/filter.js reads the same things out of its items.

use super::rows::{lossy, Row, What};
use super::words::{failure_of, line_of};
use crate::filter::{self, Count};
use c1_core::recording::cookies::Rules;
use c1_core::recording::text::Text;

/// An event in a list, and since when its times count
pub struct Line<'a> {
    pub row: &'a Row,
    pub started: f64,
}
/// Fields that the page works out for itself and that nobody knows here yet
const MISSING: [(&str, &str); 2] = [
    ("party", "Whose a server is can not be asked here yet. Use host:"),
    ("mark", "Marks are only known in the C1 page"),
];
/// Why a field can not be asked for, where the page can
pub fn refusal(name: &str) -> Option<&'static str> {
    MISSING.iter().find(|(one, _)| *one == name).map(|(_, why)| *why)
}

fn of(text: &Option<Text>) -> String {
    text.as_ref().map(lossy).unwrap_or_default()
}
/// The names of Blink in older recordings, such as V8Navigator_UserAgent_AttributeGetter
fn spoken(name: &str) -> String {
    let name = name.strip_prefix("V8").unwrap_or(name);
    let ends = ["_AttributeGetter", "_Method", "_Constructor", "_AttributeSetter"];
    ends.iter().find_map(|end| name.strip_suffix(end)).unwrap_or(name).replace('_', ".")
}
fn op(row: &Row) -> String {
    let word = match &row.what {
        What::Run { .. } => "run",
        What::Take { how, .. } => match how.as_deref() {
            None | Some("read") => "get",
            Some("read by name") => "get by name",
            Some("read by index") => "get by index",
            Some("deleted by name") => "delete by name",
            Some("called") => "call",
            Some("added a") => "listen",
            Some("took away the") => "unset",
            Some("was answered") => "resolve",
            Some("was refused") => "reject",
            Some(how) => how,
        },
        What::Send(send) => return of(&send.method),
        What::Store(store) if store.removes => "del cookie",
        What::Store(_) => "cookie",
        What::Message { from: None, .. } => "post",
        What::Message { .. } => "recv",
        What::Wasm(wasm) if wasm.is_into => "js→wasm",
        What::Wasm(_) => "wasm→js",
        What::Pause { .. } => "break",
        What::Crash { .. } => "crash",
        What::Agent { .. } => "agent",
    };
    word.to_string()
}
fn value(row: &Row) -> String {
    let value = match &row.what {
        What::Take { value, .. } | What::Message { value, .. } | What::Agent { value, .. } => value,
        What::Wasm(wasm) => &wasm.value,
        _ => &None,
    };
    Some(of(value)).filter(|value| value != "undefined").unwrap_or_default()
}
/// The host with its port, or the beginning of an address that has none
fn host(url: &str) -> String {
    if url.starts_with("webrtc:") {
        return "webrtc".into();
    }
    match url.split_once("://").map(|(_, rest)| rest.split(['/', '?', '#']).next().unwrap_or_default()) {
        Some(host) if !host.is_empty() => host.rsplit('@').next().unwrap_or_default().to_string(),
        _ => url.chars().take(40).collect(),
    }
}
fn path(url: &str) -> String {
    let Some((_, rest)) = url.split_once(':') else { return String::new() };
    let path = match rest.strip_prefix("//") {
        Some(rest) => rest.find(['/', '?', '#']).map_or("", |at| &rest[at..]),
        None => rest,
    };
    let path = path.split(['?', '#']).next().unwrap_or_default();
    if path.is_empty() && rest.starts_with("//") { "/" } else { path }.to_string()
}

impl filter::Row for Line<'_> {
    fn texts(&self, name: &str) -> Vec<String> {
        let row = self.row;
        let who = row.who.as_ref().filter(|who| !who.is_hidden);
        let text = match name {
            "op" => op(row),
            "kind" => row.what.kind().to_string(),
            "api" => match &row.what {
                What::Take { name, how: Some(_), .. } => lossy(name),
                What::Take { name, .. } => spoken(&lossy(name)),
                _ => String::new(),
            },
            "value" => value(row),
            "args" => {
                let args = match &row.what {
                    What::Take { args, .. } => &args[..],
                    What::Wasm(wasm) => wasm.args.as_deref().unwrap_or_default(),
                    _ => &[],
                };
                args.iter().map(lossy).collect::<Vec<_>>().join(" ")
            }
            "fn" => return who.map(|who| lossy(&who.function)).filter(|name| !name.is_empty()).into_iter().collect(),
            "func" => {
                return who.map(|who| format!("{} {}", lossy(&who.function), lossy(&who.url))).into_iter().collect()
            }
            "script" | "src" => who.map(|who| lossy(&who.url)).unwrap_or_default(),
            "host" => match &row.what {
                What::Send(send) => host(&lossy(&send.url)),
                What::Store(store) => of(&store.domain),
                _ => String::new(),
            },
            "url" => match &row.what {
                What::Send(send) => lossy(&send.url),
                _ => of(&row.url),
            },
            "path" => match &row.what {
                What::Send(send) => path(&lossy(&send.url)),
                _ => String::new(),
            },
            "method" => match &row.what {
                What::Send(send) => of(&send.method),
                _ => String::new(),
            },
            "type" => match &row.what {
                What::Send(send) => send.holds.as_deref().map_or_else(|| of(&send.kind), String::from),
                _ => String::new(),
            },
            "cat" => match &row.what {
                What::Take { group, .. } => group.to_string(),
                _ => String::new(),
            },
            "worker" => of(&row.worker),
            "world" => of(&row.world),
            "error" => match &row.what {
                What::Send(send) => failure_of(send).map(|error| lossy(&error.told)).unwrap_or_default(),
                _ => String::new(),
            },
            "said" => line_of(row),
            _ => String::new(),
        };
        vec![text]
    }
    fn number(&self, name: &str) -> Count {
        let row = self.row;
        let known = |n: Option<f64>| n.map_or(Count::Unknown, Count::Is);
        let send = match &row.what {
            What::Send(send) => Some(send),
            _ => None,
        };
        match name {
            "status" => send.map_or(Count::Never, |send| known(send.status)),
            "up" => known(send.map(|send| send.sent)),
            "down" => known(send.map(|send| send.received + send.missing)),
            "took" => known(send.and_then(|send| send.took)),
            "ms" => match row.what {
                What::Run { ms, .. } => Count::Is(ms),
                _ => Count::Unknown,
            },
            "n" => Count::Is(match &row.what {
                What::Run { count, .. } => *count,
                What::Take { count, .. } => count.unwrap_or(1.0),
                What::Store(store) => store.count,
                What::Wasm(wasm) => wasm.count.unwrap_or(1.0),
                _ => 1.0,
            }),
            "pid" => known(row.pid),
            "id" => known(row.event),
            "t" => Count::Is(row.at - self.started),
            "script" => known(row.who.as_ref().and_then(|who| who.script).map(|script| script as f64)),
            "error" => match send.and_then(failure_of).and_then(|error| error.number) {
                Some(number) => Count::Is(-(number as f64)),
                None => Count::Never,
            },
            _ => Count::Never,
        }
    }
    fn says(&self, low: &str, room: &mut Vec<u8>) -> bool {
        super::holds(&super::words::searched(self.row, room), low.as_bytes())
    }
}

/// One word for what the answer of a request holds, from what the server says and what the browser wanted it for
pub fn holds_what(sent: &Rules, got: &Rules, method: &str, url: &str, kind: &str) -> String {
    let header = |rules: &Rules, name: &str| {
        let found = rules.iter().find(|(key, _)| lossy(key).eq_ignore_ascii_case(name));
        found.map(|(_, value)| lossy(value).to_lowercase()).filter(|value| !value.is_empty())
    };
    if method == "WebSocket" {
        return "socket".into();
    }
    let told = header(got, "content-type");
    if let Some(told) = told.as_ref().filter(|told| !is_vague(told)) {
        return word_of(told).into();
    }
    if let Some(wanted) = header(sent, "sec-fetch-dest").as_deref().and_then(wanted) {
        return wanted.into();
    }
    if path(url).to_ascii_lowercase().ends_with(".wasm") {
        return "WASM".into();
    }
    match told {
        Some(told) => if told.starts_with("text") { "text" } else { "data" }.into(),
        None => wanted(&kind.to_lowercase()).unwrap_or(kind).into(),
    }
}
fn is_vague(told: &str) -> bool {
    let all = ["octet-stream", "x-binary", "unknown"];
    let rest = told.strip_prefix("application/").or_else(|| told.strip_prefix("binary/"));
    rest.is_some_and(|rest| all.iter().any(|one| rest.starts_with(one)))
        || ["text/plain", "*/*", "unknown/unknown"].iter().any(|one| told.starts_with(one))
}
fn word_of(told: &str) -> &'static str {
    let has = |parts: &[&str]| parts.iter().any(|part| told.contains(part));
    let begins = |parts: &[&str]| parts.iter().any(|part| told.starts_with(part));
    match () {
        _ if has(&["javascript", "ecmascript"]) => "script",
        _ if has(&["wasm"]) => "WASM",
        _ if has(&["css"]) => "style",
        _ if begins(&["image"]) => "image",
        _ if has(&["font"]) => "font",
        _ if begins(&["audio", "video"]) || has(&["mpegurl", "dash+xml"]) => "media",
        _ if has(&["html"]) => "page",
        _ if has(&["json"]) => "JSON",
        _ if begins(&["text"]) || has(&["xml"]) => "text",
        _ => "data",
    }
}
fn wanted(what: &str) -> Option<&'static str> {
    Some(match what {
        "stylesheet" | "style" => "style",
        "media" | "audio" | "video" | "track" => "media",
        "script" | "worker" | "sharedworker" | "serviceworker" => "script",
        "image" => "image",
        "font" => "font",
        "document" | "iframe" | "frame" => "page",
        _ => return None,
    })
}
