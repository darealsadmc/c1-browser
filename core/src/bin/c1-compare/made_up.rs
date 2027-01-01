//! c1-compare made-up FILE: whether the program of a lift gives what was recorded, for test/made-up-runs.js. Each line is
//! a lift that a test made up, see lifts.rs, and `made` is its program: what entry.rs reads, and
//!   code     of the program, and `bare`: the same where its parameters do not say what they were
//!   answers  what each script of JavaScript gave, in their order: a text, or why there is none
//! Said is which scripts were asked for and what came out.

use crate::entry::{list, taken, text};
use crate::lifts::{lifted, of};
use crate::{read_to, Told, DEEPEST};
use c1_core::formula::Formulas;
use c1_core::ir::json::Json;
use c1_core::lifted::Lifted;
use c1_core::trial::asks::{Answer, Asks, Fail, Stop};
use c1_core::trial::entry::Taken;
use c1_core::trial::on_recorded::OnRecorded;
use c1_core::value::Val;

fn text_or_null(text_: &Option<String>) -> String {
    text_.as_ref().map_or("null".into(), |one| text(one))
}
/// What each script of the JavaScript gave
fn answers_of(line: &Json) -> impl Iterator<Item = Answer> + '_ {
    of(line, "answers").iter().map(|answer| match answer.text() {
        Some("memory") => Err(Fail::Memory),
        Some("time") => Err(Fail::Time),
        Some("failed") => Err(Fail::Failed),
        text => Ok(text.unwrap_or_default().into()),
    })
}
/// Hands over the answers of JavaScript one by one until a part has come to its end: which scripts it asked for, and
/// what it said
fn with_answers(line: &Json, mut go: impl FnMut(&mut Asks) -> Result<String, Stop>) -> String {
    let mut answers = answers_of(line);
    let (mut asks, mut asked) = (Asks::default(), Vec::new());
    let said = loop {
        asks.again();
        match go(&mut asks) {
            Ok(said) => break said,
            Err(Stop::Fault(why)) => break format!("{{\"fault\":{}}}", text(&why.to_string())),
            Err(Stop::Ask(script)) => {
                asked.push(text(&script));
                match answers.next() {
                    Some(answer) => asks.answered(answer),
                    None => break "{\"fault\":\"JavaScript asked for fewer scripts\"}".into(),
                }
            }
        }
    };
    format!("[{},{said}]", list(asked))
}
pub fn part<'a>(line: &'a Json, name: &str) -> Told<&'a str> {
    line.get(name).and_then(Json::text).ok_or(format!("no {name}"))
}
fn on_recorded(all: &mut Formulas, line: &Json, lifted: &Lifted, run: usize) -> Told<String> {
    let Taken { params, cells, .. } = taken(all, line)?;
    let params: Vec<(String, Val)> = params.into_iter().map(|one| (one.name, one.value)).collect();
    let program = OnRecorded {
        lifted,
        run,
        code: part(line, "code")?,
        bare: part(line, "bare")?,
        params: &params,
        cells: &cells,
    };
    Ok(with_answers(line, |asks| {
        let found = program.go(all, asks)?;
        Ok(format!(
            "[{},{},{},{},{},{}]",
            text(found.outcome.name()),
            text(&found.why),
            text_or_null(&found.detail),
            found.compared.map_or("null".into(), text),
            found.is_missing,
            found.is_astray,
        ))
    }))
}
pub fn told_all(all: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let lifted = lifted(all, &line)?;
    println!("{}", on_recorded(all, line.get("made").ok_or("no program")?, &lifted, 0)?);
    Ok(())
}
