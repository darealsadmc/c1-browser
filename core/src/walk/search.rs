//! The questions of src/core.js that take a whole walk, and their answers. Numbers have four bytes, the lowest first.

use super::by_name;
use super::call_sites::{self, CallSite};
use super::code::Code;
use super::decoders::{Decoders, Found};
use super::dispatch::{self, Asked, Dispatch, Kind, Searches, Site, Trace};
use super::eyes::Eyes;
use super::given::Given;
use super::host::Host;
use super::in_text;
use super::lift::passes::{self, Scopes};
use super::own::OwnConstants;
use super::place::{small_id, Holder, Key, Keys, Place, Set, BEFORE, EVAL, GLOBAL, SCOPE};
use super::same_code::join_copies;
use super::state::{Gives, LongTexts, Own, Page, Settings, Shared, Skipped, State};
use super::ways::{writers, Silent, Ways};
use super::{code, Walk};
use crate::fault::Fault;
use crate::formula::Formulas;
use crate::lifted::{Copy, Lifted};
use crate::table::{long_texts, Bytes, Tables};
use crate::value::{Texts, Val};
use std::collections::HashMap;

const VERSION: u32 = 9; // Of question and answer, as in src/core.js
const WIDER: u64 = 4; // Times as many steps are looked at when too few of them were left
const ENOUGH: f64 = 0.5; // Of the steps that were asked for
const WRONG: Fault = Fault::Tables("the name of an object");

#[derive(Default)]
pub(crate) struct Answer {
    out: Vec<u8>,
    texts: HashMap<Vec<u16>, u32>,
    all: Vec<Vec<u16>>,
}
impl Answer {
    pub fn number(&mut self, n: u32) {
        self.out.extend_from_slice(&n.to_le_bytes());
    }
    pub fn long(&mut self, n: u64) {
        self.out.extend_from_slice(&n.to_le_bytes());
    }
    pub fn text(&mut self, units: &[u16]) {
        let n = match self.texts.get(units) {
            Some(n) => *n,
            None => {
                self.all.push(units.to_vec());
                self.texts.insert(units.to_vec(), self.all.len() as u32 - 1);
                self.all.len() as u32 - 1
            }
        };
        self.number(n);
    }
    pub fn value(&mut self, v: Val, texts: &mut Texts) {
        match v {
            Val::Null => self.number(1),
            Val::Bool(is) => self.number(2 + is as u32),
            Val::Number(x) => {
                self.number(4);
                self.long(x.to_bits());
            }
            Val::Text(n) => {
                self.number(5);
                self.text(texts.units(n));
            }
            _ => self.number(0),
        }
    }
    pub fn many<T, L>(&mut self, all: L, mut put: impl FnMut(&mut Self, T))
    where
        L: IntoIterator<Item = T, IntoIter: ExactSizeIterator>,
    {
        let all = all.into_iter();
        self.number(all.len() as u32);
        all.for_each(|one| put(self, one));
    }
    /// The texts, and then what names them by their numbers
    pub fn whole(self) -> Vec<u8> {
        let mut texts = Answer::default();
        texts.number(self.all.len() as u32);
        for text in &self.all {
            texts.number(text.len() as u32);
            texts.out.extend(text.iter().flat_map(|unit| unit.to_le_bytes()));
        }
        texts.out.extend(self.out);
        texts.out
    }
}

