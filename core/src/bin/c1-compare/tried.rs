//! c1-compare tried FILE: whole trials, for test/core-tried.test.js. Each line has what entry.rs reads, and
//!   source   the text of the script, or `why` there is none
//!   code     of the program, and `bare`: the same where its parameters do not say what they were
//!   base     what an earlier trial found out: [source, bare, nth, inner, most, whether it found its input picked]
//!   answers  what each script of JavaScript gave, in their order: a text, or why there is none
//! Said is which scripts were asked for and what came out.
//!
//! c1-compare on-recorded FILE: the same for a program that runs with the recorded input, `run`: which one of its runs
//! c1-compare made-up FILE: the same for a lift that a test made up, see lifts.rs, and its first run; `made` is the program

use crate::entry::{list, taken, text, unchanged, which};
use crate::lifts::{lifted, of};
use crate::trial::units;
use crate::{read_to, whole, Told, DEEPEST};
use c1_core::formula::text::quoted;
use c1_core::formula::Formulas;
use c1_core::ir::json::Json;
use c1_core::lifted::Lifted;
use c1_core::trial::asks::{Answer, Asks, Fail, Stop};
use c1_core::trial::entry::{Taken, Why};
use c1_core::trial::new_inputs::{input_text, Base, Kept, Made, Trial, Tried};
use c1_core::trial::on_recorded::OnRecorded;
use c1_core::trial::script::Calls;
use c1_core::value::{text_of_number, Val};
use c1_core::walk::host::Host;
use c1_core::walk::search::once_more;

fn base_of(json: &Json) -> Option<Base> {
    let [source, bare, nth, inner, most, is_found_picked] = json.list()? else { return None };
    let number = |json: &Json| if let Json::Number(n) = json { Some(*n as i64) } else { None };
    Some(Base {
        source: units(source)?.into(),
        bare: units(bare)?.into(),
        calls: Calls { nth: number(nth)?, inner: number(inner)? },
        most: most.count()? as usize,
        is_found_picked: matches!(is_found_picked, Json::Bool(true)),
    })
}
fn said_of(tried: &Tried) -> String {
    let differs = tried.differs.as_ref().map_or("null".into(), |one| {
        let (script, program) = (quoted(&one.script), quoted(&one.program));
        format!("[{},{script},{program},{},{}]", text(&one.input), one.count, one.is_unused)
    });
    let Base { source, bare, calls, most, is_found_picked } = &tried.base;
    let counts = [tried.tried, tried.stayed, tried.left, tried.beside, tried.answers];
    format!(
        "{{\"counts\":{},\"differs\":{differs},\"unchanged\":{},\"is\":[{},{},{}],\"largest\":{},\
         \"base\":[{},{},{},{},{most},{is_found_picked}],\"ways\":{}}}",
        list(counts.map(|n| n.to_string())),
        unchanged(&tried.unchanged),
        tried.is_left,
        tried.is_constant,
        tried.is_enough,
        tried.largest.map_or("null".into(), text_of_number),
        quoted(source),
        quoted(bare),
        calls.nth,
        calls.inner,
        list(tried.ways.iter().map(|changes| text(&input_text(changes)))),
    )
}
pub fn text_or_null(text_: &Option<String>) -> String {
    text_.as_ref().map_or("null".into(), |one| text(one))
}
fn said_why(Why { why, detail, is_picked, unchanged: names }: &Why) -> String {
    let (detail, names) = (text_or_null(detail), unchanged(names));
    format!("{{\"why\":{},\"detail\":{detail},\"picked\":{is_picked},\"unchanged\":{names}}}", text(why))
}
/// What each script of the JavaScript gave
pub fn answers_of(line: &Json) -> impl Iterator<Item = Answer> + '_ {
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
type Ask<'a> = (&'a Json, &'a Lifted, (&'a [u8], &'a dyn Host));
fn told(line: &str, go: impl Fn(&mut Formulas, Ask) -> Told<String>) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let (question, steps) = whole::files_of(&line)?;
    let host = steps.as_slice();
    match c1_core::lift(&question, &host) {
        Err(why) => println!("{{\"fault\":{}}}", text(&why.to_string())),
        Ok(None) => println!("null"),
        Ok(Some((mut all, lifted))) => {
            println!("[{},{}]", which(&lifted), go(&mut all, (&line, &lifted, (&question, &host)))?)
        }
    }
    Ok(())
}
pub fn part<'a>(line: &'a Json, name: &str) -> Told<&'a str> {
    line.get(name).and_then(Json::text).ok_or(format!("no {name}"))
}
pub fn told_all(_: &mut Formulas, line: &str) -> Told<()> {
    told(line, |all, (line, lifted, trace)| {
        let source = line.get("source").and_then(units);
        let why: &'static str = line.get("why").and_then(Json::text).map_or("", |why| String::from(why).leak());
        let [code, bare] = [part(line, "code")?, part(line, "bare")?].map(String::from);
        let (mut made, mut kept) = (Made { code, bare, taken: taken(all, line)? }, Kept::default());
        let base = line.get("base").and_then(base_of);
        let source = source.as_deref().ok_or(why);
        let (question, host) = trace;
        let again = &|picker| once_more(question, picker);
        let mut trial = Trial { lifted, again, host, source, made: &mut made, base, kept: &mut kept };
        Ok(with_answers(line, |asks| {
            Ok(trial.go(all, asks)?.map_or_else(|why| said_why(&why), |tried| said_of(&tried)))
        }))
    })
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
pub fn told_on_recorded(_: &mut Formulas, line: &str) -> Told<()> {
    told(line, |all, (line, lifted, _)| {
        let run = line.get("run").and_then(Json::count).ok_or("no run")? as usize;
        on_recorded(all, line, lifted, run)
    })
}
pub fn told_made_up(all: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let lifted = lifted(all, &line)?;
    println!("{}", on_recorded(all, line.get("made").ok_or("no program")?, &lifted, 0)?);
    Ok(())
}
