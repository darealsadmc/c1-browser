//! Everything that is asked of a trace, with one question: which functions decode texts, where the dispatcher of a VM
//! is, and what the instructions at each of these places did. What a walk finds out stays here for the next one, and
//! what the bytecodes do not say is read in the text of the scripts.

use super::call_sites::{self, CallSite};
use super::code::Code;
use super::decoders::{self, Decoders};
use super::dispatch::{self, Asked, Found, Searches, Trace};
use super::given::Given;
use super::host::Host;
use super::in_text::{self, InText};
use super::lift::passes::{self, Left, Scopes};
use super::lift::ByCall;
use super::own::OwnConstants;
use super::place::{Key, Set};
use super::same_code::{join_copies, number_like, Recorded};
use super::search::{known, scopes_and_programs, size_of_steps, Again, Known};
use super::state::{Gives, LongTexts, Own, Settings, State};
use super::ways::{writers, Silent, Ways};
use super::{literal_contents, long_texts, most_read, never_ran, Walk};
use crate::fault::Fault;
use crate::formula::Formulas;
use crate::lifted::{Copy, Lifted, Picker};
use crate::source::script::Script;
use crate::table::Bytes;
use crate::value::Texts;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

const WIDER: u64 = 4; // Times as many steps are looked at when too few of them were left
const ENOUGH: f64 = 0.5; // Of the steps that were asked for
const ALL: u64 = 1 << 53; // More steps than any trace has

/// What a lift is asked beside its place
struct How {
    size: usize,
    most: u64,
    most_formulas: usize,
    fetch: Option<(u32, u32)>,
    position: Option<String>,
}
pub struct Whole<'h> {
    host: &'h dyn Host,
    how: How,
    known: Known,
    standard: Set<Key>,
    silent: Silent,
    scopes: Scopes,
    programs: Vec<Copy>,
    in_text: Rc<[InText]>,
    /// What decodes texts, and the same without it
    settings: [Settings; 2],
    /// Steps that are looked at with what decodes texts left out
    left: u64,
    has_decoders: bool,
    searches: Searches,
    stopped: Option<u64>,
    cut: Option<String>,
    sources: Sources,
    /// By the place that was asked for
    lifts: HashMap<usize, Done>,
    unwatched: Vec<(String, u64)>,
    /// Calls that look like the one that runs the handlers, once somebody has asked for them
    call_sites: Option<Vec<CallSite>>,
}
/// A lift that another recording can be lifted like
struct Done {
    code: Code,
    found: Found,
    position: Option<String>,
    left: Left,
}
/// Scripts as the question has them: the number of each, if it has one, and its text
type Sources = Vec<(Option<u32>, Rc<[u16]>)>;

