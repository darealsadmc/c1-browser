//! The questions of src/core.js that take a whole walk, and their answers. Numbers have four bytes, the lowest first.

use super::by_name;
use super::decoders::{Decoders, Found};
use super::given::Given;
use super::own::OwnConstants;
use super::place::{Holder, Key, Keys, Place, Set, BEFORE, EVAL, SCOPE};
use super::state::{Gives, LongTexts, Settings, Shared, Skipped, State};
use super::ways::{writers, Silent, Ways};
use super::{code, Walk};
use crate::fault::Fault;
use crate::table::{long_texts, Bytes};
use crate::value::{Texts, Val};
use std::collections::HashMap;

const VERSION: u32 = 1; // Of question and answer, as in src/core.js
const WIDER: u64 = 4; // Times as many steps are looked at when too few of them were left
const ENOUGH: f64 = 0.5; // Of the steps that were asked for
const WRONG: Fault = Fault::Tables("the name of an object");

#[derive(Default)]
struct Answer {
    out: Vec<u8>,
    texts: HashMap<Vec<u16>, u32>,
    all: Vec<Vec<u16>>,
}
impl Answer {
    fn number(&mut self, n: u32) {
        self.out.extend_from_slice(&n.to_le_bytes());
    }
    fn long(&mut self, n: u64) {
        self.out.extend_from_slice(&n.to_le_bytes());
    }
    fn text(&mut self, units: &[u16]) {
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
    fn value(&mut self, v: Val, texts: &mut Texts) {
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
    fn many<T, L>(&mut self, all: L, mut put: impl FnMut(&mut Self, T))
    where
        L: IntoIterator<Item = T, IntoIter: ExactSizeIterator>,
    {
        let all = all.into_iter();
        self.number(all.len() as u32);
        all.for_each(|one| put(self, one));
    }
    /// The texts, and then what names them by their numbers
    fn whole(self) -> Vec<u8> {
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

/// Goes through a trace once and says which functions decode constants, and what the next walk has to know.
pub fn decoders(question: &[u8]) -> Result<Vec<u8>, Fault> {
    let bytes = &mut Bytes::new(question);
    if bytes.number()? != VERSION {
        return Err(Fault::Version);
    }
    let mut texts = Texts::new();
    let code = code::read(bytes, &mut texts)?;
    let constants = long_texts(bytes, &mut texts)?;
    let in_source = long_texts(bytes, &mut texts)?;
    let mut keys = Keys::default();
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
    let size = bytes.number()? as usize;
    let steps = bytes.take(size)?;
    let most = bytes.long()?;
    let settings = Settings { most: bytes.long()?, ..Settings::default() };

    let writers = writers(&code, &silent, &mut keys, &mut texts)?;
    let mut shared = Shared { keys, ..Shared::default() };
    let long = LongTexts::new(&constants, in_source, &shared, &mut texts);
    let mut state = State::new(&code, &settings, &mut shared, texts, long);
    let own = OwnConstants::new(&mut state, &writers);
    let given = Given::new(Ways::new(&code), writers, standard, &mut state.words);
    let mut walk = Walk::new(state, Decoders::new(code.functions.len(), given, own), steps);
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
    left_for_the_next(&mut to, s)?;
    Ok(to.whole())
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
fn left_for_the_next(to: &mut Answer, s: &mut State) -> Result<(), Fault> {
    let name = |to: &mut Answer, s: &State, key: Key| to.text(&s.keys.text_of(key));
    match &s.shared.page {
        None => to.number(0),
        Some(page) => {
            to.number(1);
            to.number(page.id);
            for text in [&page.what_text, &page.about] {
                to.text(&text.encode_utf16().collect::<Vec<_>>());
            }
        }
    }
    to.many(&s.shared.page_names, |to, key| name(to, s, *key));
    to.many(&s.shared.refuted, |to, text| to.text(text));
    let by_name::Found { at, made } = &s.shared.found;
    let mut done = Ok(());
    to.many(at, |to, (position, place)| {
        to.long(*position);
        if let Err(fault) = context(to, place.context) {
            done = Err(fault);
        }
        to.number(Keys::index(place.slot).is_some() as u32);
        name(to, s, place.slot);
    });
    to.many(made, |to, key| name(to, s, *key));
    done
}
