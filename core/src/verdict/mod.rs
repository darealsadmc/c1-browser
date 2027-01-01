//! Whether the place that picks code by numbers is the dispatcher of a VM, as far as the lifted steps tell. The same as
//! src/is-vm.js, src/against.js and `signs` of src/detect.js. Nothing is run here.

pub mod after;
pub mod comparison;
pub mod peel;
mod ties;

use crate::formula::text::NoNames;
use crate::formula::{Formulas, F};
use crate::lifted::{Id, Key, Lifted, Place, Run};
use crate::value::Val;
use crate::view::out::{Out, Record};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;
pub use ties::{tie_of, Tie};

const ONE_BY_ONE: f64 = 0.9; // Of the steps, for a list that is read piece by piece. An operand would be stepped over
const OPERANDS: f64 = 16.0; // So far behind an instruction its operands can lie
const HALF: f64 = 0.5;
const NEARLY: f64 = 0.9;

/// Why even a program that gives the right result may be none of a VM
pub const LOOSE: &str =
    "only a value that is handed on ties its instructions together, without operands and jumps, as in a reducer";
const TEXT: &str =
    "it reads each list once, one piece after another, and most of the numbers do the same, as the letters of a text do";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Verdict {
    /// A list that stays the same with other input, whose instructions go different ways and pass values on
    Vm,
    /// Some of that was seen but not enough. One recording alone never gives more than this.
    Possible,
    /// A fixed list whose pieces each stand at one place and always lead to the same next one, such as flattened code
    List,
    /// Each number picks something that has nothing to do with the others, such as a template for each row.
    Apart,
    /// The numbers are input that is being read, and no program.
    Parser,
}
impl Verdict {
    pub fn name(self) -> &'static str {
        match self {
            Verdict::Vm => "vm",
            Verdict::Possible => "possible",
            Verdict::List => "list",
            Verdict::Apart => "apart",
            Verdict::Parser => "parser",
        }
    }
    /// Why it is something else than a VM
    pub fn against(self) -> Option<&'static str> {
        match self {
            Verdict::Vm | Verdict::Possible => None,
            Verdict::Parser => Some("the numbers it reads pick no instructions that differ"),
            Verdict::Apart => Some(
                "what its numbers pick uses nothing that the others left and does not say where to go on, as templates for the rows of a table",
            ),
            Verdict::List => Some(
                "each number stands at one place of its list and always leads to the same next one, as in flattened code",
            ),
        }
    }
}
#[derive(Clone, Debug)]
pub struct Signs {
    pub verdict: Verdict,
    pub why: Vec<String>,
    /// The share of its list that stayed the same with another input
    pub same: Option<f64>,
    /// How often it went back in its list. Never for one that is read from its end.
    pub back: usize,
    pub has_operands: bool,
    /// It only looks at each piece of a list, and most of them are treated alike, as the letters of a text are.
    pub is_text: bool,
    /// It may be a reducer as well, `state = H[actions[i]](state)`.
    pub is_loose: bool,
    pub is_one_by_one: bool,
    /// How many different lists there are
    pub programs: usize,
}
impl Signs {
    /// What isVm() of src/is-vm.js gives
    pub fn said(&self) -> Out {
        let record = Record::default().with("verdict", self.verdict.name()).with("why", Out::list(self.why.clone()));
        let record = record.with("same", self.same).with("back", self.back).with("hasOperands", self.has_operands);
        let record = record.with("isText", self.is_text).with("isLoose", self.is_loose);
        record.with("isOneByOne", self.is_one_by_one).with("programs", self.programs).into()
    }
}
/// What speaks against a place, with what `Signs` says
#[derive(Clone, Debug)]
pub struct Against {
    pub signs: Signs,
    /// The share of the steps of V8 that ran inside the runs, since the first of them began, and of all steps
    pub work: f64,
    pub share: f64,
    /// Steps that could not be cut out
    pub missing: Option<String>,
    /// Why it is something else than a VM
    pub kind: Option<&'static str>,
}