/// What every question begins with: the bytecodes, and what earlier walks through the same trace left.
pub(crate) struct Known {
    pub code: Code,
    pub constants: Vec<u32>,
    pub in_source: Vec<u32>,
    pub texts: Texts,
    pub shared: Shared,
}
pub(crate) fn known(bytes: &mut Bytes) -> Result<Known, Fault> {
    if bytes.number()? != VERSION {
        return Err(Fault::Version);
    }
    let mut texts = Texts::new();
    let code = code::read(bytes, &mut texts)?;
    let constants = long_texts(bytes, &mut texts)?;
    let in_source = long_texts(bytes, &mut texts)?;
    let mut shared = Shared::default();
    if bytes.number()? > 0 {
        let id = small_id(bytes.number()? as u64)?;
        let [what, about] = [bytes.text()?, bytes.text()?].map(|text| String::from_utf16_lossy(&text));
        shared.page = Some(Page::new(id, what, about));
    }
    for _ in 0..bytes.number()? {
        let key = shared.keys.of_units(&bytes.text()?);
        shared.page_names.insert(key);
    }
    for _ in 0..bytes.number()? {
        shared.refuted.push(bytes.text()?);
    }
    for _ in 0..bytes.number()? {
        let position = bytes.long()?;
        let [kind, n] = [bytes.number()?, small_id(bytes.number()? as u64)?];
        let context = match kind {
            0 => SCOPE + n,
            1 => EVAL,
            _ => BEFORE + n,
        };
        let slot = shared.keys.of_units(&bytes.text()?);
        shared.found.at.insert(position, by_name::Variable { context, slot });
    }
    for _ in 0..bytes.number()? {
        let key = shared.keys.of_units(&bytes.text()?);
        shared.found.made.insert(key);
    }
    Ok(Known { code, constants, in_source, texts, shared })
}
// `c12`, `global` or the number of an object
pub(super) fn holder_of(text: &str) -> Option<Holder> {
    let number = |text: &str| text.parse::<u64>().ok().and_then(|n| small_id(n).ok());
    match text {
        "global" => Some(GLOBAL),
        "ceval" => Some(EVAL),
        _ if text.starts_with("cbefore") => Some(BEFORE + number(&text[7..])?),
        _ if text.starts_with('c') => Some(SCOPE | number(&text[1..])?),
        _ => number(text),
    }
}
fn place_in(bytes: &mut Bytes, keys: &mut Keys) -> Result<(Holder, Key), Fault> {
    let holder = String::from_utf16_lossy(&bytes.text()?);
    let key = keys.of_units(&bytes.text()?);
    Ok((holder_of(&holder).ok_or(WRONG)?, key))
}
pub(crate) fn size_of_steps(bytes: &mut Bytes) -> Result<usize, Fault> {
    usize::try_from(bytes.long()?).map_err(|_| Fault::TooMuch("the steps of the trace"))
}
/// What a search for decoders found, as src/core.js writes it down
pub(super) fn settings(bytes: &mut Bytes, texts: &mut Texts, keys: &mut Keys) -> Result<Settings, Fault> {
    let mut settings = Settings::default();
    for _ in 0..bytes.number()? {
        let [from, to] = [bytes.long()?, bytes.long()?];
        let [gone, is_ghost, steps, is_list] = [bytes.number()?, bytes.number()?, bytes.number()?, bytes.number()?];
        let gives = if is_list > 0 { Gives::List(bytes.number()?) } else { Gives::Text(texts.add(bytes.text()?)) };
        let skipped = Skipped { to, gone: gone as i64, is_ghost: is_ghost > 0, steps: steps as u64, gives };
        settings.calls.insert(from, skipped);
    }
    for _ in 0..bytes.number()? {
        settings.definitions.push(bytes.long()?);
    }
    for _ in 0..bytes.number()? {
        settings.lists.insert(bytes.number()?);
    }
    for _ in 0..bytes.number()? {
        let place = place_in(bytes, keys)?;
        settings.answers.insert(place, bytes.number()? > 0);
    }
    if bytes.number()? > 0 {
        let mut own = Own::default();
        for _ in 0..bytes.number()? {
            let (holder, key) = place_in(bytes, keys)?;
            own.places.insert(Place::new(holder, key));
        }
        for _ in 0..bytes.number()? {
            let id = bytes.number()? as usize;
            let step = bytes.long()?;
            // Numbers go up by one, so there are no more of them than bytes in the trace.
            if id > bytes.size() + (1 << 16) {
                return Err(WRONG);
            }
            if own.objects.len() <= id {
                own.objects.resize(id + 1, None);
            }
            own.objects[id] = Some(step);
        }
        settings.own = Some(own.into());
    }
    Ok(settings)
}

