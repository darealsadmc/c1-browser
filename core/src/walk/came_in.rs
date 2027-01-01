//! Where every value came from since a function of a script was called: `Values` of src/trial-entry.js. A value of a VM
//! is an argument of that function, an entry of a list that was an argument, a variable of the page, or something else.
//! By where it came from and never by what it is equal to: a constant of the interpreter can be the same number as an
//! argument.

use super::book::Book;
use super::code::{Code, Slot, CLOSURE, CONTEXT, THIS};
use super::cutting::{interpreter_among, Loops};
use super::dispatch::{is_handler, is_picked, picker_of, Paths};
use super::eyes::Eyes;
use super::given::Given;
use super::node::{Op, N, NONE};
use super::place::{Holder, Key, Keys, Place, Set, Table, COPIES, GLOBAL, LENGTH, PIECES, SCOPE, UNNUMBERED};
use super::state::{Frame, State};
use super::ways::{Ways, Writers};
use super::words::{What, Word};
use super::Walk;
use crate::fault::Fault;
use crate::formula::builtin::is_standard;
use crate::formula::Formulas;
use crate::lifted::{self, Lifted};
use crate::trial::inputs::Path;
use crate::trial::Plain;
use crate::value::{Sign, Val};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

/// The first part of a path that leads into the page: `page, input` is its variable `input`.
pub const PAGE: &str = "page";
const CONSTANT: [&str; 3] = ["undefined", "NaN", "Infinity"]; // Variables of the page that nothing can change
/// Why nobody can say which input a value is: another input can have put another one there.
pub const PICKED: &str = "chosen by a condition before the VM began";
pub const PICKED_OR_CHANGED: &str = "chosen or changed before the VM began, by something that came in";
const ANOTHER: &str = "another value than the trace has there";

fn is_literal(name: &str) -> bool {
    matches!(
        name,
        "CreateArrayLiteral" | "CreateEmptyArrayLiteral" | "CreateObjectLiteral" | "CreateEmptyObjectLiteral"
    )
}
fn is_arguments(name: &str) -> bool {
    matches!(name, "CreateMappedArguments" | "CreateUnmappedArguments")
}
fn is_rest(name: &str) -> bool {
    name == "CreateRestParameter"
}
// What only reads something that was there
fn loads(name: &str) -> bool {
    ["Lda", "Ldar", "Get", "Load"].iter().any(|one| name.starts_with(one))
}

/// A value that whoever asks holds beside the walk
#[derive(Clone, Debug)]
pub enum Told {
    Plain(Plain),
    /// An object, or a text that only begins in the trace
    Object(u32),
    /// Nobody knows it.
    Other,
}
impl Told {
    pub fn plain(&self) -> Option<&Plain> {
        match self {
            Told::Plain(v) => Some(v),
            _ => None,
        }
    }
    pub fn object(&self) -> Option<u32> {
        match self {
            Told::Object(id) => Some(*id),
            _ => None,
        }
    }
    fn of(s: &mut State, v: Val) -> Told {
        Told::Plain(match v {
            Val::Undefined => Plain::Undefined,
            Val::Null => Plain::Null,
            Val::Bool(is) => Plain::Bool(is),
            Val::Number(x) => Plain::Number(x),
            Val::Text(n) => Plain::Text(s.texts.units(n).into()),
            Val::BigInt(n) => Plain::BigInt(Rc::new(s.texts.big_of(n).clone())),
            Val::Object(_) | Val::Cut(_) => {
                return s.id_of(v).map_or(Told::Other, |id| Told::Object(told_number(s, id)))
            }
            Val::Other | Val::Thing(_) => return Told::Other,
        })
    }
    /// The same of what a lift holds
    pub fn in_lift(all: &mut Formulas, lifted: &Lifted, v: Val) -> Told {
        Told::Plain(match all.settled(v) {
            Val::Undefined => Plain::Undefined,
            Val::Null => Plain::Null,
            Val::Bool(is) => Plain::Bool(is),
            Val::Number(x) => Plain::Number(x),
            Val::Text(n) => Plain::Text(all.texts.units(n).into()),
            Val::BigInt(n) => Plain::BigInt(Rc::new(all.texts.big_of(n).clone())),
            Val::Object(id) => return Told::Object(id),
            Val::Cut(n) => return lifted.cuts.get(n as usize).map_or(Told::Other, |cut| Told::Object(cut.id as u32)),
            Val::Other | Val::Thing(_) => return Told::Other,
        })
    }
}

/// A function that ran when the first instruction was picked
pub struct Ran {
    /// Its place in `Code`, and which of its calls it is
    pub code: u32,
    pub nth: u64,
    /// What it was called with, `this` first
    pub given: Vec<Told>,
    pub(crate) last: Option<u32>,
}
/// Counts the calls of each function.
#[derive(Default)]
struct Calls {
    counts: HashMap<u32, u64>, // By the number of the function
    nth: HashMap<u64, u64>,    // Of each call
}
impl Calls {
    fn add(&mut self, number: u32) -> u64 {
        let count = self.counts.entry(number).or_default();
        *count += 1;
        *count
    }
}
impl Eyes for Calls {
    fn enter(&mut self, s: &mut State) -> Option<u32> {
        let (id, number) = s.top().map(|f| (f.id, s.function(f).number))?;
        let nth = self.add(number);
        self.nth.insert(id, nth);
        None
    }
    fn leave(&mut self, _: &mut State, gone: &mut Frame) {
        self.nth.remove(&gone.id);
    }
}
/// The functions that ran then, the outermost first. The last one is the interpreter.
pub fn stack_at(again: &mut super::search::Again, host: &dyn super::host::Host, at: &Asked) -> Result<Vec<Ran>, Fault> {
    let heads = at.heads.clone();
    again.walk(
        host,
        |_| Calls::default(),
        |walk| {
            walk.run_to(at.from)?;
            let s = &mut walk.state;
            let frames: Vec<(u32, Option<u32>)> = s.frames.iter().map(|f| (f.code, f.last.map(|i| i.offset))).collect();
            let mut loops = Loops::default();
            let found = interpreter_among(&frames, &heads, false, |f| loops.of(s.code, f).to_vec());
            let last = if heads.is_empty() { frames.len().saturating_sub(1) } else { found.unwrap_or(0) };
            let mut stack = Vec::new();
            for (n, (code, last)) in frames.into_iter().take(last + 1).enumerate() {
                let (id, given) = (s.frames[n].id, s.frames[n].given.clone());
                let given = given.into_iter().map(|v| Told::of(s, v)).collect();
                stack.push(Ran { code, nth: walk.eyes.nth.get(&id).copied().unwrap_or(0), given, last });
            }
            Ok(stack)
        },
    )
}

