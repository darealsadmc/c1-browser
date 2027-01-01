//! c1-compare choice FILE: which place of a trace is a VM, and how sure that is, for test/core-choice.test.js. Each
//! line:
//!   questions  the files with the questions for the lifts, one for each place, and `steps`, the trace
//!   programs   `source`, the script of each place, or `why` there is none. Null where JavaScript did not come so far
//!   sources    see program.rs
//!   whole      a file with one question for the whole way, if that is to be used for the lifts
//!   answers    see tried.rs
//!
//! c1-compare more-ways FILE: the ways of more inputs in one program. Each line has `traces`, the recording itself and
//! then each trace that JavaScript made, with `questions`, `steps` and `programs` as above, and all `answers`.

use crate::entry::{list, text};
use crate::lifts::of;
use crate::program::Trace;
use crate::trial::units;
use crate::tried::{answers_of, part, text_or_null};
use crate::{read_to, Told, DEEPEST};
use c1_core::decompile::program::from_trace;
use c1_core::explain::Explained;
use c1_core::fault::Fault;
use c1_core::formula::Formulas;
use c1_core::ir::json::Json;
use c1_core::lifted::Lifted;
use c1_core::trial::asks::{Answer, Stop};
use c1_core::trial::choice::{Choice, Decompiled, Lift, Parts};
use c1_core::trial::more_ways::{MoreWays, Need};
use c1_core::trial::reading::{no_program, reading_of, Candidate};
use c1_core::walk::host::Host;
use c1_core::walk::search::{once_more, Again};
use c1_core::walk::whole::Whole;
use std::rc::Rc;

