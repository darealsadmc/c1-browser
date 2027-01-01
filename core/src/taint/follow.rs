//! `follow` of src/taint.js: a whole trace, and what the script handed to the outside with the sources of each piece.

use super::at::{Taint, MOST_OPEN};
use super::hand::{Handed, Piece, Wanted};
use super::origins::Origin;
use super::sets::{How, Set, Sets};
use super::vm::Vm;
use crate::fault::Fault;
use crate::table::Bytes;
use crate::walk::host::Host;
use crate::walk::place;
use crate::walk::search::{known, left_for_the_next, size_of_steps, Answer, Known};
use crate::walk::state::{LongTexts, Settings, State};
use crate::walk::Walk;

/// The number of a set in the answer, where each is told once
#[derive(Default)]
pub(super) struct Told {
    numbers: place::Table<Set, u32>,
    all: Vec<Set>,
}
impl Told {
    pub fn number(&mut self, set: Set) -> u32 {
        *self.numbers.entry(set).or_insert_with(|| {
            self.all.push(set);
            self.all.len() as u32 - 1
        })
    }
    pub fn written(self, to: &mut Answer, sets: &Sets) {
        to.many(self.all, |to, set| {
            to.many(sets.of(set).collect::<Vec<_>>(), |to, (name, how)| {
                to.text(sets.text(name));
                to.number(match how {
                    How::Choice => 1,
                    How::Maybe => 2,
                    How::Value => 3,
                });
            });
        });
    }
}

const NOBODY: u32 = u32::MAX; // In the place of a run or a value
const MOST_CALLERS: usize = 5;

/// The question: what all begin with, how many values may wait for their sources at the same time or 0, whether the host
/// is asked about each text that is handed out, what a lift knows of the functions of a VM, if there is one, and how
/// long the trace is. Where the host ends the walk, what was handed out until then is told. `followFrom` of src/core.js
/// reads the answer.
pub fn follow(question: &[u8], host: &dyn Host) -> Result<Vec<u8>, Fault> {
    let bytes = &mut Bytes::new(question);
    let Known { code, constants, in_source, mut texts, mut shared } = known(bytes)?;
    let most = match bytes.number()? as usize {
        0 => MOST_OPEN,
        most => most,
    };
    let asks = bytes.number()? != 0;
    let wanted = Wanted(host.asker().filter(|_| asks));
    let vm = match bytes.number()? {
        0 => None,
        _ => Some(vm_of(bytes)?),
    };
    let size = size_of_steps(bytes)?;
    let long = LongTexts::new(&constants, in_source, &shared, &mut texts);
    let settings = Settings::default();
    let mut state = State::new(&code, &settings, &mut shared, texts, long);
    let taint = Taint::new(&mut state, most, wanted, vm, host.finder());
    let mut walk = Walk::new(state, taint, host, size);
    match walk.run() {
        Err(Fault::Stopped) | Ok(()) => {}
        Err(fault) => return Err(fault),
    }
    let Walk { state: mut s, eyes: taint, .. } = walk;
    let units = |text: &str| text.encode_utf16().collect::<Vec<_>>();

    let mut to = Answer::default();
    for n in [taint.calls, s.steps, s.odd, taint.refused] {
        to.long(n);
    }
    to.number(taint.stopped as u32);
    let in_order = |counts: Vec<(u32, u64)>| {
        let mut all = counts;
        all.sort_unstable();
        all
    };
    to.many(in_order(std::mem::take(&mut s.unhandled).into_iter().collect()), |to, (name, count)| {
        to.text(&units(&code.names[name as usize].text));
        to.long(count);
    });
    to.many(in_order(std::mem::take(&mut s.unwatched).into_iter().collect()), |to, (about, count)| {
        to.text(&units(s.words.text(about)));
        to.long(count);
    });
    let mut told = Told::default();
    to.many(&taint.handed, |to, one| handed(to, one, &mut told));
    to.many(&taint.found, |to, one| {
        to.number(one.origins as u32);
        match &one.handed {
            Ok(place) => to.number(*place as u32),
            Err(constant) => {
                to.number(NOBODY);
                handed(to, constant, &mut told);
            }
        }
    });
    // A run of a function, and who called it
    let run = |to: &mut Answer, run: Option<u32>| {
        let next = |run: &u32| taint.runs.all[*run as usize].caller;
        let all: Vec<u32> = std::iter::successors(run, next).take(1 + MOST_CALLERS).collect();
        to.many(all, |to, run| to.number(code.functions[taint.runs.all[run as usize].code as usize].number));
    };
    to.many(&taint.origins, |to, fields| {
        to.many(fields, |to, Origin { sources, put, writes, reads }| {
            to.number(sources.map_or(NOBODY, |sources| told.number(sources)));
            run(to, *put);
            to.number(*writes as u32);
            to.number(reads.is_some() as u32);
            to.many(reads.as_deref().unwrap_or(&[]), |to, read| {
                to.text(taint.store.sets.text(read.name));
                to.value(read.v, &mut s.texts, &s.cuts);
                run(to, read.by);
            });
        });
    });
    let sets = &taint.store.sets;
    told.written(&mut to, sets);
    to.many(taint.read.iter().collect::<Vec<_>>(), |to, (name, steps)| {
        to.text(sets.text(name));
        to.many(&steps.all, |to, step| to.long(*step));
    });
    left_for_the_next(&mut to, s.shared, &s.keys)?;
    Ok(to.whole())
}
fn handed(to: &mut Answer, one: &Handed, told: &mut Told) {
    to.long(one.step);
    to.text(&one.to);
    to.number(one.argument as u32);
    to.number(one.is_bytes as u32);
    to.number(one.in_vm as u32);
    to.many(one.path.iter(), |to, name| to.text(name));
    pieces(to, &one.pieces, told);
}
pub(super) fn pieces(to: &mut Answer, all: &[Piece], told: &mut Told) {
    to.many(all, |to, piece| {
        to.text(&piece.text);
        to.number(told.number(piece.from));
        to.number(piece.steps.is_some() as u32);
        if let Some(steps) = &piece.steps {
            to.many(steps.iter(), |to, step| to.long(*step));
        }
    });
}
/// The calls that are strangers to a VM, and the runs of its interpreters: which call it was, and the step in which it
/// began
fn vm_of(bytes: &mut Bytes) -> Result<Vm, Fault> {
    let mut vm = Vm::default();
    for _ in 0..bytes.number()? {
        vm.strangers.insert(bytes.long()?);
    }
    for _ in 0..bytes.number()? {
        let (id, from) = (bytes.long()?, bytes.long()?);
        vm.began.entry(id).and_modify(|first| *first = from.min(*first)).or_insert(from);
    }
    Ok(vm)
}
