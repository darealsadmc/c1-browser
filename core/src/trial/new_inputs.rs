//! Whether a decompiled program does what its script does with inputs that nobody recorded: Both run in the V8 test
//! program with the same changed inputs, and what the function of the interpreter gives is compared. An input that
//! leads to code which the recording does not hold stops the program: that is counted, and says nothing.
//!
//! A trial finds what is wrong for one of its inputs. What is wrong only in a small range that none of them meets stays
//! unseen, so an agreement is no proof.

use super::asks::{Answer, Asks, Fail, Stop};
use super::entry::{entry_of, place_text, Entry, Input, Param, Taken, Unchanged, Why};
use super::inputs::{self, changes_for, compared_in, is_changed, Changes, List, Path, To};
use super::page::{is_left_in_page, page_of, state_of, without_state, written_by, Page, Text};
use super::script::{of_program, of_script, Calls, More, Runs, MOST_ENTRIES};
use super::source::{takes_memory, with_entry};
use super::{source, Plain};
use crate::fault::Fault;
use crate::formula::text::quoted;
use crate::formula::Formulas;
use crate::ir::json::{read, Json};
use crate::lifted::Lifted;
use crate::value::big::Big;
use crate::value::{number_of_text, text_of_number, Val};
use crate::verdict::after::After;
use crate::verdict::peel::{peeled, with_turns, Asked, Program};
use crate::walk::came_in::{Told, PAGE};
use crate::walk::host::Host;
use crate::walk::search::Again;
use std::collections::HashSet;
use std::rc::Rc;

/// Inputs that have to stay on the recorded ways
pub const LEAST: usize = 8;
const MOST: usize = 240; // Inputs
/// Instructions of the VM, over all inputs. A long program still gets twice the least number
const WORK: usize = 20_000_000;
const MORE: usize = 10; // Times what the recorded input needs
const LONG: usize = 60; // Characters of a value in a message
const MOST_UNUSED: usize = 100; // Inputs in which only something changes that the program does not use
const LARGEST: f64 = 65535.0; // Of the numbers for a program that makes something as large as a value says
const MOST_AGAIN: usize = 5; // Differences that are looked at again

/// The program that is tried
pub struct Made {
    /// Its code, and the same where its parameters do not say what they were
    pub code: String,
    pub bare: String,
    /// What it takes. The names of its objects are found here.
    pub taken: Taken,
}
/// What an earlier trial of the same script found out, for a recording of more inputs
#[derive(Clone, Debug)]
pub struct Base {
    pub source: Rc<[u16]>,
    pub bare: Rc<[u16]>,
    pub calls: Calls,
    pub most: usize,
    pub is_found_picked: bool,
}
/// The smallest input with which the program gave something else
#[derive(Clone, Debug)]
pub struct Differs {
    pub input: String,
    pub script: Vec<u16>,
    pub program: Vec<u16>,
    pub count: usize,
    /// The program does not use what was changed there.
    pub is_unused: bool,
}
#[derive(Clone, Debug)]
pub struct Tried {
    pub tried: usize,
    /// Inputs with which both gave the same
    pub stayed: usize,
    /// Those that led the program to something nobody recorded
    pub left: usize,
    /// Those that say nothing for another reason: the script did not reach its VM, did not end, or both failed
    pub beside: usize,
    pub differs: Option<Differs>,
    /// What no trial changed, or what was changed without an effect
    pub unchanged: Vec<Unchanged>,
    /// How many different answers the script gave for those that stayed
    pub answers: usize,
    /// The end of the script was compared, and not what the interpreter gave.
    pub is_left: bool,
    /// The script gave the recorded answer for all that stayed, which proves next to nothing.
    pub is_constant: bool,
    /// No larger number was tried, because of the memory.
    pub largest: Option<f64>,
    pub base: Base,
    /// For each place where the program stopped the smallest input that led there
    pub ways: Vec<Changes>,
    pub is_enough: bool,
}

