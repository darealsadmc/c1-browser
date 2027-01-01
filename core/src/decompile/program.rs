//! From a lifted recording to the code of its program. The same as decompile() in src/decompile.js.

use super::dispatcher::is_dispatcher;
use super::function::{function_of, Part, Whole};
use super::given_lists::answers_of;
use super::heading::{assumptions, declared, has_assumed, heading_of, interpreter_in};
use super::inner::{head_of, inside_of};
use super::lines::{marked, Line};
use super::listing::{joined, Row};
use super::names::{Declared, Name, Names, Naming};
use super::of_script::{script_at, Script};
use super::start::{start_of_main, Given};
use crate::before::Before;
use crate::explain::Explained;
use crate::flow::algorithms::{algorithms_in, Algorithm, Cell, Numbers, Part as Searched};
use crate::flow::frames::Address;
use crate::flow::{Block, Id};
use crate::formula::{Formulas, F};
use crate::instructions::beginning::Beginning;
use crate::instructions::guests::AllGuests;
use crate::instructions::said::Elsewhere;
use crate::lifted::{Key, Lifted, Place};
use crate::value::Val;
use crate::walk::host::Host;
use std::collections::{HashMap, HashSet};

/// Units of the text of a function of the script. What is longer hides the program.
const MOST_TEXT: usize = 2000;
/// Behind what the program takes for granted because it was the same each time
const EACH_TIME: &str = ": so it was each time";

/// Says what the function of the script is that begins at a place, `function:4:120`
pub type ScriptOf<'a> = dyn FnMut(&mut Formulas, Id) -> Script + 'a;

pub struct Program {
    pub lines: Vec<Line>,
    /// It is an interpreter itself.
    pub is_interpreter: bool,
    pub algorithms: Vec<Algorithm>,
    pub params: Vec<Given>,
    /// What the first function found when it began
    pub start: Beginning,
    /// Variables that were taken for keys of the program and left out
    pub keys: Vec<F>,
    /// Places with which only the interpreter finds its memory
    pub addresses: Vec<Address>,
    pub names: Names,
    pub listing: Vec<Row>,
    /// Addresses that no step reached
    pub missing: Vec<Id>,
    pub assumed: Vec<String>,
    pub rests: Vec<String>,
    /// Checks of the interpreter that never failed -> the addresses where each stands
    pub left_out: Vec<(String, Vec<f64>)>,
    /// How many functions it has beside the first
    pub functions: usize,
}
impl Program {
    pub fn code(&self) -> String {
        self.lines.iter().map(|line| line.text.as_str()).collect::<Vec<_>>().join("\n")
    }
}

fn add_new<T: PartialEq>(all: &mut Vec<T>, more: impl IntoIterator<Item = T>) {
    for one in more {
        if !all.contains(&one) {
            all.push(one);
        }
    }
}
/// The same function in recordings with other input: what it found when it began. `run`: the one that was asked for
fn elsewhere<'a>(all: &mut Formulas, lifted: &Lifted, run: usize, others: &'a [Lifted]) -> Vec<Elsewhere<'a>> {
    let mut found = Vec::new();
    for other in others {
        let guests = AllGuests::new(all, other);
        for (n, one) in other.runs.iter().enumerate() {
            #[allow(clippy::float_cmp, reason = "it is an address")]
            if one.caller.is_none() && one.entry == lifted.runs[run].entry {
                found.push(Elsewhere { lifted: other, start: Beginning::of(all, other, &guests.order, n) });
            }
        }
    }
    found
}
/// What the recorded runs of one function read and made
fn numbers_in(lifted: &Lifted, runs: &[usize]) -> Numbers {
    let mut numbers = Numbers::default();
    runs.iter().flat_map(|run| &lifted.runs[*run].addressed).for_each(|n| numbers.values.add(*n));
    for step in lifted.steps.iter().filter(|step| runs.contains(&step.run)) {
        // Without a target it is a register of the VM itself.
        numbers.step(step.pc, step.stretches.iter().flat_map(|s| s.effects()).map(|e| (e.v, e.target.is_some())));
    }
    numbers
}
/// The numbers and texts that places held whenever a function began: a VM can keep the constants of its program in a
/// list that was made before.
fn constants_given(all: &mut Formulas, lifted: &Lifted, part: &Part) -> Vec<(F, Val)> {
    let mut found = Vec::new();
    for need in &part.needs {
        let mut values = Vec::new();
        for start in &part.starts {
            values.push(start.value(all, lifted, need.f).map(|v| all.settled(v)));
        }
        let first = values[0].filter(|v| matches!(v, Val::Number(_) | Val::Text(_)));
        let is_same = |v: &Option<Val>| match (*v, first) {
            #[allow(clippy::float_cmp, reason = "it was the same number")]
            (Some(Val::Number(a)), Some(Val::Number(b))) => a == b,
            (Some(Val::Text(a)), Some(Val::Text(b))) => a == b,
            _ => false,
        };
        found.extend(first.filter(|_| values[1..].iter().all(is_same)).map(|v| (need.f, v)));
    }
    found
}
fn cells_of(start: &Beginning) -> Vec<Cell> {
    let cells = start.order.iter().filter(|place| !matches!(place, Place::Variable(_)));
    let place_of = |place: &Place| match *place {
        Place::Entry(id, Key::Index(n)) => Some((u64::from(id), u64::from(n))),
        _ => None,
    };
    cells.map(|place| Cell { place: place_of(place), value: start.initial.places[place] }).collect()
}
fn known_in(all: &mut Formulas, lifted: &Lifted, parts: &[Part]) -> Vec<Algorithm> {
    let mut about = Vec::new();
    for part in parts {
        let blocks: Vec<Block> = part.blocks().cloned().collect();
        about.push((all.word(&part.name), blocks, numbers_in(lifted, &part.runs), constants_given(all, lifted, part)));
    }
    let searched: Vec<Searched> = about
        .iter()
        .map(|(name, blocks, numbers, given)| Searched { name: *name, blocks, numbers: Some(numbers), given })
        .collect();
    algorithms_in(all, &searched, &cells_of(&parts[0].starts[0]))
}

