//! What each page of a recording ran, took, sent and stored.

use super::rows::{Row, Stored, Wasm, What};
use super::words::{about_name, about_take, by, did_of, from_where, from_whom, host, place, rounded, By};
use super::{grouped, round, top, Book};
use crate::told::{Fields, Making, Told};
use c1_core::recording::text::Text;
use c1_core::text;

pub const OF_SAVED: &str = "events(id, kind, text) lists single events; why(event) explains one; value(event) reads a long value in full; source(event) shows the code; scripts(id) lists all code; page(id) reads the text of a page.";
pub const OF_RECORDING: &str = "events(recording, kind, text) lists single events; why, value and source explain one; request and body show what was sent and received; scripts lists all code; follow, find and ask go across events; blind_spots names what it cannot tell.";

#[derive(Clone, PartialEq, Eq, Hash)]
enum Where {
    Page(usize),
    Site(Text),
    Unknown,
}
fn is_set(text: &Option<Text>) -> bool {
    text.as_ref().is_some_and(|text| !text.is_empty())
}

/// Without `cannot_tell`, which only an open recording knows, and `next`
pub fn overview(book: &Book) -> Making {
    let numbers = book.numbers();
    let (added, rows): (Vec<&Row>, Vec<&Row>) = book.rows.iter().partition(|row| is_set(&row.world));
    let end = rows.iter().map(|row| row.at).fold(book.started, f64::max);
    let where_is = |row: &Row| match (row.page.as_ref().and_then(|page| numbers.get(page)), &row.site) {
        (Some(page), _) => Where::Page(*page),
        (None, Some(site)) => Where::Site(site.clone()),
        _ => Where::Unknown,
    };
    let places = grouped(rows.into_iter().map(|row| (where_is(row), row)));
    let of = |wanted: Where| places.iter().find(|(place, _)| *place == wanted).map(|(_, rows)| &rows[..]);
    let pages = book.pages.iter().enumerate().map(|(n, page)| {
        let head = Making::default().add("page", n + 1).add("url", &page.url).some("title", page.title.clone());
        head.all(describe(of(Where::Page(n + 1)).unwrap_or_default())).object()
    });
    let sites = places.iter().filter_map(|(place, rows)| {
        let Where::Site(site) = place else { return None };
        let head = Making::default().add("site", site);
        Some(head.add("note", "service or shared workers, which serve the whole site").all(describe(rows)).object())
    });
    let sites: Vec<Told> = sites.collect();
    let of_others = (!added.is_empty()).then(|| {
        let worlds = grouped(added.iter().filter_map(|row| Some((row.world.clone()?, ()))));
        let worlds: Vec<Told> = worlds.into_iter().map(|(world, _)| world.into()).collect();
        let head = Making::default().add("note", "code Brave or an extension ran on these pages").add("by", worlds);
        head.all(describe(&added)).object()
    });
    let gaps =
        book.gaps.iter().map(|(what, detail)| Making::default().add("what", what).add("detail", detail).object());
    let scripts: Fields = book.scripts.iter().map(|(kind, n)| (kind.clone(), Told::from(*n))).collect();
    Making(book.about.clone())
        .add("seconds", round((end - book.started) / 100.0) / 10.0)
        .add("events", book.rows.len())
        .add("scripts", scripts)
        .add("pages", pages.collect::<Vec<_>>())
        .some("site_workers", (!sites.is_empty()).then_some(sites))
        .some("unknown_page", of(Where::Unknown).map(describe))
        .some("not_the_page", of_others)
        .add("gaps", gaps.collect::<Vec<_>>())
}

fn describe(rows: &[&Row]) -> Fields {
    let (mut runs, mut takes, mut sends) = (Vec::new(), Vec::new(), Vec::new());
    let (mut messages, mut stores, mut wasm) = (Vec::new(), Vec::new(), Vec::new());
    for row in rows {
        match &row.what {
            What::Run { count, ms } => runs.push((place(&row.who), (*row, *count, *ms))),
            What::Take { group, name, .. } => takes.push((group.clone(), (name, *row))),
            What::Send(send) => sends.push((host(&send.url), (*row, send))),
            What::Message { from: None, .. } => messages.push(((place(&row.who), None), *row)),
            What::Message { from: Some(from), .. } => {
                let inside = row.worker.as_ref().or(row.url.as_ref()).cloned().unwrap_or_default();
                messages.push(((Some(inside), Some(from_where(from))), *row));
            }
            What::Store(store) => stores.push(((&store.name, &store.by, place(&row.who)), (*row, store))),
            What::Wasm(call) => {
                let thread = row.mark.map(|(process, thread, _)| (process, thread));
                wasm.push(((thread, &call.module, call.function as u64, call.is_into), (*row, call)));
            }
            _ => {}
        }
    }
    let takes = grouped(takes).into_iter().map(|(group, list)| (group, readings(list))).collect::<Fields>();
    let out = Making::default().add("runs", told_runs(grouped(runs))).add("takes", takes);
    let out = out.add("sends", told_sends(grouped(sends))).add("messages", told_messages(grouped(messages)));
    let out = out.add("stores", told_stores(grouped(stores)));
    let wasm = (!wasm.is_empty()).then(|| told_wasm(grouped(wasm)));
    out.some("wasm_calls", wasm).0
}

