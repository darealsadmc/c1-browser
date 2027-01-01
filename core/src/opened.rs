//! A VM that stays open: one question for its trace, and then as many as somebody has about it. The choice of its
//! place ends with a script whenever one has to run. Who has the trace runs it, hands the answer over and lets the
//! choice go on. All answers are JSON.

use crate::decompile::program::from_trace;
use crate::explain::Explained;
use crate::fault::Fault;
use crate::formula::Formulas;
use crate::ir::json::Json;
use crate::lifted::{Lifted, Picker, Run};
use crate::trial::asks::{Answer, Stop};
use crate::trial::choice::{Choice, Decompiled, Heavy, Lift, Parts};
use crate::trial::more_ways::{MoreWays, Need};
use crate::trial::reading::{no_program, reading_of, Candidate, Reading};
use crate::view::asked::answer;
use crate::view::held::View;
use crate::view::out::{Out, Record};
use crate::walk::host::Host;
use crate::walk::search::Again;
use crate::walk::whole::Whole;
use std::collections::HashMap;
use std::rc::Rc;

/// Behind the words for why a trace was not read to its end
const REST: &str = "Everything before that is answered, what came later is missing";

/// A trace with everything that the choice needs of it
pub struct Trace<'h> {
    whole: Whole<'h>,
    host: &'h dyn Host,
    /// Whether there is somebody who runs scripts
    can_run: bool,
}
impl<'h> Trace<'h> {
    pub fn of(question: &[u8], host: &'h dyn Host, can_run: bool) -> Result<Self, Fault> {
        Ok(Trace { whole: Whole::of(question, host)?, host, can_run })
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
}
enum Stage<'h> {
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
    /// `which`: the place that a person wants, 1 for the one that is used the most. Otherwise the best one is chosen.
    pub fn of(trace: Trace<'h>, which: Option<usize>) -> Self {
        let choice = which.map_or_else(Choice::default, Choice::only);
        Opened { trace, choice, stage: Stage::Choosing, vm: None, wider: None }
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
                Stage::Ready => return Ok(self.about()),
            }
        }
    }
    /// The answer of the script that was to run
    pub fn answered(&mut self, answer: Answer) {
        match &mut self.stage {
            Stage::Choosing => self.choice.answered(answer),
            Stage::Widening(more) => more.answered(answer),
            Stage::Ready => {}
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
        self.vm = Some(Vm { all, lifted, explained, ended, view: None, roles: HashMap::new() });
    }
    /// What a person says that values are: a slot, and its role
    pub fn says(&mut self, roles: HashMap<String, String>) {
        if let Some(vm) = self.vm.as_mut().filter(|vm| vm.roles != roles) {
            (vm.roles, vm.view) = (roles, None);
        }
    }
    /// One question of src/open-vm.js
    pub fn ask(&mut self, asked: &[Json]) -> Result<Out, String> {
        let vm = self.vm.as_mut().ok_or("no VM is open")?;
        vm.view().and_then(|(all, view)| answer(all, view, asked))
    }
    /// What was chosen and how sure that is, and how much there is of it
    fn about(&self) -> Out {
        let reading = reading_of(&self.choice);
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
        let run = |(run, (steps, first)): (&Run, (usize, Option<usize>))| {
            let parent = run.caller.as_ref().map(|one| one.run);
            Record::default().with("parent", parent).with("steps", steps).with("first", first)
        };
        let runs = Out::list(vm.lifted.runs.iter().zip(counts).map(run));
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
    fn view(&mut self) -> Result<(&mut Formulas, &mut View), String> {
        if self.view.is_none() {
            let (lifted, explained) = (self.lifted.clone(), self.explained.clone());
            self.view = View::new(&mut self.all, lifted, explained, &self.roles);
        }
        let view = self.view.as_mut().ok_or("nobody wrote down what the VM held")?;
        Ok((&mut self.all, view))
    }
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