impl<'h> Whole<'h> {
    /// Reads the question and looks for what decodes texts.
    pub fn of(question: &[u8], host: &'h dyn Host) -> Result<Self, Fault> {
        let bytes = &mut Bytes::new(question);
        let mut known = known(bytes)?;
        let size = size_of_steps(bytes)?;
        let most = bytes.long()?;
        let fetch = if bytes.number()? > 0 { Some((bytes.number()?, bytes.number()?)) } else { None };
        let most_formulas = usize::try_from(bytes.long()?).unwrap_or(usize::MAX);
        let keys = &mut known.shared.keys;
        let mut standard = Set::default();
        for _ in 0..bytes.number()? {
            standard.insert(keys.of_units(&bytes.text()?));
        }
        let (scopes, programs) = scopes_and_programs(bytes, keys, &mut known.code)?;
        let mut sources = Sources::new();
        for _ in 0..bytes.number()? {
            let number = if bytes.number()? > 0 { Some(bytes.number()?) } else { None };
            sources.push((number, bytes.text()?.into()));
        }
        let (silent, in_text) = read_in(&mut known, &sources);
        let mut whole = Whole {
            host,
            how: How { size, most, most_formulas, fetch, position: None },
            known,
            standard,
            silent,
            scopes,
            programs,
            in_text,
            settings: [Settings { is_precise: true, ..Settings::default() }, Settings::default()],
            left: ALL,
            has_decoders: false,
            searches: Searches::default(),
            stopped: None,
            cut: None,
            sources,
            lifts: HashMap::new(),
            unwatched: Vec::new(),
            call_sites: None,
        };
        whole.find_decoders()?;
        Ok(whole)
    }
    /// Goes through the trace once and keeps which calls only decode constants.
    fn find_decoders(&mut self) -> Result<(), Fault> {
        let Known { code, constants, in_source, texts, shared } = &mut self.known;
        let before = texts.count();
        let mut own = texts.clone();
        let writers = writers(code, &self.silent, &mut shared.keys, &mut own)?;
        let long = LongTexts::new(constants, in_source.clone(), shared, &mut own);
        let none = Settings::default();
        let mut state = State::new(code, &none, shared, own, long);
        let own = OwnConstants::new(&mut state, &writers);
        let given = Given::new(Ways::new(code), writers, self.standard.clone(), &mut state.words);
        let mut walk = Walk::new(state, Decoders::new(code.functions.len(), given, own), self.host, self.how.size);
        // Where nearly all that runs decodes texts, the program itself can begin late.
        let most = self.how.most;
        let mut steps = most;
        let found = loop {
            walk.run_to(steps)?;
            let found = walk.eyes.found(&mut walk.state, steps)?;
            let left = steps.saturating_sub(found.calls.iter().map(|(_, skipped)| skipped.steps).sum());
            if found.is_whole || left as f64 >= most as f64 * ENOUGH {
                self.left = if found.is_whole { ALL } else { left };
                break found;
            }
            steps = steps.saturating_mul(WIDER);
        };
        let mut s = walk.state;
        self.has_decoders = !(found.numbers.is_empty() && found.lists.is_empty());
        let definitions = std::mem::take(&mut s.defined);
        let mut settings = Settings { is_precise: true, definitions, ..Settings::default() };
        let decoders::Found { calls, lists, answers, places, objects, .. } = found;
        let mut given = HashSet::new();
        for (from, mut skipped) in calls {
            match skipped.gives {
                Gives::Text(text) => skipped.gives = Gives::Text(texts.add(s.texts.units(text).to_vec())),
                Gives::List(id) => _ = given.insert(id),
            }
            settings.calls.insert(from, skipped);
        }
        settings.lists.extend(lists);
        settings.answers.extend(answers.into_iter().map(|(id, key, answer)| ((id, key), answer)));
        let mut own = Own { places: places.into_iter().collect(), objects: Vec::new() };
        for (id, step) in objects {
            // What is in such a list hangs on what the function was given, and the code calls it.
            if given.contains(&id) && crate::repairs::are_on() {
                continue;
            }
            let id = id as usize;
            if own.objects.len() <= id {
                own.objects.resize(id + 1, None);
            }
            own.objects[id] = Some(step);
        }
        let own = Some(Rc::new(own));
        s.shared.keys = std::mem::take(&mut s.keys);
        s.shared.keys.forget_texts(before);
        self.settings =
            [Settings { own: own.clone(), ..settings }, Settings { is_precise: true, own, ..Settings::default() }];
        Ok(())
    }
    /// Lends a walk what is known of the trace, and takes back what it found out. `code`: that of this recording, with
    /// the numbers of the functions as the walk needs them
    fn with<T>(
        &mut self,
        code: &Code,
        texts: Texts,
        walk: impl FnOnce(&mut Trace, &mut Searches, &[Settings; 2]) -> Result<T, Fault>,
    ) -> Result<T, Fault> {
        let before = self.known.texts.count();
        let mut trace = Trace {
            code,
            host: self.host,
            size: self.how.size,
            constants: self.known.constants.clone(),
            in_source: self.known.in_source.clone(),
            texts,
            shared: std::mem::take(&mut self.known.shared),
            unwatched: std::mem::take(&mut self.unwatched),
            look: 0,
            stopped: self.stopped,
            cut: self.cut.take(),
        };
        let found = walk(&mut trace, &mut self.searches, &self.settings);
        trace.shared.keys.forget_texts(before);
        (self.known.shared, self.stopped, self.unwatched) = (trace.shared, trace.stopped, trace.unwatched);
        self.cut = trace.cut;
        found
    }
    fn find(&mut self, code: &Code, which: usize) -> Result<Option<Found>, Fault> {
        let asked = Asked {
            which,
            fetch: self.how.fetch,
            has_decoders: self.has_decoders,
            steps: self.how.most.min(self.left),
            plain_steps: self.how.most,
        };
        let texts = self.known.texts.clone();
        self.with(code, texts, |trace, searches, [settings, plain]| {
            dispatch::find(trace, searches, settings, plain, &asked)
        })
    }
    fn cut(
        &mut self,
        code: &Code,
        texts: Texts,
        (found, by_call): (Found, Option<ByCall>),
        position: Option<String>,
        like: Option<(Formulas, &Left)>,
    ) -> Result<(Formulas, Lifted, Left), Fault> {
        let asked = passes::Asked {
            standard: self.standard.clone(),
            silent: self.silent.clone(),
            most: if found.is_plain { self.how.most } else { self.how.most.min(self.left) },
            most_formulas: self.how.most_formulas,
            scopes: self.scopes.clone(),
            in_text: self.in_text.clone(),
            position,
        };
        let walk = |trace: &mut Trace, _: &mut Searches, [settings, plain]: &[Settings; 2]| {
            passes::lift(trace, settings, plain, found, by_call, &asked, like)
        };
        let (all, mut lifted, left) = self.with(code, texts, walk)?;
        lifted.programs = self.programs.clone();
        Ok((all, lifted, left))
    }
    /// The place that a person calls the position in the program, for the next lifts: `s4.10` as formulas name it, or
    /// nothing where it is to be found
    pub fn at_position(&mut self, place: Option<String>) {
        self.how.position = place;
    }
    /// One of the places that look like the dispatcher of a VM, 1 for the one that is used the most, without a lift.
    /// Nothing if there are not so many.
    pub fn place(&mut self, which: usize) -> Result<Option<Picker>, Fault> {
        let code = self.known.code.clone();
        Ok(self.find(&code, which)?.map(|found| found.chosen.described(&code, &found.others)))
    }
    /// What each instruction did at one of the places that look like the dispatcher of a VM, 1 for the one that is used
    /// the most. Nothing if there are not so many.
    pub fn lift(&mut self, which: usize) -> Result<Option<(Formulas, Lifted)>, Fault> {
        let mut code = self.known.code.clone();
        let Some(mut found) = self.find(&code, which)? else { return Ok(None) };
        let mut texts = self.known.texts.clone();
        let picker = code.functions[found.chosen.site.0 as usize].number;
        join_copies(&mut code, &mut texts, Some(picker));
        let position = self.how.position.clone();
        let (all, lifted, left) = self.cut(&code, texts, (found.clone(), None), position.clone(), None)?;
        (found.chosen.heads, found.is_pausing) = (left.heads.clone(), left.is_pausing);
        self.lifts.insert(which, Done { code, found, position, left });
        Ok(Some((all, lifted)))
    }
    /// Calls that look like the one that runs the handlers of a VM, the most used first: for a VM that no number read
    /// from memory shows. The trace is read twice for them, when they are asked for the first time.
    pub fn call_sites(&mut self) -> Result<&[CallSite], Fault> {
        let sites = match self.call_sites.take() {
            Some(sites) => sites,
            None => {
                let most = self.how.most.min(self.stopped.unwrap_or(ALL));
                self.look(|trace| call_sites::call_sites(trace, most))?
            }
        };
        Ok(self.call_sites.insert(sites))
    }
    /// Words for why nobody knows all places that pick code, if a search for them was ended
    pub fn cut_search(&self) -> Option<&str> {
        self.cut.as_deref()
    }
    /// The lists and texts that were read by number most, for somebody who wonders where a program could be. This goes
    /// through the trace once more.
    pub fn most_read(&mut self) -> Result<Vec<most_read::Read>, Fault> {
        self.look(most_read::most_read)
    }
    // At all code as it is, and not as the last lift joined it
    fn look<T>(&mut self, look: impl FnOnce(&mut Trace) -> Result<T, Fault>) -> Result<T, Fault> {
        let (code, texts) = (self.known.code.clone(), self.known.texts.clone());
        let met = self.unwatched.clone();
        let found = self.with(&code, texts, |trace, _, _| look(trace));
        self.unwatched = met;
        found
    }
    /// What each instruction did at one of these calls, by its place in `call_sites`, from 0. Nothing if there is none,
    /// or if its position or its program is not known.
    pub fn lift_at_call(&mut self, n: usize) -> Result<Option<(Formulas, Lifted)>, Fault> {
        self.call_sites()?;
        let sites = self.call_sites.take().unwrap_or_default();
        let begun = sites.get(n).map(|place| self.begun_at(place)).transpose();
        self.call_sites = Some(sites);
        let Some((found, by_call, code, texts)) = begun?.flatten() else { return Ok(None) };
        let position = self.how.position.clone();
        let (all, lifted, _) = self.cut(&code, texts, (found, Some(by_call)), position, None)?;
        Ok(Some((all, lifted)))
    }
    fn begun_at(&mut self, place: &CallSite) -> Result<Option<(Found, ByCall, Code, Texts)>, Fault> {
        let (mut code, texts) = (self.known.code.clone(), self.known.texts.clone());
        // The names that it is called by are new texts.
        let begun = self.with(&code, texts, |trace, _, _| {
            Ok(call_sites::dispatch_from(place, trace).map(|found| (found, trace.texts.clone())))
        })?;
        let Some(((chosen, by_call), mut texts)) = begun else { return Ok(None) };
        let picker = code.functions[chosen.site.0 as usize].number;
        join_copies(&mut code, &mut texts, Some(picker));
        let found =
            Found { is_plain: true, is_kept: false, is_pausing: false, memories: None, chosen, others: Vec::new() };
        Ok(Some((found, by_call, code, texts)))
    }
    /// The same for another recording of the VM that `first` has lifted at its place `which`: functions, variables and
    /// opcodes get the names that they have there, so that what was explained there can be tried here. `all`: what that
    /// lift gave, which has the formulas of both from then on. No lift if the function with that place did not run here.
    pub fn like(&mut self, first: &Whole, which: usize, all: Formulas) -> Result<(Formulas, Option<Lifted>), Fault> {
        let Some(Done { code: known, found, position, left }) = first.lifts.get(&which) else { return Ok((all, None)) };
        let (mut code, mut texts) = (self.known.code.clone(), self.known.texts.clone());
        let known_texts = &mut first.known.texts.clone();
        number_like(&mut code, &mut texts, &mut Recorded { code: known, texts: known_texts });
        let Some(chosen) = found.chosen.within(known, &code) else { return Ok((all, None)) };
        // Which lists remember what was decoded is another question in each recording.
        let mut memories = None;
        if found.memories.is_some() {
            for which in 1.. {
                let Some(own) = self.find(&code, which)? else { break };
                if own.chosen.site == chosen.site {
                    memories = own.memories;
                    break;
                }
            }
        }
        join_copies(&mut code, &mut texts, Some(known.functions[found.chosen.site.0 as usize].number));
        let found = Found { chosen, memories, ..found.clone() };
        let (all, lifted, _) = self.cut(&code, texts, (found, None), position.clone(), Some((all, left)))?;
        Ok((all, Some(lifted)))
    }
    /// Functions of the page that ran without being watched, as `script:start`, and how often: what the last search or lift
    /// met. The first one to run is the first.
    pub fn unwatched(&self) -> &[(String, u64)] {
        &self.unwatched
    }
    /// The text of the script with the interpreter of this lift, or why there is none
    pub fn source(&self, lifted: &Lifted) -> Result<Rc<[u16]>, &'static str> {
        if self.sources.is_empty() {
            return Err("the recording does not hold the text of the script");
        }
        let functions = &self.known.code.functions;
        let script = functions.iter().find(|function| function.number == lifted.picker.code).map(|one| one.script);
        // One without a number is the script that was run.
        let first = functions.first().map(|function| function.script);
        let own = self.sources.iter().find(|(number, _)| script.is_some() && number.or(first) == script);
        own.map(|(_, text)| text.clone()).ok_or("the interpreter was made out of a text by the script itself")
    }
    /// The text of a script by its number, `4`
    pub fn script(&self, number: &str) -> Option<Rc<[u16]>> {
        let number = number.parse().ok()?;
        let first = self.known.code.functions.first().map(|function| function.script);
        self.sources.iter().find(|(own, _)| own.or(first) == Some(number)).map(|(_, text)| text.clone())
    }
    /// The trace to walk through once more, for whoever has a lift of it. `picker`: the number of the function with the
    /// dispatcher
    pub fn again(&self, picker: u32) -> Again {
        let Known { code, constants, in_source, texts, shared } = &self.known;
        let (mut code, mut texts) = (code.clone(), texts.clone());
        join_copies(&mut code, &mut texts, Some(picker));
        let (constants, in_source) = (constants.clone(), in_source.clone());
        let known = Known { code: Code::default(), constants, in_source, texts, shared: shared.clone() };
        Again::new(code, known, self.how.size)
    }
}

