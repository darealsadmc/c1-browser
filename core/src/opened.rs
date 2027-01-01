//! A VM that stays open: one question for its trace, and then as many as somebody has about it. The choice of its
//! place ends with a script whenever one has to run. Who has the trace runs it, hands the answer over and lets the
//! choice go on. All answers are JSON.

use crate::decompile::program::{from_trace, Program};
use crate::explain::Explained;
use crate::fault::Fault;
use crate::formula::Formulas;
use crate::ir::json::Json;
use crate::lifted::{Lifted, Picker, Run};
use crate::taint;
use crate::taint::around::{is_sent, sent_around, Left};
use crate::trial::asks::{Answer, Stop};
use crate::trial::choice::{Choice, Decompiled, Heavy, Lift, Parts};
use crate::trial::more_ways::{MoreWays, Need};
use crate::trial::reading::{no_program, reading_of, Candidate, Reading};
use crate::verdict::signs_of;
use crate::view::asked::answer;
use crate::view::blocks::{self, blocks_of};
use crate::view::held::{Put, View};
use crate::view::listing::{self, Row};
use crate::view::out::{Out, Record};
use crate::view::purpose::{self, purpose_of, Around};
use crate::view::{call_sites, code, inside, most_read, opcodes, shapes, verdicts};
use crate::walk::host::Host;
use crate::walk::search::Again;
use crate::walk::who_put::{self, Cell};
use crate::walk::whole::Whole;
use std::collections::HashMap;
use std::rc::Rc;

/// Behind the words for why a trace was not read to its end
const REST: &str = "Everything before that is answered, what came later is missing";

/// A trace with everything that the choice needs of it
pub struct Trace<'h> {
    whole: Whole<'h>,
    host: &'h dyn Host,
    /// For whoever reads the trace once more
    question: Vec<u8>,
    /// Whether there is somebody who runs scripts
    can_run: bool,
}
impl<'h> Trace<'h> {
    pub fn of(question: Vec<u8>, host: &'h dyn Host) -> Result<Self, Fault> {
        Ok(Trace { whole: Whole::of(&question, host)?, host, question, can_run: true })
    }
}
/// The texts of the scripts are in the question, so whoever has the steps need not have them as well.
struct Texts<'a, 'h> {
    whole: &'a Whole<'h>,
}
impl Host for Texts<'_, '_> {
    fn read(&self, _: usize, _: &mut [u8]) {}
    fn goes_on(&self, _: u32, _: usize, _: u64) -> bool {
        true
    }
    fn source(&self, script: &str) -> Option<Rc<[u16]>> {
        self.whole.script(script)
    }
}
impl Parts for Trace<'_> {
    fn lift(&mut self, which: usize) -> Result<Option<Lift>, Fault> {
        let found = self.whole.lift(which)?;
        let ended = self.host.ended().map(|why| format!("{why}. {REST}"));
        Ok(found.map(|(all, lifted)| Lift { all, lifted, ended }))
    }
    fn places(&mut self) -> Result<usize, Fault> {
        Ok(self.whole.place(1)?.map_or(0, |one| one.others.len() + 1))
    }
    fn call_sites(&mut self) -> Result<usize, Fault> {
        Ok(self.whole.call_sites()?.len())
    }
    fn lift_at_call(&mut self, n: usize) -> Result<Option<Lift>, Fault> {
        let found = self.whole.lift_at_call(n)?;
        let ended = self.host.ended().map(|why| format!("{why}. {REST}"));
        Ok(found.map(|(all, lifted)| Lift { all, lifted, ended }))
    }
    fn decompile(&mut self, lift: &mut Lift, explained: &mut Explained) -> Result<Decompiled, Fault> {
        let Lift { all, lifted, .. } = lift;
        Ok(from_trace(all, lifted, explained, (0, &[]), &Texts { whole: &self.whole }).for_choice(all, lifted))
    }
    fn source(&self, lifted: &Lifted) -> Result<Rc<[u16]>, &'static str> {
        self.whole.source(lifted)
    }
    fn again(&self, picker: u32) -> Result<Again, Fault> {
        Ok(self.whole.again(picker))
    }
    fn host(&self) -> &dyn Host {
        self.host
    }
    fn can_run(&self) -> bool {
        self.can_run
    }
    fn was_stopped(&self) -> bool {
        self.host.ended().is_some()
    }
}

