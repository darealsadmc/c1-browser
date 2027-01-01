//! Tests the explanation of a VM on another recording of it: other input, or a run in which something was changed. The
//! formulas have to predict every step of it. Only steps with values that the first recording did not have count as
//! cases, because the formulas were made from the others. The same as src/verdicts.js.

use super::opcodes::told_opcode;
use super::out::{Out, Record};
use crate::explain::memory::{Memory, Now};
use crate::explain::settle::{after, ending_of, is_met, predicts, written_by};
use crate::explain::{formulas_of, Explained, Shape, Way};
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::lifted::{Id, Lifted, Step, Stretch};
use crate::value::Val;
use std::collections::{HashMap, HashSet};

const EXAMPLES: usize = 5;
/// What a formula reads
const LEAVES: [Kind; 9] =
    [Kind::OP, Kind::AT, Kind::NEXT, Kind::VAR, Kind::CELL, Kind::CHAR, Kind::RESULT, Kind::OPCODE, Kind::HERE];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    Passed,
    /// The formulas said something else. A stretch before it can have gone a way that is not explained.
    Refuted(Option<&'static str>),
    /// It went a way that is not explained, and why that is one.
    Unseen(&'static str),
    /// Something could not be worked out.
    Open,
    Unexplained,
}
impl Verdict {
    fn why(self) -> Option<&'static str> {
        match self {
            Verdict::Unseen(why) => Some(why),
            Verdict::Refuted(why) => why,
            _ => None,
        }
    }
    fn text(self) -> &'static str {
        match self {
            Verdict::Passed => "passed",
            Verdict::Refuted(_) => "refuted",
            Verdict::Unseen(_) => "unseen",
            Verdict::Open => "open",
            Verdict::Unexplained => "unexplained",
        }
    }
}
/// What was found of one opcode
#[derive(Default)]
pub struct Tested {
    /// How many different inputs were tested, and how many steps said nothing new
    pub cases: usize,
    pub repeated: usize,
    pub refuted: usize,
    pub unseen: usize,
    pub open: usize,
    pub unexplained: usize,
    /// The recording, the address, the step of the script, and what was wrong
    pub examples: Vec<(usize, f64, f64, Verdict)>,
}

/// The way of the explanation that a stretch went, or why there is none
fn way_for<'a>(all: &mut Formulas, explained: &'a Explained, now: &mut Now) -> Result<&'a Way, Verdict> {
    let (kind, s) = (now.step.kind, now.stretch);
    let opcode = explained.opcodes.iter().find(|o| o.opcode == kind);
    let opcode = opcode.ok_or(Verdict::Unseen("this opcode never ran before"))?;
    let ways = opcode.blocks.iter().filter(|(at, _)| *at == s.at).flat_map(|(_, ways)| ways);
    let mut ways = ways.filter(|w| w.path == s.path && ending_of(w.ending) == ending_of(s.ends)).peekable();
    if ways.peek().is_none() {
        return Err(Verdict::Unseen("the handler never went this way before"));
    }
    let way = ways.find(|w| w.split.iter().chain(&w.assumes).all(|asked| is_met(all, *asked, now)));
    let way = way.ok_or(Verdict::Unseen("operands name the same place, or no longer do"))?;
    if way.is_proven {
        Ok(way)
    } else {
        Err(Verdict::Unexplained)
    }
}
/// The formulas of what a shape reads, each once
fn leaves_of(all: &Formulas, shape: &Shape) -> Vec<F> {
    let mut seen = HashSet::new();
    let mut found = Vec::new();
    for f in formulas_of(shape) {
        found.extend(all.walk(f).into_iter().filter(|g| LEAVES.contains(&all.kind(*g)) && seen.insert(*g)));
    }
    found
}
fn spell(all: &mut Formulas, lifted: &Lifted, v: Option<Val>) -> String {
    match v {
        None | Some(Val::Other | Val::Thing(_)) => "?".into(),
        Some(Val::Text(_)) => {
            let f = all.constant(v.unwrap_or(Val::Undefined));
            let Some(Item::Value(Val::Text(text))) = all.item(f, 0) else { return "?".into() };
            crate::formula::text::quoted(all.texts.units(text))
        }
        Some(Val::Cut(_)) => "<text>".into(),
        Some(Val::Object(id)) => {
            let what = lifted.kinds.get(&id).map(|kind| all.written(kind.what));
            format!("<{}>", what.unwrap_or_default())
        }
        Some(v) => {
            let text = all.texts.text_of(v);
            all.written(text)
        }
    }
}