/// The lines that declare the functions of the script which the program hands to others
fn functions_of_script(all: &mut Formulas, lifted: &Lifted, declared: &[Declared], script: &mut ScriptOf) -> Vec<Line> {
    let mut lines = Vec::new();
    for Declared { name, place } in declared {
        let why = match script(all, *place) {
            Script::Closed(text) if text.len() <= MOST_TEXT => {
                let text = format!("const {name} = {};", String::from_utf16_lossy(&text));
                lines.extend(text.split('\n').map(|line| Line::of(format!("  {line}"))));
                continue;
            }
            Script::Closed(_) | Script::Open => "uses more than what it is given",
            Script::Missing => "is not in the recording",
        };
        if let Some(known) = answers_of(all, lifted, *place, name) {
            lines.extend(known.into_iter().map(|line| Line::of(format!("  {line}"))));
            continue;
        }
        lines.push(Line::of(format!("  const {name} = () => stopped(\"a function of the script that {why}\");")));
    }
    lines
}
/// The code joins texts with + as the script would, but whoever reads it has to know that this was never recorded.
fn only_numbers(all: &mut Formulas, lifted: &Lifted) -> Option<String> {
    let opcodes: Vec<String> = lifted.beside.only_added.iter().map(|one| all.written(*one)).collect();
    let is_any = !opcodes.is_empty();
    is_any.then(|| format!("+ was only seen with numbers, in opcode {}: with a text it joins", opcodes.join(", ")))
}
/// What the walk could not say of the program
fn unsure_of(all: &mut Formulas, lifted: &Lifted) -> Vec<String> {
    let mut rests = Vec::new();
    let mut list = |names: &[Id]| names.iter().map(|name| all.written(*name)).collect::<Vec<_>>().join(", ");
    let about = &lifted.beside;
    if about.is_own_picked {
        rests.push("where the program picked the interpreter itself out of several, it always does".into());
    }
    if !about.rewritten_by.is_empty() {
        let by = list(&about.rewritten_by);
        rests.push(format!("the program says what it said in the recording, and {by} can change it"));
    }
    if !about.unfollowed.is_empty() {
        let by = list(&about.unfollowed);
        rests.push(format!("the handlers stand where they stood in the recording, and {by} can move them"));
    }
    rests
}
/// The first function, and every one that it or another one of them calls
fn parts_of(
    all: &mut Formulas,
    whole: &Whole,
    explained: &Explained,
    run: usize,
    naming: &mut Naming,
    before: &mut Before,
) -> Vec<Part> {
    let Whole { lifted, guests, .. } = *whole;
    let mut parts = vec![function_of(all, whole, explained, (guests.of[run], true), naming, before)];
    let mut n = 0;
    while n < parts.len() {
        for (inner, one) in lifted.runs.iter().enumerate() {
            let guest = guests.of[inner];
            let is_called = one.caller.as_ref().is_some_and(|caller| parts[n].runs.contains(&caller.run));
            if is_called && !parts[1..].iter().any(|part| part.guest == guest) {
                parts.push(function_of(all, whole, explained, (guest, false), naming, before));
            }
        }
        n += 1;
    }
    parts
}