/// The VM that was chosen
struct Vm {
    all: Formulas,
    lifted: Rc<Lifted>,
    explained: Rc<Explained>,
    ended: Option<String>,
    /// Made when something is asked that it shows, and again when a person says what a value is
    view: Option<View>,
    roles: HashMap<String, String>,
    /// Another recording of the same VM, lifted with the names of this one. Empty if it never got there
    other: Option<Vec<Lifted>>,
    /// By the run, and whether the other recording was asked too
    programs: HashMap<(usize, bool), Rc<Shown>>,
    /// Who gave the VM what none of its instructions wrote
    puts: Option<HashMap<Cell, Option<who_put::Answer>>>,
    around: Option<Rc<taint::around::Around>>,
}
/// The program of a run, with its rows
struct Shown {
    program: Program,
    rows: Vec<Row>,
}
enum Stage<'h> {
    /// Nobody has said yet which place is wanted.
    Read,
    Choosing,
    /// More inputs are added to the one of the recording.
    Widening(Box<MoreWays<Trace<'h>>>),
    Ready,
}
pub struct Opened<'h> {
    trace: Trace<'h>,
    choice: Choice,
    stage: Stage<'h>,
    vm: Option<Vm>,
    /// How many other inputs are in it, or why there are none. Nothing if nobody wanted any
    wider: Option<Result<usize, String>>,
}
impl<'h> Opened<'h> {
    pub fn of(trace: Trace<'h>) -> Self {
        Opened { trace, choice: Choice::default(), stage: Stage::Read, vm: None, wider: None }
    }
    /// One of the places that look like the dispatcher of a VM, 1 for the one that is used the most. null if there are
    /// not so many
    pub fn place(&mut self, which: usize) -> Result<Out, Fault> {
        Ok(self.trace.whole.place(which)?.map_or(Out::Null, |one| place(&one).into()))
    }
    /// `which`: the place that a person wants. Otherwise the best one is chosen. `can_run`: whether there is somebody
    /// who runs scripts. `position`: the slot that a person says is the position in the program. `go` does the work.
    pub fn choose(&mut self, which: Option<usize>, can_run: bool, position: Option<String>) {
        self.choice = which.map_or_else(Choice::default, Choice::only);
        self.trace.can_run = can_run;
        self.trace.whole.at_position(position);
        (self.stage, self.vm, self.wider) = (Stage::Choosing, None, None);
    }
    /// Takes another recording of the same VM: it tells constants from inputs.
    pub fn like(&mut self, mut other: Trace<'h>) -> Result<Out, Fault> {
        let number = self.choice.chosen.map(|n| self.choice.all[n].number);
        let (Some(vm), Some(number)) = (&mut self.vm, number) else { return Ok(Out::Null) };
        let (all, like) = other.whole.like(&self.trace.whole, number, std::mem::take(&mut vm.all))?;
        vm.all = all;
        let is_there = like.is_some();
        vm.other = Some(like.into_iter().collect());
        vm.programs.retain(|(_, has_other), _| !has_other);
        Ok(is_there.into())
    }
    /// Goes on until it is ready or a script has to run: `{"run": script}` for its answer, `{"trace": script}` for all
    /// its steps, and at last what `about` says.
    pub fn go(&mut self) -> Result<Out, Fault> {
        loop {
            match &mut self.stage {
                Stage::Choosing => match self.choice.go(&mut self.trace) {
                    Ok(()) => self.ready(),
                    Err(Stop::Ask(script)) => return Ok(Record::default().with("run", script).into()),
                    Err(Stop::Fault(why)) => return Err(why),
                },
                Stage::Widening(more) => match more.go() {
                    Ok(()) => self.widened(),
                    Err(Need::Ask(script)) => return Ok(Record::default().with("run", script).into()),
                    Err(Need::Trace(script)) => return Ok(Record::default().with("trace", script).into()),
                    Err(Need::Fault(why)) => return Err(why),
                },
                Stage::Read | Stage::Ready => return Ok(self.about()),
            }
        }
    }
    /// The answer of the script that was to run
    pub fn answered(&mut self, answer: Answer) {
        match &mut self.stage {
            Stage::Choosing => self.choice.answered(answer),
            Stage::Widening(more) => more.answered(answer),
            Stage::Read | Stage::Ready => {}
        }
    }
    /// The steps of the script that was to run
    pub fn traced(&mut self, trace: Trace<'h>) {
        if let Stage::Widening(more) = &mut self.stage {
            more.traced(trace);
        }
    }
    /// Adds the ways of other inputs. `go` does the work.
    pub fn widen(&mut self) {
        match MoreWays::of(self.choice.chosen.and_then(|n| self.choice.all[n].trial.as_ref())) {
            Ok(more) => self.stage = Stage::Widening(Box::new(more)),
            Err(why) => self.wider = Some(Err(why.into())),
        }
    }
    fn widened(&mut self) {
        let Stage::Widening(more) = std::mem::replace(&mut self.stage, Stage::Ready) else { return };
        match more.found() {
            Ok(wider) => {
                (self.trace, self.choice, self.wider) = (wider.parts, wider.choice, Some(Ok(wider.inputs)));
                self.ready();
            }
            Err(why) => self.wider = Some(Err(why.into())),
        }
    }
    // The chosen place is the one that is open from now on.
    fn ready(&mut self) {
        self.stage = Stage::Ready;
        let heavy = self.choice.chosen.and_then(|n| self.choice.all[n].heavy.take());
        let Some(Heavy { lift: Lift { all, lifted, ended }, explained, .. }) = heavy else { return };
        let (lifted, explained) = (Rc::new(lifted), Rc::new(explained));
        self.vm = Some(Vm {
            all,
            lifted,
            explained,
            ended,
            view: None,
            roles: HashMap::new(),
            other: None,
            programs: HashMap::new(),
            puts: None,
            around: None,
        });
    }
    /// What a person says that values are: a slot, and its role
    pub fn says(&mut self, roles: HashMap<String, String>) {
        if let Some(vm) = self.vm.as_mut().filter(|vm| vm.roles != roles) {
            (vm.roles, vm.view) = (roles, None);
        }
    }
    /// One question of src/open-vm.js: its name, and the rest in the order in which the answer takes it
    pub fn ask(&mut self, asked: &[Json]) -> Result<Out, String> {
        let what = asked.first().and_then(Json::text).ok_or("a question has a name")?;
        let fault = |why: Fault| why.to_string();
        match what {
            "unwatched" => return Ok(unwatched(self.trace.whole.unwatched())),
            "call sites" => return Ok(call_sites::told(self.trace.whole.call_sites().map_err(fault)?)),
            "call sites text" => {
                return Ok(call_sites::text(self.trace.whole.call_sites().map_err(fault)?).map_or(Out::Null, Out::from))
            }
            "most read text" => {
                let ended = self.trace.host.ended();
                return Ok(most_read::told(&mut self.trace.whole, ended.as_deref()).map_err(fault)?.into());
            }
            _ => {}
        }
        let vm = self.vm.as_mut().ok_or("no VM is open")?;
        vm.ask(&self.trace, what, asked)
    }
    /// What was chosen and how sure that is, and how much there is of it
    fn about(&mut self) -> Out {
        let reading = reading_of(&self.choice);
        // What each run gave, as it is shown
        let gave = self.vm.as_mut().map_or(Vec::new(), |vm| {
            let (all, lifted) = (&mut vm.all, &vm.lifted);
            lifted.runs.iter().map(|run| listing::value_text(all, lifted, Some(run.gave))).collect()
        });
        let out = match &self.wider {
            None => Record::default(),
            Some(Ok(inputs)) => Record::default().with("inputs", *inputs),
            Some(Err(why)) => Record::default().with("notWider", why.as_str()),
        };
        let Some(vm) = &self.vm else {
            return out.with("none", no_program(&reading)).with("reading", told(&reading)).into();
        };
        let steps = vm.lifted.steps.len();
        let score = Record::default()
            .with("opcodes", vm.explained.opcodes.len())
            .with("explained", vm.explained.opcodes.iter().filter(|one| one.is_explained).count())
            .with("steps", steps)
            .with("stepsExplained", vm.explained.steps_explained);
        let mut counts = vec![(0, None); vm.lifted.runs.len()];
        // In the order in which they began, as a view counts them. One that called a function ends after it.
        let states = vm.lifted.states.as_ref().map(|held| &held.states);
        for n in 0..states.map_or(0, |states| states.len()) {
            let Some(run) = states.map(|states| states.run(n) as usize) else { break };
            let (count, first) = &mut counts[run];
            (*count, *first) = (*count + 1, first.or(Some(n)));
        }
        let run = |((run, gave), (steps, first)): ((&Run, String), (usize, Option<usize>))| {
            let parent = run.caller.as_ref().map(|one| one.run);
            let program = run.program.map(|id| format!("#{id}"));
            Record::default()
                .with("parent", parent)
                .with("steps", steps)
                .with("first", first)
                .with_some("program", program)
                .with("gave", gave)
        };
        let runs = Out::list(vm.lifted.runs.iter().zip(gave).zip(counts).map(run));
        let number = self.choice.chosen.map(|n| self.choice.all[n].number);
        let dispatch = place(&vm.lifted.picker).with("number", number);
        let others = Out::list(vm.lifted.picker.others.iter().map(place));
        out.with("dispatch", dispatch.with("others", others))
            .with("reading", told(&reading))
            .with("runs", runs)
            .with("score", score)
            .with_some("ended", vm.ended.as_deref())
            .into()
    }
}
impl Vm {
    fn ask(&mut self, trace: &Trace, what: &str, asked: &[Json]) -> Result<Out, String> {
        let has_other = matches!(asked.get(2), Some(Json::Bool(true)));
        let run = asked.get(1).and_then(Json::count).map(|n| n as usize);
        let others = || self.other.as_deref().unwrap_or(&[]);
        let (lifted, explained) = (self.lifted.clone(), self.explained.clone());
        Ok(match what {
            "tested" => {
                let tested = verdicts::test(&mut self.all, &explained, &lifted, others());
                verdicts::told(&mut self.all, &explained, &lifted, others(), &tested)
            }
            "formulas" => inside::formulas(&mut self.all, &lifted, &explained),
            "shapes" => Out::Written(shapes::told(&mut self.all, &lifted, &explained)),
            "is vm" => {
                let other = matches!(asked.get(1), Some(Json::Bool(true))).then(|| others().first()).flatten();
                signs_of(&mut self.all, &lifted, other).said()
            }
            "put by" => self.put_by(trace, asked)?,
            "sent around" => self.around(trace)?.told(&trace.host.ended().unwrap_or_default()),
            "code" | "script" | "inside" | "rows" | "opcodes" | "graph" | "purpose" => {
                let run = run.filter(|run| *run < lifted.runs.len()).ok_or("there is no such run")?;
                let shown = self.shown(trace, run, has_other);
                let Shown { program, rows } = &*shown;
                let all = &mut self.all;
                match what {
                    "code" => code::told(all, &lifted, program),
                    "script" => code::with_params(all, &lifted, program),
                    "inside" => inside::told(all, &lifted, &explained, program),
                    "rows" => listing::told(all, rows),
                    "opcodes" => {
                        let one = asked.get(3).and_then(Json::text);
                        opcodes::rows(all, &lifted, &explained, program, rows, one)
                    }
                    "graph" => {
                        let (entry, followed) = self.view()?.1.followed(run);
                        let entry = rows.iter().find(|row| Some(row.pc) == entry).map(|row| &row.id[..]);
                        blocks::told(&blocks_of(rows, entry, &followed))
                    }
                    _ => {
                        let mut failed = None;
                        let caller = || {
                            let sure = |all: &[Left]| all.iter().map(|one| one.is_sure).collect();
                            match around_of(&mut self.around, trace, &lifted) {
                                Ok(one) => {
                                    Around { sent: sure(&one.sent), kept: sure(&one.kept), has_ended: one.is_ended }
                                }
                                Err(why) => {
                                    failed = Some(why);
                                    Around::default()
                                }
                            }
                        };
                        let said = purpose_of(all, &lifted, &program.algorithms, caller);
                        failed.map_or(Ok(()), Err)?;
                        purpose::told(&said)
                    }
                }
            }
            _ => self.view().and_then(|(all, view)| answer(all, view, asked))?,
        })
    }
    fn around(&mut self, trace: &Trace) -> Result<Rc<taint::around::Around>, String> {
        around_of(&mut self.around, trace, &self.lifted)
    }
    fn shown(&mut self, trace: &Trace, run: usize, has_other: bool) -> Rc<Shown> {
        if let Some(shown) = self.programs.get(&(run, has_other)) {
            return shown.clone();
        }
        let others = self.other.as_deref().filter(|_| has_other).unwrap_or(&[]);
        let (all, lifted, explained) = (&mut self.all, &self.lifted, &self.explained);
        let program = from_trace(all, lifted, explained, (run, others), &Texts { whole: &trace.whole });
        let rows = listing::rows(all, lifted, explained, &program);
        let shown = Rc::new(Shown { program, rows });
        self.programs.insert((run, has_other), shown.clone());
        shown
    }
    /// `{ code, isCertain, why }` of who gave a cell its value, or null if that is not known. The first question that
    /// only the trace can answer reads it once more, for all cells together.
    fn put_by(&mut self, trace: &Trace, asked: &[Json]) -> Result<Out, String> {
        let slot = asked.get(1).and_then(Json::text).ok_or("which slot?")?;
        let step = asked.get(2).and_then(Json::count).ok_or("at which step?")? as usize;
        let lifted = self.lifted.clone();
        let (all, view) = self.view()?;
        let unknown = || Record::default().with("isCertain", false);
        let cell = match view.put_by(all, slot, step) {
            Put::Unknown => return Ok(Out::Null),
            Put::BuiltIn { code, name } => {
                let code = code.map(|code| code as usize);
                return Ok(unknown().with_some("code", code).with("why", name).into());
            }
            Put::InTrace(cell) => cell,
        };
        if self.puts.is_none() {
            let held = lifted.states.as_ref().ok_or("nobody wrote down what the VM held")?;
            let (cells, asked): (Vec<_>, Vec<_>) = who_put::questions(&mut self.all, held).into_iter().unzip();
            let found = who_put::who_put(&trace.question, trace.host, &asked).map_err(|why| why.to_string())?;
            self.puts = Some(cells.into_iter().zip(found).collect());
        }
        let found = self.puts.as_ref().and_then(|puts| puts.get(&cell)).cloned().flatten();
        Ok(found
            .map_or_else(unknown, |one| {
                let code = one.code.map(|code| code as usize);
                let about = Record::default().with("code", code).with("isCertain", one.is_certain);
                about.with_some("why", one.why.as_deref())
            })
            .into())
    }
    fn view(&mut self) -> Result<(&mut Formulas, &mut View), String> {
        if self.view.is_none() {
            let (lifted, explained) = (self.lifted.clone(), self.explained.clone());
            self.view = View::new(&mut self.all, lifted, explained, &self.roles);
        }
        let view = self.view.as_mut().ok_or("nobody wrote down what the VM held")?;
        Ok((&mut self.all, view))
    }
}