/// What is asked about a run of a VM
pub struct Asked {
    /// The step at which its first instruction is picked
    pub from: u64,
    /// The loops of the interpreter, by the places of their functions in `Code`
    pub heads: Vec<(u32, u32)>,
    /// Objects of the browser that the script found by their names, and the one that holds the variables of the page
    pub standard: HashSet<u32>,
    pub page: Option<u32>,
    /// The list or the text that the VM reads its program from
    pub program: Option<Told>,
    /// Objects that are lists, objects or code, if the trace tells of them later only
    pub kinds: HashMap<u32, (What, String)>,
    /// What lies in a list that an input found, `tables[n]`, counts as picked by it. Nobody can tell for sure, as a
    /// name that was decoded into a cache looks the same. So this is for who has seen a difference without it.
    pub is_found_picked: bool,
    /// Function, by its number -> where it stands when the VM begins
    pub until: HashMap<u32, u32>,
}
impl Asked {
    pub fn of(all: &mut Formulas, lifted: &Lifted, code: &Code, is_found_picked: bool) -> Option<Self> {
        let run = lifted.runs.first()?;
        let mut names: Vec<(u32, String)> =
            lifted.globals.iter().map(|(id, name)| (*id, String::from_utf16_lossy(all.texts.units(*name)))).collect();
        names.sort_unstable();
        let is_page = |name: &str| matches!(name, "globalThis" | "window" | "self" | "frames");
        let place = |number: u32| code.functions.iter().position(|f| f.number == number).map(|at| at as u32);
        let kinds = lifted.kinds.iter().map(|(id, kind)| {
            let [what, about] = [kind.what, kind.about].map(|n| String::from_utf16_lossy(all.texts.units(n)));
            (holder_of_value(*id), (What::of(what.as_bytes()), about))
        });
        Some(Asked {
            from: run.time.0 as u64,
            kinds: kinds.collect(),
            heads: lifted.heads.iter().filter_map(|(number, offset)| Some((place(*number)?, *offset))).collect(),
            page: names.iter().find(|(_, name)| is_page(name)).map(|(id, _)| *id),
            standard: names.iter().filter(|(_, name)| is_standard(name)).map(|(id, _)| *id).collect(),
            program: match (run.program, run.memory) {
                (Some(id), _) => Some(Told::Object(id)),
                (None, text @ Val::Text(_)) => Some(Told::in_lift(all, lifted, text)),
                _ => None,
            },
            is_found_picked,
            until: HashMap::new(),
        })
    }
}

struct Cell {
    node: N,
    is_picked: bool,
}
struct Birth {
    newest: Holder,
    frame: u64,
    name: u32, // Of the bytecode that ran, in `Code`
}
/// Where a value came from
#[derive(Clone, Debug, PartialEq)]
pub enum Origin {
    Path(Path),
    Constant,
    /// It was there before the function was called.
    Before,
    /// Nobody can say it, and why.
    Unclear(String),
}
use Origin::{Before, Constant, Unclear};
impl Origin {
    pub fn path(self) -> Option<Path> {
        match self {
            Origin::Path(path) => Some(path),
            _ => None,
        }
    }
}
fn unclear(why: &str) -> Origin {
    Unclear(why.to_owned())
}
fn part(name: &str) -> Rc<[u16]> {
    name.encode_utf16().collect()
}
/// A place of the trace, as a formula names it
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum At {
    Cell(Place),
    /// By the number of its function
    Register(u32, Slot),
    /// It has a name that no trace has.
    Nowhere,
}

