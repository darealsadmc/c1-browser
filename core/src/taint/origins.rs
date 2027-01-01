//! Who put each value into a text that a script handed out: the function that wrote it into the object, the list or the
//! longer text it was sent in, and the calls that gave the readings in it. It is worked out when the text goes out,
//! because an object can hold something else later. Before that it was src/put-by.js.

use super::at::At;
use super::parts::Kid;
use super::sets::{Name, Set};
use super::sources::Graph;
use super::store::Of;
use crate::value::Val;
use crate::walk::place::{Set as Those, Table};
use std::rc::Rc;

/// Calculations behind one field that are looked through for its readings
const MOST_NODES: usize = 200_000;
/// Texts inside each other. Objects can hold each other, so there has to be an end.
const MOST_LAYERS: usize = 1000;

/// Some letters of a text
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct Place {
    pub from: usize,
    pub to: usize,
}
/// A field of a text, as the host finds it: where it stands in all of the text, and where in the layer that has it, a
/// text that can be encoded in the first
pub struct Field {
    pub whole: Place,
    pub layer: usize,
    pub inner: Place,
}
#[derive(Default)]
pub struct Fields {
    pub layers: Vec<Vec<u16>>,
    pub all: Vec<Field>,
}
/// One run of a function: which one it is, who called it, and in which step
#[derive(Clone, Copy)]
pub struct Run {
    pub code: u32,
    pub caller: Option<u32>,
    pub at: u64,
}
/// Which run went on from which step on
#[derive(Default)]
pub struct Runs {
    pub all: Vec<Run>,
    from: Vec<(u64, Option<u32>)>,
}
impl Runs {
    pub fn begin(&mut self, run: Run) -> u32 {
        self.all.push(run);
        self.all.len() as u32 - 1
    }
    pub fn goes_on(&mut self, run: Option<u32>, step: u64) {
        if self.from.last().is_none_or(|(_, last)| *last != run) {
            self.from.push((step, run));
        }
    }
    /// The one that ran in this step
    pub fn at(&self, step: u64) -> Option<u32> {
        let behind = self.from.partition_point(|(from, _)| *from <= step);
        self.from[..behind].last().and_then(|(_, run)| *run)
    }
}
/// A call that gave a reading
pub struct Read {
    pub name: Name,
    pub v: Val,
    pub by: Option<u32>,
}
/// Where one field came from
pub struct Origin {
    /// Its own sources, where the layer is known that has it. A table that an encoder looks its letters up in makes
    /// every reading behind it a choice, but not before it.
    pub sources: Option<Set>,
    /// The run that put it there
    pub put: Option<u32>,
    /// That was a field of an object, and not a longer text.
    pub writes: bool,
    /// None: too many values are behind it.
    pub reads: Option<Vec<Read>>,
}

struct Put {
    step: Option<u64>,
    value: Option<Of>,
    writes: bool,
    /// The value is the field and nothing else.
    is_field: bool,
}

