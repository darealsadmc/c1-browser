//! The part of C1's analysis that reads the steps of V8. No crates from outside.
#![forbid(unsafe_code)]

pub mod before;
pub mod decompile;
pub mod explain;
pub mod fault;
pub mod flow;
pub mod formula;
pub mod instructions;
pub mod ir;
pub mod lifted;
pub mod loops;
pub mod opened;
pub mod regexp;
pub mod repairs;
pub mod source;
pub mod steps;
pub mod table;
pub mod taint;
pub mod trial;
pub mod value;
pub mod verdict;
pub mod view;
pub mod walk;

use fault::Fault;
use steps::{Hole, Reader, Way};
use table::Tables;
use walk::host::Host;

/// Runs what calls itself for each level of nested code. A program can have a hundred thousand levels, and a stack that
/// is full ends the whole process. The room is only taken from the memory when it is used.
pub fn deep<T: Send>(work: impl FnOnce() -> T + Send) -> std::io::Result<T> {
    std::thread::scope(|scope| {
        let thread = std::thread::Builder::new().stack_size(1 << 30).spawn_scoped(scope, work)?;
        thread.join().map_err(|_| std::io::Error::other("the analysis broke off"))
    })
}

/// The index of a trace as numbers of four bytes, the lowest first. `read` in test/core.js says what stands where.
pub fn index(tables: &[u8], steps: &[u8], goes_on: bool) -> Result<Vec<u8>, Fault> {
    let Tables { programs, texts, constants, in_source } = Tables::read(tables)?;
    let mut reader = Reader::new(&programs, texts, &constants, in_source, steps, ());
    reader.run(goes_on)?;
    Ok(written(&reader))
}

/// Walks through a trace and gives one number for all that its eyes hear. test/core-walk.js says what stands where.
/// `clock`: microseconds, from any beginning. The core has none of its own.
pub fn walk(question: &[u8], clock: &dyn Fn() -> u64) -> Result<Vec<u8>, Fault> {
    walk::digest::answer(question, clock)
}

/// Which functions of a trace only decode constants. src/core.js says what stands where.
pub fn decoders(question: &[u8], host: &dyn Host) -> Result<Vec<u8>, Fault> {
    walk::search::decoders(question, host)
}

/// Says where the program of a VM picks the code that runs next.
pub fn dispatcher(question: &[u8], host: &dyn Host) -> Result<Vec<u8>, Fault> {
    walk::search::dispatcher(question, host)
}

/// What a script handed to the outside, and where each piece of it came from.
pub fn follow(question: &[u8], host: &dyn Host) -> Result<Vec<u8>, Fault> {
    taint::follow::follow(question, host)
}

/// Places that look like the dispatcher of a VM by what they do. `tables` are those of `index`, and the question is that
/// for the place that picks the code that runs next.
pub fn call_sites(tables: &[u8], steps: &[u8], question: &[u8]) -> Result<Vec<walk::call_sites::CallSite>, Fault> {
    walk::search::call_sites(Tables::read(tables)?, steps, question)
}

/// What each instruction of a VM did, or nothing if none ran. src/core.js writes the question.
pub fn lift(question: &[u8], host: &dyn Host) -> Result<Option<(formula::Formulas, lifted::Lifted)>, Fault> {
    walk::search::lifted(question, host, None)
}
/// The same from a call that runs the handlers, one of `call_sites`, for a VM that no number read from memory shows.
/// Nothing if the position or the program of that place is not known.
pub fn lift_at_call(
    question: &[u8],
    host: &dyn Host,
    place: &walk::call_sites::CallSite,
) -> Result<Option<(formula::Formulas, lifted::Lifted)>, Fault> {
    walk::search::lifted(question, host, Some(place))
}

/// What `program` gives
pub struct Decompiled {
    pub all: formula::Formulas,
    pub lifted: lifted::Lifted,
    pub program: decompile::program::Program,
}
/// The code of the program of a VM: from the trace to what is printed. Nothing if no VM ran.
/// `wholeQuestion` of src/core.js writes the question. To call inside `deep`
pub fn program(question: &[u8], host: &dyn Host) -> Result<Option<Decompiled>, Fault> {
    let found = walk::whole::Whole::of(question, host)?.lift(1)?;
    let Some((mut all, lifted)) = found else { return Ok(None) };
    let explained = explain::explain(&mut all, &lifted);
    let program = decompile::program::from_trace(&mut all, &lifted, &explained, (0, &[]), host);
    Ok(Some(Decompiled { all, lifted, program }))
}

fn written(reader: &Reader) -> Vec<u8> {
    let mut out = Vec::new();
    let mut put = |n: u32| out.extend_from_slice(&n.to_le_bytes());
    let Reader { steps, bytecodes, compared, decided, odd, unknown, .. } = reader;
    for count in [steps, bytecodes, compared, decided, odd, unknown] {
        put(*count as u32);
        put((*count >> 32) as u32);
    }
    let all = &reader.stretches;
    for n in [all.way.len(), reader.ways.len(), reader.holes.len(), reader.first_behind as usize] {
        put(n as u32);
    }
    for list in [&all.way, &all.position, &all.caller, &all.site] {
        list.iter().for_each(|n| put(*n));
    }
    for Way { code, first, count, offsets } in &reader.ways {
        [*code, *first, *count, offsets.len() as u32].into_iter().for_each(&mut put);
        offsets.iter().for_each(|n| put(*n));
    }
    for Hole { from, to, why } in &reader.holes {
        let [kind, a, b] = why.numbers();
        [*from as u32, *to as u32, kind as u32, a as u32, b as i32 as u32].into_iter().for_each(&mut put);
    }
    out
}
