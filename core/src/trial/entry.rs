//! Where another input can go into a script, and which parts of its program come from there. The same as
//! src/trial-entry.js.
//!
//! A program takes the registers and lists as they stood when the VM began, and not what the script was called with. So
//! one of the functions that the VM began in is taken, the outermost one that will do, and followed from its beginning
//! to the first instruction.

use super::inputs::Path;
use super::Plain;
use crate::fault::Fault;
use crate::formula::Formulas;
use crate::lifted::{Key, Lifted, Place};
use crate::value::Val;
use crate::walk::came_in::{stack_at, Asked, CameIn, Origin, Ran, Told, PAGE, PICKED, PICKED_OR_CHANGED};
use crate::walk::cutting::Loops;
use crate::walk::host::Host;
use crate::walk::search::{once_more, Again};
use std::collections::{HashMap, HashSet};

const MOST_NAMED: usize = 8; // Entries that nobody can change, of all that there are
const MOST_FRAMES: usize = 6; // Functions that are looked at
const WAS_BEFORE: &str = "it was there before that function was called";

/// What a program takes, as the decompiler tells it
#[derive(Debug, Default)]
pub struct Taken {
    pub params: Vec<Param>,
    /// What lay in each place when it began, in the order in which the interpreter read it
    pub cells: Vec<(Place, Val)>,
    /// What its script calls an object
    pub names: HashMap<u32, String>,
    /// Where the variables lay that were taken for keys of the program. Nothing for one in no place of the trace
    pub keys: Vec<Option<Place>>,
    /// Where the addresses lay with which only the interpreter finds its memory
    pub addresses: Vec<Place>,
}
#[derive(Debug)]
pub struct Param {
    pub name: String,
    pub value: Val,
    /// Whether the decompiler knows what it stands for, and where that lay when the program began
    pub is_known: bool,
    pub place: Option<Place>,
}

/// A plain value that came in, and where the program has it
#[derive(Clone, Debug)]
pub struct Input {
    pub path: Path,
    pub value: Plain,
    pub params: Vec<String>,
    pub cells: Vec<(u32, String)>,
}
impl Input {
    /// Whether the program has it anywhere
    pub fn is_used(&self) -> bool {
        !self.params.is_empty() || !self.cells.is_empty()
    }
}
/// A list or an object that came in
#[derive(Clone, Debug)]
pub struct Object {
    pub path: Path,
    pub id: u32,
    pub is_list: bool,
    pub length: f64,
    /// Whether the program has it
    pub is_held: bool,
}
/// What the program takes and nobody can change there
#[derive(Clone, Debug)]
pub struct Unchanged {
    pub name: String,
    pub why: String,
    /// It is used as data as well, so it is an input that nobody tried.
    pub is_input: bool,
}
impl Unchanged {
    fn new(name: impl Into<String>, why: impl Into<String>, is_input: bool) -> Self {
        Unchanged { name: name.into(), why: why.into(), is_input }
    }
}
/// A function: its place in the code, its number, and which of its calls
#[derive(Clone, Copy, Debug)]
pub struct Called {
    pub code: u32,
    pub number: u32,
    pub nth: i64,
    /// Where it stands in the text of the script
    pub span: (u32, u32),
}
#[derive(Clone, Debug)]
pub struct Entry {
    /// The function whose arguments are changed
    pub frame: Called,
    /// What it was called with, `this` first
    pub given: Vec<Told>,
    /// The function of the interpreter, counted from there
    pub inner: Called,
    /// The loops that V8 has in it, in the order of its bytecodes
    pub loops: Vec<u32>,
    pub inputs: Vec<Input>,
    pub objects: Vec<Object>,
    /// Paths that belong to the program or the interpreter and are no inputs
    pub of_program: HashSet<Path>,
    pub unchanged: Vec<Unchanged>,
    /// Paths of what came in and can not be written down, such as functions
    pub others: Vec<Path>,
}
impl Entry {
    fn is_all_from_page(&self) -> bool {
        let inputs = self.inputs.iter().filter(|one| one.is_used()).map(|one| &one.path);
        let objects = self.objects.iter().filter(|one| one.is_held).map(|one| &one.path);
        let mut used = inputs.chain(objects).peekable();
        used.peek().is_some() && used.all(is_in_page)
    }
}
/// Why no input can go in
#[derive(Clone, Debug, Default)]
pub struct Why {
    pub why: &'static str,
    pub detail: Option<String>,
    /// Another input can have put another value there.
    pub is_picked: bool,
    pub unchanged: Vec<Unchanged>,
}
type Found = Result<Entry, Why>;