/// Every value since a function was called, by where it came from
pub struct CameIn<'a> {
    asked: &'a Asked,
    given: Given<'a>,
    code: u32, // The number of that function, and which of its calls it is
    nth: u64,
    frame: Option<u64>,         // That call
    first_argument: (u32, u32), // How many arguments it has, with `this`. `a0` is the first behind that
    newest: Holder,             // The newest object there was at that call
    calls: Calls,
    is_in: bool,
    cells: Table<Place, Cell>,     // What was written since then
    within: Table<Holder, Vec<N>>, // What was written into an object since then
    paths: Table<Holder, Path>,    // Of objects that came in,
    in_order: Vec<Holder>,         // in the order in which they were met
    read: Vec<(Path, Told, bool)>, // And whether the script says what stands there
    read_at: HashMap<Path, usize>,
    births: Vec<Birth>,
    set: Table<Place, bool>, // Place that got a value before that call -> whether the script says which one
    written: Book<bool>,     // Whether a value is made of what stands in the script
    literals: Vec<(Holder, Holder)>, // Objects that literals of the script made before that call
    before: (Holder, Option<u32>), // The bytecode before this one, until that call
    asking: Set<Holder>,     // Objects that this is asked of just now
    made: Table<Holder, N>,  // The call that gave an object
    plain: Option<Book<()>>, // Values without any object in them, and nothing of them came in
    rewritten: Book<()>,     // Reads of what was written there since that call: `from` is what was written
    last: Option<(u64, u32)>, // The function that runs, and its bytecode
    selected: N,             // The first opcode
    claimed: Set<u32>,
    reads: Paths,
    puts: HashSet<(u64, Slot)>,     // Registers that got a value since then
    unclear: Table<Holder, String>, // Object that lay in another one -> why nobody can say where it came from
    kept: Set<Holder>,              // Objects that were there before, and that the VM was the first to read
    changed: Table<Holder, Word>,   // The built-in function that may have changed an object, by a value that came in
    page: Option<Holder>,
    fault: Option<Fault>,
}
fn is_object(s: &State, v: Val) -> Option<Holder> {
    s.id_of(v).filter(|_| s.what(v) != Some(What::Scope))
}
fn is_thing(s: &State, v: Val) -> Option<Holder> {
    is_object(s, v).filter(|_| !s.is_code(v))
}
fn digits(keys: &Keys, key: Key) -> Option<f64> {
    if let Some(n) = Keys::index(key) {
        return Some(f64::from(n));
    }
    let text = String::from_utf16_lossy(&keys.text_of(key));
    (!text.is_empty() && text.bytes().all(|b| b.is_ascii_digit())).then(|| crate::value::number_of_text(&text))
}
// Lifts count the objects that only formulas have from other numbers on.
fn told_number(s: &State, id: Holder) -> u32 {
    s.id_text(id).unwrap_or(id)
}
fn holder_of_value(id: u32) -> Holder {
    match id {
        2_000_000_000.. => COPIES + (id - 2_000_000_000),
        1_500_000_000.. => UNNUMBERED + (id - 1_500_000_000),
        1_000_000_000.. => PIECES + (id - 1_000_000_000),
        _ => id,
    }
}
// What lies in the copy of a scope lies in that scope.
fn holder_of_place(id: u32) -> Holder {
    match id {
        2_000_000_000.. => SCOPE + (id - 2_000_000_000),
        _ => holder_of_value(id),
    }
}

impl<'a> CameIn<'a> {
    /// `code`: the place of the function in `Code`, `nth`: which of its calls
    pub fn new(s: &mut State<'a>, asked: &'a Asked, code: u32, nth: u64) -> Self {
        let mut given = Given::new(Ways::new(s.code), Writers::default(), Set::default(), &mut s.words);
        given.until = asked.until.clone();
        let of = &s.code.functions[code as usize];
        CameIn {
            asked,
            given,
            code: of.number,
            nth,
            frame: None,
            first_argument: (of.parameters, code),
            newest: 0,
            calls: Calls::default(),
            is_in: false,
            cells: Table::default(),
            within: Table::default(),
            paths: Table::default(),
            in_order: Vec::new(),
            read: Vec::new(),
            read_at: HashMap::new(),
            births: Vec::new(),
            set: Table::default(),
            written: Book::default(),
            literals: Vec::new(),
            before: (0, None),
            asking: Set::default(),
            made: Table::default(),
            plain: Some(Book::default()),
            rewritten: Book::default(),
            last: None,
            selected: NONE,
            claimed: Set::default(),
            reads: Paths::default(),
            puts: HashSet::new(),
            unclear: Table::default(),
            kept: Set::default(),
            changed: Table::default(),
            page: asked.page,
            fault: None,
        }
    }
    fn is_rewritten(&self, n: N) -> bool {
        self.rewritten.get(n).is_some()
    }
    // A variable of the page has two names in the trace, `input` and `window.input`. Here it has one.
    fn name_of(&self, place: Place) -> Place {
        if Some(place.holder()) == self.page {
            Place::new(GLOBAL, place.key())
        } else {
            place
        }
    }
    fn place(&self, s: &mut State, object: Val, key: Val) -> Option<Place> {
        let holder = s.id_of(object)?;
        s.key(key).map(|key| self.name_of(Place::new(holder, key)))
    }
    fn is_page(&self, s: &State, v: Val) -> bool {
        v.is_ref() && (s.id_of(v) == self.page || s.about(v) == "global")
    }
    // What the page has by itself, such as Math, is no input, nor is the page in itself, `window.window`.
    fn is_of_page(&self, s: &State, object: Val, v: Val, key: Key) -> bool {
        self.is_page(s, object) && !s.is_code(v) && s.id_of(v).is_none_or(|id| !self.is_own(id)) && is_changing(s, key)
    }
    fn is_own(&self, id: Holder) -> bool {
        Some(id) == self.page || self.asked.standard.contains(&id)
    }
    fn birth_of(&self, id: Holder) -> Option<&Birth> {
        self.births.get(self.births.partition_point(|birth| birth.newest < id))
    }
    fn path_to(&mut self, id: Holder, path: Path) {
        if self.paths.insert(id, path).is_none() {
            self.in_order.push(id);
        }
    }
    /// How often a function was called until then. The loop can be in the function itself: its call is the first one
    /// then.
    pub fn called_before(&self, number: u32) -> u64 {
        let count = self.calls.counts.get(&number).copied().unwrap_or(0);
        count.saturating_sub(u64::from(number == self.code))
    }

