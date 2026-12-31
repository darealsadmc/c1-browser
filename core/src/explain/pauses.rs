//! A loop that runs a few instructions a call and goes on at the next call counts them:
//! `while (n--) handlers[c[p++]]()`. The count decides when the loop pauses, and nothing else: with every answer the
//! same instruction comes next and does the same. So the program is written without it. The same as src/pauses.js.

use super::{variable_of, variables_in, Opcode, Way};
use crate::formula::kind::Kind;
use crate::formula::{Formulas, F};
use crate::lifted::{Ends, Id, Lifted, Place, Write};
use std::collections::{HashMap, HashSet};

type Counts = HashSet<Id>;

/// Whether a formula is made of variables and numbers only
fn is_of_variables(all: &Formulas, f: F) -> bool {
    let is_other = |kind: Kind| {
        let is_place = matches!(kind, Kind::CELL | Kind::CHAR | Kind::OBJECT | Kind::RESULT | Kind::GIVEN);
        let is_read = matches!(kind, Kind::OP | Kind::PC | Kind::NEXT | Kind::HERE | Kind::AT | Kind::TO);
        let is_made = matches!(kind, Kind::CALL | Kind::THREW | Kind::FRESH | Kind::CLOSURE | Kind::GLOBAL);
        is_place || is_read || is_made || kind == Kind::INVOKE
    };
    !all.within(f).into_iter().any(|g| is_other(all.kind(g)))
}
fn is_count(all: &Formulas, counts: &Counts, f: F) -> bool {
    let names = variables_in(all, f);
    !names.is_empty() && is_of_variables(all, f) && names.iter().all(|name| counts.contains(name))
}
fn is_left(counts: &Counts, e: &Write) -> bool {
    e.target.is_some() || !variable_of(e.place).is_some_and(|name| counts.contains(&name))
}

/// Takes the counts out of the ways of all instructions.
pub fn drop_pauses(all: &Formulas, opcodes: &mut [Opcode], lifted: &Lifted) {
    let proven = |ways: &'_ [Way]| ways.iter().filter(|w| w.is_proven).cloned().collect::<Vec<Way>>();
    let blocks: Vec<Vec<Way>> = opcodes.iter().flat_map(|o| &o.blocks).map(|(_, ways)| proven(ways)).collect();
    // What the script reads after a run counts as well.
    let outputs = lifted.runs.iter().flat_map(|run| &run.outputs);
    let read = outputs.flat_map(|f| variables_in(all, *f)).collect();
    let counts = counts_in(all, &blocks, &read);
    for w in opcodes.iter_mut().flat_map(|o| &mut o.blocks).flat_map(|(_, ways)| ways) {
        w.conditions.retain(|(f, _)| !is_count(all, &counts, *f));
        w.effects.retain(|e| is_left(&counts, e));
    }
}

/// The variables that decide about nothing but themselves. All that are asked for are taken for such ones at first,
/// with those they were made of, `some(k++)`, and each that something else depends on is left out, until nothing speaks
/// against the others. `read`: those that are read elsewhere.
fn counts_in(all: &Formulas, blocks: &[Vec<Way>], read: &HashSet<Id>) -> Counts {
    let ways = || blocks.iter().flatten();
    let mut answers: HashMap<F, HashSet<bool>> = HashMap::new();
    for (f, answer) in ways().flat_map(|w| &w.conditions) {
        answers.entry(*f).or_default().insert(*answer);
    }
    let asked: Vec<F> =
        ways().flat_map(|w| &w.conditions).map(|(f, _)| *f).filter(|f| is_of_variables(all, *f)).collect();
    let mut counts: Counts = asked.iter().flat_map(|f| variables_in(all, *f)).collect();
    let mut size = usize::MAX;
    while size != counts.len() {
        size = counts.len();
        for e in ways().flat_map(|w| &w.effects).filter(|e| e.target.is_none()) {
            if variable_of(e.place).is_some_and(|name| counts.contains(&name)) {
                counts.extend(variables_in(all, e.f));
            }
        }
    }
    counts.retain(|name| !read.contains(name));
    size = usize::MAX;
    while size != counts.len() {
        size = counts.len();
        let keep = |counts: &mut Counts, f: F| variables_in(all, f).iter().for_each(|name| _ = counts.remove(name));
        // One that always had the same answer can be a limit, and nobody saw what is behind it.
        for f in &asked {
            if is_count(all, &counts, *f) && answers[f].len() < 2 {
                keep(&mut counts, *f);
            }
        }
        for w in ways() {
            for f in needed_by(all, &counts, w) {
                keep(&mut counts, f);
            }
        }
        for ways in blocks {
            let left: Vec<(&Way, Does)> = ways.iter().map(|w| (w, Does::of(all, &counts, w))).collect();
            for (n, (w, one)) in left.iter().enumerate() {
                for (v, other) in &left[n + 1..] {
                    if one.is_apart(other) || one == other {
                        continue;
                    }
                    for (f, _) in w.conditions.iter().chain(&v.conditions) {
                        if is_count(all, &counts, *f) {
                            keep(&mut counts, *f);
                        }
                    }
                }
            }
        }
    }
    counts
}
/// The formulas that something else than a count depends on
fn needed_by(all: &Formulas, counts: &Counts, w: &Way) -> Vec<F> {
    let asked = w.conditions.iter().map(|(f, _)| *f).filter(|f| !is_count(all, counts, *f));
    let written = w.effects.iter().filter(|e| is_left(counts, e));
    let written = written.flat_map(|e| [Some(e.f), e.target.map(|t| t.0), e.target.map(|t| t.1)]).flatten();
    let rest = w.calls.iter().copied().chain(w.next).chain(w.returns()).chain(w.assumes.iter().map(|(f, _)| *f));
    asked.chain(written).chain(rest).collect()
}
/// Everything that a way does, without the counts
#[derive(PartialEq)]
struct Does {
    asked: HashSet<(F, bool)>,
    written: Vec<(Option<(F, F)>, Option<Place>, F)>,
    calls: Vec<F>,
    next: Option<F>,
    ends: Ends,
}
impl Does {
    fn of(all: &Formulas, counts: &Counts, w: &Way) -> Self {
        let written = w.effects.iter().filter(|e| is_left(counts, e));
        let mut written: Vec<_> = written.map(|e| (e.target, e.target.is_none().then_some(e.place), e.f)).collect();
        written.sort_by_key(|(target, place, f)| (*target, place.and_then(variable_of), *f));
        let asked = w.conditions.iter().copied().filter(|(f, _)| !is_count(all, counts, *f)).collect();
        Self { asked, written, calls: w.calls.clone(), next: w.next, ends: w.ends }
    }
    /// Whether another question tells the two apart
    fn is_apart(&self, other: &Self) -> bool {
        self.asked.iter().any(|(f, answer)| other.asked.contains(&(*f, !answer)))
    }
}