/// `decompile` with the scripts of whoever has the trace
pub fn from_trace(
    all: &mut Formulas,
    lifted: &Lifted,
    explained: &Explained,
    asked: (usize, &[Lifted]),
    host: &dyn Host,
) -> Program {
    let mut script = |all: &mut Formulas, place: Id| script_at(all, lifted, place, |script| host.source(script));
    decompile(all, lifted, explained, asked, &mut script)
}
/// `run`: the one whose function comes first. `others`: recordings of the same script with other input. It calls itself
/// for each level of the code, so it runs inside `crate::deep`.
pub fn decompile(
    all: &mut Formulas,
    lifted: &Lifted,
    explained: &Explained,
    (run, others): (usize, &[Lifted]),
    script: &mut ScriptOf,
) -> Program {
    let guests = AllGuests::new(all, lifted);
    let elsewhere = elsewhere(all, lifted, run, others);
    let whole = Whole { lifted, guests: &guests, elsewhere: &elsewhere };
    let mut naming = Naming::default();
    let mut parts = parts_of(all, &whole, explained, run, &mut naming, &mut lifted.before.clone());
    let main = &mut parts[0];
    let mut start = start_of_main(all, lifted, &main.needs, &main.starts, &main.begins, &mut main.taken);
    let mut heads = vec![None];
    for n in 1..parts.len() {
        heads.push(Some(head_of(all, &whole, &mut parts, n, &mut start, &mut naming)));
    }
    let common: Vec<&String> = naming.common.values().filter(|name| !start.names.contains(*name)).collect();
    start.starts.extend(common.into_iter().cloned());
    let is_interpreter = parts.iter().any(|part| is_dispatcher(all, part.blocks()));
    let mut params = start.params;
    params.extend(start.given);
    let algorithms = known_in(all, lifted, &parts);

    let mut same: Vec<(String, String)> = Vec::new();
    let (mut left_out, mut rests, mut missing) = (Vec::<(String, Vec<f64>)>::new(), Vec::new(), Vec::new());
    for part in &parts {
        for (check, place) in &part.taken.assumed {
            match same.iter_mut().find(|(one, _)| one == check) {
                Some((_, known)) => known.clone_from(place),
                None => same.push((check.clone(), place.clone())),
            }
        }
        for (check, places) in &part.left_out {
            match left_out.iter_mut().find(|(one, _)| one == check) {
                Some((_, known)) => add_new(known, places.iter().copied()),
                None => left_out.push((check.clone(), places.clone())),
            }
        }
        add_new(&mut rests, part.taken.rests.iter().cloned());
        add_new(&mut missing, part.missing.iter().copied());
    }
    let mut rests: Vec<String> = rests.into_iter().map(|check| check + EACH_TIME).collect();
    let mut inside: Vec<Line> = declared(start.starts, &HashMap::new()).into_iter().collect();
    inside.extend(functions_of_script(all, lifted, &naming.declared, script));
    let functions = parts.iter().map(|part| part.functions.len()).sum::<usize>() - 1;
    inside.extend(inside_of(all, &whole, &mut parts, &mut heads, 0));
    inside.extend(parts[0].lines(all, &guests.shared));
    if has_assumed(&inside) {
        rests.push("a value marked as assumed was the same each time".into());
    }
    rests.extend(unsure_of(all, lifted));
    let places: Vec<&str> = same.iter().map(|(_, place)| place.as_str()).filter(|place| !place.is_empty()).collect();
    let mut lines = heading_of(all, &params, assumptions(left_out.len(), &inside, &places));
    lines.extend(interpreter_in(all, &inside, lifted.beside.lacks.as_deref().unwrap_or(&[])));
    lines.extend(inside);
    lines.push(Line::of("}"));

    let listing = joined(parts.iter().map(|part| part.listing(all, lifted)).collect());
    let place = |row: &Row| (row.pc + 0.0).to_bits();
    let ran: HashSet<u64> = listing.iter().filter(|row| row.count > 0).map(place).collect();
    let unseen = listing.iter().map(place).filter(|pc| !ran.contains(pc)).collect();
    let found: Vec<_> = algorithms.iter().map(|one| (one.name.as_str(), one.sure.text(), one.pc)).collect();
    marked(&mut lines, &found, &unseen);

    let mut assumed: Vec<String> = same.into_iter().map(|(check, _)| check).collect();
    assumed.extend(only_numbers(all, lifted));
    let mut names = Names::new();
    for part in parts.iter().rev() {
        let mut own: Vec<_> = part.names.iter().collect();
        own.sort_by_key(|(_, name)| name.nth);
        for (f, name) in own {
            // The first function has the last word, and the place stays that of whoever named it first.
            let nth = names.get(f).map_or(names.len(), |known| known.nth);
            names.insert(*f, Name { nth, ..name.clone() });
        }
    }
    let main = parts.swap_remove(0);
    let Part { mut starts, keys, addresses, .. } = main;
    let start = starts.swap_remove(0);
    Program {
        lines,
        is_interpreter,
        algorithms,
        params,
        start,
        keys,
        addresses,
        names,
        listing,
        missing,
        assumed,
        rests,
        left_out,
        functions,
    }
}