    // ---- What is seen
    // What the script made ready for itself before that call
    fn prepared(&mut self, s: &State, name: u32) {
        let (newest, before) = self.before;
        if s.newest > newest && before.is_some_and(|name| is_literal(&s.code.names[name as usize].text)) {
            self.literals.push((newest + 1, s.newest));
        }
        self.before = (s.newest, Some(name));
    }
    // The same as is_fixed(), for a text that a loop put together: it has thousands of levels, and each one is asked.
    fn is_written(&mut self, s: &mut State, whole: N) -> bool {
        let (mut left, mut seen) = (vec![whole], Set::<N>::default());
        while let Some(n) = left.pop() {
            let op = s.nodes.get(n).op;
            let known = self.written.get(n);
            if op == Op::Const || known == Some(true) || !seen.insert(n) {
                continue;
            }
            let is_made = !matches!(op, Op::Given | Op::Reg | Op::Call | Op::Cell) && !s.nodes.args(n).is_empty();
            let is_kept = op == Op::Cell && s.is_fixed(n);
            if known == Some(false) || !(is_made || is_kept) {
                self.written.set(whole, false);
                return false;
            }
            if is_made {
                left.extend(s.nodes.args(n).iter().filter(|n| **n != NONE));
            }
        }
        seen.into_iter().for_each(|n| self.written.set(n, true));
        true
    }
    /// Whether a literal of the script made this object
    pub fn is_set(&self, id: u32) -> bool {
        self.literals.iter().any(|(from, to)| (*from..=*to).contains(&holder_of_value(id)))
    }
    fn begin(&mut self, s: &mut State) {
        self.is_in = true;
        self.newest = s.newest;
        // Origin here on, what was calculated before counts as what was there.
        s.cut();
        let given = s.top().map_or(Vec::new(), |f| f.given.clone());
        for (n, v) in given.into_iter().skip(1).enumerate() {
            if let Some(id) = is_thing(s, v).filter(|id| Some(*id) != self.page) {
                self.path_to(id, vec![part(&n.to_string())]);
            }
        }
    }
    // Only a question about something that came in can be answered another way.
    fn asks(&mut self, s: &mut State, node: N) {
        if !self.is_in || !self.is_touched(s, node) {
            return;
        }
        self.plain = None; // Origin here on a value can be picked by what came in
        if let Err(fault) = self.given.branch_by_input(s) {
            self.fault.get_or_insert(fault);
        }
    }
    /// Objects that the last bytecode made
    pub fn born(&mut self, s: &State) {
        let last = self.births.last().map_or(self.newest, |birth| birth.newest);
        if let Some((frame, name)) = self.last.filter(|_| s.newest > last) {
            self.births.push(Birth { newest: s.newest, frame, name });
        }
    }
    // A number may pick the code of the first instruction here.
    fn offer(&mut self, s: &mut State, value: N, is_comparison: bool) {
        if self.selected != NONE || !self.is_in || s.steps < self.asked.from {
            return;
        }
        let Some((first, _)) = self.reads.reads(s, value).first().copied() else { return };
        // Of a chain of comparisons with one number only the first counts.
        if !is_comparison || self.claimed.insert(s.nodes.serial_of(first)) {
            self.selected = value;
        }
    }

