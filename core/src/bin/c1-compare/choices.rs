//! c1-compare choice FILE: which place of a trace is a VM, and how sure that is, for test/core-choice.test.js. Each
//! line:
//!   questions  the files with the questions for the lifts, one for each place, and `steps`, the trace
//!   programs   what the JavaScript decompiled at each place, as entry.rs and tried.rs read it, with `rests` and
//!              `source` or `why`. Null where it did not come so far
//!   answers    see tried.rs

use crate::entry::{list, taken, text};
use crate::lifts::of;
use crate::trial::units;
use crate::tried::{answers_of, part, text_or_null};
use crate::{read_to, Told, DEEPEST};
use c1_core::explain::Explained;
use c1_core::fault::Fault;
use c1_core::formula::Formulas;
use c1_core::ir::json::Json;
use c1_core::lifted::Lifted;
use c1_core::trial::asks::Stop;
use c1_core::trial::choice::{Choice, Decompiled, Lift, Parts};
use c1_core::trial::new_inputs::Made;
use c1_core::trial::reading::{no_program, reading_of, Candidate};
use c1_core::walk::host::Host;
use std::rc::Rc;

struct FromJavaScript<'a> {
    questions: Vec<Vec<u8>>,
    steps: &'a [u8],
    programs: &'a [Json],
    /// The place that was lifted last
    which: usize,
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
        let found = c1_core::lift(question, &self.steps)?;
        Ok(found.map(|(all, lifted)| Lift { all, lifted, ended: None }))
    }
    fn decompile(&mut self, lift: &mut Lift, _: &Explained) -> Result<Decompiled, Fault> {
        let json = self.program()?;
        let wrong = |_: String| Fault::Wrong("a program of JavaScript");
        let [code, bare] = [part(json, "code").map_err(wrong)?, part(json, "bare").map_err(wrong)?].map(String::from);
        let made = Made { code, bare, taken: taken(&mut lift.all, json).map_err(wrong)? };
        let rests = of(json, "rests").iter().filter_map(|one| one.text().map(String::from)).collect();
        Ok(Decompiled { made, rests })
    }
    fn source(&self, _: &Lifted) -> Result<Rc<[u16]>, &'static str> {
        let Ok(json) = self.program() else { return Err("nothing") };
        let why = || json.get("why").and_then(Json::text).map_or("", |why| String::from(why).leak());
        json.get("source").and_then(units).map(Rc::from).ok_or_else(why)
    }
    fn trace(&self) -> (&[u8], &dyn Host) {
        (&self.questions[self.which - 1], &self.steps)
    }
}
pub fn told_all(_: &mut Formulas, line: &str) -> Told<()> {
    let line = read_to(line, DEEPEST)?;
    let read = |file: &str| std::fs::read(file).map_err(|why| why.to_string());
    let questions = of(&line, "questions").iter().filter_map(Json::text).map(read).collect::<Told<Vec<_>>>()?;
    let steps = read(part(&line, "steps")?)?;
    let mut parts = FromJavaScript { questions, steps: &steps, programs: of(&line, "programs"), which: 1 };
    let mut choice = Choice::default();
    let (mut answers, mut asked) = (answers_of(&line), Vec::new());
    let said = loop {
        match choice.go(&mut parts) {
            Ok(()) => break said_of(&choice),
            Err(Stop::Fault(why)) => break format!("{{\"fault\":{}}}", text(&why.to_string())),
            Err(Stop::Ask(script)) => {
                asked.push(text(&script));
                let Some(answer) = answers.next() else { break "\"JavaScript asked for fewer scripts\"".into() };
                choice.answered(answer);
            }
        }
    };
    println!("[{},{said}]", list(asked));
    Ok(())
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
