//! Everything that is asked of a trace, with one question: which functions decode texts, where the dispatcher of a VM
//! is, and what the instructions at each of these places did. What a walk finds out stays here for the next one, and
//! what the bytecodes do not say is read in the text of the scripts.

use super::code::Code;
use super::decoders::{self, Decoders};
use super::dispatch::{self, Asked, Searches, Trace};
use super::given::Given;
use super::host::Host;
use super::in_text::{self, InText};
use super::lift::passes::{self, Scopes};
use super::own::OwnConstants;
use super::place::{Key, Set};
use super::same_code::join_copies;
use super::search::{known, scopes_and_programs, size_of_steps, Again, Known};
use super::state::{Gives, LongTexts, Own, Settings, State};
use super::ways::{writers, Silent, Ways};
use super::{literal_contents, long_texts, never_ran, Walk};
use crate::fault::Fault;
use crate::formula::Formulas;
use crate::lifted::{Copy, Lifted};
use crate::source::script::Script;
use crate::table::Bytes;
use std::collections::HashMap;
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
    sources: Sources,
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
            how: How { size, most, most_formulas, fetch },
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
            sources,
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
        for (from, mut skipped) in calls {
            if let Gives::Text(text) = skipped.gives {
                skipped.gives = Gives::Text(texts.add(s.texts.units(text).to_vec()));
            }
            settings.calls.insert(from, skipped);
        }
        settings.lists.extend(lists);
        settings.answers.extend(answers.into_iter().map(|(id, key, answer)| ((id, key), answer)));
        let mut own = Own { places: places.into_iter().collect(), objects: Vec::new() };
        for (id, step) in objects {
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
    /// What each instruction did at one of the places that look like the dispatcher of a VM, 1 for the one that is used
    /// the most. Nothing if there are not so many.
    pub fn lift(&mut self, which: usize) -> Result<Option<(Formulas, Lifted)>, Fault> {
        let asked = Asked {
            which,
            fetch: self.how.fetch,
            has_decoders: self.has_decoders,
            steps: self.how.most.min(self.left),
            plain_steps: self.how.most,
        };
        let Known { code, constants, in_source, texts, shared } = &mut self.known;
        let before = texts.count();
        let mut trace = Trace {
            code,
            host: self.host,
            size: self.how.size,
            constants: constants.clone(),
            in_source: in_source.clone(),
            texts: texts.clone(),
            shared: std::mem::take(shared),
            unwatched: Vec::new(),
            look: 0,
            stopped: self.stopped,
        };
        let [settings, plain] = &self.settings;
        let found = dispatch::find(&mut trace, &mut self.searches, settings, plain, &asked);
        let Trace { constants, in_source, mut texts, shared: mut left, unwatched, look, stopped, .. } = trace;
        let found = match found {
            Ok(Some(found)) => found,
            other => {
                left.keys.forget_texts(before);
                (*shared, self.stopped) = (left, stopped);
                return other.map(|_| None);
            }
        };
        let picker = code.functions[found.chosen.site.0 as usize].number;
        let mut code = code.clone();
        join_copies(&mut code, &mut texts, Some(picker));
        let most = if found.is_plain { asked.plain_steps } else { asked.steps };
        let asked = passes::Asked {
            standard: self.standard.clone(),
            silent: self.silent.clone(),
            most,
            most_formulas: self.how.most_formulas,
            scopes: self.scopes.clone(),
            in_text: self.in_text.clone(),
        };
        let (host, size) = (self.host, self.how.size);
        let mut trace =
            Trace { code: &code, host, size, constants, in_source, texts, shared: left, unwatched, look, stopped };
        let lifted = passes::lift(&mut trace, settings, plain, found, None, &asked);
        trace.shared.keys.forget_texts(before);
        (*shared, self.stopped) = (trace.shared, trace.stopped);
        let (all, mut lifted) = lifted?;
        lifted.programs = self.programs.clone();
        Ok(Some((all, lifted)))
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