    // ---- What is asked of a value
    // Whether something that came in is a part of it
    fn is_touched(&mut self, s: &mut State, whole: N) -> bool {
        // A text that a loop put together has thousands of levels.
        let (mut left, mut seen, mut is_plain) = (vec![whole], Set::<N>::default(), true);
        while let Some(n) = left.pop() {
            let is_known = |plain: &Book<()>| plain.get(n).is_some();
            if n == NONE || self.plain.as_ref().is_some_and(is_known) || !seen.insert(n) {
                continue;
            }
            let object = is_object(s, s.v(n));
            is_plain &= object.is_none() && !self.is_rewritten(n);
            if self.given.is_picked(n) || self.path_of(s, n).is_some() {
                return true;
            }
            if let Some(id) = object {
                if self.came_in(s, id) {
                    return true;
                }
                left.extend(self.within.get(&id).into_iter().flatten());
            }
            self.made_of(s, n, &mut left);
        }
        if let Some(plain) = self.plain.as_mut().filter(|_| is_plain) {
            seen.into_iter().for_each(|n| plain.set(n, ()));
        }
        false
    }
    // `n > 1 ? [4, 8] : [1, 2]`: with another input the script goes on with another object.
    fn is_found(&self, id: Holder) -> bool {
        self.asked.is_found_picked && self.given.chosen.contains(&id) && !self.paths.contains_key(&id)
    }
    // Not one that is read from the program, `boxes[code[p]]`: with another number there it is another program.
    fn is_input(&mut self, s: &mut State, n: N) -> bool {
        if self.given.is_picked(n) {
            return true;
        }
        self.is_touched(s, n) && self.parts_of(s, n).iter().any(|path| !self.is_in_program(path))
    }
    fn is_in_program(&self, path: &Path) -> bool {
        self.asked.program.as_ref().and_then(Told::object).is_some_and(|id| self.is_inside(path, id))
    }
    fn came_in(&self, s: &State, id: Holder) -> bool {
        if self.paths.contains_key(&id) || self.changed.contains_key(&id) {
            return true;
        }
        let birth = self.birth_of(id).filter(|birth| id > self.newest && Some(birth.frame) == self.frame);
        birth.is_some_and(|birth| {
            let name = &s.code.names[birth.name as usize].text;
            is_arguments(name) || is_rest(name)
        })
    }
    fn made_of(&self, s: &State, n: N, out: &mut Vec<N>) {
        if self.is_rewritten(n) {
            out.extend([s.nodes.get(n).from, s.nodes.arg(n, 1)]);
        } else {
            out.extend(s.nodes.call(n).map(|call| call.callee));
            out.extend(s.nodes.args(n));
        }
    }
    fn path_of(&mut self, s: &mut State, n: N) -> Option<Path> {
        if self.is_rewritten(n) {
            return None;
        }
        let node = *s.nodes.get(n);
        if node.op == Op::Reg {
            let (kind, n) = s.code.functions[node.p as usize].register_name(node.q);
            return (kind == 1 && Some(node.frame()) == self.frame).then(|| vec![part(&n.to_string())]);
        }
        if node.op != Op::Cell {
            return None;
        }
        let [object, key] = node.args.map(|n| s.v(n));
        let key = if key.is_ref() { None } else { s.key(key) }?;
        if self.is_page(s, object) {
            return self.is_of_page(s, object, node.v, key).then(|| self.in_page(s, key));
        }
        self.inside(s, is_object(s, object)?, key).path()
    }
    fn in_page(&self, s: &State, key: Key) -> Path {
        vec![part(PAGE), s.keys.text_of(key).into()]
    }
    // An entry that nobody wrote since: it goes by where its object came from.
    fn inside(&mut self, s: &mut State, id: Holder, key: Key) -> Origin {
        if let Some(by) = self.changed.get(&id) {
            return Unclear(format!("changed by `{}` with something that came in", s.words.text(*by)));
        }
        if let Some(path) = self.paths.get(&id) {
            let mut path = path.clone();
            path.push(s.keys.text_of(key).into());
            return Origin::Path(path);
        }
        if self.is_found(id) {
            return unclear(PICKED);
        }
        if let Some(why) = self.unclear.get(&id) {
            return Unclear(why.clone());
        }
        if id <= self.newest || self.kept.contains(&id) {
            return Before;
        }
        let Some(Birth { frame, name, .. }) = self.birth_of(id) else {
            return unclear("in an object that nobody saw being made");
        };
        let (is_here, name) = (Some(*frame) == self.frame, &s.code.names[*name as usize].text);
        if is_literal(name) || loads(name) {
            return Before;
        }
        if let Some(n) = digits(&s.keys, key).filter(|_| is_here) {
            let argument = |n: f64| Origin::Path(vec![part(&crate::value::text_of_number(n))]);
            if is_arguments(name) {
                return argument(n);
            }
            if is_rest(name) {
                return argument(n + f64::from(self.first_argument.0));
            }
        }
        let call = self.made.get(&id).copied();
        // `list.fill(0)` gives the list itself, so the question can come back to where it began.
        if let Some(call) = call.filter(|_| self.asking.insert(id)) {
            let args = s.nodes.args(call).to_vec();
            let is_touched = args.into_iter().any(|a| self.is_touched(s, a));
            self.asking.remove(&id);
            if !is_touched {
                return Before;
            }
        }
        if let Some(copied) = call.and_then(|call| self.copied(s, call, key)) {
            return copied;
        }
        let name = call.and_then(|call| s.nodes.call(call)).map(|call| call_name(s, call.name));
        Unclear(format!("made by {} before the VM began", name.map_or("a function".into(), |name| format!("`{name}`"))))
    }
    // `[].slice.call(arguments)`: each entry is one of the list that was copied.
    fn copied(&mut self, s: &mut State, call: N, key: Key) -> Option<Origin> {
        let of = s.nodes.call(call).filter(|of| s.words.text(of.name) == "slice")?;
        let (list, from) = (*of.args.first()?, of.args.get(1).copied().unwrap_or(NONE));
        let n = digits(&s.keys, key)?;
        let id = if list == NONE { None } else { is_object(s, s.v(list)) }?;
        let first = match if from == NONE { Val::Undefined } else { s.v(from) } {
            Val::Undefined | Val::Null => 0.0,
            Val::Number(x) if x.fract() == 0.0 && x >= 0.0 => x,
            _ => return None,
        };
        if from != NONE && self.is_touched(s, from) {
            return None;
        }
        let at = s.key(Val::Number(n + first))?;
        match self.cells.get(&Place::new(id, at)) {
            Some(held) if held.is_picked => None,
            Some(held) => {
                let node = held.node;
                Some(self.of_node(s, node))
            }
            None => Some(self.inside(s, id, at)),
        }
    }
    fn of_node(&mut self, s: &mut State, n: N) -> Origin {
        let mut n = n;
        loop {
            if self.given.is_picked(n) {
                return unclear(PICKED);
            }
            let node = *s.nodes.get(n);
            let [object, key] = node.args;
            match node.op {
                Op::Const => return Constant,
                Op::Cell if self.is_rewritten(n) && !self.is_touched(s, key) => {
                    n = node.from;
                    continue;
                }
                Op::Cell if self.is_page(s, s.v(object)) && !self.is_touched(s, key) => {
                    return self.path_of(s, n).map_or(Before, Origin::Path);
                }
                Op::Cell => {
                    if let Some(id) = is_object(s, s.v(object)) {
                        if !self.is_touched(s, key) || self.paths.contains_key(&id) {
                            return match s.key(s.v(key)) {
                                Some(key) => self.inside(s, id, key),
                                None => unclear("in a place that nobody can name"),
                            };
                        }
                    }
                }
                _ => {}
            }
            if let Some(path) = self.path_of(s, n) {
                return Origin::Path(path);
            }
            if node.op == Op::Given {
                let what = s.words.text(node.p).to_string();
                return Unclear(format!("from a function that the recording does not show ({what})"));
            }
            if self.is_touched(s, n) {
                return unclear("worked out from an argument before the VM began");
            }
            return Before;
        }
    }
    /// The arguments that a value is made of, each once
    fn parts_of(&mut self, s: &mut State, n: N) -> Vec<Path> {
        let (mut out, mut seen, mut left) = (Vec::new(), Set::<N>::default(), vec![n]);
        while let Some(n) = left.pop() {
            if n == NONE || !seen.insert(n) {
                continue;
            }
            match self.path_of(s, n) {
                Some(path) if out.contains(&path) => {}
                Some(path) => out.push(path),
                None => {
                    let from = left.len();
                    self.made_of(s, n, &mut left);
                    left[from..].reverse();
                }
            }
        }
        out
    }
    /// Whether a path leads through an object
    pub fn is_inside(&self, path: &Path, id: u32) -> bool {
        self.paths.get(&holder_of_value(id)).is_some_and(|outer| path.starts_with(outer))
    }
    pub fn path_to_object(&self, id: u32) -> Option<&Path> {
        self.paths.get(&holder_of_value(id))
    }
    /// What was read of what came in: its path, what stood there, and whether the script had set it itself
    pub fn read(&self) -> &[(Path, Told, bool)] {
        &self.read
    }
    // What an object is: its kind, and how long a list is
    fn about(&self, s: &State, id: Holder) -> Option<(What, f64)> {
        let length = |text: &str| Some(crate::value::number_of_text(text)).filter(|n| !n.is_nan()).unwrap_or(0.0);
        match s.by_object.get(id as usize).and_then(|v| s.object(*v)) {
            Some(object) => Some((object.what, length(s.words.text(object.about)))),
            None => self.asked.kinds.get(&id).map(|(what, about)| (*what, length(about))),
        }
    }
    /// The lists and objects that came in, with their length if it is a list
    pub fn objects(&self, s: &State) -> Vec<(u32, Path, bool, f64)> {
        let about = |id: &Holder| {
            let (what, length) = self.about(s, *id)?;
            let is_list = what == What::Array;
            (is_list || what == What::Object).then(|| (told_number(s, *id), self.paths[id].clone(), is_list, length))
        };
        self.in_order.iter().filter_map(about).collect()
    }
}
fn is_changing(s: &State, key: Key) -> bool {
    let text = s.keys.text_of(key);
    !CONSTANT.iter().any(|name| text.iter().copied().eq(name.encode_utf16()))
}
fn call_name(s: &State, name: Word) -> String {
    match s.words.text(name) {
        "" => "a function".into(),
        name => name.into(),
    }
}