/// What one side said for one input
#[derive(Clone, Debug)]
struct Said {
    kind: String,
    text: Option<Text>,
    steps: f64,
    page: Option<Page>,
}
impl Said {
    fn only(kind: &str) -> Self {
        Said { kind: kind.into(), text: None, steps: 0.0, page: None }
    }
    fn of(json: &Json) -> Option<Self> {
        let parts = json.list()?;
        let text = |json: &Json| match json {
            Json::Text(text) => Some(Text::from(text.units())),
            _ => None,
        };
        let pair = |one: &Json| match one.list() {
            Some([name, value]) => Some((text(name)?, text(value)?)),
            _ => None,
        };
        Some(Said {
            kind: parts.first()?.text()?.into(),
            text: parts.get(1).and_then(text),
            steps: if let Some(Json::Number(n)) = parts.get(2) { *n } else { 0.0 },
            page: parts.get(3).and_then(Json::list).and_then(|page| page.iter().map(pair).collect()),
        })
    }
    fn all(json: &Json) -> Option<Vec<Self>> {
        json.list()?.iter().map(Said::of).collect()
    }
    fn gave(&self) -> bool {
        self.kind == "gave"
    }
    fn is_same(&self, other: &Self) -> bool {
        self.kind == other.kind && self.text == other.text && self.page == other.page
    }
    fn answer(&self) -> (Option<Text>, Option<Page>) {
        (self.text.clone(), self.page.clone())
    }
}
fn units(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}
fn short(text: &[u16]) -> Vec<u16> {
    if text.len() > LONG {
        [&text[..LONG], &units("…")].concat()
    } else {
        text.to_vec()
    }
}
/// What one side said, for a message. `other`: what the other side gave. If only the page differs, that is told.
fn said_text(said: &Said, other: &Said) -> Vec<u16> {
    let text = said.text.as_deref().unwrap_or(&[]);
    match said.kind.as_str() {
        "gave" if other.gave() && said.text == other.text => page_difference(said.page.as_ref(), other.page.as_ref()),
        "gave" => short(text),
        "threw" => [&units("the error "), text].concat(),
        "endless" => units("no end"),
        _ => units("nothing"),
    }
}
fn page_difference(mine: Option<&Page>, other: Option<&Page>) -> Vec<u16> {
    let none = Page::new();
    let (mine, other) = (mine.unwrap_or(&none), other.unwrap_or(&none));
    let held = |page: &Page, name: &Text| page.iter().rfind(|(one, _)| one == name).map(|(_, text)| text.clone());
    let names = mine.iter().chain(other).map(|(name, _)| name);
    let Some(name) = names.into_iter().find(|name| held(mine, name) != held(other, name)) else { return Vec::new() };
    let text = held(mine, name).map_or_else(|| units("nothing new"), |text| short(&text));
    [&text[..], &units(" in the variable "), name].concat()
}
// The one that is the easiest to read: few changes, and short ones.
fn size_of(changes: &Changes) -> usize {
    let length = |to: &To| match to {
        To::Value(Plain::Undefined | Plain::Null) => "undefined".len(),
        To::Value(v) => v.literal().len(),
        To::Length(length) => text_of_number(*length).len(),
    };
    changes.len() * 1000 + changes.iter().map(|one| length(&one.to)).sum::<usize>()
}
pub fn input_text(changes: &Changes) -> String {
    let of_one = |one: &inputs::Change| match &one.to {
        To::Value(v) => {
            let value = String::from_utf16_lossy(&short(&units(&v.literal())));
            format!("{} = {value}", place_text(&one.path))
        }
        To::Length(length) => format!("{} with {} entries", place_text(&one.path), text_of_number(*length)),
    };
    changes.iter().map(of_one).collect::<Vec<_>>().join("; ")
}
fn is_in_page(path: &Path) -> bool {
    path.first().is_some_and(|first| first.iter().copied().eq(PAGE.encode_utf16()))
}
fn not(why: &'static str) -> Why {
    Why { why, ..Why::default() }
}