/// What the text of the scripts says: what literals hold, the long texts in there, what never ran, and what each
/// function uses from outside of itself.
fn read_in(known: &mut Known, sources: &Sources) -> (Silent, Rc<[InText]>) {
    let Known { code, constants, in_source, texts, shared } = known;
    // One without a number is the script that was run, and so the first.
    let first = code.functions.iter().map(|function| function.script).min();
    let scripts: Vec<(Option<u32>, Option<Script>)> =
        sources.iter().map(|(number, text)| (number.or(first), Script::of(text).ok())).collect();
    let never = never_ran::of_all(code, &scripts);
    let in_text = in_text::of_all(code, &scripts);
    let all: Vec<&[u16]> = sources.iter().map(|(_, text)| &text[..]).collect();
    let long = long_texts::of_all(code, texts, &all);
    let mut numbers = |all: Vec<Vec<u16>>| all.into_iter().map(|text| texts.add(text)).collect();
    (*constants, *in_source) = (numbers(long.0), numbers(long.1));
    let (numbers, scripts): (Vec<_>, Vec<_>) = scripts.into_iter().unzip();
    literal_contents::read(code, texts, &scripts, |script| numbers.iter().position(|number| *number == Some(script)));
    let silent = Silent {
        fields: never.fields,
        globals: never.globals.iter().map(|name| shared.keys.of_units(name)).collect(),
        within: never.within.into_iter().collect(),
        inner: made_by_constants(code),
    };
    (silent, in_text)
}
/// Constant of a function -> the function that it makes, by their places in `Code`
fn made_by_constants(code: &Code) -> HashMap<(u32, u32), u32> {
    let mut by_start = HashMap::new();
    for (function, n) in code.functions.iter().zip(0..) {
        by_start.insert((function.script, function.start), n);
    }
    let mut inner = HashMap::new();
    for (outer, n) in code.functions.iter().zip(0..) {
        for (constant, start) in &outer.inner {
            if let Some(made) = by_start.get(&(outer.script, *start)) {
                inner.insert((n, *constant), *made);
            }
        }
    }
    inner
}
