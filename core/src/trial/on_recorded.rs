//! Whether a decompiled program leaves the same as its run did, when it runs with the recorded input. Formulas can fit
//! every step of a loop that is no program at all, so this asks for the result.

use super::asks::{Answer, Asks, Fail, Stop};
use super::script::in_one_line;
use super::Plain;
use crate::formula::kind::Kind;
use crate::formula::{Formulas, F};
use crate::lifted::{Lifted, Place};
use crate::repairs;
use crate::value::Val;
use crate::verdict::after::After;
use crate::verdict::comparison::{has_method, literal, recorded, short, Recorded, HELPERS};
use crate::verdict::peel::{peeled, with_turns, Asked, Peeled, Program, NAMES_OF, NEEDS, TURNS};
use crate::walk::came_in::Told;

/// Times as many rounds as steps were recorded. With another value a loop can go round more often.
const MORE: usize = 10;
const MOST_NAMED: usize = 3;
/// Names of the language that give another answer each time, and of what a browser adds
const OUTSIDE: &str =
    "Date random performance crypto navigator document window location screen localStorage sessionStorage fetch";

const NO_ENTRY: &str = "it reads an entry of a list that is not in the recording";
const NO_NAMES: &str = "it asks which names an object has, and that is not in the recording";
const NOT_THERE: &str = "it needs something that is not in the recording";
const NO_ROOM: &str = "it needed more memory than the V8 test program may take";

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Outcome {
    Same,
    Other,
    /// It came to code that nobody saw, or to something that was not recorded.
    #[default]
    Stopped,
    /// The run left nothing that the script used.
    Nothing,
}
impl Outcome {
    pub fn name(self) -> &'static str {
        match self {
            Outcome::Same => "same",
            Outcome::Other => "other",
            Outcome::Stopped => "stopped",
            Outcome::Nothing => "nothing",
        }
    }
}
#[derive(Clone, Debug, Default)]
pub struct Checked {
    pub outcome: Outcome,
    /// Without text of the page
    pub why: String,
    /// Can hold text of the page
    pub detail: Option<String>,
    /// `returned` or `left`, if it is the same
    pub compared: Option<&'static str>,
    /// It reads an entry that the recording does not hold.
    pub is_missing: bool,
    /// It came to a way that nobody recorded, with the recorded input.
    pub is_astray: bool,
}
fn stopped(why: impl Into<String>, detail: Option<String>) -> Checked {
    Checked { why: why.into(), detail, ..Checked::default() }
}
fn other(why: &str, detail: String) -> Checked {
    Checked { outcome: Outcome::Other, why: why.into(), detail: Some(detail), ..Checked::default() }
}
/// What V8 says when a buffer finds no room
fn is_no_room(said: &str) -> bool {
    let said = said.to_lowercase();
    said.contains("buffer allocation failed") || said.contains("could not allocate memory")
}
fn asks_outside(code: &str) -> bool {
    let is_part = |c: char| c.is_ascii_alphanumeric() || c == '_';
    code.split(|c| !is_part(c)).any(|word| !word.is_empty() && OUTSIDE.split(' ').any(|one| one == word))
}