/// A trial. It is asked again from the beginning whenever the host has run the next script, so what takes long is kept.
pub struct Trial<'a> {
    pub lifted: &'a Lifted,
    /// Gives the trace of the lift to walk through once more, by the number of the function with the dispatcher
    pub again: &'a dyn Fn(u32) -> Result<Again, Fault>,
    pub host: &'a dyn Host,
    /// The text of the script with the interpreter, or why there is none
    pub source: Result<&'a [u16], &'static str>,
    pub made: &'a mut Made,
    pub base: Option<Base>,
    pub kept: &'a mut Kept,
}
/// What a trial found before it had to wait
#[derive(Default)]
pub struct Kept {
    /// Where the input goes in, for both ways to look for it, and the script with room for another one
    entries: [Option<Result<Rc<Entry>, Why>>; 2],
    bases: [Option<Result<Base, Why>>; 2],
}
impl Trial<'_> {
    fn peeled(&self, all: &mut Formulas, code: &str, asked: Asked) -> crate::verdict::peel::Peeled {
        let params: Vec<(String, Val)> =
            self.made.taken.params.iter().map(|Param { name, value, .. }| (name.clone(), *value)).collect();
        peeled(all, self.lifted, &Program { code, params: &params, cells: &self.made.taken.cells }, asked)
    }

    // Whether the VM gave nothing back, and the script gave in the end what it took out of its memory, as with
    // `run(); return stack.pop();`. Then the end of the script is the result that is compared.
    fn leaves_answer(&self, all: &mut Formulas) -> bool {
        let mut runs = self.lifted.runs.iter().filter(|run| run.caller.is_none());
        let (Some(run), None) = (runs.next(), runs.next()) else { return false };
        let (Val::Undefined, [left], Some(end)) = (run.gave, &run.left[..], run.end) else { return false };
        let left = After::of(all, self.lifted, run).get(*left).unwrap_or(Val::Undefined);
        let [left, end] = [left, end].map(|v| Told::in_lift(all, v));
        match (left.plain(), end.plain()) {
            (_, Some(Plain::Undefined)) => false,
            (Some(left), Some(end)) => left.is(end),
            _ => false,
        }
    }
    /// Whether anything can be tried, before anyone looks for the inputs. Finds the names of the objects.
    fn begin(&mut self, all: &mut Formulas) -> Result<(), Why> {
        let lifted = self.lifted;
        let run = lifted.runs.first().ok_or_else(|| not("the VM has no run"))?;
        let is_in_page =
            |all: &mut Formulas| !written_by(all, lifted, 0).is_empty() && is_left_in_page(all, lifted, run);
        let has_answer = !matches!(run.gave, Val::Undefined) || is_in_page(all) || self.leaves_answer(all);
        if !has_answer || matches!(run.gave, Val::Other | Val::Thing(_)) {
            return Err(not("the function of the interpreter gives nothing back that could be compared"));
        }
        if let (None, Err(why)) = (&self.base, self.source) {
            return Err(not(why));
        }
        let peeled = self.peeled(all, &self.made.bare, Asked::Unseen);
        self.made.taken.names = peeled.names;
        match peeled.unknown.is_empty() && peeled.unsized_lists.is_empty() {
            true => Ok(()),
            false => Err(not("the program holds something that is not in the recording")),
        }
    }
    fn entry(&mut self, all: &mut Formulas, is_found_picked: bool) -> Result<Result<Rc<Entry>, Why>, Stop> {
        let at = usize::from(is_found_picked);
        if self.kept.entries[at].is_none() {
            let taken = &self.made.taken;
            let found =
                entry_of(all, self.lifted, (self.again)(self.lifted.picker.code)?, self.host, taken, is_found_picked)?;
            self.kept.entries[at] = Some(found.map(Rc::new));
        }
        Ok(self.kept.entries[at].clone().expect("it was just set"))
    }
    fn base_of(&mut self, entry: &Entry, is_found_picked: bool) -> Result<Base, Why> {
        if let Some(base) = &self.base {
            return Ok(base.clone());
        }
        let at = usize::from(is_found_picked);
        if self.kept.bases[at].is_none() {
            self.kept.bases[at] = Some(self.new_base(entry, is_found_picked));
        }
        self.kept.bases[at].clone().expect("it was just set")
    }
    fn new_base(&self, entry: &Entry, is_found_picked: bool) -> Result<Base, Why> {
        let text = self.source.map_err(not)?;
        let most = (WORK / (MORE * self.lifted.beside.cut.max(1))).clamp(2 * LEAST, MOST);
        let heads = entry.loops.clone();
        let is_of_vm = |head: &u32| self.lifted.heads.contains(&(entry.inner.number, *head));
        let into = source::Entry {
            frame: entry.frame.span,
            given: entry.given.len().saturating_sub(1),
            interpreter: entry.inner.span,
            head: heads.iter().copied().find(is_of_vm),
            heads,
        };
        let (source, bare) = with_entry(text, &into).map_err(not)?;
        let calls = Calls { nth: entry.frame.nth, inner: entry.inner.nth };
        Ok(Base { source: source.into(), bare: bare.into(), calls, most, is_found_picked })
    }

    // The program, once for each input. Nothing if it holds something that nobody knows
    fn program(&self, all: &mut Formulas, entry: &Entry, asked: &[Changes], rounds: usize) -> Option<String> {
        let whole: Vec<(&Path, u32)> = entry.objects.iter().map(|one| (&one.path, one.id)).collect();
        let held: HashSet<u32> = whole.iter().map(|(_, id)| *id).collect();
        // Without what each parameter was, or `undefined` could not be given.
        let code = with_turns(&self.made.bare, rounds);
        let peeled = self.peeled(all, &code, Asked::Stops(&held));
        if !peeled.unknown.is_empty() || !peeled.unsized_lists.is_empty() {
            return None;
        }
        let params = self.made.taken.params.iter().zip(&peeled.args);
        let params: Vec<(&str, &str)> = params.map(|(param, arg)| (param.name.as_str(), arg.as_str())).collect();
        // Without a result, what vm() gives is only what the script reads afterwards.
        let gives_nothing = matches!(self.lifted.runs[0].gave, Val::Undefined) && !self.leaves_answer(all);
        let page = page_of(all, self.lifted).and_then(|id| peeled.names.get(&id)).map(String::as_str);
        let (names, inputs) = (&peeled.names, &entry.inputs[..]);
        let runs = Runs { lines: &peeled.lines, params: &params, names, inputs, whole: &whole, page, gives_nothing };
        Some(of_program(&runs, asked))
    }

    /// The answers of the host so far are in `asks`. Gives what came out, why nothing could be tried, or the next
    /// script to run.
    pub fn go(&mut self, all: &mut Formulas, asks: &mut Asks) -> Result<Result<Tried, Why>, Stop> {
        if let Err(why) = self.begin(all) {
            return Ok(Err(why));
        }
        let is_found_picked = self.base.as_ref().is_some_and(|base| base.is_found_picked);
        match self.with_inputs(all, asks, is_found_picked)? {
            // `new VM(tables[n]).run(x)`: the program is the one for this table, so it is tried with run(x).
            Ok(Done::Inside) => match self.with_inputs(all, asks, true)? {
                Ok(Done::Tried(tried)) => Ok(Ok(*tried)),
                Ok(Done::Inside) => unreachable!("only the first time"),
                Err(why) => Ok(Err(why)),
            },
            Ok(Done::Tried(tried)) => Ok(Ok(*tried)),
            Err(why) => Ok(Err(why)),
        }
    }
    fn with_inputs(
        &mut self,
        all: &mut Formulas,
        asks: &mut Asks,
        is_found_picked: bool,
    ) -> Result<Result<Done, Why>, Stop> {
        let found = self.entry(all, is_found_picked)?;
        let (mut entry, base) = match found.and_then(|one| self.base_of(&one, is_found_picked).map(|base| (one, base)))
        {
            Ok((entry, base)) => (Entry::clone(&entry), base),
            Err(why) => return Ok(Err(why)),
        };
        let is_left = self.leaves_answer(all);
        let script = |entry: &Entry, some: &[Changes], objects: &[Path]| {
            let page = entry.inputs.iter().filter(|one| is_in_page(&one.path));
            let page: Vec<(&Path, &Plain)> = page.map(|one| (&one.path, &one.value)).collect();
            of_script(&base.source, some, base.calls, &More { objects, page: &page, is_left })
        };
        let nothing = Changes::new();
        if !entry.objects.is_empty() {
            let objects: Vec<Path> = entry.objects.iter().map(|one| one.path.clone()).collect();
            let text = || script(&entry, std::slice::from_ref(&nothing), &objects);
            if let Some(Json::List(said)) = json_of(&asks.ask(text)?) {
                self.add_entries(&mut entry, said.get(1).and_then(Json::list).unwrap_or(&[]));
            }
        }
        let (used, unused): (Vec<&Input>, Vec<&Input>) = entry.inputs.iter().partition(|one| one.is_used());
        let lists = entry.objects.iter().filter(|one| one.is_held && one.is_list);
        let lists: Vec<List> = lists.map(|one| List { path: one.path.clone(), length: one.length }).collect();
        let code = units(&self.made.code);
        let largest = (takes_memory(&code) || takes_memory(&base.source)).then_some(LARGEST);
        let to_change = |all: &[&Input]| -> Vec<inputs::Input> {
            all.iter().map(|one| inputs::Input { path: one.path.clone(), value: one.value.clone() }).collect()
        };
        let most_large = largest.unwrap_or(f64::INFINITY);
        let inputs = changes_for(&to_change(&used), &lists, &compared_in(&code), most_large, base.most);
        let only_unused = |some: &[&Input], most: usize| {
            let mut all = changes_for(&to_change(some), &[], &[], most_large, most);
            all.remove(0);
            all
        };
        let mut beside = if unused.is_empty() { Vec::new() } else { only_unused(&unused, base.most.min(MOST_UNUSED)) };
        // Once more without a change at the end: what one input leaves behind must not change the next one.
        let asked = [&inputs[..], &beside, std::slice::from_ref(&nothing)].concat();
        let answer = asks.ask(|| script(&entry, &asked, &[]))?;
        let Some(mut script_said) = said_by(&answer) else {
            return Ok(Err(not(match &answer {
                Err(Fail::Memory) => "with other inputs the script needed more memory than allowed",
                _ => "the script does not run outside of its page",
            })));
        };
        // Where the script did not come to an end, or not to its VM, the program has nothing to be compared with.
        let is_answer =
            |n: &usize| *n == 0 || script_said.get(*n).is_some_and(|one| matches!(one.kind.as_str(), "gave" | "threw"));
        let numbers: Vec<usize> = (0..inputs.len()).filter(is_answer).collect();
        let with_answer: Vec<Changes> = numbers.iter().map(|n| inputs[*n].clone()).collect();
        // Each round of the program is at least one step of the script, so with this limit an endless one is a fault.
        let rounds = script_said.iter().map(|one| one.steps).fold(0.0, f64::max) as usize + 1000;
        let Some(program) = self.program(all, &entry, &with_answer, rounds) else {
            return Ok(Err(not("the program could not be run")));
        };
        let answer = asks.ask(|| program)?;
        let Some(answers) = said_by(&answer) else {
            return Ok(Err(not(match &answer {
                Err(Fail::Memory) => "with other inputs the program needed more memory than allowed",
                _ => "the program could not be run",
            })));
        };
        let mut said = vec![Said::only("not run"); inputs.len()];
        for (n, one) in numbers.into_iter().zip(answers) {
            said[n] = one;
        }
        let written = written_by(all, self.lifted, 0).into_keys().collect();
        let run = &self.lifted.runs[0];
        let gave = if is_left { run.end.unwrap_or(Val::Undefined) } else { run.gave };
        let gave = Told::in_lift(all, gave);
        if let Some(why) = unlike_recorded(gave.plain(), &script_said[0], &said[0], &written) {
            return Ok(Err(why));
        }
        let clean = Pages::of(&script_said[0], &said[0], &written);
        if clean.state.is_none() {
            said.iter_mut().for_each(|one| one.page = None);
        }
        script_said = script_said.iter().enumerate().map(|(n, one)| clean.script(one, said.get(n))).collect();
        let recorded = script_said[0].clone();
        if !script_said.last().is_some_and(|last| last.is_same(&recorded)) {
            return Ok(Err(not("the script gives something else each time it runs")));
        }

        let mut of_beside = script_said.split_off(inputs.len());
        let found = Found::of(&inputs, &script_said, &said);
        let mut others = WithoutProgram::of(&unused, &beside, &recorded, &of_beside);
        let rare = unused.iter().zip(&others.unchanged).filter(|(_, one)| one.is_input).map(|(one, _)| *one);
        let rare: Vec<&Input> = rare.take(MOST_ENTRIES).collect();
        if !rare.is_empty() && others.differing.is_empty() {
            // Each of them alone, as often as it takes.
            let more: Vec<Changes> = rare.iter().flat_map(|one| only_unused(&[one], 2 * LEAST + 1)).collect();
            let asked = [std::slice::from_ref(&nothing), &more, std::slice::from_ref(&nothing)].concat();
            let again = said_by(&asks.ask(|| script(&entry, &asked, &[]))?).unwrap_or_default();
            if again.len() > more.len() {
                of_beside.pop();
                of_beside.extend(again[1..].iter().map(|one| clean.script(one, None)));
                beside.extend(more);
                others = WithoutProgram::of(&unused, &beside, &recorded, &of_beside);
            }
        }
        let mut again = |changes: &Changes, program: &Said| -> Result<Option<Said>, Stop> {
            let now = said_by(&asks.ask(|| script(&entry, &[nothing.clone(), changes.clone()], &[]))?);
            Ok(now.and_then(|all| all.get(1).map(|one| clean.script(one, Some(program)))))
        };
        let first = confirmed(&found.differing, &mut again)?;
        let second = confirmed(&others.differing, &mut again)?;
        let differs = first.or(second.map(|one| Differs { is_unused: true, ..one }));
        if differs.is_some() && self.base.is_none() && !is_found_picked {
            if let Ok(inside) = self.entry(all, true)? {
                let is_other = inside.frame.code != entry.frame.code || inside.frame.nth != entry.frame.nth;
                if is_other {
                    return Ok(Ok(Done::Inside));
                }
            }
        }

        let is_constant = found.answers.iter().all(|answer| *answer == recorded.answer());
        let was_changed = |one: &Input| found.stayed.iter().any(|changes| is_changed(&one.path, &one.value, changes));
        let was_tried = |one: &Input| inputs.iter().any(|changes| is_changed(&one.path, &one.value, changes));
        let mut unchanged = entry.unchanged.clone();
        unchanged.extend(used.iter().filter(|one| !was_changed(one)).map(|one| Unchanged {
            name: place_text(&one.path),
            why: if was_tried(one) {
                "every change of it left the recorded ways".into()
            } else {
                "there were too many inputs to try it".into()
            },
            is_input: true,
        }));
        unchanged.extend(others.unchanged);
        unchanged.extend(entry.others.iter().map(|path| Unchanged {
            name: place_text(path),
            why: "it is no value that can be written down".into(),
            is_input: false,
        }));
        let has_enough = found.stayed.len() >= LEAST && !unchanged.iter().any(|one| one.is_input);
        Ok(Ok(Done::Tried(Box::new(Tried {
            tried: inputs.len() - 1,
            stayed: found.stayed.len(),
            left: found.left,
            beside: found.beside,
            is_enough: differs.is_none() && !is_constant && has_enough,
            differs,
            unchanged,
            answers: found.answers.len(),
            is_left,
            is_constant,
            largest,
            base: base.clone(),
            ways: found.ways.into_iter().map(|(_, changes)| changes).collect(),
        }))))
    }
    // What the script says that the objects held which came in. The recording has only what was read of them.
    fn add_entries(&self, entry: &mut Entry, contents: &[Json]) {
        let mut known = entry.of_program.clone();
        known.extend(entry.inputs.iter().map(|one| one.path.clone()));
        let names = &self.made.taken.names;
        let text_of = |json: &Json| match json {
            Json::Text(text) => Some(text.units()),
            _ => None,
        };
        for one in contents {
            let Some([path, own]) = one.list() else { continue };
            let Some(path) = path.list().map(|path| path.iter().filter_map(text_of).map(Text::from)) else { continue };
            let path: Path = path.collect();
            let Some(id) = entry.objects.iter().find(|one| one.path == path).map(|one| one.id) else { continue };
            for one in own.list().unwrap_or(&[]) {
                let Some([key, kind, text]) = one.list() else { continue };
                let (Some(key), Some(kind), Some(text)) = (text_of(key), kind.text(), text_of(text)) else { continue };
                let mut mine = path.clone();
                mine.push(key.as_slice().into());
                if known.contains(&mine) {
                    continue;
                }
                let is_held = names.contains_key(&id);
                let cells = if is_held { vec![(id, String::from_utf16_lossy(&key))] } else { Vec::new() };
                entry.inputs.push(Input { path: mine, value: value_of(kind, &text), params: Vec::new(), cells });
            }
        }
    }
}
enum Done {
    Tried(Box<Tried>),
    /// It has to be tried with the function inside.
    Inside,
}