/// The program of a run: its list, or the text that it is
pub(crate) fn program_of(all: &mut Formulas, run: &Run) -> Val {
    run.program.map_or_else(|| all.settled(run.memory), Val::Object)
}
/// The texts of formulas, each worked out once
#[derive(Default)]
pub(crate) struct Written {
    texts: HashMap<F, Rc<str>>,
}
impl Written {
    pub fn text(&mut self, all: &mut Formulas, f: F) -> Rc<str> {
        // One that is too large for anybody to read is told by its number.
        let text = self.texts.entry(f).or_insert_with(|| all.text(f, &NoNames).unwrap_or_else(|| format!("#{f}")).into());
        text.clone()
    }
}
/// `12.x`, as the recording names a place
pub(crate) fn text_of_place(all: &mut Formulas, place: Place) -> String {
    match place {
        Place::Variable(name) | Place::Named(name) => all.written(name),
        Place::Entry(id, Key::Index(n)) => format!("{id}.{n}"),
        Place::Entry(id, Key::Name(name)) => format!("{id}.{}", all.written(name)),
    }
}

/// A step, as far as the signs ask about it
struct Seen {
    opcode: Id,
    pc: f64,
    program: Val,
    operands: usize,
    /// What code it ran, and which places that others could have written it read and wrote, in order
    code: Vec<Rc<str>>,
    uses: Vec<(Rc<str>, bool)>,
}
/// Texts of places, each once: `None` for a variable that belongs to nothing
#[derive(Default)]
struct Names {
    places: HashMap<Place, Option<Rc<str>>>,
}
impl Names {
    fn of(&mut self, all: &mut Formulas, place: Place) -> Option<Rc<str>> {
        let name = || Some(text_of_place(all, place)).filter(|text| text.contains('.')).map(Rc::from);
        self.places.entry(place).or_insert_with(name).clone()
    }
}
fn seen_in(all: &mut Formulas, lifted: &Lifted) -> Vec<Seen> {
    let (mut written, mut names) = (Written::default(), Names::default());
    let programs: Vec<Val> = lifted.runs.iter().map(|run| program_of(all, run)).collect();
    let mut steps = Vec::new();
    for s in &lifted.steps {
        let own = lifted.runs[s.run].program;
        let mut one =
            Seen { opcode: s.kind, pc: s.pc, program: programs[s.run], operands: 0, code: Vec::new(), uses: Vec::new() };
        let mut operands = HashSet::new();
        for x in &s.stretches {
            for (place, _) in &x.reads {
                if let Place::Entry(id, key) = place {
                    if Some(*id) == own {
                        if let Key::Index(at) = key {
                            let at = f64::from(*at);
                            if at > s.pc && at < s.pc + OPERANDS {
                                operands.insert(at.to_bits());
                            }
                        }
                        continue;
                    }
                }
                if let Some(name) = names.of(all, *place) {
                    one.code.push(format!("read {name}").into());
                    one.uses.push((name, false));
                }
            }
            for e in x.effects() {
                let target = match e.target {
                    Some((object, key)) => format!("{}[{}]", written.text(all, object), written.text(all, key)),
                    None => text_of_place(all, e.place),
                };
                one.code.push(format!("{target} = {}", written.text(all, e.f)).into());
                if let Some(name) = names.of(all, e.place) {
                    one.uses.push((name, true));
                }
            }
            for call in &x.calls {
                one.code.push(written.text(all, call.f));
            }
            if let Some(next) = x.next {
                one.code.push(format!("to {}", written.text(all, next)).into());
            }
        }
        one.operands = operands.len();
        steps.push(one);
    }
    steps
}

