//! What a recording can not tell. The recorder looks closely at the first calls of an API and only counts the rest,
//! keeps the beginning of long values, and can lose records. So "it is not in the recording" proves nothing as long as
//! one of these could hide it.

use super::grouped;
use crate::told::{Making, Told};
use c1_core::recording::items::Take;
use c1_core::recording::session::{Doing, Item, Session};
use c1_core::recording::text::Text;
use std::collections::HashMap;

/// The calls one event stands for. "Kept reading" repeats what the recorder's own total says, so it adds nothing. In
/// newer recordings the engine says afterwards how often the line did the same once more.
fn calls_of(item: &Item, take: &Take) -> f64 {
    let own = if take.how == "kept reading" { 0.0 } else { take.count.unwrap_or(1.0) };
    own + item.again.as_ref().map_or(0.0, |again| again.n)
}
/// A long value is kept whole until its API has used up its share. After that its kind says how long it was:
/// "string, first part of 90000 characters".
fn size_of_cut(kind: &Option<Text>) -> Option<f64> {
    let kind = kind.as_ref()?.as_str()?;
    kind.match_indices("first part of ").find_map(|(at, before)| {
        let (size, unit) = kind[at + before.len()..].split_once(' ')?;
        let is_unit = unit.starts_with("bytes") || unit.starts_with("characters");
        (is_unit && size.bytes().all(|b| b.is_ascii_digit())).then(|| size.parse().ok())?
    })
}

