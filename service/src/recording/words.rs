//! One event in words: a line of text, in which filters look, and the object an agent gets.

use super::rows::{From, Row, Sent, Stored, Wasm, What};
use crate::told::{Fields, Making, Told};
use c1_core::recording::address::{host_of, HIDDEN};
use c1_core::recording::net_errors;
use c1_core::recording::text::Text;
use c1_core::recording::who::Who;
use c1_core::text;
use std::sync::Arc;

pub type By = Option<Arc<Who>>;

fn address(who: &Who) -> Text {
    if who.url.is_empty() {
        "(no address)".into()
    } else {
        who.url.clone()
    }
}
pub fn place(who: &By) -> Option<Text> {
    let who = who.as_ref()?;
    if who.is_hidden {
        return Some(HIDDEN.into());
    }
    let at = text![address(who), ":", u64::from(who.line), ":", u64::from(who.column)];
    Some(if who.function.is_empty() { at } else { text![who.function, " ", at] })
}
/// For an agent: our words, and apart from them everything the page chose, such as names, addresses and values
pub fn by(who: &By) -> Told {
    match who {
        None => Told::Null,
        Some(who) if who.is_hidden => HIDDEN.into(),
        Some(who) => Making::default()
            .some("fn", (!who.function.is_empty()).then(|| who.function.clone()))
            .add("url", address(who))
            .add("line", f64::from(who.line))
            .add("column", f64::from(who.column))
            .page("script"),
    }
}
pub fn from_whom(from: &From) -> Told {
    match &from.who {
        Some(_) => by(&from.who),
        None => by(&Some(Who::server(from.url.clone()))),
    }
}
pub fn from_where(from: &From) -> Text {
    place(&from.who).or_else(|| from.url.clone()).unwrap_or_default()
}

pub struct Failure {
    /// As Chromium names it, such as `net::ERR_FAILED`, or a word of the debugging interface
    pub told: Text,
    pub number: Option<u64>,
}
pub fn failure_of(send: &Sent) -> Option<Failure> {
    let error = send.error.clone()?;
    let text = error.as_str().unwrap_or_default();
    if let Some(number) = text.strip_prefix("net error -").and_then(|number| number.parse().ok()) {
        let told = net_errors::name_of(number).map_or(error, |name| text!["net::ERR_", name]);
        return Some(Failure { told, number: Some(number) });
    }
    let name = text.strip_prefix("net::ERR_").map(|name| {
        let end = name.find(|c: char| !c.is_ascii_alphanumeric() && c != '_').unwrap_or(name.len());
        &name[..end]
    });
    match name.filter(|name| !name.is_empty()) {
        Some(name) => Some(Failure { told: text!["net::ERR_", name], number: net_errors::number_of(name) }),
        None => Some(Failure { told: error, number: None }),
    }
}
/// What came back for a request. A code and an error can both be there: an answer that the page was not given, or that
/// broke off.
pub fn answer_of(send: &Sent) -> String {
    let status = send.status.filter(|status| *status != 0.0).map(|status| status.to_string());
    let error = failure_of(send).map(|error| String::from_utf8_lossy(error.told.bytes()).into_owned());
    let rest = send.is_unfinished.then(|| "not ended".to_string());
    status.into_iter().chain(error).chain(rest).collect::<Vec<_>>().join(" ")
}
/// The host of an address, or its beginning where it has none
pub fn host(url: &Text) -> Text {
    if let Ok(Some(host)) = host_of(url) {
        return host.into();
    }
    let of_others = || {
        let (scheme, rest) = url.as_str()?.trim().split_once("://")?;
        let host = rest.split(['/', '?', '#', '\\']).next()?.rsplit('@').next()?;
        let is_web = ["http", "https", "ws", "wss", "file"].contains(&scheme.to_ascii_lowercase().as_str());
        let is_name = !host.is_empty() && host.bytes().all(|b| b.is_ascii_alphanumeric() || b"-._~:[]".contains(&b));
        (is_name && !is_web && !scheme.contains(':')).then(|| host.into())
    };
    of_others().unwrap_or_else(|| url.first(60))
}

pub fn did_of(wasm: &Wasm) -> &'static str {
    if wasm.is_into {
        "a script called into WASM"
    } else {
        "WASM called out to JavaScript"
    }
}
pub fn writer(by: &str) -> String {
    if by == "unknown" {
        "somebody not known".into()
    } else {
        format!("a {by}")
    }
}
/// `n.toFixed(1)`: of two that are as near, the larger one
fn with_one_digit(n: f64) -> String {
    let is_tie = (n * 4.0).fract() == 0.0 && (n * 4.0) % 2.0 != 0.0;
    format!("{:.1}", if is_tie { ((n * 10.0).floor() + 1.0) / 10.0 } else { n })
}
fn times(n: f64) -> Text {
    text![n, if n == 1.0 { " time" } else { " times" }]
}
fn joined(all: &[Text]) -> Text {
    let mut out = Text::default();
    for (n, one) in all.iter().enumerate() {
        out = if n > 0 { text![out, ", ", one] } else { one.clone() };
    }
    out
}
const AGENT: &str = "an agent ";