fn is_in_page(path: &Path) -> bool {
    path.first().is_some_and(|first| first.iter().copied().eq(PAGE.encode_utf16()))
}
/// `argument 2, entry 5` or `variable input, name`
pub fn place_text(path: &Path) -> String {
    let words: Vec<String> = path.iter().map(|part| String::from_utf16_lossy(part)).collect();
    let (begin, rest) = match &words[..] {
        [_, name, rest @ ..] if is_in_page(path) => (format!("variable {name}"), rest),
        [first, rest @ ..] => (format!("argument {}", first.parse::<u64>().map_or(0, |n| n + 1)), rest),
        [] => return String::new(),
    };
    let is_number = |word: &str| !word.is_empty() && word.bytes().all(|c| c.is_ascii_digit());
    rest.iter()
        .fold(begin, |text, word| text + ", " + &if is_number(word) { format!("entry {word}") } else { word.clone() })
}

/// `question`: that of the lift. `is_found_picked`: see `Asked`
pub fn entry_of(
    all: &mut Formulas,
    lifted: &Lifted,
    question: &[u8],
    host: &dyn Host,
    taken: &Taken,
    is_found_picked: bool,
) -> Result<Found, Fault> {
    let mut again = once_more(question, lifted.picker.code)?;
    let Some(mut asked) = Asked::of(all, lifted, &again.code, is_found_picked) else {
        return Ok(Err(Why { why: "the VM has no run", ..Why::default() }));
    };
    let stack = stack_at(&mut again, host, &asked)?;
    // The script itself is the first one, and nothing can be put into it.
    let is_function = |again: &Again, ran: &Ran| again.code.functions[ran.code as usize].start > 0;
    if !stack.iter().any(|ran| is_function(&again, ran)) {
        let why = "the VM did not begin in a function that was called with anything";
        return Ok(Err(Why { why, ..Why::default() }));
    }
    for ran in &stack {
        // The last one of several calls of a function counts.
        let number = again.code.functions[ran.code as usize].number;
        match ran.last {
            Some(last) => _ = asked.until.insert(number, last),
            None => _ = asked.until.remove(&number),
        }
    }
    let inner = stack.last().map_or((0, 0), |ran| (ran.code, ran.nth));
    let is_function: Vec<bool> = stack.iter().map(|ran| is_function(&again, ran)).collect();
    // The first one that will do, or why the outermost one does not
    let mut first_of = |frames: Vec<&Ran>| -> Result<Option<Found>, Fault> {
        let mut first = None;
        for ran in frames.into_iter().take(MOST_FRAMES) {
            let found = follow(all, lifted, &mut again, host, &asked, ran, inner, taken)?;
            if found.is_ok() {
                return Ok(Some(found));
            }
            first.get_or_insert(found);
        }
        Ok(first)
    };
    let given = first_of(stack.iter().filter(|ran| ran.given.len() > 1).collect())?;
    // Nothing that a function was given is used by the program, such as how long the interpreter may run at a time. So
    // that is no input, and a function around it that was given nothing finds the same in the page.
    let outside = match &given {
        Some(Ok(entry)) if entry.is_all_from_page() => {
            stack.iter().position(|ran| ran.code == entry.frame.code).unwrap_or(stack.len())
        }
        Some(Ok(_)) => 0,
        _ => stack.len(),
    };
    let around = stack.iter().zip(is_function).take(outside);
    let alone = first_of(around.filter(|(ran, is)| *is && ran.given.len() <= 1).map(|(ran, _)| ran).collect())?;
    Ok(match (alone, given) {
        (Some(Ok(entry)), _) => Ok(entry),
        (_, Some(given)) => given,
        (Some(why), None) => why,
        (None, None) => Err(Why { why: "no function that the VM began in was given anything", ..Why::default() }),
    })
}

/// Inputs in the order in which they were met, each path once
#[derive(Default)]
struct Inputs {
    all: Vec<Input>,
    at: HashMap<Path, usize>,
}
impl Inputs {
    fn take(&mut self, path: Path, value: &Plain) -> &mut Input {
        let next = self.all.len();
        let at = *self.at.entry(path.clone()).or_insert(next);
        if at == next {
            self.all.push(Input { path, value: value.clone(), params: Vec::new(), cells: Vec::new() });
        }
        &mut self.all[at]
    }
    fn get(&self, path: &Path) -> Option<&Input> {
        self.at.get(path).map(|at| &self.all[*at])
    }
}
/// What the VM reads as code, with what has to be said of it
#[derive(Default)]
struct OfProgram {
    paths: HashSet<Path>,
    unchanged: Vec<Unchanged>,
}
impl OfProgram {
    fn add(&mut self, one: &Input, why: &str) {
        if !self.paths.insert(one.path.clone()) {
            return;
        }
        let is_input = one.is_used();
        let why = if is_input { format!("{why}, and it is used as data too") } else { why.into() };
        self.unchanged.push(Unchanged::new(place_text(&one.path), why, is_input));
    }
}

