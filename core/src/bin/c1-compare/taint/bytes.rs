//! Windows onto buffers, what is written there, and what is read. A node is a number here, and one that was picked is
//! written as [node, what chose it].

use crate::Told;
use c1_core::ir::json::Json;
use c1_core::taint::bytes::{Bytes, Entry, Found, Kind, View};
use c1_core::taint::store::{Of, Store};
use c1_core::value::Val;

/// A number by its bits, as JSON has neither NaN nor -0
fn number(json: &Json) -> Val {
    let bits = json.text().and_then(|text| u64::from_str_radix(text, 16).ok());
    bits.map_or(Val::Other, |bits| Val::Number(f64::from_bits(bits)))
}
fn list(all: Vec<String>) -> String {
    format!("[{}]", all.join(","))
}
fn node(store: &Store, of: Of) -> String {
    match store.get(of) {
        Some(own) => list(own.args.iter().map(|arg| node(store, *arg)).collect()),
        None => of.in_walk().unwrap_or(0).to_string(),
    }
}
fn maybe(store: &Store, of: Option<Of>) -> String {
    of.map_or("null".into(), |of| node(store, of))
}
fn found(store: &Store, found: &Found) -> String {
    let nodes = list(found.nodes.iter().map(|of| node(store, *of)).collect());
    let v = found.v.map(|v| if v.is_nan() { f64::NAN } else { v });
    let v = v.map_or("null".into(), |v| format!("\"{:016x}\"", v.to_bits()));
    format!("[{nodes},{},{v},{}]", found.is_whole, maybe(store, found.by))
}

struct Step<'a>(&'a [Json]);
impl Step<'_> {
    fn at(&self, k: usize) -> &Json {
        self.0.get(k).unwrap_or(&Json::Null)
    }
    fn count(&self, k: usize) -> Option<u64> {
        self.at(k).count()
    }
    fn whole(&self, k: usize) -> i64 {
        match self.at(k) {
            Json::Number(n) => *n as i64,
            _ => 0,
        }
    }
    fn node(&self, k: usize) -> Option<Of> {
        self.count(k).map(|n| Of::walk(n as u32))
    }
    fn kind(&self, k: usize) -> Option<Kind> {
        self.at(k).text().and_then(Kind::named)
    }
    fn is(&self, k: usize) -> bool {
        matches!(self.at(k), Json::Bool(true))
    }
}

pub fn told(done: &[Json]) -> Told<String> {
    let (mut bytes, mut store) = (Bytes::default(), Store::default());
    let mut out = Vec::new();
    for step in done {
        let step = Step(step.list().ok_or("what is done is a list")?);
        let what = step.at(0).text().ok_or("what is done has a name")?;
        if what == "names" {
            let all = step.at(1).list().unwrap_or(&[]).iter().filter_map(Json::text);
            let kind = |kind: Option<Kind>| kind.map_or("null".into(), |kind| format!("\"{kind:?}\"").to_lowercase());
            out.push(list(
                all.map(|name| list(vec![kind(Kind::of_class(name)), kind(Kind::of_method(name))])).collect(),
            ));
            continue;
        }
        let object = step.count(1).ok_or("an object is a number")? as u32;
        let view = |k: usize| step.count(k).and_then(|of| bytes.view_of(of as u32));
        if what == "add" {
            bytes.add(object, step.kind(2), step.count(3), step.node(4));
            continue;
        }
        let of: Option<View> = if matches!(what, "share" | "whole") { view(2) } else { view(1) };
        let Some(of) = of else {
            out.push("null".into());
            continue;
        };
        let into = if what == "copy" { view(4) } else { None };
        match what {
            "share" => {
                let start = step.count(4).ok_or("a window begins at a number")?;
                bytes.share(object, &of, step.kind(3), start, step.count(5), step.node(6));
            }
            "whole" => {
                bytes.whole(object, &of);
            }
            "write" => {
                let node = step.node(3).ok_or("a node is a number")?;
                let entry = Entry { node, v: number(step.at(4)), kind: step.kind(5), is_little: step.is(6) };
                bytes.write(&of, step.whole(2), entry, step.count(7).unwrap_or(1));
            }
            "text" => {
                let (first, Json::Text(text)) = (step.count(2).ok_or("a node is a number")?, step.at(3)) else {
                    return Err("a text is a text".into());
                };
                let units = text.units();
                // Its number says the letter and how long it is.
                let part =
                    |at: u32, char: &[u16]| (Of::walk(first as u32 + at * 2 + char.len() as u32 - 1), Val::Other);
                out.push(bytes.write_text(&of, &units, part).to_string());
            }
            "all" => {
                let node = step.node(2).ok_or("a node is a number")?;
                out.push(bytes.write_all(&of, node, Val::Other).to_string());
            }
            "copy" => {
                let Some(into) = into else {
                    out.push("null".into());
                    continue;
                };
                let done = bytes.copy(&of, (step.whole(2), step.whole(3)), &into, step.whole(5), &mut store);
                out.push(done.to_string());
            }
            "clear" => bytes.clear(&of),
            "choose" => bytes.choose(&of, step.node(2).ok_or("a node is a number")?),
            "forget" => {
                let (mut objects, nodes) = bytes.forget(&of);
                objects.sort_unstable();
                let mut nodes: Vec<String> = nodes.into_iter().map(|of| node(&store, of)).collect();
                nodes.sort_unstable();
                out.push(format!("[{objects:?},{}]", list(nodes)));
            }
            "read" => {
                let read = bytes.read(&of, step.whole(2), step.kind(3), step.is(4));
                out.push(read.map_or("null".into(), |read| found(&store, &read)));
            }
            "elements" => {
                let all = bytes.elements(&of);
                out.push(list(all.iter().map(|(n, one)| format!("[{n},{}]", found(&store, one))).collect()));
            }
            "content" => {
                let content = bytes.content_of(&of, &mut store);
                out.push(content.map_or("null".into(), |all| {
                    let nodes = all.nodes.iter().map(|of| maybe(&store, *of)).collect();
                    format!("[{:?},{}]", all.bytes, list(nodes))
                }));
            }
            "isKnown" => out.push(bytes.content_of(&of, &mut store).is_some().to_string()),
            "view" => {
                let length = of.length.map_or("null".into(), |length| length.to_string());
                let (by, from) = (maybe(&store, of.by), maybe(&store, bytes.length_from(&of)));
                out.push(format!("[{},{length},{},{by},{from},{}]", of.start, of.size, bytes.is_shared(&of)));
            }
            _ => return Err(format!("nothing is called {what}")),
        }
    }
    Ok(list(out))
}
