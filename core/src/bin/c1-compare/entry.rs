//! Texts and lists as they are written in answers, and what the decompiler made of a lift:
//!   params     [name, value, whether it is known, its place or null]
//!   cells      [place, value], what the program found when it began
//!   names      [number, name] of each object of its script
//!   keys       places or null
//!   addresses  places

use crate::lifts::{of, pair, place, thing};
use crate::Told;
use c1_core::formula::text::quoted;
use c1_core::formula::Formulas;
use c1_core::ir::json::Json;
use c1_core::trial::entry::{Param, Taken};

pub fn text(text: &str) -> String {
    quoted(&text.encode_utf16().collect::<Vec<_>>())
}
pub fn list(all: impl IntoIterator<Item = String>) -> String {
    format!("[{}]", all.into_iter().collect::<Vec<_>>().join(","))
}
pub fn taken(all: &mut Formulas, json: &Json) -> Told<Taken> {
    let mut taken = Taken::default();
    let maybe = |all: &mut Formulas, json: &Json| match json {
        Json::Null => Ok(None),
        json => place(all, json, false).map(Some),
    };
    for one in of(json, "params") {
        let Some([name, value, is_known, at]) = one.list() else { return Err("a parameter has four parts".into()) };
        taken.params.push(Param {
            name: name.text().ok_or("a parameter has no name")?.to_string(),
            value: thing(all, value)?,
            is_known: matches!(is_known, Json::Bool(true)),
            place: maybe(all, at)?,
        });
    }
    for one in of(json, "cells") {
        let (at, value) = pair(one)?;
        taken.cells.push((place(all, at, true)?, thing(all, value)?));
    }
    for one in of(json, "names") {
        let (id, name) = pair(one)?;
        let id = id.count().ok_or("an object has no number")? as u32;
        taken.names.insert(id, name.text().ok_or("an object has no name")?.to_string());
    }
    for one in of(json, "keys") {
        taken.keys.push(maybe(all, one)?);
    }
    for one in of(json, "addresses") {
        taken.addresses.push(place(all, one, false)?);
    }
    Ok(taken)
}