fn told_runs(groups: Vec<(Option<Text>, Vec<(&Row, f64, f64)>)>) -> Told {
    let sums = groups.into_iter().map(|(_, all)| {
        let times: f64 = all.iter().map(|(_, count, _)| count).sum();
        (all[0].0, times, all.iter().map(|(.., ms)| ms).sum::<f64>())
    });
    let mut sums: Vec<(&Row, f64, f64)> = sums.collect();
    sums.sort_by(|a, b| b.2.total_cmp(&a.2));
    let told = |(row, times, ms): (&Row, f64, f64)| {
        let made = Making::default().add("who", by(&row.who)).add("times", times).add("ms", rounded(ms));
        made.some("event", row.event).object()
    };
    top(sums.into_iter().map(told).collect(), 8)
}

const VALUES: usize = 4;
const NAMES: usize = 12;
/// The readings of one group. An agent gets a few with their values, and the names of the others: that says more than
/// their number and is shorter than all values.
fn readings(list: Vec<(&Text, &Row)>) -> Told {
    let mut rows = grouped(list).into_iter().map(|(name, all)| {
        let value = match &all[0].what {
            What::Take { value, .. } => value.as_ref().map(|value| value.first(80)),
            _ => None,
        };
        let (api, data) = about_take(name, &[], value);
        (api, data, all[0].event, all.len() - 1)
    });
    let told = |(api, data, event, later): (Told, Option<Told>, Option<f64>, usize)| {
        let made = Making::default().add("api", api).some("data", data).some("event", event);
        made.some("later", (later > 0).then_some(later)).object()
    };
    let mut out: Vec<Told> = rows.by_ref().take(VALUES).map(told).collect();
    let others: Vec<Told> = rows.map(|(api, ..)| api).collect();
    if !others.is_empty() {
        let more = format!("{} more", others.len());
        let names: Vec<Told> = others.into_iter().take(NAMES).collect();
        out.push(Making::default().add("more", more).add("others", names).object());
    }
    Told::List(out)
}

fn told_sends(groups: Vec<(Text, Vec<(&Row, &super::rows::Sent)>)>) -> Told {
    let sum = |all: &[(&Row, &super::rows::Sent)], of: fn(&super::rows::Sent) -> f64| -> f64 {
        all.iter().map(|(_, send)| of(send)).sum()
    };
    let mut hosts: Vec<_> = groups
        .into_iter()
        .map(|(host, all)| (host, sum(&all, |send| send.sent), sum(&all, |send| send.received), all))
        .collect();
    hosts.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| b.3.len().cmp(&a.3.len())));
    let told = |(host, sent, received, all): (Text, f64, f64, Vec<(&Row, &super::rows::Sent)>)| {
        let count = |fits: fn(f64, bool) -> bool| {
            let is = |send: &super::rows::Sent| fits(send.status.unwrap_or_default(), send.error.is_some());
            all.iter().filter(|(_, send)| is(send)).count()
        };
        let some = |n: usize| (n > 0).then_some(n);
        Making::default()
            .add("host", host)
            .add("requests", all.len())
            .add("sent", sent)
            .add("received", received)
            .some("event", all[0].0.event)
            .add("failed", count(|status, is_error| is_error || status >= 400.0))
            .some("answers_4xx", some(count(|status, _| (400.0..500.0).contains(&status))))
            .some("answers_5xx", some(count(|status, _| status >= 500.0)))
            .some("net_errors", some(count(|_, is_error| is_error)))
            .object()
    };
    top(hosts.into_iter().map(told).collect(), 12)
}

type Talked = (Option<Text>, Option<Text>);
fn told_messages(groups: Vec<(Talked, Vec<&Row>)>) -> Told {
    let told = |(_, all): (Talked, Vec<&Row>)| {
        let (did, who) = match &all[0].what {
            What::Message { from: Some(from), .. } => ("received", from_whom(from)),
            _ => ("sent", by(&all[0].who)),
        };
        let made = Making::default().add("count", all.len()).add("did", did).add("who", who);
        made.some("event", all[0].event).object()
    };
    top(groups.into_iter().map(told).collect(), 12)
}

type Kept<'a> = (&'a Text, &'a super::rows::Word, Option<Text>);
fn told_stores(groups: Vec<(Kept, Vec<(&Row, &Stored)>)>) -> Told {
    let told = |(_, all): (Kept, Vec<(&Row, &Stored)>)| {
        let (row, store) = all[0];
        let who: &By = &row.who;
        Making::default()
            .add("data", about_name(&store.name))
            .add("by", &*store.by)
            .some("who", who.is_some().then(|| by(who)))
            .some("event", row.event)
            .some("later", (all.len() > 1).then(|| all.len() - 1))
            .object()
    };
    top(groups.into_iter().map(told).collect(), 12)
}

/// Totals only grow, so the last event of a function has the right one.
fn told_wasm<K>(groups: Vec<(K, Vec<(&Row, &Wasm)>)>) -> Told {
    let total = |all: &[(&Row, &Wasm)]| all.iter().map(|(_, call)| call.total).fold(0.0, f64::max);
    let mut all: Vec<_> = groups.into_iter().map(|(_, all)| (total(&all), all)).collect();
    all.sort_by(|a, b| b.0.total_cmp(&a.0));
    let told = |(total, all): (f64, Vec<(&Row, &Wasm)>)| {
        let (row, call) = all[0];
        Making::default()
            .add("did", did_of(call))
            .add("module", &call.module)
            .add("function", call.function)
            .add("total", total)
            .add("data", about_name(&call.name))
            .some("event", row.event)
            .some("later", (all.len() > 1).then(|| all.len() - 1))
            .object()
    };
    top(all.into_iter().map(told).collect(), 12)
}

/// The line about a folder that holds more than one recording
pub fn note_of_folder(older: usize) -> Option<Text> {
    (older > 0).then(|| text!["The folder has ", older as f64, " older recordings; this is the newest"])
}