impl At<'_, '_, '_> {
    pub fn origins(&mut self, of: Of, text: &[u16], fields: &Fields) -> Vec<Origin> {
        let mut inside: Vec<Option<Option<Of>>> = vec![None; fields.layers.len()];
        let mut copied = Table::default();
        let mut out = Vec::with_capacity(fields.all.len());
        for field in &fields.all {
            // The script may have encoded it in its own way, letter by letter. The text before that has the fields.
            let layer = &fields.layers[field.layer];
            let found = match inside[field.layer] {
                Some(found) => found,
                None if layer[..] == *text => Some(of),
                None => self.text_in(of, layer),
            };
            inside[field.layer] = Some(found);
            let (from, place) = found.map_or((of, field.whole), |found| (found, field.inner));
            let Put { step, value, writes, .. } = self.put_by(from, place, &mut copied);
            let reads = match value {
                Some(value) => self.reads_in(value),
                None => Some(Vec::new()),
            };
            let sources = found.map(|found| self.sources_of(found, field.inner));
            let put = step.and_then(|step| self.t.runs.at(step));
            out.push(Origin { sources, put, writes, reads });
        }
        out
    }
    fn step_of(&self, of: Of) -> Option<u64> {
        of.in_walk().and_then(|n| self.t.notes.step.get(n))
    }
    /// The nearest other value with this text that went into one, or None when it is not among so many values
    fn text_in(&mut self, of: Of, text: &[u16]) -> Option<Of> {
        let mut seen: Those<Of> = [of].into_iter().collect();
        let mut row = vec![of];
        let mut at = 0;
        while let Some(next) = row.get(at).copied() {
            at += 1;
            if next != of && matches!(self.v(next), Val::Text(n) if self.s.texts.units(n) == text) {
                return Some(next);
            }
            if seen.len() >= MOST_NODES {
                continue;
            }
            for (input, _) in self.inputs(next) {
                if seen.len() < MOST_NODES && seen.insert(input) {
                    row.push(input);
                }
            }
        }
        None
    }
    /// Every reading that went into a value
    fn reads_in(&mut self, of: Of) -> Option<Vec<Read>> {
        let mut out = Vec::new();
        let mut seen: Those<Of> = [of].into_iter().collect();
        let mut stack = vec![of];
        while let Some(top) = stack.pop() {
            if self.sources(top) == Set::EMPTY {
                continue;
            }
            if let Some(name) = self.name_told(top) {
                let step = match top.in_walk() {
                    Some(n) => self.t.notes.when.get(n),
                    None => self.t.notes.told.get(&top).copied(),
                };
                let by = step.and_then(|step| self.t.runs.at(step));
                out.push(Read { name, v: self.v(top), by });
            }
            for (input, _) in self.inputs(top) {
                if seen.contains(&input) {
                    continue;
                }
                if seen.len() >= MOST_NODES {
                    return None;
                }
                seen.insert(input);
                stack.push(input);
            }
        }
        Some(out)
    }
    /// How the readings went into these letters of a text. An empty field has what is around it.
    fn sources_of(&mut self, of: Of, Place { from, to }: Place) -> Set {
        let mut mine = Vec::new();
        let mut at = 0;
        for piece in self.pieces(of) {
            let end = at + piece.text.len();
            if at < to && end > from {
                mine.push(piece.from);
            }
            at = end;
        }
        self.union_of(mine)
    }
    /// What a text was put together of. None: nobody knows.
    pub fn kids_of(&mut self, of: Of) -> Option<Rc<[Kid]>> {
        if !matches!(self.v(of), Val::Text(_)) {
            return None;
        }
        self.letters(of);
        if let Some(kids) = self.t.notes.kids.get(&of) {
            return Some(kids.clone());
        }
        let kids: Rc<[Kid]> = self.kids_under(of)?.into(); // One of a long row, see climb()
        self.t.notes.kids.insert(of, kids.clone());
        Some(kids)
    }
    /// Who put these letters into a text. One that grew letter by letter has no piece with the field, but the text that
    /// was copied like that has. `copied`: what each was copied from
    fn put_by(&mut self, of: Of, place: Place, copied: &mut Table<Of, Option<Of>>) -> Put {
        let first = self.put_at(of, place);
        let mut from = of;
        for _ in 0..MOST_LAYERS {
            let Val::Text(text) = self.v(from) else { break };
            if first.is_field {
                break;
            }
            let known = copied.get(&from).copied();
            let next = known.unwrap_or_else(|| {
                let units = self.s.texts.units(text).to_vec();
                self.text_in(from, &units)
            });
            copied.insert(from, next);
            let Some(next) = next else { break };
            let put = self.put_at(next, place);
            if put.is_field {
                return put;
            }
            from = next;
        }
        first
    }
    /// Goes from the whole text into what it was put together of, until a piece is the field and nothing else.
    fn put_at(&mut self, of: Of, place: Place) -> Put {
        let Place { mut from, mut to } = place;
        let step = self.step_of(of).unwrap_or(self.s.steps);
        let mut last = Put { step: Some(step), value: Some(of), writes: false, is_field: false };
        let mut is_passed = true; // Whether nothing was put together since: then the whole text is no piece yet
        let mut same: Table<Of, Option<Of>> = Table::default();
        for _ in 0..MOST_LAYERS {
            let Some(value) = last.value else { break };
            let Val::Text(text) = self.v(value) else { break };
            let length = self.s.texts.length(text);
            if !is_passed && from == 0 && to == length {
                return Put { is_field: true, ..last };
            }
            let kids = self.kids_of(value);
            let is_it = |kid: &&Kid| kid.start <= from && to <= kid.end && (from < to || kid.start == kid.end);
            let Some(kid) = kids.as_ref().and_then(|kids| kids.iter().find(is_it)) else {
                // It was copied letter by letter, for example into bytes.
                let units = self.s.texts.units(text).to_vec();
                let copied = match same.get(&value) {
                    Some(copied) => *copied,
                    None => self.text_in(value, &units),
                };
                same.insert(value, copied);
                if copied.is_none() {
                    return last;
                }
                last.value = copied;
                is_passed = true;
                continue;
            };
            let is_field = (kid.start, kid.end) == (from, to);
            (from, to) = kid.way.of(from - kid.start, to - kid.start);
            // What only changed the letters or passed the text on did not put anything into it.
            let is_all = kid.start == 0 && kid.end == length;
            let writes = kid.put.is_some() || (is_all && last.writes);
            let before = if is_all { last.step } else { self.step_of(value).or(last.step) };
            last = Put { step: kid.put.or(before), value: kid.node, writes, is_field: is_field && !is_all };
            is_passed = is_all && kid.put.is_none();
        }
        last
    }
}