/// A program that is run with what was recorded
pub struct OnRecorded<'a> {
    pub lifted: &'a Lifted,
    /// Its run, by its place among the runs
    pub run: usize,
    /// Its code, and the same where its parameters do not say what they were
    pub code: &'a str,
    pub bare: &'a str,
    pub params: &'a [(String, Val)],
    pub cells: &'a [(Place, Val)],
}
impl OnRecorded<'_> {
    fn peeled(&self, all: &mut Formulas, params: &[(String, Val)], asked: Asked) -> Peeled {
        // Each round of a loop is at least one recorded step, or a round of a loop inside of one.
        let steps = &self.lifted.steps;
        let inside = if repairs::are_on() { steps.iter().map(|step| step.stretches.len()).sum() } else { 0 };
        let code = with_turns(self.bare, MORE * (steps.len().max(inside) + 1000));
        peeled(all, self.lifted, &Program { code: &code, params, cells: self.cells }, asked)
    }

    pub fn go(&self, all: &mut Formulas, asks: &mut Asks) -> Result<Checked, Stop> {
        let Peeled { lines, call, unknown, unsized_lists, cut_texts, names, missing, collections, .. } =
            self.peeled(all, self.params, Asked::Unseen);
        let after = After::of(all, self.lifted, &self.lifted.runs[self.run]);
        let expected = recorded(all, self.lifted, self.run, &after, &names);
        let mut steps = self.lifted.steps.iter().filter(|step| step.run == self.run);
        if expected.is_none() && !steps.any(|step| step.stretches.iter().any(|one| !one.calls.is_empty())) {
            let why = "nothing that it gives or leaves is used by the script".into();
            return Ok(Checked { outcome: Outcome::Nothing, why, ..Checked::default() });
        }
        let named = || Some(unknown[..unknown.len().min(MOST_NAMED)].join("; "));
        if let Some((length, known)) = cut_texts.first() {
            let length = crate::value::text_of_number(*length);
            return Ok(stopped(
                format!(
                    "it reads a text of {length} characters: the recording holds the first {known}, and the script \
                     does not show the rest"
                ),
                named(),
            ));
        }
        if !unknown.is_empty() {
            return Ok(stopped(NOT_THERE, named()));
        }
        let nothing = Recorded::default();
        let known = expected.as_ref().unwrap_or(&nothing);
        let answer = asks.ask(|| script(&lines, &call, known))?;
        let text = match &answer {
            Ok(text) => text,
            Err(Fail::Memory) => return Ok(stopped(NO_ROOM, None)),
            Err(_) => return Ok(stopped("it did not come to an end in the V8 test program", None)),
        };
        let (kind, rest) = text.split_once(' ').unwrap_or((text, ""));
        if &**text == "ran same" || kind == "more" {
            return self.ran_same(all, asks, (kind == "more").then(|| short(rest)), expected);
        }
        let said = short(rest);
        if kind == "threw" && is_no_room(&said) {
            return Ok(stopped(NO_ROOM, Some(said)));
        }
        let unseen = if kind == "stopped" { None } else { self.missing_entry(all, asks)? };
        if let Some(unseen) = unseen {
            let is_of_names = unseen.starts_with(NAMES_OF); // No program that decodes something asks for these
            let why = if is_of_names { NO_NAMES } else { NO_ENTRY };
            let found = stopped(why, Some(format!("{unseen}, and then {said}")));
            return Ok(Checked { is_missing: !is_of_names, ..found });
        }
        if said.starts_with(TURNS) {
            return Ok(other("with the recorded input it does not come to an end", said));
        }
        if said.starts_with(NEEDS) || (!missing.is_empty() && kind != "stopped") {
            return Ok(stopped(NOT_THERE, Some(said)));
        }
        if kind == "stopped" {
            return Ok(Checked { is_astray: true, ..stopped("it came to a way that nobody recorded", Some(said)) });
        }
        let is_failed = kind == "threw";
        let detail = if is_failed { said.clone() } else { format!("{said}, but the script got {}", known.text) };
        if let Some(first) = unsized_lists.first() {
            return Ok(stopped(NOT_THERE, Some(format!("{first}, and then {detail}"))));
        }
        if let Some(found) = self.outside(all, &collections, is_failed.then_some(&*said), &detail) {
            return Ok(found);
        }
        Ok(other(
            if is_failed {
                "it could not run with the recorded input, and the script did"
            } else {
                "run with the recorded input it gives another result"
            },
            detail,
        ))
    }

    // It gave what was recorded, as far as that goes.
    fn ran_same(
        &self,
        all: &mut Formulas,
        asks: &mut Asks,
        more: Option<String>,
        expected: Option<Recorded>,
    ) -> Result<Checked, Stop> {
        // One that gives nothing is run all the same: it may not throw where the script did not.
        if more.is_none() && expected.is_none() {
            return Ok(stopped("it gives nothing back, so only its calls could tell whether it is right", None));
        }
        let Recorded { gaps, text, compared, .. } = expected.unwrap_or_default();
        if more.is_none() && !self.depends_on_more(all, asks)? {
            let why = "something wrote the result without being seen, so nothing shows that this program works it out";
            return Ok(stopped(why, Some(text)));
        }
        if more.is_some() || !gaps.is_empty() {
            let why = "it gives the same as far as the recording goes, which does not hold all of the result";
            let detail = more.map_or_else(
                || gaps[..gaps.len().min(MOST_NAMED)].join("; "),
                |more| format!("the same up to the last entry that is recorded, but {more}"),
            );
            return Ok(stopped(why, Some(detail)));
        }
        Ok(Checked {
            outcome: Outcome::Same,
            why: "run with the recorded input it gives the recorded result".into(),
            detail: Some(text),
            compared: Some(compared),
            ..Checked::default()
        })
    }
    // A result that the interpreter wrote without being seen looks as if it had been there from the beginning:
    // `function vm(v = 3582672807) { return v; }`. Then another value there comes out unchanged, and the program shows
    // nothing. One that did stand there from the beginning may be handed on.
    fn depends_on_more(&self, all: &mut Formulas, asks: &mut Asks) -> Result<bool, Stop> {
        let gave = Told::in_lift(all, self.lifted.runs[self.run].gave);
        let Some(gave) = gave.plain().filter(|gave| !matches!(gave, Plain::Undefined)) else { return Ok(true) };
        let is_zero = |v: &Plain| matches!(v, Plain::Number(x) if *x == 0.0);
        let is_same = |all: &mut Formulas, v: Val, is_in_set: bool| {
            let v = Told::in_lift(all, v);
            v.plain().is_some_and(|v| v.is(gave) || (is_in_set && is_zero(v) && is_zero(gave)))
        };
        if !self.lifted.beside.unseen.iter().any(|v| is_same(all, *v, true)) {
            return Ok(true);
        }
        let changed = match gave {
            Plain::Number(x) => Val::Number(x + 1.0),
            gave => Val::Text(all.text_of(&[&gave.text()[..], &[u16::from(b'~')]].concat())),
        };
        let mut params = self.params.to_vec();
        let mut is_there = false;
        for (_, value) in &mut params {
            if is_same(all, *value, false) {
                (*value, is_there) = (changed, true);
            }
        }
        if !is_there {
            return Ok(true);
        }
        let Peeled { lines, call, .. } = self.peeled(all, &params, Asked::Unseen);
        let changed = literal(all, changed).unwrap_or_default();
        let answer = asks.ask(|| {
            let again =
                format!("(() => {{ try {{ return Object.is({call}, {changed}); }} catch {{ return false; }} }})()");
            format!("{}\n{}", lines.join("\n"), in_one_line(&format!("String({again})")))
        })?;
        Ok(answer.as_deref() != Ok("true"))
    }
    // The first entry of a list that the program reads and the recording does not hold, such as those of a literal
    // `[1, 2]` that the interpreter joined with something. Without them another result says nothing about the program.
    fn missing_entry(&self, all: &mut Formulas, asks: &mut Asks) -> Result<Option<String>, Stop> {
        let Peeled { lines, call, .. } = self.peeled(all, self.params, Asked::Told);
        let answer: Answer = asks.ask(|| {
            let asked = format!("(() => {{ try {{ {call}; }} catch {{}} return unseen ?? ''; }})()");
            format!("{}\n{}", lines.join("\n"), in_one_line(&asked))
        })?;
        Ok(answer.ok().filter(|text| !text.is_empty()).map(|text| text.to_string()))
    }

    // It gave something else, or threw. Whether what is missing around it can be the reason. `failed`: what it threw
    fn outside(
        &self,
        all: &mut Formulas,
        collections: &[String],
        failed: Option<&str>,
        detail: &str,
    ) -> Option<Checked> {
        if failed.is_some_and(|said| self.lacks_method(all, said)) {
            return Some(stopped(NOT_THERE, Some(detail.into())));
        }
        if let Some(first) = collections.first() {
            return Some(stopped(NOT_THERE, Some(format!("what {first} held before, and then {detail}"))));
        }
        // A name that nothing defines is a fault of the program, unless a browser would have it.
        let name = failed.and_then(|said| said.strip_suffix(" is not defined"));
        let is_ours = name.is_some_and(|name| !name.contains(char::is_whitespace) && !asks_outside(name));
        (!is_ours && asks_outside(self.code)).then(|| stopped("it asks for things that change", Some(detail.into())))
    }
    // Whether it failed because an object of the page is only a plain one here. The trace has no word for a Set or a
    // Date, but it says that the script called a method of the browser on it.
    fn lacks_method(&self, all: &mut Formulas, said: &str) -> bool {
        let Some(said) = said.strip_suffix(" is not a function") else { return false };
        let is_part = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '$';
        let name = &said[said.trim_end_matches(is_part).len()..];
        if name.is_empty() || name == "length" || name == "__proto__" || has_method(name, true) {
            return false;
        }
        let name = all.word(name);
        let all = &*all;
        let is_native = |callee: &Option<Val>| match callee {
            Some(Val::Object(id)) => {
                self.lifted.kinds.get(id).is_some_and(|kind| all.is_word(kind.what, "native") && kind.about == name)
            }
            _ => false,
        };
        let calls_it = |f: F| {
            all.within(f).into_iter().any(|f| {
                let is_name =
                    matches!(all.item(f, 0), Some(crate::formula::Item::Value(Val::Text(one))) if one == name);
                all.is(f, Kind::CALL) && is_name
            })
        };
        let stretches = self.lifted.steps.iter().filter(|step| step.run == self.run).flat_map(|step| &step.stretches);
        stretches
            .into_iter()
            .any(|one| one.calls().any(|call| is_native(&call.callee)) || one.effects.iter().any(|e| calls_it(e.f)))
    }
}
fn script(lines: &[String], call: &str, known: &Recorded) -> String {
    let asked = format!(
        "(() => {{
  try {{
    const result = {call};
    const wrong = [{}].find(Boolean);
    const more = wrong ? null : [{}].find(Boolean);
    return wrong ? 'ran ' + wrong : more ? 'more ' + more : 'ran same';
  }} catch (e) {{ return (e?.isStop ? 'stopped ' : 'threw ') + String(e?.message ?? e); }}
}})()",
        known.checks.join(",\n"),
        known.more.join(",\n"),
    );
    format!("{}\n{HELPERS}\n{}", lines.join("\n"), in_one_line(&asked))
}