/// What the code around the VM did with what it gave. That reads the trace once more, and only once.
fn around_of(
    known: &mut Option<Rc<taint::around::Around>>,
    trace: &Trace,
    lifted: &Lifted,
) -> Result<Rc<taint::around::Around>, String> {
    if known.is_none() {
        let found = sent_around(&trace.question, trace.host, lifted, &is_sent).map_err(|why| why.to_string())?;
        *known = Some(Rc::new(found));
    }
    Ok(known.clone().unwrap_or_default())
}
/// Functions that ran without being watched, as `script:start`, and how often
fn unwatched(all: &[(String, u64)]) -> Out {
    Out::list(all.iter().map(|(about, count)| Out::list([Out::from(about.as_str()), Out::from(*count as usize)])))
}
/// `code`: the number of its function, for whoever has the bytecodes
fn place(one: &Picker) -> Record {
    let fetch = one
        .fetch
        .map(|(start, offset)| Record::default().with("start", start as usize).with("offset", offset as usize));
    Record::default()
        .with("kind", one.kind)
        .with("count", one.count as usize)
        .with("opcodes", one.opcodes)
        .with("code", one.code as usize)
        .with("site", one.site.as_str())
        .with_some("fetch", fetch)
}
/// In the form of `readingOf` of src/candidates.js
fn told(reading: &Reading) -> Record {
    let texts = |all: &[String]| Out::list(all.iter().map(String::as_str));
    let some = |all: &[String]| (!all.is_empty()).then(|| texts(all));
    let candidate = |one: &Candidate| {
        Record::default()
            .with("kind", one.kind)
            .with("times", one.times as usize)
            .with("opcodes", one.opcodes)
            .with("site", one.site.as_str())
            .with("number", one.number)
            .with_some("dropped", one.dropped.as_deref())
            .with_some("detail", one.detail.as_deref())
    };
    let counts = reading.trial.map(|one| {
        let all = Record::default().with("tried", one.tried).with("same", one.same).with("answers", one.answers);
        all.with("left", one.left).with("other", one.other)
    });
    Record::default()
        .with("state", reading.state.name())
        .with("why", texts(&reading.why))
        .with_some("detail", reading.detail.as_deref())
        .with_some("compared", reading.compared)
        .with("candidates", Out::list(reading.candidates.iter().map(candidate)))
        .with_some("trial", counts)
        .with_some("assumed", some(&reading.assumed))
        .with_some("differs", reading.differs.as_deref())
        .with_some("unchanged", some(&reading.unchanged))
}
