//! Texts whose letters have sources, and what the functions of the language make of them. Each line of the test makes
//! one more text out of those before it, or nothing.

use crate::Told;
use c1_core::formula::text::quoted;
use c1_core::ir::json::Json;
use c1_core::regexp::RegExp;
use c1_core::taint::parts::*;
use c1_core::taint::sets::{How, Input, Set, Sets};

#[derive(Default)]
struct Made {
    sets: Sets,
    all: Vec<Option<Part>>,
}
impl Made {
    /// `[[name, how], …]`
    fn set(&mut self, json: &Json) -> Told<Set> {
        let mut set = Set::EMPTY;
        for one in json.list().unwrap_or(&[]) {
            let (name, how) = match one.list() {
                Some([Json::Text(name), how]) => (name.units(), how.count()),
                _ => return Err("a source has a name and how it went in".into()),
            };
            let name = self.sets.name(&name);
            let how = [How::Choice, How::Maybe, How::Value][how.ok_or("how it went in is a number")? as usize - 1];
            let one = self.sets.one(name, how);
            set = self.sets.joined(None, &[(set, Input::Value), (one, Input::Value)], Set::EMPTY);
        }
        Ok(set)
    }
    fn part(&self, json: &Json) -> Option<Part> {
        self.all.get(json.count()? as usize)?.clone()
    }
    fn made(&mut self, what: &str, given: &[Json]) -> Told<Option<Part>> {
        let is = |n: usize| given.get(n) == Some(&Json::Bool(true));
        let units = |n: usize| match given.get(n) {
            Some(Json::Text(text)) => Ok(text.units()),
            _ => Err("this is a text"),
        };
        if what == "text" {
            let from = given[1].list().unwrap_or(&[]).iter().map(|one| self.set(one)).collect::<Told<Vec<_>>>()?;
            return Ok(Some(Part { text: units(0)?, from, ..Part::default() }));
        }
        if what == "join" {
            let parts: Option<Vec<_>> = given.iter().map(|one| self.part(one)).collect();
            return Ok(parts.map(|parts| join(&parts)));
        }
        let Some(of) = self.part(&given[0]) else { return Ok(None) };
        let sets = &mut self.sets;
        Ok(match what {
            "upper" => letterwise(&of, to_upper),
            "lower" => letterwise(&of, to_lower),
            "json" => letterwise(&of, as_json),
            "escape" => letterwise(&of, |letter| escaped(letter, is(1))),
            "unescape" => unescaped(&of, is(1), sets),
            "btoa" => to_base64(&of, sets),
            "atob" => from_base64(&of, is(1), sets),
            "along" => {
                let more = self.set(&given[1])?;
                Some(along(of, more, &mut self.sets))
            }
            "replace" => {
                let Some(by) = self.part(&given[1]) else { return Ok(None) };
                let places = match given.get(3).and_then(Json::text) {
                    Some(flags) => {
                        let pattern = RegExp::new(&units(2)?, &format!("{flags}g"))?;
                        places_of(&of.text, &pattern, flags.contains('g'))
                    }
                    None => places_of_text(&of.text, &units(2)?, is(4)),
                };
                let Some(places) = places else { return Ok(None) };
                replaced(&of, &places, &mut self.sets, |n, sets| written(&by, &places[n], &of, sets))
            }
            _ => return Err(format!("no such thing is made of a text: {what}")),
        })
    }
}

pub fn told(done: &[Json]) -> Told<String> {
    let mut made = Made::default();
    let mut out = Vec::new();
    for one in done {
        let [what, given @ ..] = one.list().unwrap_or(&[]) else { return Err("each is a list".into()) };
        let part = made.made(what.text().ok_or("what is done is a text")?, given)?;
        out.push(part.as_ref().map_or("null".into(), |part| shown(part, &made.sets)));
        made.all.push(part);
    }
    Ok(format!("[{}]", out.join(",")))
}
fn shown(part: &Part, sets: &Sets) -> String {
    let set = |set: &Set| {
        let mut all: Vec<_> = sets.of(*set).map(|(name, how)| (sets.text(name), how as u8)).collect();
        all.sort_unstable();
        let all: Vec<_> = all.iter().map(|(name, how)| format!("[{},{how}]", quoted(name))).collect();
        format!("[{}]", all.join(","))
    };
    let from: Vec<_> = part.from.iter().map(set).collect();
    format!("[{},[{}]]", quoted(&part.text), from.join(","))
}