fn value_of(kind: &str, text: &[u16]) -> Plain {
    let plain = || String::from_utf16_lossy(text);
    match kind {
        "number" => Plain::Number(number_of_text(&plain())),
        "boolean" => Plain::Bool(plain() == "true"),
        "undefined" => Plain::Undefined,
        "null" => Plain::Null,
        "bigint" => {
            let text = plain();
            let big = Big::of_literal(text.trim_start_matches('-')).unwrap_or_default();
            Plain::BigInt(Rc::new(if text.starts_with('-') { big.negated() } else { big }))
        }
        _ => Plain::Text(text.into()),
    }
}
fn json_of(answer: &Answer) -> Option<Json> {
    read(answer.as_ref().ok()?).ok()
}
fn said_by(answer: &Answer) -> Option<Vec<Said>> {
    json_of(answer).and_then(|json| Said::all(&json))
}

// Both have to give what was recorded with the recorded input, or a difference says nothing.
fn unlike_recorded(gave: Option<&Plain>, script: &Said, program: &Said, written: &HashSet<Text>) -> Option<Why> {
    let text = script.text.as_deref().unwrap_or(&[]);
    let recorded = gave.map(|gave| match gave {
        Plain::Text(text) => units(&quoted(text)),
        _ => units(&gave.literal()),
    });
    if !script.gave() || recorded.is_some_and(|recorded| short(text) != short(&recorded)) {
        return Some(not("with a changed function the script does not give the recorded result again"));
    }
    if script.kind == program.kind && script.text == program.text {
        if script.page.is_none() || program.page.is_none() {
            return (!written.is_empty()).then(|| not("the page holds too much to be compared"));
        }
        if state_of(script.page.as_ref(), program.page.as_ref(), written).is_some() {
            return None;
        }
        return Some(not("run with its lists held, the program does not leave in the page what the script does"));
    }
    let detail = program.text.as_ref().map(|text| String::from_utf16_lossy(text));
    let why = "run with its lists held, the program does not give the recorded result";
    Some(Why { detail, ..not(why) })
}
// What the script left in the page, without the state that its interpreter keeps there. The recorded input tells what
// that is: the script changes it and the program does not.
struct Pages<'a> {
    /// Nothing if the page is too large
    state: Option<HashSet<Text>>,
    written: &'a HashSet<Text>,
    /// What the program left there with the recorded input
    program: Option<Page>,
}
impl<'a> Pages<'a> {
    fn of(script: &Said, program: &Said, written: &'a HashSet<Text>) -> Self {
        let state = state_of(script.page.as_ref(), program.page.as_ref(), written);
        Pages { state, written, program: program.page.clone() }
    }
    // `mine`: what the program did with the same input. Without one it is what it did with the recorded input.
    fn script(&self, said: &Said, mine: Option<&Said>) -> Said {
        if !said.gave() {
            return said.clone();
        }
        let Some(state) = &self.state else { return Said { page: None, ..said.clone() } };
        let own = mine.filter(|mine| mine.gave()).map_or(&self.program, |mine| &mine.page).as_ref();
        let Some(page) = &said.page else { return Said::only("unclear") };
        let page = without_state(page, own, state);
        // Written on this way only, and nothing tells whether by the program or by the interpreter for itself.
        let is_ours = |name: &Text| own.is_some_and(|own| own.iter().any(|(other, _)| other == name));
        if page.iter().any(|(name, _)| !self.written.contains(name) && !is_ours(name)) {
            return Said::only("unclear");
        }
        Said { page: Some(page), ..said.clone() }
    }
}

