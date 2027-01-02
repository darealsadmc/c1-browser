//! One event in words: a line of text, in which filters look, and the object an agent gets.

use super::rows::{From, Row, Sent, Stored, Wasm, What};
use crate::told::{Fields, Making, Told};
use c1_core::recording::address::{host_of, HIDDEN};
use c1_core::recording::net_errors;
use c1_core::recording::text::{Part, Text};
use c1_core::recording::who::Who;
use c1_core::text;
use c1_core::value::text_of_number;
use std::borrow::Cow;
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
    let mut out = Vec::new();
    put_place(&mut out, who);
    who.as_ref().map(|_| Text::wtf8(&out))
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
fn times(n: f64) -> String {
    format!("{} {}", text_of_number(n), if n == 1.0 { "time" } else { "times" })
}
/// Several parts behind what is there. A search makes the words of every event, so they all go into one piece of memory.
macro_rules! put {
    ($out:expr; $($part:expr),+) => { { $($part.put($out);)+ } };
}
fn put_all(out: &mut Vec<u8>, all: &[Text]) {
    for (n, one) in all.iter().enumerate() {
        put!(out; if n > 0 { ", " } else { "" }, one);
    }
}
fn put_place(out: &mut Vec<u8>, who: &By) {
    let Some(who) = who else { return };
    if who.is_hidden {
        return HIDDEN.put(out);
    }
    if !who.function.is_empty() {
        put!(out; who.function, " ");
    }
    let url: &dyn Part = if who.url.is_empty() { &"(no address)" } else { &who.url };
    put!(out; url, ":", u64::from(who.line), ":", u64::from(who.column));
}
const AGENT: &str = "an agent ";

/// An event as one line of text, in which a text is looked for
pub fn say(row: &Row, out: &mut Vec<u8>) {
    match &row.what {
        What::Wasm(wasm) => say_wasm(wasm, out),
        What::Agent { name, value } => {
            put!(out; AGENT, name);
            if let Some(value) = value.as_ref().filter(|value| !value.is_empty()) {
                put!(out; ": ", value);
            }
        }
        What::Pause { name, is_over } => {
            let stands = if *is_over { "stood" } else { "stands" };
            let process = row.pid.unwrap_or_default();
            put!(out; stands, " still at ", name, ", because somebody asked for it (process ", process, ")");
        }
        What::Crash { ending, is_part } => put!(out; crash_did(*is_part), ": ", crash_note(ending.as_ref())),
        What::Run { count, ms } => put!(out; "ran ", times(*count), ", ", with_one_digit(*ms), " ms"),
        What::Take { group, name, how: None, .. } => put!(out; "read ", **group, ": ", name),
        What::Take { name, how: Some(how), value, .. } if how.starts_with("was") => {
            put!(out; name, " ", **how, ": ");
            match value {
                Some(value) => value.put(out),
                None => "(value kept in the recording)".put(out),
            }
        }
        What::Take { name, how: Some(how), count, value, args, .. } => {
            put!(out; **how, " ", name);
            if !args.is_empty() {
                "(".put(out);
                put_all(out, args);
                ")".put(out);
            }
            if let Some(value) = value {
                put!(out; if how == "set" { " " } else { " -> " }, value);
            }
            if let Some(n) = count.filter(|n| *n > 1.0) {
                put!(out; ", at least ", n, " times");
            }
        }
        What::Message { name, value, from } => {
            match from {
                Some(from) if from.who.is_some() => {
                    "received a message from ".put(out);
                    put_place(out, &from.who);
                }
                Some(from) => put!(out; "received a message from ", from.url.clone().unwrap_or_default()),
                None => put!(out; "sent a message with ", name.clone().unwrap_or_default()),
            }
            ": ".put(out);
            value.iter().for_each(|value| value.put(out));
        }
        What::Send(send) => {
            send.method.iter().for_each(|method| method.put(out));
            let answer = answer_of(send);
            let answer = if answer.is_empty() { "no answer yet" } else { &answer };
            put!(out; " ", send.url, " -> ", answer, ", sent ", send.sent, " bytes");
        }
        What::Store(store) => {
            let name: &dyn Part = if store.name.is_empty() { &"(no name)" } else { &store.name };
            put!(out; "cookie ", name, " for ");
            store.domain.iter().for_each(|domain| domain.put(out));
            put!(out; " ", done(store), " by ", writer(&store.by));
            if store.count > 1.0 {
                put!(out; ", ", store.count, " times");
            }
            match (store.is_refused, &store.because, store.is_stored) {
                (true, Some(because), _) => put!(out; ", refused: ", because),
                (true, None, _) => ", refused".put(out),
                (_, _, Some(true)) => ", stored".put(out),
                (_, _, Some(false)) => ", outcome not seen".put(out),
                _ => {}
            }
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
fn say_wasm(wasm: &Wasm, out: &mut Vec<u8>) {
    put!(out; if wasm.is_into { "called into WASM: " } else { "WASM called out to " }, wasm.name);
    let Some(args) = &wasm.args else { return put!(out; ", ", times(wasm.total), " so far") };
    "(".put(out);
    put_all(out, args);
    put!(out; if wasm.is_cut { ", ..." } else { "" }, ")");
    match &wasm.value {
        _ if wasm.threw => " threw".put(out),
        Some(value) => put!(out; " -> ", value),
        None => {}
    }
    if let Some(n) = wasm.count.filter(|n| *n > 1.0) {
        put!(out; ", at least ", times(n));
    }
    if let Some((argument, _, text, hex)) = &wasm.memory {
        put!(out; "; perhaps memory at argument ", *argument, ": ");
        match text {
            Some(text) => text.quoted().put(out),
            None => hex.put(out),
        }
    }
}
/// Everything of an event in which a text is looked for, in small letters
pub fn searched<'a>(row: &Row, out: &'a mut Vec<u8>) -> Cow<'a, [u8]> {
    put_line(row, out);
    if out.is_ascii() {
        out.make_ascii_lowercase();
        return Cow::Borrowed(out);
    }
    Cow::Owned(Text::wtf8(out).lower().bytes().to_vec())
}
/// The same as it was written
pub fn line_of(row: &Row) -> String {
    let mut out = Vec::new();
    put_line(row, &mut out);
    String::from_utf8_lossy(&out).into_owned()
}
fn put_line(row: &Row, out: &mut Vec<u8>) {
    out.clear();
    say(row, out);
    " ".put(out);
    match &row.who {
        Some(_) => put_place(out, &row.who),
        None => "null".put(out),
    }
    " ".put(out);
    row.worker.iter().for_each(|worker| worker.put(out));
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