struct Counts {
    /// How often a program went the usual way from a position that it left more than once
    path: Option<f64>,
    /// Opcodes with code that only they run
    own: usize,
    opcodes: usize,
    /// Those at more than one position
    reused: usize,
    /// Positions that led to different places
    branches: usize,
    back: usize,
    /// Steps that used what another opcode had stored: registers or a stack, whatever they are called
    shared: usize,
}
fn is_one(a: Val, b: Val) -> bool {
    crate::lifted::is_it(a, b)
}
fn counted(steps: &[Seen]) -> Counts {
    let mut places: HashMap<Id, HashSet<u64>> = HashMap::new();
    let mut follows: HashMap<u64, HashMap<u64, usize>> = HashMap::new();
    let mut code: HashMap<Rc<str>, Option<Id>> = HashMap::new(); // None once two opcodes ran it
    let mut writer: HashMap<Rc<str>, Id> = HashMap::new();
    let (mut back, mut shared) = (0, 0);
    for (n, s) in steps.iter().enumerate() {
        places.entry(s.opcode).or_default().insert(s.pc.to_bits());
        if let Some(next) = steps.get(n + 1).filter(|next| is_one(next.program, s.program)) {
            back += usize::from(next.pc <= s.pc);
            *follows.entry(s.pc.to_bits()).or_default().entry(next.pc.to_bits()).or_default() += 1;
        }
        for text in &s.code {
            let by = code.entry(text.clone()).or_insert(Some(s.opcode));
            if *by != Some(s.opcode) {
                *by = None;
            }
        }
        let mut is_used = false;
        for (place, is_written) in &s.uses {
            if *is_written {
                writer.insert(place.clone(), s.opcode);
            } else {
                is_used |= writer.get(place).is_some_and(|by| *by != s.opcode);
            }
        }
        shared += usize::from(is_used);
    }
    let (mut came, mut usual) = (0, 0);
    for ways in follows.values() {
        let sum: usize = ways.values().sum();
        if sum > 1 {
            came += sum;
            usual += ways.values().max().copied().unwrap_or(0);
        }
    }
    Counts {
        path: (came > 0).then(|| usual as f64 / came as f64),
        own: code.values().flatten().collect::<HashSet<_>>().len(),
        opcodes: places.len(),
        reused: places.values().filter(|all| all.len() > 1).count(),
        branches: follows.values().filter(|ways| ways.len() > 1).count(),
        back,
        shared,
    }
}
/// The share of the positions that both runs reached which hold the same opcode
fn same_program(a: &[Seen], b: &[Seen]) -> Option<f64> {
    let first: HashMap<u64, Id> = a.iter().map(|s| (s.pc.to_bits(), s.opcode)).collect();
    let both: Vec<bool> = b.iter().filter_map(|s| Some(*first.get(&s.pc.to_bits())? == s.opcode)).collect();
    let same = both.iter().filter(|is| **is).count();
    (!both.is_empty()).then(|| same as f64 / both.len() as f64)
}

/// How the lists are read
struct Reading {
    /// From each piece on to the one beside it, as a text is read by its letters
    is_one_by_one: bool,
    /// From the end to the beginning, always one piece at a time. No VM was seen that runs like that.
    is_backwards: bool,
    programs: usize,
}
fn reading(all: &mut Formulas, lifted: &Lifted) -> Reading {
    let (mut went, mut to_next, mut to_last) = (0, 0, 0);
    for pair in lifted.steps.windows(2) {
        let [s, next] = pair else { continue };
        if s.run != next.run {
            continue;
        }
        went += 1;
        to_next += usize::from(next.pc == s.pc + 1.0);
        to_last += usize::from(next.pc == s.pc - 1.0);
    }
    let mut programs: Vec<Val> = Vec::new();
    for run in &lifted.runs {
        let program = program_of(all, run);
        if !programs.iter().any(|other| is_one(*other, program)) {
            programs.push(program);
        }
    }
    let is_backwards = went > 0 && to_last == went;
    let is_forwards = went > 0 && to_next as f64 >= went as f64 * ONE_BY_ONE;
    Reading { is_one_by_one: is_backwards || is_forwards, is_backwards, programs: programs.len() }
}
/// As Math.round() does it
fn percent(share: f64) -> String {
    format!("{}%", (share * 100.0 + 0.5).floor())
}