struct Judged {
    verdict: Verdict,
    /// The same for steps with equal inputs
    case: String,
}
struct Judge<'a> {
    explained: &'a Explained,
    leaves: HashMap<usize, Vec<F>>,
}
impl Judge<'_> {
    fn stretch(&mut self, all: &mut Formulas, mut now: Now, verdict: &mut Verdict, case: &mut String) {
        match way_for(all, self.explained, &mut now) {
            Ok(way) => {
                let Some(n) = way.shape else { return };
                let shape = &self.explained.shapes[n];
                let leaves = self.leaves.entry(n).or_insert_with(|| leaves_of(all, shape));
                case.push_str(&format!(" {}", now.stretch.at));
                for f in leaves.iter() {
                    let v = all.evaluate(*f, &mut now);
                    case.push(' ');
                    case.push_str(&spell(all, now.lifted, v));
                }
                let real = written_by(&self.explained.state, now.step, now.stretch);
                match predicts(all, shape, now, &real) {
                    Some(false) => *verdict = Verdict::Refuted(verdict.why()),
                    None if *verdict == Verdict::Passed => *verdict = Verdict::Open,
                    _ => {}
                }
            }
            Err(why) if !matches!(verdict, Verdict::Refuted(_)) => *verdict = why,
            Err(_) => {}
        }
    }
    /// Goes through a recording and says of each step what the formulas said of it.
    fn all(&mut self, all: &mut Formulas, lifted: &Lifted, mut told: impl FnMut(&Step, Judged)) {
        let mut memories: Vec<Memory> = vec![Memory::default(); lifted.runs.len()];
        for step in &lifted.steps {
            let memory = &mut memories[step.run];
            let (mut verdict, mut case) = (Verdict::Passed, all.written(step.kind));
            for s in &step.stretches {
                memory.found(&s.reads);
                let has_thrown = has_thrown(all, s);
                let now = Now { memory, lifted, step, stretch: s, has_thrown };
                self.stretch(all, now, &mut verdict, &mut case);
                after(memory, lifted, step, s, &self.explained.state);
            }
            told(step, Judged { verdict, case });
        }
    }
}
fn has_thrown(all: &Formulas, s: &Stretch) -> bool {
    s.conditions.iter().any(|(f, _)| all.is(*f, Kind::THREW))
}

/// `others`: recordings that were lifted with the names of this one. Gives what was found of each opcode, those of the
/// first recording in front.
pub fn test(all: &mut Formulas, explained: &Explained, lifted: &Lifted, others: &[Lifted]) -> Vec<(Id, Tested)> {
    let mut judge = Judge { explained, leaves: HashMap::new() };
    let mut known: HashSet<String> = HashSet::new();
    judge.all(all, lifted, |_, one| {
        known.insert(one.case);
    });
    let mut found: Vec<(Id, Tested)> = explained.opcodes.iter().map(|o| (o.opcode, Tested::default())).collect();
    for (n, other) in others.iter().enumerate() {
        judge.all(all, other, |step, one| {
            let at = found.iter().position(|(opcode, _)| *opcode == step.kind).unwrap_or_else(|| {
                found.push((step.kind, Tested::default()));
                found.len() - 1
            });
            let of = &mut found[at].1;
            *match one.verdict {
                Verdict::Passed if known.insert(one.case) => &mut of.cases,
                Verdict::Passed => &mut of.repeated,
                Verdict::Refuted(_) => &mut of.refuted,
                Verdict::Unseen(_) => &mut of.unseen,
                Verdict::Open => &mut of.open,
                Verdict::Unexplained => &mut of.unexplained,
            } += 1;
            if one.verdict != Verdict::Passed && of.examples.len() < EXAMPLES {
                of.examples.push((n, step.pc, step.at, one.verdict));
            }
        });
    }
    found
}
fn verdict_of(one: &Tested, is_explained: Option<bool>) -> String {
    match is_explained {
        None => return "not explained: it only ran in the other recording".into(),
        Some(false) => return "not explained".into(),
        Some(true) => {}
    }
    if one.refuted > 0 {
        return format!("refuted in {} steps", one.refuted);
    }
    let tested = match one.cases {
        0 => "untested".into(),
        1 => "passed 1 case".into(),
        n => format!("passed {n} cases"),
    };
    let more = match one.unseen {
        0 => String::new(),
        n => format!(", {n} steps went a way that is not explained"),
    };
    tested + &more
}
/// The values of the map that test() of src/verdicts.js gives
pub fn told(
    all: &mut Formulas,
    explained: &Explained,
    lifted: &Lifted,
    others: &[Lifted],
    found: &[(Id, Tested)],
) -> Out {
    let mut out = Vec::new();
    let lifts: Vec<&Lifted> = [lifted].into_iter().chain(others).collect();
    for (opcode, one) in found {
        let examples = one.examples.iter().map(|(n, pc, step, verdict)| {
            let out = Record::default().with("recording", *n).with("pc", *pc).with("step", *step);
            out.with("verdict", verdict.text()).with_some("why", verdict.why())
        });
        let is_explained = explained.opcodes.iter().find(|o| o.opcode == *opcode).map(|o| o.is_explained);
        let about = Record::default()
            .with("opcode", told_opcode(all, &lifts, *opcode))
            .with("cases", one.cases)
            .with("repeated", one.repeated)
            .with("refuted", one.refuted)
            .with("unseen", one.unseen)
            .with("open", one.open)
            .with("unexplained", one.unexplained)
            .with("examples", Out::list(examples))
            .with("verdict", verdict_of(one, is_explained));
        out.push(about);
    }
    Out::list(out)
}