struct FromJavaScript<'a> {
    questions: Vec<Vec<u8>>,
    trace: Trace,
    programs: &'a [Json],
    /// The place that was lifted last
    which: usize,
    /// For one question instead of one for each place
    whole: Option<Whole<'static>>,
}
impl FromJavaScript<'_> {
    fn program(&self) -> Result<&Json, Fault> {
        let found = self.programs.get(self.which - 1).filter(|json| !matches!(json, Json::Null));
        found.ok_or(Fault::Wrong("JavaScript has no program of this place"))
    }
}
impl Parts for FromJavaScript<'_> {
    fn lift(&mut self, which: usize) -> Result<Option<Lift>, Fault> {
        self.which = which;
        let Some(question) = self.questions.get(which - 1) else { return Ok(None) };
        let found = match &mut self.whole {
            Some(whole) => whole.lift(which)?,
            None => c1_core::lift(question, &self.trace)?,
        };
        Ok(found.map(|(all, lifted)| Lift { all, lifted, ended: None }))
    }
    fn places(&mut self) -> Result<usize, Fault> {
        Ok(self.questions.len())
    }
    // JavaScript has no program for them here.
    fn call_sites(&mut self) -> Result<usize, Fault> {
        Ok(0)
    }
    fn lift_at_call(&mut self, _: usize) -> Result<Option<Lift>, Fault> {
        Ok(None)
    }
    fn decompile(&mut self, lift: &mut Lift, explained: &mut Explained) -> Result<Decompiled, Fault> {
        let Lift { all, lifted, .. } = lift;
        Ok(from_trace(all, lifted, explained, (0, &[]), &self.trace).for_choice(all, lifted))
    }
    fn source(&self, _: &Lifted) -> Result<Rc<[u16]>, &'static str> {
        let Ok(json) = self.program() else { return Err("nothing") };
        let why = || json.get("why").and_then(Json::text).map_or("", |why| String::from(why).leak());
        json.get("source").and_then(units).map(Rc::from).ok_or_else(why)
    }
    fn again(&self, picker: u32) -> Result<Again, Fault> {
        match &self.whole {
            Some(whole) => Ok(whole.again(picker)),
            None => once_more(&self.questions[self.which - 1], picker),
        }
    }
    fn host(&self) -> &dyn Host {
        &self.trace
    }
}
impl<'a> FromJavaScript<'a> {
    fn of(json: &'a Json) -> Told<Self> {
        let read = |file: &str| std::fs::read(file).map_err(|why| why.to_string());
        let questions = of(json, "questions").iter().filter_map(Json::text).map(read).collect::<Told<Vec<_>>>()?;
        let programs = of(json, "programs");
        let trace = Trace::of(json, read(part(json, "steps")?)?);
        let whole = match json.get("whole").and_then(Json::text) {
            Some(file) => {
                let host: &'static Trace = Box::leak(Box::new(Trace::of(json, read(part(json, "steps")?)?)));
                Some(Whole::of(&read(file)?, host).map_err(|why| why.to_string())?)
            }
            None => None,
        };
        Ok(FromJavaScript { questions, trace, programs, which: 1, whole })
    }
}
const FEWER: &str = "\"JavaScript asked for fewer scripts\"";
fn fault(why: &Fault) -> String {
    format!("{{\"fault\":{}}}", text(&why.to_string()))
}
/// Makes the choice with the answers of JavaScript. Gives what went wrong, if something did
fn chosen(
    parts: &mut FromJavaScript,
    answers: &mut impl Iterator<Item = Answer>,
    asked: &mut Vec<String>,
) -> Result<Choice, String> {
    let mut choice = Choice::default();
    loop {
        match choice.go(parts) {
            Ok(()) => return Ok(choice),
            Err(Stop::Fault(why)) => return Err(fault(&why)),
            Err(Stop::Ask(script)) => {
                asked.push(text(&script));
                choice.answered(answers.next().ok_or(FEWER)?);
            }
        }
    }
}
pub fn told_all(_: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let (mut answers, mut asked) = (answers_of(&line), Vec::new());
    let choice = chosen(&mut FromJavaScript::of(&line)?, &mut answers, &mut asked);
    let said = choice.map_or_else(|why| why, |choice| said_of(&choice));
    println!("[{},{said}]", list(asked));
    Ok(())
}
pub fn told_wider(_: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let (mut answers, mut asked) = (answers_of(&line), Vec::new());
    let mut traces = of(&line, "traces").iter().map(FromJavaScript::of);
    let mut first = traces.next().ok_or("there is no recording")??;
    let said = match chosen(&mut first, &mut answers, &mut asked) {
        Ok(choice) => wider_of(&choice, &mut traces, &mut answers, &mut asked)?,
        Err(why) => why,
    };
    println!("[{},{said}]", list(asked));
    Ok(())
}
fn wider_of<'a>(
    choice: &Choice,
    traces: &mut impl Iterator<Item = Told<FromJavaScript<'a>>>,
    answers: &mut impl Iterator<Item = Answer>,
    asked: &mut Vec<String>,
) -> Told<String> {
    let mut more = match MoreWays::of(choice.chosen.and_then(|n| choice.all[n].trial.as_ref())) {
        Ok(more) => more,
        Err(why) => return Ok(format!("{{\"why\":{}}}", text(why))),
    };
    while let Err(need) = more.go() {
        match need {
            Need::Fault(why) => return Ok(fault(&why)),
            Need::Ask(script) => {
                asked.push(text(&script));
                let Some(answer) = answers.next() else { return Ok(FEWER.into()) };
                more.answered(answer);
            }
            Need::Trace(script) => {
                asked.push(text(&script));
                let Some(trace) = traces.next() else { return Ok(FEWER.into()) };
                more.traced(trace?);
            }
        }
    }
    Ok(match more.found() {
        Ok(wider) => format!("{{\"inputs\":{},\"said\":{}}}", wider.inputs, said_of(&wider.choice)),
        Err(why) => format!("{{\"why\":{}}}", text(why)),
    })
}
fn said_of(choice: &Choice) -> String {
    let one = reading_of(choice);
    let texts = |all: &[String]| list(all.iter().map(|one| text(one)));
    let candidate = |one: &Candidate| {
        let (dropped, detail) = (text_or_null(&one.dropped), text_or_null(&one.detail));
        let (kind, site) = (text(one.kind), text(&one.site));
        format!("[{kind},{},{},{site},{},{dropped},{detail}]", one.times, one.opcodes, one.number)
    };
    let trial =
        one.trial.map_or("null".into(), |n| list([n.tried, n.same, n.answers, n.left, n.other].map(|n| n.to_string())));
    format!(
        "{{\"number\":{},\"state\":{},\"why\":{},\"detail\":{},\"compared\":{},\"candidates\":{},\"trial\":{trial},\
             \"assumed\":{},\"differs\":{},\"unchanged\":{},\"none\":{}}}",
        choice.chosen.map_or("null".into(), |n| choice.all[n].number.to_string()),
        text(one.state.name()),
        texts(&one.why),
        text_or_null(&one.detail),
        one.compared.map_or("null".into(), text),
        list(one.candidates.iter().map(candidate)),
        texts(&one.assumed),
        text_or_null(&one.differs),
        texts(&one.unchanged),
        text(&no_program(&one)),
    )
}