/// `other`: the lift of a recording with other input, from the same place and with the same `all`, since opcodes are
/// compared by their numbers there. Nothing in it if it never got there.
pub fn signs_of(all: &mut Formulas, lifted: &Lifted, other: Option<&Lifted>) -> Signs {
    let steps = seen_in(all, lifted);
    let s = counted(&steps);
    let again = other.filter(|other| !other.steps.is_empty()).map(|other| seen_in(all, other));
    let same = again.and_then(|again| same_program(&steps, &again));
    let mut why = vec![match (same, other) {
        (Some(same), _) => format!("with another input, {} of the list stayed the same", percent(same)),
        (None, Some(_)) => "with another input it never got here".into(),
        (None, None) => "not yet checked with another input".into(),
    }];
    why.push(match s.branches {
        0 => "every position always led to the same next one".into(),
        n => format!("{n} positions led to different places at different times"),
    });
    why.extend(s.path.map(|path| format!("{} of the time it went the usual way from there", percent(path))));
    why.push(match s.shared {
        0 => "no step used a value stored by another".into(),
        n => format!("{n} of {} steps used a value another opcode had stored", steps.len()),
    });
    why.push(format!("{} of {} opcodes do something that no other does", s.own, s.opcodes));
    why.push(format!("{} appear in more than one position", s.reused));
    let tie = tie_of(all, lifted);
    let is_loose = tie == Tie::OneValue;
    if is_loose {
        why.push(LOOSE.into());
    }
    let Reading { is_one_by_one, is_backwards, programs } = reading(all, lifted);
    let back = if is_backwards { 0 } else { s.back };
    let has_operands = steps.iter().any(|one| one.operands > 0);
    let half_are_own = s.own as f64 >= s.opcodes as f64 / 2.0;
    let is_steady = s.path.is_some_and(|path| path >= 0.75);
    let verdict = if same.is_some_and(|same| same < 0.9) || s.own < 2 {
        Verdict::Parser
    // One loop looks the same, but it goes back in its list, and its instructions take something out of it.
    } else if s.reused == 0 && s.branches == 0 && !(back > 0 && has_operands) {
        Verdict::List
    // Nothing ran twice, not even in another list, such as modules that load one another.
    } else if steps.len() == s.opcodes {
        Verdict::List
    } else if tie == Tie::Nothing {
        Verdict::Apart
    } else if !is_loose && same.is_some() && s.branches > 0 && s.shared > 0 && half_are_own && is_steady {
        Verdict::Vm
    } else {
        Verdict::Possible
    };
    // A VM can have several numbers for one instruction, but its programs then jump or have operands.
    let is_text = is_one_by_one && back == 0 && !half_are_own;
    Signs { verdict, why, same, back, has_operands, is_text, is_loose, is_one_by_one, programs }
}

fn share_since(lifted: &Lifted, from: f64) -> f64 {
    if lifted.steps.is_empty() {
        return 0.0;
    }
    let total = lifted.beside.total as f64;
    let outermost = lifted.runs.iter().filter(|run| run.caller.is_none());
    let inside: f64 = outermost.map(|run| run.time.1.min(total) - run.time.0).sum();
    inside / (total - from).max(1.0)
}
/// The share of the steps of V8 that ran inside the runs, from the moment when the first of them began
pub fn work_of(lifted: &Lifted) -> f64 {
    let first = lifted.runs.iter().find(|run| run.caller.is_none());
    share_since(lifted, first.map_or(0.0, |run| run.time.0))
}
/// The same of all steps. What compares two loops of a script has to ask for this: of what comes after its beginning
/// the last loop always did nearly everything, however small it is.
pub fn share_of(lifted: &Lifted) -> f64 {
    share_since(lifted, 0.0)
}
/// Whether most of what V8 did since the VM began happened outside of it
pub fn elsewhere_text(work: f64) -> Option<String> {
    let outside = percent(1.0 - work);
    (work < HALF).then(|| format!("{outside} of what the script did from then on happened outside of it"))
}
/// Whether the formulas leave many of the steps open
pub fn unexplained_text(steps: usize, explained: usize) -> Option<String> {
    let is_open = (explained as f64) < steps as f64 * NEARLY;
    is_open.then(|| format!("its formulas explain only {explained} of its {steps} steps"))
}
/// `count`: how often the place picked something, by the search for it
pub fn against(all: &mut Formulas, lifted: &Lifted, count: u64) -> Against {
    let signs = signs_of(all, lifted, None);
    let missing = count.saturating_sub(lifted.beside.cut as u64);
    let kind = if signs.is_text { Some(TEXT) } else { signs.verdict.against() };
    Against {
        signs,
        work: work_of(lifted),
        share: share_of(lifted),
        missing: (missing > 0)
            .then(|| format!("{missing} of its {count} steps could not be told apart from the one before")),
        kind,
    }
}