// What every page has, and what never ran: a search for decoders asks for both, and so does a lift.
fn names_of_all(bytes: &mut Bytes, keys: &mut Keys, code: &Code) -> Result<(Set<Key>, Silent), Fault> {
    let mut standard = Set::default();
    for _ in 0..bytes.number()? {
        standard.insert(keys.of_units(&bytes.text()?));
    }
    let mut silent = Silent::default();
    for _ in 0..bytes.number()? {
        silent.fields.push(bytes.text()?);
    }
    for _ in 0..bytes.number()? {
        silent.globals.insert(keys.of_units(&bytes.text()?));
    }
    for _ in 0..bytes.number()? {
        silent.within.insert(bytes.number()?);
    }
    for _ in 0..bytes.number()? {
        let [outer, constant, inner] = [bytes.number()?, bytes.number()?, bytes.number()?];
        if outer.max(inner) as usize >= code.functions.len() {
            return Err(Fault::Tables("a function inside of another one"));
        }
        silent.inner.insert((outer, constant), inner);
    }
    Ok((standard, silent))
}

/// Goes through a trace once and says which functions decode constants, and what the next walk has to know. The steps
/// come from `host`.
pub fn decoders(question: &[u8], host: &dyn Host) -> Result<Vec<u8>, Fault> {
    let bytes = &mut Bytes::new(question);
    let Known { code, constants, in_source, mut texts, mut shared } = known(bytes)?;
    let keys = &mut shared.keys;
    let (standard, silent) = names_of_all(bytes, keys, &code)?;
    let size = size_of_steps(bytes)?;
    let most = bytes.long()?;
    let settings = Settings::default();

    let writers = writers(&code, &silent, keys, &mut texts)?;
    let long = LongTexts::new(&constants, in_source, &shared, &mut texts);
    let mut state = State::new(&code, &settings, &mut shared, texts, long);
    let own = OwnConstants::new(&mut state, &writers);
    let given = Given::new(Ways::new(&code), writers, standard, &mut state.words);
    let mut walk = Walk::new(state, Decoders::new(code.functions.len(), given, own), host, size);
    // Where nearly all that runs decodes texts, the program itself can begin late.
    let mut steps = most;
    let (found, left) = loop {
        walk.run_to(steps)?;
        let found = walk.eyes.found(&mut walk.state, steps)?;
        let left = steps.saturating_sub(found.calls.iter().map(|(_, skipped)| skipped.steps).sum());
        if found.is_whole || left as f64 >= most as f64 * ENOUGH {
            break (found, left);
        }
        steps = steps.saturating_mul(WIDER);
    };
    let s = &mut walk.state;
    let mut to = Answer::default();
    to.number(found.is_whole as u32);
    to.long(left);
    put(&mut to, s, found);
    left_for_the_next(&mut to, s.shared, &s.keys)?;
    Ok(to.whole())
}

/// What a search for the place that picks the code of the next instruction is asked
struct Search {
    known: Known,
    /// What decodes texts, and the same without it
    settings: [Settings; 2],
    size: usize,
    asked: Asked,
}
fn search(bytes: &mut Bytes) -> Result<Search, Fault> {
    let mut known = known(bytes)?;
    let mut settings = settings(bytes, &mut known.texts, &mut known.shared.keys)?;
    let size = size_of_steps(bytes)?;
    settings.is_precise = true;
    let plain = Settings { is_precise: true, own: settings.own.clone(), ..Settings::default() };
    let mut asked = Asked {
        which: bytes.number()? as usize,
        fetch: None,
        has_decoders: bytes.number()? > 0,
        steps: bytes.long()?,
        plain_steps: bytes.long()?,
    };
    if bytes.number()? > 0 {
        asked.fetch = Some((bytes.number()?, bytes.number()?));
    }
    Ok(Search { known, settings: [settings, plain], size, asked })
}
fn trace_of<'a>(known: Known, code: &'a Code, host: &'a dyn Host, size: usize) -> Trace<'a> {
    let Known { constants, in_source, texts, shared, .. } = known;
    Trace { code, host, size, constants, in_source, texts, shared, unwatched: Vec::new(), look: 0, stopped: None }
}