pub fn said(row: &Row) -> Text {
    let none = Text::default;
    match &row.what {
        What::Wasm(wasm) => said_of_wasm(wasm),
        What::Agent { name, value } => {
            let value = value.as_ref().filter(|value| !value.is_empty());
            text![AGENT, name, value.map_or(none(), |value| text![": ", value])]
        }
        What::Pause { name, is_over } => {
            let stands = if *is_over { "stood" } else { "stands" };
            let process = row.pid.unwrap_or_default();
            text![stands, " still at ", name, ", because somebody asked for it (process ", process, ")"]
        }
        What::Crash { ending, is_part } => text![crash_did(*is_part), ": ", crash_note(ending.as_ref())],
        What::Run { count, ms } => text!["ran ", times(*count), ", ", with_one_digit(*ms), " ms"],
        What::Take { group, name, how: None, .. } => text!["read ", &**group, ": ", name],
        What::Take { name, how: Some(how), count, value, args, .. } => {
            if how.starts_with("was") {
                let value = value.clone().unwrap_or_else(|| "(value kept in the recording)".into());
                return text![name, " ", &**how, ": ", value];
            }
            let given = if args.is_empty() { none() } else { text!["(", joined(args), ")"] };
            let arrow = if how == "set" { " " } else { " -> " };
            let value = value.as_ref().map_or(none(), |value| text![arrow, value]);
            let more = count.filter(|n| *n > 1.0).map_or(none(), |n| text![", at least ", n, " times"]);
            text![&**how, " ", name, given, value, more]
        }
        What::Message { name, value, from: None } => {
            let [name, value] = [name, value].map(|part| part.clone().unwrap_or_default());
            text!["sent a message with ", name, ": ", value]
        }
        What::Message { value, from: Some(from), .. } => {
            text!["received a message from ", from_where(from), ": ", value.clone().unwrap_or_default()]
        }
        What::Send(send) => {
            let answer = answer_of(send);
            let answer = if answer.is_empty() { "no answer yet" } else { &answer };
            let method = send.method.clone().unwrap_or_default();
            text![method, " ", send.url, " -> ", answer, ", sent ", send.sent, " bytes"]
        }
        What::Store(store) => {
            let name = if store.name.is_empty() { "(no name)".into() } else { store.name.clone() };
            let more = if store.count > 1.0 { text![", ", store.count, " times"] } else { none() };
            let end = match (store.is_refused, &store.because, store.is_stored) {
                (true, Some(because), _) => text![", refused: ", because],
                (true, None, _) => ", refused".into(),
                (_, _, Some(true)) => ", stored".into(),
                (_, _, Some(false)) => ", outcome not seen".into(),
                _ => none(),
            };
            let domain = store.domain.clone().unwrap_or_default();
            text!["cookie ", name, " for ", domain, " ", done(store), " by ", writer(&store.by), more, end]
        }
    }
}
fn done(store: &Stored) -> &'static str {
    match (store.removes, store.changed) {
        (true, _) => "removed",
        (_, true) => "changed",
        _ => "set",
    }
}
fn said_of_wasm(wasm: &Wasm) -> Text {
    let what = if wasm.is_into { "called into WASM: " } else { "WASM called out to " };
    let Some(args) = &wasm.args else { return text![what, wasm.name, ", ", times(wasm.total), " so far"] };
    let none = Text::default;
    let end = match &wasm.value {
        _ if wasm.threw => " threw".into(),
        Some(value) => text![" -> ", value],
        None => none(),
    };
    let more = wasm.count.filter(|n| *n > 1.0).map_or(none(), |n| text![", at least ", times(n)]);
    let held = wasm.memory.as_ref().map_or(none(), |(argument, _, text, hex)| {
        let held = text.as_ref().map_or(hex.clone(), |text| text.quoted().into());
        text!["; perhaps memory at argument ", *argument, ": ", held]
    });
    text![what, wasm.name, "(", joined(args), if wasm.is_cut { ", ..." } else { "" }, ")", end, more, held]
}
fn crash_did(is_part: bool) -> &'static str {
    if is_part {
        "the process of a part of the page ended"
    } else {
        "the process of the page ended"
    }
}
fn crash_note(ending: Option<&c1_core::recording::deeds::Ending>) -> String {
    let Some(ending) = ending else { return "how is not known".into() };
    let because = ending.because.map(|because| format!(", {because}")).unwrap_or_default();
    format!("it {}, code {}{because}", ending.name, ending.code)
}