// An input with which the two gave something else
struct Difference {
    changes: Changes,
    script: Said,
    program: Said,
}
#[derive(Default)]
struct Found {
    stayed: Vec<Changes>,
    /// What the script gave for those
    answers: HashSet<(Option<Text>, Option<Page>)>,
    left: usize,
    beside: usize,
    differing: Vec<Difference>,
    /// Where the program stopped, and the smallest input that led there
    ways: Vec<(Option<Text>, Changes)>,
}
impl Found {
    fn of(inputs: &[Changes], script: &[Said], said: &[Said]) -> Self {
        let mut found = Found::default();
        for ((changes, script), program) in inputs.iter().zip(script).zip(said).skip(1) {
            match program.kind.as_str() {
                "stopped" => {
                    found.left += 1;
                    if script.gave() {
                        found.add_way(&program.text, changes);
                    }
                }
                "memory" => found.beside += 1,
                _ if script.gave() && script.is_same(program) => {
                    found.stayed.push(changes.clone());
                    found.answers.insert(script.answer());
                }
                _ if script.gave() || (script.kind == "threw" && program.gave()) => {
                    let (changes, script, program) = (changes.clone(), script.clone(), program.clone());
                    found.differing.push(Difference { changes, script, program });
                }
                _ => found.beside += 1,
            }
        }
        found
    }
    fn add_way(&mut self, why: &Option<Text>, changes: &Changes) {
        match self.ways.iter_mut().find(|(other, _)| other == why) {
            Some((_, known)) if size_of(known) <= size_of(changes) => {}
            Some((_, known)) => *known = changes.clone(),
            None => self.ways.push((why.clone(), changes.clone())),
        }
    }
}
// Inputs that the program does not use. It gives what was recorded for each value of them, and never stops there.
struct WithoutProgram {
    differing: Vec<Difference>,
    /// One for each of those inputs
    unchanged: Vec<Unchanged>,
}
impl WithoutProgram {
    fn of(unused: &[&Input], inputs: &[Changes], recorded: &Said, script: &[Said]) -> Self {
        let (mut differing, mut same) = (Vec::new(), Vec::new());
        for (changes, said) in inputs.iter().zip(script) {
            if said.is_same(recorded) {
                same.push(changes);
            } else if said.gave() {
                let (script, program) = (said.clone(), recorded.clone());
                differing.push(Difference { changes: changes.clone(), script, program });
            }
        }
        let unchanged = unused.iter().map(|one| {
            let times = same.iter().filter(|changes| is_changed(&one.path, &one.value, changes)).count();
            let is_input = times < LEAST;
            let why = if is_input {
                "the program does not use it, and it was not tried".into()
            } else {
                format!("changed {times} times without effect")
            };
            Unchanged { name: place_text(&one.path), why, is_input }
        });
        WithoutProgram { unchanged: unchanged.collect(), differing }
    }
}
// The smallest input with a difference that is there too in a process of its own, where no other input ran before.
fn confirmed(
    differing: &[Difference],
    mut again: impl FnMut(&Changes, &Said) -> Result<Option<Said>, Stop>,
) -> Result<Option<Differs>, Stop> {
    let mut all: Vec<&Difference> = differing.iter().collect();
    all.sort_by_key(|one| size_of(&one.changes));
    for Difference { changes, script, program } in all.into_iter().take(MOST_AGAIN) {
        if again(changes, program)?.is_some_and(|now| now.is_same(script)) {
            return Ok(Some(Differs {
                input: input_text(changes),
                script: said_text(script, program),
                program: said_text(program, script),
                count: differing.len(),
                is_unused: false,
            }));
        }
    }
    Ok(None)
}