/// Says where a number out of a program picks the code that runs next, and what the next walk has to know.
pub fn dispatcher(question: &[u8], host: &dyn Host) -> Result<Vec<u8>, Fault> {
    let Search { mut known, settings: [settings, plain], size, asked } = search(&mut Bytes::new(question))?;
    let code = std::mem::take(&mut known.code);
    let mut trace = trace_of(known, &code, host, size);
    let found = dispatch::find(&mut trace, &mut Searches::default(), &settings, &plain, &asked)?;
    let mut to = Answer::default();
    to.number(found.is_some() as u32);
    if let Some(found) = found {
        to.number(found.is_plain as u32);
        to.number(found.is_kept as u32);
        to.number(found.memories.is_some() as u32);
        if let Some(memories) = &found.memories {
            to.many(&memories.lists.all, |to, id| to.number(*id));
            to.many(&memories.notes.all, |to, id| to.number(*id));
        }
        put_dispatch(&mut to, &code, &found.chosen);
        to.many(&found.others, |to, one| put_dispatch(to, &code, one));
    }
    to.number(trace.stopped.is_some() as u32);
    to.long(trace.stopped.unwrap_or(0));
    to.many(&trace.unwatched, |to, (about, count)| {
        to.text(&about.encode_utf16().collect::<Vec<_>>());
        to.long(*count);
    });
    left_for_the_next(&mut to, &trace.shared, &trace.shared.keys)?;
    Ok(to.whole())
}
/// What the script calls the variables of each scope, and the newest copy of each program. The names of the functions
/// behind them go into the code.
pub(super) fn scopes_and_programs(
    bytes: &mut Bytes,
    keys: &mut Keys,
    code: &mut Code,
) -> Result<(Scopes, Vec<Copy>), Fault> {
    let mut scopes = Scopes::new();
    for _ in 0..bytes.number()? {
        let names = scopes.entry(SCOPE + small_id(bytes.number()? as u64)?).or_default();
        for _ in 0..bytes.number()? {
            let slot = keys.of_units(&bytes.text()?);
            names.insert(slot, bytes.text()?);
        }
    }
    let mut programs = Vec::new();
    for _ in 0..bytes.number()? {
        let object = bytes.number()?;
        let numbers: Result<Vec<f64>, Fault> = (0..bytes.number()?).map(|_| bytes.float()).collect();
        programs.push(Copy { object, numbers: numbers?.into() });
    }
    for (_, function) in (0..bytes.number()?).zip(&mut code.functions) {
        function.name = bytes.text()?;
    }
    Ok((scopes, programs))
}
/// Places that look like the dispatcher of a VM by what they do, the most used first
pub fn call_sites(tables: Tables, steps: &[u8], question: &[u8]) -> Result<Vec<CallSite>, Fault> {
    let Search { mut known, size, .. } = search(&mut Bytes::new(question))?;
    let code = std::mem::take(&mut known.code);
    call_sites::call_sites(tables, steps, &mut trace_of(known, &code, &steps, size))
}
/// What each instruction of the VM did, or nothing if there is none in the trace. The question is that of a search for
/// the place that picks an instruction, with what a lift asks beside that.
/// `place`: the call that runs the handlers, if no number from memory says what runs next
pub fn lifted(question: &[u8], host: &dyn Host, place: Option<&CallSite>) -> Result<Option<(Formulas, Lifted)>, Fault> {
    let bytes = &mut Bytes::new(question);
    let Search { mut known, settings: [settings, plain], size, asked } = search(bytes)?;
    let mut code = std::mem::take(&mut known.code);
    let (standard, silent) = names_of_all(bytes, &mut known.shared.keys, &code)?;
    let most_formulas = usize::try_from(bytes.long()?).unwrap_or(usize::MAX);
    let (scopes, programs) = scopes_and_programs(bytes, &mut known.shared.keys, &mut code)?;
    let in_text = in_text::read(bytes, &code)?;
    let mut trace = trace_of(known, &code, host, size);
    let (found, by_call) = match place {
        None => (dispatch::find(&mut trace, &mut Searches::default(), &settings, &plain, &asked)?, None),
        Some(place) => call_sites::dispatch_from(place, &mut trace)
            .map(|(chosen, by_call)| {
                let others = Vec::new();
                (
                    dispatch::Found {
                        is_plain: true,
                        is_kept: false,
                        is_pausing: false,
                        memories: None,
                        chosen,
                        others,
                    },
                    by_call,
                )
            })
            .unzip(),
    };
    let Some(found) = found else { return Ok(None) };
    let picker = code.functions[found.chosen.site.0 as usize].number;
    let Trace { constants, in_source, mut texts, shared, unwatched, look, stopped, .. } = trace;
    join_copies(&mut code, &mut texts, Some(picker));
    let mut trace = Trace { code: &code, host, size, constants, in_source, texts, shared, unwatched, look, stopped };
    let most = if found.is_plain { asked.plain_steps } else { asked.steps };
    let asked = passes::Asked { standard, silent, most, most_formulas, scopes, in_text, position: None };
    let (all, mut lifted, _) = passes::lift(&mut trace, &settings, &plain, found, by_call, &asked, None)?;
    lifted.programs = programs;
    Ok(Some((all, lifted)))
}
/// A trace to walk through once more as it is: its code, in which copies of a function are one, and the rest of it.
/// `picker`: the function with the dispatcher, by its number
pub struct Again {
    pub code: Code,
    known: Known,
    settings: Settings,
    size: usize,
}
/// The question is that of a lift, and the first part of it is read.
pub fn once_more(question: &[u8], picker: u32) -> Result<Again, Fault> {
    let Search { mut known, size, .. } = search(&mut Bytes::new(question))?;
    let mut code = std::mem::take(&mut known.code);
    join_copies(&mut code, &mut known.texts, Some(picker));
    Ok(Again::new(code, known, size))
}
impl Again {
    /// `known`: all but the code
    pub(super) fn new(code: Code, known: Known, size: usize) -> Self {
        Again { code, known, settings: Settings::default(), size }
    }
    /// Hands over a walk that stands at the beginning, with these eyes.
    pub fn walk<'s, E: Eyes, T>(
        &'s mut self,
        host: &'s dyn Host,
        eyes: impl FnOnce(&mut State<'s>) -> E,
        go: impl FnOnce(&mut Walk<'s, E>) -> Result<T, Fault>,
    ) -> Result<T, Fault> {
        let Again { code, known, settings, size } = self;
        let Known { constants, in_source, texts, shared, .. } = known;
        let mut own = std::mem::take(texts);
        let long = LongTexts::new(constants, in_source.clone(), shared, &mut own);
        let mut state = State::new(code, settings, shared, own, long);
        state.nodes.keep_notes();
        let eyes = eyes(&mut state);
        let mut walk = Walk::new(state, eyes, host, *size);
        let found = go(&mut walk);
        let mut s = walk.state;
        s.shared.keys = std::mem::take(&mut s.keys);
        *texts = std::mem::take(&mut s.texts);
        found
    }
}
fn put_dispatch(to: &mut Answer, code: &Code, one: &Dispatch) {
    let word = |to: &mut Answer, kind: Kind| to.text(&kind.name().encode_utf16().collect::<Vec<_>>());
    let site = |to: &mut Answer, (function, offset): Site| {
        to.number(code.functions[function as usize].number);
        to.number(offset);
    };
    word(to, one.kind);
    site(to, one.site);
    to.many(&one.places, |to, (kind, place)| {
        word(to, *kind);
        site(to, *place);
    });
    to.long(one.count);
    to.number(one.opcodes as u32);
    to.many(one.path.iter(), |to, n| to.number(*n));
    to.number(one.fetch.is_some() as u32);
    if let Some(fetch) = one.fetch {
        site(to, fetch);
    }
    to.many(&one.heads, |to, head| site(to, *head));
    to.many(&one.passed, |to, heads| to.many(heads, |to, head| site(to, *head)));
}
fn number_of(s: &State, code: u32) -> u32 {
    s.code.functions[code as usize].number
}
fn put(to: &mut Answer, s: &mut State, found: Found) {
    let Found { numbers, tables, calls, lists, answers, places, objects, .. } = found;
    to.long(s.steps);
    to.many(numbers, |to, code| to.number(number_of(s, code)));
    to.many(tables, |to, table| {
        to.number(number_of(s, table.code));
        to.number(table.is_busy as u32);
        to.many(table.texts, |to, (given, text)| {
            to.many(given, |to, v| to.value(v, &mut s.texts));
            to.text(s.texts.units(text));
        });
        to.many(table.earlier, |to, codes| to.many(codes, |to, code| to.number(number_of(s, code))));
    });
    to.many(calls, |to, (from, Skipped { to: end, gone, is_ghost, steps, gives })| {
        to.long(from);
        to.long(end);
        to.long(steps);
        to.number(gone as u32);
        to.number(is_ghost as u32);
        match gives {
            Gives::Text(text) => {
                to.number(0);
                to.text(s.texts.units(text));
            }
            Gives::List(id) => {
                to.number(1);
                to.number(id);
            }
        }
    });
    to.many(std::mem::take(&mut s.defined), Answer::long);
    to.many(lists, Answer::number);
    to.many(answers, |to, (id, key, answer)| {
        to.number(id);
        to.text(&s.keys.text_of(key));
        to.number(answer as u32);
    });
    to.many(places, |to, place: Place| {
        let holder = s.id_text(place.holder()).map_or_else(|text| text, |id| id.to_string());
        let mut text: Vec<u16> = format!("{holder}.").encode_utf16().collect();
        text.extend(s.keys.text_of(place.key()));
        to.text(&text);
    });
    to.many(objects, |to, (id, step): (Holder, u64)| {
        to.number(id);
        to.long(step);
    });
}
// The number of a scope, or a word for one that has none
fn context(to: &mut Answer, holder: Holder) -> Result<(), Fault> {
    let (kind, n) = match holder {
        EVAL => (1, 0),
        BEFORE..EVAL => (2, holder - BEFORE),
        SCOPE..BEFORE => (0, holder - SCOPE),
        _ => return Err(WRONG),
    };
    to.number(kind);
    to.number(n);
    Ok(())
}
pub(crate) fn left_for_the_next(to: &mut Answer, shared: &Shared, keys: &Keys) -> Result<(), Fault> {
    let name = |to: &mut Answer, key: Key| to.text(&keys.text_of(key));
    match &shared.page {
        None => to.number(0),
        Some(page) => {
            to.number(1);
            to.number(page.id);
            for text in [&page.what_text, &page.about] {
                to.text(&text.encode_utf16().collect::<Vec<_>>());
            }
        }
    }
    // In an order of their own: that of a table is another one each time.
    let in_order = |keys: &Set<Key>| {
        let mut all: Vec<Key> = keys.iter().copied().collect();
        all.sort_unstable();
        all
    };
    to.many(in_order(&shared.page_names), name);
    to.many(&shared.refuted, |to, text| to.text(text));
    let by_name::Found { at, made } = &shared.found;
    let mut done = Ok(());
    let mut at: Vec<_> = at.iter().collect();
    at.sort_unstable_by_key(|(position, _)| **position);
    to.many(at, |to, (position, place)| {
        to.long(*position);
        if let Err(fault) = context(to, place.context) {
            done = Err(fault);
        }
        to.number(Keys::index(place.slot).is_some() as u32);
        name(to, place.slot);
    });
    to.many(in_order(made), name);
    done
}