/// A name such as `listener for click` in two: what it is, and the event, which the page can choose
pub fn listened_for(name: &Text) -> Option<(&'static str, Text)> {
    ["listener", "handler"].into_iter().find_map(|what| Some((what, name.behind(&format!("{what} for "))?)))
}
fn texts(all: &[Text]) -> Option<Told> {
    (!all.is_empty()).then(|| Told::List(all.iter().map(Told::from).collect()))
}
fn data(data: Making, what: &'static str) -> Option<Told> {
    (!data.0.is_empty()).then(|| data.page(what))
}
fn more_than_one(count: f64) -> Option<f64> {
    (count > 1.0).then_some(count)
}
pub fn rounded(n: f64) -> f64 {
    (n * 10.0 + 0.5).floor() / 10.0
}
/// What of a reading stands in a list: its name, and what the page chose of it
pub fn about_take(name: &Text, args: &[Text], value: Option<Text>) -> (Told, Option<Told>) {
    let listens = listened_for(name);
    let event = listens.as_ref().map(|(_, event)| event.clone());
    let data =
        data(Making::default().some("event", event).some("arguments", texts(args)).some("value", value), "value");
    (listens.map_or(Told::from(name), |(what, _)| what.into()), data)
}
pub fn about_name(name: &Text) -> Told {
    Making::default().add("name", name).page("value")
}
fn about(row: &Row) -> Fields {
    let made = Making::default();
    let made = match &row.what {
        What::Wasm(wasm) => {
            let memory = wasm.memory.as_ref().map(|(argument, size, text, hex)| {
                let memory = Making::default().add("argument", *argument).add("size", *size).add("guess", true);
                memory.some("text", text.clone()).some("hex", text.is_none().then(|| hex.clone())).object()
            });
            let data = about_wasm(wasm).some("arguments", wasm.args.as_deref().and_then(texts));
            let data = data.some("value", wasm.value.clone()).some("memory", memory).page("value");
            made.add("did", did_of(wasm))
                .add("module", &wasm.module)
                .add("function", wasm.function)
                .some("count", wasm.count)
                .add("total", wasm.total)
                .some("threw", wasm.threw.then_some(true))
                .some("note", wasm.is_cut.then_some("There were more arguments or results than are kept"))
                .add("data", data)
        }
        What::Agent { name, value } => {
            let value = value.clone().filter(|value| !value.is_empty());
            made.add("did", text![AGENT, name])
                .add("note", "Not the site and not the person")
                .some("data", data(Making::default().some("value", value), "value"))
        }
        What::Pause { name, is_over } => made
            .add("did", if *is_over { "stood still" } else { "stands still" })
            .add("api", name)
            .some("process", row.pid)
            .add("note", "Somebody asked the page to stop here"),
        What::Crash { ending, is_part } => {
            made.add("did", crash_did(*is_part)).add("note", crash_note(ending.as_ref()))
        }
        What::Run { count, ms } => {
            made.add("did", "ran").some("count", more_than_one(*count)).add("length", rounded(*ms))
        }
        What::Take { group, name, how, count, value, args } => {
            let (api, data) = about_take(name, args, value.clone());
            made.add("did", how.as_deref().unwrap_or("read"))
                .add("api", api)
                .add("group", &**group)
                .some("count", count.and_then(more_than_one))
                .some("data", data)
        }
        What::Message { name, value, from } => made
            .add("did", if from.is_some() { "received a message" } else { "sent a message" })
            .some("api", name.clone())
            .some("from", from.as_ref().map(from_whom))
            .add("data", Making::default().some("value", value.clone()).page("value")),
        What::Send(send) => made
            .add("did", "sent a request")
            .some("method", send.method.clone())
            .some("status", send.status)
            .some("error", failure_of(send).map(|error| error.told))
            .add("sent", send.sent)
            .add("data", Making::default().add("url", &send.url).page("url")),
        What::Store(store) => {
            let outcome = match (store.is_refused, store.is_stored) {
                (true, _) => Some("refused"),
                (_, Some(true)) => Some("stored"),
                (_, Some(false)) => Some("not seen"),
                _ => None,
            };
            let data = Making::default().add("name", &store.name).some("domain", store.domain.clone());
            made.add("did", format!("cookie {}", done(store)))
                .add("by", &*store.by)
                .some("outcome", outcome)
                .some("refused_because", store.because.clone())
                .some("count", more_than_one(store.count))
                .add("data", data.page("value"))
        }
    };
    made.0
}
fn about_wasm(wasm: &Wasm) -> Making {
    Making::default().add("name", &wasm.name)
}
pub fn line(row: &Row, rest: Making) -> Told {
    rest.all(about(row)).some("not_read", row.unread.clone()).add("who", by(&row.who)).object()
}