struct Api {
    name: Text,
    calls: f64,
    told: f64,
}
#[derive(Default)]
struct Function {
    calls: f64,
    told: f64,
}
struct Cut {
    api: Text,
    values: f64,
    longest: f64,
}
#[derive(Default)]
struct Spot {
    what: &'static str,
    n: f64,
    note: String,
    /// The names behind it, those with the most first, and what stands beside them
    apis: Option<Vec<(Text, Vec<(&'static str, f64)>)>>,
}
fn some(n: usize, one: &str, more: &str) -> String {
    format!("{n} {}", if n == 1 { one } else { more })
}

/// What this recording can not tell, of the whole or of one page
fn spots(session: &Session, page: Option<&Text>) -> Vec<Spot> {
    let is_here = |world: &Option<Text>, of: &Option<Text>| {
        world.as_ref().is_none_or(Text::is_empty) && page.is_none_or(|page| of.as_ref() == Some(page))
    };
    let mut apis: Vec<Api> = Vec::new();
    let mut numbers: HashMap<Text, usize> = HashMap::new();
    let mut api = |name: &Text, calls: f64, told: f64| {
        let n = *numbers.entry(name.clone()).or_insert_with(|| {
            apis.push(Api { name: name.clone(), calls: 0.0, told: 0.0 });
            apis.len() - 1
        });
        apis[n].calls += calls;
        apis[n].told += told;
    };
    for total in session.totals().iter().filter(|total| is_here(&total.world, &total.page)) {
        api(&total.name, total.n, 0.0);
    }
    let mut cuts: Vec<Cut> = Vec::new();
    let mut wasm: Vec<Function> = Vec::new();
    let mut functions = HashMap::new();
    for item in session.items().filter(|item| !item.is_own && is_here(&item.world, &item.page)) {
        match &item.doing {
            Doing::Take(take) => {
                api(&take.name, 0.0, calls_of(&item, take));
                let Some(raw) = session.raw(item.id) else { continue };
                let sizes: Vec<f64> = [&raw.kind].into_iter().chain(&raw.kinds).filter_map(size_of_cut).collect();
                if sizes.is_empty() {
                    continue;
                }
                let at = cuts.iter().position(|cut| cut.api == take.name).unwrap_or_else(|| {
                    cuts.push(Cut { api: take.name.clone(), values: 0.0, longest: 0.0 });
                    cuts.len() - 1
                });
                cuts[at].values += sizes.len() as f64;
                cuts[at].longest = sizes.into_iter().fold(cuts[at].longest, f64::max);
            }
            Doing::Wasm(call) => {
                let key = (item.pid, item.worker.clone(), call.module.clone(), call.is_into, call.function);
                let at = *functions.entry(key).or_insert_with(|| {
                    wasm.push(Function::default());
                    wasm.len() - 1
                });
                wasm[at].calls = wasm[at].calls.max(call.total as f64);
                wasm[at].told += if call.args.is_some() { call.count as f64 } else { 0.0 };
            }
            _ => {}
        }
    }
    for api in &mut apis {
        api.calls = api.calls.max(api.told);
    }
    apis.sort_by(|a, b| b.calls.total_cmp(&a.calls).then_with(|| a.name.bytes().cmp(b.name.bytes())));
    cuts.sort_by(|a, b| b.values.total_cmp(&a.values));
    let modules = session.scripts().iter().filter(|s| !s.is_veiled && s.kind == "wasm" && is_here(&s.world, &s.page));
    let silent = if wasm.is_empty() { modules.count() } else { 0 };
    wasm.retain(|function| function.calls > function.told);

    let why = |why| match why {
        "lost" => "records did not fit into the ring",
        "ended" => "the process ended before it wrote the last second of its numbers",
        "old" => "the recording is older than exact numbers of calls",
        other => other,
    };
    let mut all: Vec<Spot> = grouped(session.least().map(|(_, why)| (why, ())))
        .into_iter()
        .map(|(reason, list)| {
            let processes = some(list.len(), "process", "processes");
            let note = format!("The numbers of calls in {processes} are least numbers: {}", why(reason));
            Spot { what: "lost", n: list.len() as f64, note, apis: None }
        })
        .collect();
    let counted: Vec<&Api> = apis.iter().filter(|api| api.calls > 0.0 && api.told == 0.0).collect();
    let limited: Vec<&Api> = apis.iter().filter(|api| api.told > 0.0 && api.calls > api.told).collect();
    all.push(Spot {
        what: "counted",
        n: counted.iter().map(|api| api.calls).sum(),
        note: format!("Calls of {} that were only counted: no line, no value", some(counted.len(), "API", "APIs")),
        apis: Some(counted.iter().map(|api| (api.name.clone(), vec![("calls", api.calls)])).collect()),
    });
    let both = |api: &&Api| (api.name.clone(), vec![("calls", api.calls), ("told", api.told)]);
    all.push(Spot {
        what: "limited",
        n: limited.iter().map(|api| api.calls - api.told).sum(),
        note: format!(
            "More calls of {} of which only some have a line and a value",
            some(limited.len(), "API", "APIs")
        ),
        apis: Some(limited.iter().map(both).collect()),
    });
    all.push(Spot {
        what: "cut",
        n: cuts.iter().map(|cut| cut.values).sum(),
        note: "Long values of which only the beginning was recorded".into(),
        apis: Some(cuts.into_iter().map(|c| (c.api, vec![("values", c.values), ("longest", c.longest)])).collect()),
    });
    let functions = some(wasm.len(), "function", "functions");
    all.push(Spot {
        what: "wasm",
        n: wasm.iter().map(|function| function.calls - function.told).sum(),
        note: format!("Calls of {functions} between JavaScript and WebAssembly without their values"),
        apis: None,
    });
    all.push(Spot {
        what: "wasm",
        n: silent as f64,
        note: "WebAssembly modules of which no call was recorded".into(),
        apis: None,
    });
    let dropped = session.dropped();
    all.push(Spot {
        what: "removed",
        n: (dropped.values + dropped.bodies) as f64,
        note: "Values and bodies that had to make room in memory. Saved recordings still have them".into(),
        apis: None,
    });
    all.retain(|spot| spot.n > 0.0);
    all
}
impl Spot {
    fn told(self) -> Making {
        Making::default().add("what", self.what).add("n", self.n).add("note", self.note)
    }
}
/// For an overview: how many of each, without names
pub fn cannot_tell(session: &Session) -> Option<Told> {
    let all: Vec<Told> = spots(session, None).into_iter().map(|spot| spot.told().object()).collect();
    (!all.is_empty()).then_some(Told::List(all))
}

const NAMED: usize = 5;
const READINGS: &[&str] = &["lost", "counted", "limited", "cut", "removed"];
/// What could hide the answer when nothing was found: the blind spots that fit the kind of event, each with a few
/// names. An API whose name holds the text comes first: the page did call it.
pub fn could_hide(session: &Session, kind: Option<&str>, text: Option<&Text>, page: Option<&Text>) -> Option<Told> {
    let fits = kind.map(|kind| match kind {
        "take" => READINGS,
        "wasm" => &["lost", "wasm"],
        "send" => &["lost", "removed"],
        _ => &["lost"],
    });
    let low = text.map(Text::lower);
    let is_named = |name: &Text| low.as_ref().is_some_and(|low| super::holds(name.lower().bytes(), low.bytes()));
    let mut all = Vec::new();
    for mut spot in spots(session, page) {
        if fits.is_some_and(|fits| !fits.contains(&spot.what)) {
            continue;
        }
        let apis = spot.apis.take();
        let mut told = spot.told();
        if let Some(mut apis) = apis {
            apis.sort_by_key(|(name, _)| !is_named(name));
            let left = apis.len().saturating_sub(NAMED);
            let rows = apis.into_iter().take(NAMED).map(|(name, numbers)| {
                numbers.into_iter().fold(Making::default().add("api", name), |row, (key, n)| row.add(key, n)).object()
            });
            told = told.add("apis", rows.collect::<Vec<_>>()).some("left_out", (left > 0).then_some(left));
        }
        all.push(told.object());
    }
    (!all.is_empty()).then_some(Told::List(all))
}

const SHOWN: usize = 20;
/// What a reader has to know before trusting that something is missing: what it is about, and the sentence
pub fn gaps(session: &Session, of_parts: &[String]) -> Vec<(Text, Text)> {
    let mut all: Vec<(&str, String)> = of_parts.iter().map(|gap| ("recording", gap.clone())).collect();
    let problems = session.problems();
    all.extend(problems.iter().take(SHOWN).map(|problem| ("recording", problem.clone())));
    if problems.len() > SHOWN {
        all.push(("recording", format!("{} more problems", problems.len() - SHOWN)));
    }
    let dropped = session.dropped();
    if dropped.values > 0 {
        all.push(("memory", format!("{} old values had to make room", dropped.values)));
    }
    if dropped.bodies > 0 {
        all.push(("memory", format!("{} old request bodies had to make room", dropped.bodies)));
    }
    let (mut rest, mut left, mut cut) = (0.0, 0, 0);
    for item in session.items() {
        match &item.doing {
            Doing::Take(take) if take.is_rest => rest += calls_of(&item, take),
            Doing::Send(send) => {
                left += send.talk.as_ref().map_or(0, |talk| talk.left);
                cut += send.talk.as_ref().map_or(0, |talk| talk.cut);
            }
            _ => {}
        }
    }
    if rest > 0.0 {
        let of_line = "values that are only counted: of one line the first 5000 different ones are told";
        all.push(("recording", format!("{rest} reads by name gave {of_line}")));
    }
    let unknown = session.unknown_places();
    if unknown > 0 {
        let places = some(unknown, "frame or worker", "frames or workers");
        all.push(("hidden", format!("{places} of an unknown site left out")));
    }
    let private = session.left_private();
    let private: Vec<String> = [(private.pages, "page"), (private.requests, "request"), (private.cookies, "cookie")]
        .into_iter()
        .filter(|(n, _)| *n > 0)
        .map(|(n, one)| some(n, one, &format!("{one}s")))
        .collect();
    if !private.is_empty() {
        let said = private.join(", ");
        all.push(("hidden", format!("private windows are left out, agents never see them: {said}")));
    }
    let (requests, alone) = session.unasked();
    if alone > 0 {
        let cookies = some(alone, "cookie", "cookies");
        all.push(("hidden", format!("{cookies} left out: no record says which request set it")));
    }
    if requests > 0 {
        let requests = some(requests, "request", "requests");
        all.push(("hidden", format!("{requests} left out: no record says which page asked")));
    }
    let before = session.just_before();
    for (n, one) in [(before.events, "event"), (before.scripts, "script")] {
        if n > 0 {
            let what = some(n, one, &format!("{one}s"));
            let when = "just before their tab went to a hidden site";
            all.push(("hidden", format!("{what} of shown pages left out, {when}")));
        }
    }
    if left > 0 {
        let kept = "readings were looked for in them when they came";
        all.push(("memory", format!("{left} messages of data channels had to make room; {kept}")));
    }
    if cut > 0 {
        all.push(("memory", format!("Only the first part was recorded of {cut} messages of data channels")));
    }
    all.into_iter().map(|(what, detail)| (what.into(), detail.into())).collect()
}