impl Eyes for CameIn<'_> {
    fn enter(&mut self, s: &mut State) -> Option<u32> {
        let (id, number) = s.top().map(|f| (f.id, s.function(f).number))?;
        if self.is_in {
            self.given.enter_with(s, Vec::new());
        } else if self.calls.add(number) == self.nth && number == self.code {
            self.frame = Some(id);
        }
        None
    }
    fn leave(&mut self, s: &mut State, gone: &mut Frame) {
        if self.is_in {
            self.given.leave(s, gone.id, gone.acc);
        }
    }
    fn at(&mut self, s: &mut State) {
        let Some((frame, i)) = s.top().and_then(|f| Some((f.id, f.last?))) else { return };
        if !self.is_in {
            self.prepared(s, i.name);
            if self.frame.is_none() {
                return;
            }
            self.begin(s);
        }
        self.born(s);
        self.last = Some((frame, i.name));
        if let Err(fault) = self.given.at(s) {
            self.fault.get_or_insert(fault);
        }
    }
    fn branch(&mut self, s: &mut State, node: N, _: bool, _: u32) {
        use Sign::{AtLeast, AtMost, Equal, Less, More, Same};
        self.asks(s, node);
        if !matches!(s.nodes.get(node).op, Op::Two(Same | Equal | Less | More | AtMost | AtLeast)) {
            return;
        }
        let [a, b] = s.nodes.get(node).args;
        let (value, limit) = if s.is_const(b) { (a, b) } else { (b, a) };
        let is_small = matches!(s.v(limit), Val::Number(x) if x.abs() < super::dispatch::TABLE);
        if s.is_const(limit) && is_small && matches!(s.v(value), Val::Number(_)) {
            self.offer(s, value, true);
        }
    }
    fn pick(&mut self, s: &mut State, node: N) {
        self.asks(s, node);
        self.offer(s, node, false);
    }
    fn makes_code(&mut self, s: &mut State, nodes: &[N]) {
        if let Some(picker) = self.reads.picker_of_text(s, nodes) {
            self.offer(s, picker, false);
        }
    }
    fn put(&mut self, s: &mut State, register: u32, _: N) {
        if let Some(frame) = s.top().map(|f| f.id).filter(|_| self.is_in) {
            self.given.put(s, register);
            self.puts.insert((frame, register));
        }
    }
    fn write(&mut self, s: &mut State, cell: Place, node: N, object: N, _: N, _: Option<f64>) {
        if !cell.is_some() {
            return;
        }
        let cell = self.name_of(cell);
        if !self.is_in {
            let is = self.is_written(s, node) || s.id_of(s.v(node)).is_some_and(|id| self.is_set(id));
            self.set.insert(cell, is);
            return;
        }
        let object = is_object(s, s.v(object));
        let is_picked = self.given.is_picked(node) || object.is_some_and(|id| self.given.is_chosen(f64::from(id)));
        self.cells.insert(cell, Cell { node, is_picked });
        if let Some(id) = object {
            self.within.entry(id).or_default().push(node);
        }
    }
    fn load(&mut self, s: &mut State, node: N, holder: N, key: N) {
        let (object, name, v) = (s.v(holder), s.v(key), s.v(node));
        if is_handler(s, v) {
            let picker = if is_picked(s, key) { Some(key) } else { picker_of(s, holder) };
            if let Some(picker) = picker {
                self.offer(s, picker, false);
            }
        }
        let Some(id) = s.id_of(object).filter(|_| self.is_in) else { return };
        if self.asked.is_found_picked && (self.given.chosen.contains(&id) || self.is_input(s, key)) {
            self.given.chosen.extend(is_object(s, v));
        }
        let place = self.place(s, object, name);
        let held = place.and_then(|place| self.cells.get(&place)).map(|held| held.node);
        // Also a variable that a function inside reads: that lies in a scope.
        if held.is_some() && s.nodes.get(node).op == Op::Cell && s.nodes.get(node).from != NONE {
            self.rewritten.set(node, ());
        }
        let Some(place) = place else { return };
        let is_of_page = self.is_of_page(s, object, v, place.key());
        if is_object(s, object).is_none() && !is_of_page {
            return;
        }
        if let Some(held) = held {
            if !s.is_same(s.v(held), v) {
                self.cells.insert(place, Cell { node, is_picked: true });
            }
            return;
        }
        let path = if is_of_page { Some(vec![part(PAGE)]) } else { self.paths.get(&id).cloned() };
        if let Some(inner) = is_object(s, v).filter(|id| !is_of_page && *id > self.newest) {
            if self.birth_of(inner).is_none() {
                if let Unclear(why) = self.inside(s, id, place.key()) {
                    self.unclear.insert(inner, why);
                }
            }
        }
        let Some(mut mine) = path.filter(|_| !name.is_ref()) else { return };
        mine.push(s.keys.text_of(place.key()).into());
        if let Some(inner) = is_thing(s, v).filter(|id| !self.paths.contains_key(id)) {
            self.path_to(inner, mine.clone());
        }
        if place.key() == LENGTH || matches!(v, Val::Other | Val::Thing(_)) {
            return;
        }
        let is_set = self.set.get(&place).copied().unwrap_or_else(|| self.is_set(id));
        let one = (mine.clone(), Told::of(s, v), is_set);
        match self.read_at.get(&mine) {
            Some(at) => self.read[*at] = one,
            None => {
                self.read_at.insert(mine, self.read.len());
                self.read.push(one);
            }
        }
    }
    fn call(&mut self, s: &mut State, node: N) {
        // A Map of handlers
        let is_get = s.nodes.call(node).is_some_and(|call| call.args.len() == 2 && s.words.text(call.name) == "get");
        if is_get && is_handler(s, s.v(node)) && is_picked(s, s.nodes.arg(node, 1)) {
            self.offer(s, s.nodes.arg(node, 1), false);
        }
        if !self.is_in {
            return;
        }
        if let Some(id) = s.id_of(s.v(node)) {
            self.made.insert(id, node);
        }
        let Some((name, is_pure)) = s.nodes.call(node).map(|call| (call.name, call.is_pure)) else { return };
        let all = s.nodes.args(node).to_vec();
        if is_pure || !all.iter().any(|a| self.is_touched(s, *a)) {
            return;
        }
        for a in all.into_iter().filter(|a| *a != NONE) {
            if let Some(id) = is_thing(s, s.v(a)) {
                self.changed.insert(id, name);
            }
        }
    }
    fn nodes(&mut self) -> Vec<N> {
        let mut all: Vec<N> = self.cells.values().map(|held| held.node).collect();
        all.extend(self.within.values().flatten());
        all.extend(self.made.values());
        all.push(self.selected);
        all
    }
    fn swept(&mut self, s: &mut State) {
        self.given.swept(s);
        self.written.swept(&s.nodes);
        self.rewritten.swept(&s.nodes);
        if let Some(plain) = &mut self.plain {
            plain.swept(&s.nodes);
        }
    }
}