#[allow(clippy::too_many_arguments)]
fn follow(
    all: &mut Formulas,
    lifted: &Lifted,
    again: &mut Again,
    host: &dyn Host,
    asked: &Asked,
    ran: &Ran,
    (inner, inner_nth): (u32, u64),
    taken: &Taken,
) -> Result<Found, Fault> {
    let run = &lifted.runs[0];
    let functions = [ran.code, inner].map(|code| &again.code.functions[code as usize]);
    let numbers = functions.map(|f| f.number);
    let spans = functions.map(|f| (f.start, f.end));
    let mut loops: Vec<u32> = Loops::default().of(&again.code, inner).iter().map(|(head, _)| *head).collect();
    loops.sort_unstable();
    let names = &taken.names;
    let is_named = |v: &Told| v.object().is_some_and(|id| names.contains_key(&id));
    again.walk(
        host,
        |s| CameIn::new(s, asked, ran.code, ran.nth),
        |from| {
            from.to(asked.from)?;
            let mut cells = Vec::new();
            for (place, v) in &taken.cells {
                cells.push((from.at(all, run, *place), Told::in_lift(all, lifted, *v)));
            }
            from.learn_from(&cells);

            // What the program takes: its variables, and what is in the lists and objects that its script builds.
            let (mut inputs, mut unchanged, mut unclear) = (Inputs::default(), Vec::new(), Vec::new());
            for param in &taken.params {
                let value = Told::in_lift(all, lifted, param.value);
                // What is in it is looked at below.
                if is_named(&value) || (matches!(param.value, Val::Undefined) && !param.is_known) {
                    continue;
                }
                let at = param.place.map(|place| from.at(all, run, place));
                match (from.of(at, &value), value.plain()) {
                    (Origin::Path(path), Some(plain)) => inputs.take(path, plain).params.push(param.name.clone()),
                    (Origin::Unclear(why), _) => unclear.push(format!("{} is {why}", param.name)),
                    (Origin::Before, _) => unchanged.push(Unchanged::new(&param.name, WAS_BEFORE, false)),
                    _ => {}
                }
            }
            let mut others = 0;
            for ((place, _), (at, value)) in taken.cells.iter().zip(&cells) {
                let Place::Entry(id, key) = place else { continue };
                let Some(name) = names.get(id) else { continue };
                let key = match key {
                    Key::Index(n) => n.to_string(),
                    Key::Name(key) => String::from_utf16_lossy(all.texts.units(*key)),
                };
                if (key == "length" && from.eyes.path_to_object(*id).is_some()) || is_named(value) {
                    continue;
                }
                match (from.of(Some(*at), value), value.plain()) {
                    (Origin::Path(path), Some(plain)) => inputs.take(path, plain).cells.push((*id, key)),
                    (Origin::Unclear(why), _) => unclear.push(format!("entry {key} of {name} is {why}")),
                    (Origin::Before, _) => {
                        others += 1;
                        if others <= MOST_NAMED {
                            unchanged.push(Unchanged::new(format!("entry {key} of {name}"), WAS_BEFORE, false));
                        }
                    }
                    _ => {}
                }
            }

            // What came in and no place of the program holds: whether it matters is asked of the script.
            for (n, v) in ran.given.iter().skip(1).enumerate() {
                if let Some(plain) = v.plain() {
                    inputs.take(vec![n.to_string().encode_utf16().collect()], plain);
                }
            }
            let mut own = HashSet::new(); // Paths into the page that hold what the script has set for itself
            for (path, value, is_set) in from.eyes.read() {
                let Some(plain) = value.plain() else { continue };
                inputs.take(path.clone(), plain);
                // `var out;`, which waits for the result
                let is_empty = path.len() == 2 && matches!(plain, Plain::Undefined);
                if is_in_page(path) && (*is_set || is_empty) {
                    own.insert(path.clone());
                }
            }
            let is_in_program = |eyes: &CameIn, path: &Path| run.program.is_some_and(|id| eyes.is_inside(path, id));
            // An instruction can be a list of its own in the program.
            let mut objects = Vec::new();
            for (id, path, is_list, length) in from.eyes.objects(&from.state) {
                let is_held = names.contains_key(&id);
                let is_own = is_in_page(&path) && from.eyes.is_set(id) && !is_held;
                if Some(id) != run.program && !is_in_program(&from.eyes, &path) && !is_own {
                    objects.push(Object { path, id, is_list, length, is_held });
                }
            }
            if !unclear.is_empty() {
                let is_picked = unclear.iter().any(|said| said.ends_with(PICKED) || said.ends_with(PICKED_OR_CHANGED));
                unclear.truncate(3);
                return Ok(Err(Why {
                    why: "the program takes something that does not come straight from an argument",
                    detail: Some(unclear.join("; ")),
                    is_picked,
                    unchanged: Vec::new(),
                }));
            }

            // What the VM reads as code is the program and no input: with another one it is another program, and what
            // the script gives then says nothing. That is the list or text of the program, the address where it begins,
            // and what the first opcode was made of, such as a key. The first one only: before it no handler has run,
            // and behind it an input can have decided where the program goes, which has to be right.
            let mut program = OfProgram::default();
            let text = asked.program.as_ref().and_then(Told::plain);
            for one in &inputs.all {
                if is_in_program(&from.eyes, &one.path) || text.is_some_and(|text| text.is(&one.value)) {
                    if one.is_used() {
                        program.add(one, "it is a part of the program");
                    }
                    program.paths.insert(one.path.clone()); // Not named one by one
                }
            }
            if let Some(id) = run.program.filter(|id| from.eyes.path_to_object(*id).is_some()) {
                for param in &taken.params {
                    if Told::in_lift(all, lifted, param.value).object() == Some(id) {
                        let why = "it is the program, and it is used as data too";
                        program.unchanged.push(Unchanged::new(&param.name, why, true));
                    }
                }
            }
            // `o19[6]` is no variable, but an entry of a list.
            let position = match run.pc {
                Some(pc) if all.texts.units(pc).ends_with(&[u16::from(b']')]) => run.home,
                pc => pc.map(Place::Variable),
            };
            let position = position.map(|place| from.at(all, run, place));
            if let Some(one) = from.start_of(position).and_then(|path| inputs.get(&path)) {
                program.add(one, "it is the address where the program begins");
            }
            // One that the program works with as well stays an input.
            for place in &taken.addresses {
                let at = from.at(all, run, *place);
                for path in from.paths_of(Some(at)) {
                    if let Some(one) = inputs.get(&path).filter(|one| !one.is_used()) {
                        program.add(one, "only the interpreter finds its memory with it");
                    }
                }
            }
            let mut keys = Vec::new();
            for place in &taken.keys {
                let at = place.map(|place| from.at(all, run, place));
                keys.extend(from.paths_of(at));
            }
            for path in from.of_first_opcode()? {
                if let Some(one) = inputs.get(&path) {
                    program.add(one, "the first opcode is made of it");
                }
            }
            for path in keys {
                if inputs.get(&path).is_some() && program.paths.insert(path.clone()) {
                    let why = "it was taken for a key of the program";
                    program.unchanged.push(Unchanged::new(place_text(&path), why, true));
                }
            }

            // `var KEY = 90` and a table of handlers in the page belong to the interpreter. With others it is another
            // one.
            let is_own = |one: &Input| own.contains(&one.path) && !one.is_used();
            let left = inputs.all.into_iter().filter(|one| !program.paths.contains(&one.path));
            let (mine, inputs): (Vec<Input>, Vec<Input>) = left.partition(is_own);
            for one in mine.iter().take(MOST_NAMED) {
                let why = "only the interpreter uses it, and nothing came in there";
                unchanged.push(Unchanged::new(place_text(&one.path), why, false));
            }
            unchanged.extend(program.unchanged);
            let mut of_program = program.paths;
            of_program.extend(mine.into_iter().map(|one| one.path));
            if inputs.is_empty() && objects.is_empty() {
                let why = "nothing that the program takes comes from an argument";
                return Ok(Err(Why { why, unchanged, ..Why::default() }));
            }
            let before = from.eyes.called_before(numbers[1]);
            Ok(Ok(Entry {
                frame: Called { code: ran.code, number: numbers[0], nth: ran.nth as i64, span: spans[0] },
                given: ran.given.clone(),
                inner: Called {
                    code: inner,
                    number: numbers[1],
                    nth: inner_nth as i64 - before as i64,
                    span: spans[1],
                },
                loops: loops.clone(),
                inputs,
                objects,
                of_program,
                unchanged,
                others: from.others(&ran.given),
            }))
        },
    )
}