impl Walk<'_, CameIn<'_>> {
    /// Goes on to a step.
    pub fn to(&mut self, step: u64) -> Result<(), Fault> {
        self.run_to(step)?;
        self.eyes.born(&self.state);
        self.eyes.fault.take().map_or(Ok(()), Err)
    }
    /// What lies in an object that came in came in too, also if the VM was the first to read it. `cells`: what it found
    pub fn learn_from(&mut self, cells: &[(At, Told)]) {
        let (s, own) = (&mut self.state, &mut self.eyes);
        loop {
            let mut is_more = false;
            for (at, v) in cells {
                let (At::Cell(place), Told::Object(id)) = (at, v) else { continue };
                let id = holder_of_value(*id);
                let what = own.about_all(s, id);
                let is_code = matches!(what, Some(What::Function | What::Native | What::Bound));
                if is_code || what == Some(What::Scope) || own.cells.contains_key(place) {
                    continue;
                }
                if Some(place.holder()) == own.page
                    && !own.paths.contains_key(&id)
                    && !own.is_own(id)
                    && is_changing(s, place.key())
                {
                    let path = own.in_page(s, place.key());
                    own.path_to(id, path);
                    is_more = true;
                    continue;
                }
                if id <= own.newest
                    || own.paths.contains_key(&id)
                    || own.kept.contains(&id)
                    || own.birth_of(id).is_some()
                {
                    continue;
                }
                match own.inside(s, place.holder(), place.key()) {
                    Origin::Path(path) => own.path_to(id, path),
                    Before => _ = own.kept.insert(id),
                    _ => continue,
                }
                is_more = true;
            }
            if !is_more {
                return;
            }
        }
    }
    /// A place as a lift names it. `run`: the one whose variables it has
    pub fn at(&mut self, all: &mut Formulas, run: &lifted::Run, place: lifted::Place) -> At {
        let text = match place {
            lifted::Place::Entry(id, key) => {
                let key = match key {
                    lifted::Key::Index(n) => self.state.keys.named(&n.to_string()),
                    lifted::Key::Name(name) => self.state.keys.of_units(all.texts.units(name)),
                };
                return At::Cell(Place::new(holder_of_place(id), key));
            }
            lifted::Place::Variable(name) | lifted::Place::Named(name) => {
                let text = String::from_utf16_lossy(all.texts.units(name));
                match run.scopes.iter().find(|(other, _)| *other == name) {
                    Some((_, scope)) => {
                        let scope = String::from_utf16_lossy(all.texts.units(*scope));
                        format!("{scope}{}", &text[text.rfind('.').unwrap_or(0)..])
                    }
                    None => text,
                }
            }
        };
        let Some((holder, name)) = text.split_once('.') else { return At::Nowhere };
        if let Some(Ok(number)) = holder.strip_prefix('f').map(str::parse::<u32>) {
            let of = self.state.code.functions.iter().find(|f| f.number == number);
            let slot = of.and_then(|of| slot_of(of, name));
            return slot.map_or(At::Nowhere, |slot| At::Register(number, slot));
        }
        match super::search::holder_of(holder) {
            Some(holder) => At::Cell(Place::new(holder, self.state.keys.named(name))),
            None => At::Nowhere,
        }
    }
    fn held_at(&self, number: u32, slot: Slot) -> Option<(u64, N)> {
        let s = &self.state;
        let frame = s.frames.iter().rfind(|f| s.function(f).number == number)?;
        frame.register(slot).map(|held| (frame.id, held.node))
    }
    fn node_at(&self, at: At) -> Option<N> {
        match at {
            At::Register(number, slot) => self.held_at(number, slot).map(|(_, node)| node),
            At::Cell(place) => self.eyes.cells.get(&self.eyes.name_of(place)).map(|held| held.node),
            At::Nowhere => None,
        }
    }
    fn agrees(&mut self, n: N, value: &Told) -> bool {
        let v = self.state.v(n);
        match (Told::of(&mut self.state, v), value) {
            (_, Told::Plain(Plain::Undefined)) | (Told::Other, _) => true,
            (Told::Object(a), Told::Object(b)) => a == *b,
            (Told::Plain(a), Told::Plain(b)) => a.is(b),
            _ => false,
        }
    }
    /// Where what is in a place came from when the VM begins. `value`: what the program has there
    pub fn of(&mut self, at: Option<At>, value: &Told) -> Origin {
        let Some(at) = at else { return unclear("in a place that nobody can name") };
        let place = match at {
            At::Nowhere => return Before,
            At::Cell(place) => self.eyes.name_of(place),
            At::Register(number, slot) => {
                let Some((frame, node)) = self.held_at(number, slot) else { return Before };
                if !self.agrees(node, value) {
                    return unclear(ANOTHER);
                }
                if self.eyes.puts.contains(&(frame, slot)) {
                    return self.eyes.of_node(&mut self.state, node);
                }
                // Still what it was at the call, also if nobody has read it since.
                let of = &self.state.code.functions[self.eyes.first_argument.1 as usize];
                return match of.register_name(slot) {
                    (1, n) if Some(frame) == self.eyes.frame => Origin::Path(vec![part(&n.to_string())]),
                    _ => Before,
                };
            }
        };
        let (s, own) = (&mut self.state, &mut self.eyes);
        let (holder, key) = (place.holder(), place.key());
        let held = own.cells.get(&place).map(|held| (held.node, held.is_picked));
        if held.is_some_and(|(_, is_picked)| is_picked) {
            return unclear(PICKED_OR_CHANGED);
        }
        let is_numbered = holder < SCOPE;
        if is_numbered && own.is_found(holder) {
            return unclear(PICKED);
        }
        if let Some((node, _)) = held {
            return if self.agrees(node, value) {
                self.eyes.of_node(&mut self.state, node)
            } else {
                unclear("written without being seen")
            };
        }
        if holder == GLOBAL {
            let is_code = value
                .object()
                .and_then(|id| own.about_all(s, holder_of_value(id)))
                .is_some_and(|what| matches!(what, What::Function | What::Native | What::Bound));
            let is_of_page =
                !is_code && value.object().is_none_or(|id| !own.is_own(holder_of_value(id))) && is_changing(s, key);
            return if is_of_page { Origin::Path(own.in_page(s, key)) } else { Before };
        }
        if is_numbered {
            own.inside(s, holder, key)
        } else {
            Before
        }
    }
    /// The argument that an address is, also if the VM has moved on from it by constants. Nothing if it is anything
    /// else
    pub fn start_of(&mut self, at: Option<At>) -> Option<Path> {
        let Some(first) = self.node_at(at?) else {
            return self.of(at, &Told::Plain(Plain::Undefined)).path();
        };
        let (s, own) = (&mut self.state, &mut self.eyes);
        let (mut left, mut found) = (vec![first], None::<Path>);
        while let Some(n) = left.pop() {
            if n == NONE || own.given.is_picked(n) {
                return None;
            }
            if let Some(path) = own.path_of(s, n) {
                if found.as_ref().is_some_and(|other| *other != path) {
                    return None;
                }
                found = Some(path);
            } else if !own.is_touched(s, n) {
                continue;
            } else if own.is_rewritten(n) {
                left.push(s.nodes.get(n).from);
            } else if matches!(s.nodes.get(n).op, Op::Two(Sign::Add | Sign::Subtract)) {
                left.extend(s.nodes.args(n));
            } else {
                return None;
            }
        }
        found
    }
    /// The arguments that what is in a place is made of
    pub fn paths_of(&mut self, at: Option<At>) -> Vec<Path> {
        let node = at.and_then(|at| self.node_at(at));
        node.map_or(Vec::new(), |node| self.eyes.parts_of(&mut self.state, node))
    }
    /// The same of the first opcode. Goes on to where the first instruction is picked, so nothing else can be asked
    /// afterwards.
    pub fn of_first_opcode(&mut self) -> Result<Vec<Path>, Fault> {
        self.to(self.eyes.asked.from + 2)?;
        let selected = self.eyes.selected;
        Ok(if selected == NONE { Vec::new() } else { self.eyes.parts_of(&mut self.state, selected) })
    }
}
impl Walk<'_, CameIn<'_>> {
    /// What was given to a function and is neither a plain value nor a list or an object, such as a function
    pub fn others(&self, given: &[Told]) -> Vec<Path> {
        let is_other = |v: &Told| match v {
            Told::Plain(_) => false,
            Told::Object(id) => {
                let what = self.eyes.about_all(&self.state, holder_of_value(*id));
                !matches!(what, Some(What::Array | What::Object))
            }
            Told::Other => true,
        };
        let all = given.iter().skip(1).enumerate();
        all.filter(|(_, v)| is_other(v)).map(|(n, _)| vec![part(&n.to_string())]).collect()
    }
}
impl CameIn<'_> {
    fn about_all(&self, s: &State, id: u32) -> Option<What> {
        if (COPIES..SCOPE).contains(&id) {
            return Some(What::Copied);
        }
        self.about(s, id).map(|(what, _)| what)
    }
}
fn slot_of(of: &super::code::Function, name: &str) -> Option<Slot> {
    let number = |letter: char| name.strip_prefix(letter)?.parse::<usize>().ok();
    match name {
        "<this>" => Some(THIS),
        "<context>" => Some(CONTEXT),
        "<closure>" => Some(CLOSURE),
        _ => number('a').map(|n| of.argument(n)).or_else(|| number('r').map(|n| CLOSURE + 1 + n as Slot)),
    }
}
