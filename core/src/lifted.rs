//! What a lift of a recorded VM gives: its runs, and what each step did, stretch by stretch. A stretch goes from one
//! cut to the next: the beginning of a handler, a round of a loop inside of it, or where it asks something.

use crate::before::Before;
use crate::elements::Element;
use crate::formula::{Formulas, F};
use crate::value::{text_of_number, CutText, Val};
use crate::walk::vm_states::{PlaceId, States};
use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::num::NonZeroU32;
use std::rc::Rc;

/// A name, as a text of `Formulas`
pub type Id = u32;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Key {
    Index(u32),
    Name(Id),
}
/// Where a value lies
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum Place {
    Variable(Id),
    Entry(u32, Key),
    /// Of no object that has a number, such as `global.x`
    Named(Id),
}
impl Place {
    /// A place in something that has a name and no number. In a scope, `c12.x`, it is a variable.
    pub fn named(holder: &str, place: Id) -> Self {
        if holder == "global" {
            Place::Named(place)
        } else {
            Place::Variable(place)
        }
    }
    /// Where the variable `name`, `f12.x`, lies in the scope `scope`: `c9.x`
    pub fn in_scope(all: &mut Formulas, scope: Id, name: Id) -> Self {
        let text = all.written(name);
        let last = text.rsplit('.').next().unwrap_or(&text);
        let scope = all.written(scope);
        if let Ok(id) = scope.parse() {
            let key = all.word(last);
            Place::Entry(id, Key::named(all, key))
        } else {
            let place = all.word(&format!("{scope}.{last}"));
            Self::named(&scope, place)
        }
    }
    /// The entry of an object that this value names, or nothing for what is no object.
    pub fn of(all: &mut Formulas, object: Val, key: Val) -> Option<Place> {
        let (Val::Object(id) | Val::Cut(id)) = object else { return None };
        let name = match all.settled(key) {
            Val::Number(n) if n >= 0.0 && n < f64::from(u32::MAX) && n.fract() == 0.0 => {
                return Some(Place::Entry(id, Key::Index(n as u32)));
            }
            Val::Number(n) => text_of_number(n),
            Val::BigInt(n) => {
                let digits = all.texts.big_of(n).text();
                let name = all.word(&digits);
                return Some(Place::Entry(id, Key::named(all, name)));
            }
            Val::Text(text) => return Some(Place::Entry(id, Key::named(all, text))),
            // Only the browser knows what an object is as a text. See unnamedPlace() in src/shadow.js.
            Val::Object(other) | Val::Cut(other) => format!("[{other}]"),
            Val::Undefined => "undefined".into(),
            Val::Null => "null".into(),
            Val::Bool(is) => is.to_string(),
            Val::Other | Val::Thing(_) => Self::by_symbol(key),
        };
        let name = all.word(&name);
        Some(Place::Entry(id, Key::Name(name)))
    }
    /// The name of an entry whose key is a symbol. No text of a page is such a name by chance: see `put_unnamed()`.
    pub fn by_symbol(key: Val) -> String {
        if let Val::Thing(n) = key {
            format!("[symbol {n}]")
        } else {
            "[Symbol(not a value that is kept)]".into()
        }
    }
}
impl Key {
    /// `list['3']` is the entry 3.
    pub fn named(all: &mut Formulas, text: Id) -> Key {
        let units = all.texts.units(text);
        let is_index = matches!(units, [0x30])
            || matches!(units, [0x31..=0x39, rest @ ..] if rest.len() < 10 && rest.iter().all(|unit| (0x30..=0x39).contains(unit)));
        if !is_index {
            return Key::Name(text);
        }
        let number = units.iter().fold(0u64, |sum, unit| sum * 10 + u64::from(unit - 0x30));
        u32::try_from(number).ok().filter(|n| *n < u32::MAX).map_or(Key::Name(text), Key::Index)
    }
}

/// Something is written
#[derive(Clone, Copy, Debug)]
pub struct Write {
    pub place: Place,
    /// The object and the key, if it is no variable
    pub target: Option<(F, F)>,
    pub f: F,
    /// What the recording had there
    pub v: Val,
    /// How far below the end of a list
    pub low: Option<f64>,
    /// How many calls of the stretch were made before
    pub since: usize,
    /// It puts a handler into its place.
    pub is_handler: bool,
    /// Only the browser knows the name under which it wrote there.
    pub is_unnamed: bool,
    pub is_seen: Seen,
}
/// Whether a call saw what was written, before it was written over
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Seen {
    #[default]
    No,
    Yes,
    /// Only if it has the object from elsewhere
    Perhaps,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Ends {
    /// It goes on in the loop with this name.
    Loop(Id),
    Returns(F),
    Open,
}
/// `===` of two places, asked because an instruction wrote to one and used the other. Or a question that the script asked
/// about the address alone.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Alias {
    pub f: F,
    pub answer: bool,
    /// The second one wrote over the first.
    pub is_over: bool,
    /// One of them was read.
    pub is_read: bool,
    /// It was about the address alone.
    pub is_of_address: bool,
}
/// Something that is a step at its place among the calls of a stretch
#[derive(Clone, Copy, Debug)]
pub struct Call<'a> {
    pub f: F,
    pub marks: Marks,
    pub v: Val,
    /// The function that was called, and the numbers of the objects that it was given
    pub callee: Option<Val>,
    pub given: &'a [u64],
    /// Which entry it was, if it is a read behind a call that wrote into the list
    pub key: Option<Val>,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Marks {
    /// It wrote into a list that was read before, or it is a read behind such a call. The same place has another value
    /// before and behind it.
    pub moves: bool,
    /// It is no call, but something else that failed.
    pub is_tried: bool,
}
/// What a stretch does, without what was there in this one. Those that do the same share it, so `Rc::as_ptr` says at
/// once that two of them do.
#[derive(Debug, PartialEq, Hash)]
pub struct Form {
    /// Its loop, or `start`
    pub at: Id,
    /// The way through the code of the handler
    pub path: Id,
    pub conditions: Vec<(F, bool)>,
    pub effects: Vec<Effect>,
    pub calls: Vec<Called>,
    pub next: Option<F>,
    pub ends: Ends,
    pub here: Option<F>,
    pub aliases: Vec<Alias>,
}
impl Eq for Form {}
/// A `Write`, as each stretch of its form does it
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Effect {
    /// Nothing if it has a target: that is another place each time.
    pub variable: Option<Place>,
    pub target: Option<(F, F)>,
    pub f: F,
    pub low: Option<f64>,
    pub since: usize,
    pub is_handler: bool,
    pub is_unnamed: bool,
    pub is_seen: Seen,
}
impl Hash for Effect {
    fn hash<H: Hasher>(&self, state: &mut H) {
        (self.variable, self.target, self.f, self.since).hash(state);
    }
}
/// A `Call`, as each stretch of its form makes it
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Called {
    pub f: F,
    pub marks: Marks,
}
/// What one `Call` had and gave
#[derive(Clone, Debug)]
pub struct Gave {
    pub v: Val,
    pub callee: Option<Val>,
    pub given: Box<[u64]>,
    pub key: Option<Val>,
}
/// Every form that there is, once
#[derive(Default)]
pub struct Forms(HashSet<Rc<Form>>);
impl Forms {
    pub fn share(&mut self, mut form: Form) -> Rc<Form> {
        if let Some(known) = self.0.get(&form) {
            return known.clone();
        }
        form.conditions.shrink_to_fit();
        form.effects.shrink_to_fit();
        form.calls.shrink_to_fit();
        form.aliases.shrink_to_fit();
        let form = Rc::new(form);
        self.0.insert(form.clone());
        form
    }
}
/// Values by what they belong to, in its order
#[derive(Clone, Debug)]
pub struct Sorted<K>(Box<[(K, Val)]>);
impl<K: Ord> Sorted<K> {
    /// The last one of several for the same key holds.
    pub fn new(mut all: Vec<(K, Val)>) -> Self {
        all.reverse();
        all.sort_by(|(a, _), (b, _)| a.cmp(b));
        all.dedup_by(|(a, _), (b, _)| a == b);
        Self(all.into())
    }
    pub fn get(&self, key: K) -> Option<Val> {
        self.0.binary_search_by(|(other, _)| other.cmp(&key)).ok().map(|at| self.0[at].1)
    }
}
impl<K> std::ops::Deref for Sorted<K> {
    type Target = [(K, Val)];
    fn deref(&self) -> &Self::Target {
        &self.0
    }
}
impl<'a, K> IntoIterator for &'a Sorted<K> {
    type Item = &'a (K, Val);
    type IntoIter = std::slice::Iter<'a, (K, Val)>;
    fn into_iter(self) -> Self::IntoIter {
        self.0.iter()
    }
}
/// Each place once, where it came first, with what came last
pub fn each_once(all: impl IntoIterator<Item = (Place, Val)>) -> Box<[(Place, Val)]> {
    const FEW: usize = 16; // Up to there looking through them is faster than to remember where each one is
    let mut out: Vec<(Place, Val)> = Vec::new();
    let mut at: HashMap<Place, usize> = HashMap::new();
    for (place, v) in all {
        if out.len() == FEW && at.is_empty() {
            at.extend(out.iter().enumerate().map(|(n, (place, _))| (*place, n)));
        }
        let known =
            if out.len() < FEW { out.iter().position(|(known, _)| *known == place) } else { at.get(&place).copied() };
        match known {
            Some(n) => out[n].1 = v,
            None => {
                if out.len() >= FEW {
                    at.insert(place, out.len());
                }
                out.push((place, v));
            }
        }
    }
    out.into()
}
/// There is one for each instruction of a trace at least, so it only holds what no other one has.
pub struct Stretch {
    pub form: Rc<Form>,
    /// Where each effect of the form wrote, and what the recording had there
    pub written: Box<[(Place, Val)]>,
    /// Of each call of the form
    pub gave: Box<[Gave]>,
    /// The one that was read first in front
    pub reads: Box<[(Place, Val)]>,
    /// What lay in lists before a built-in function moved it
    pub began: Sorted<Place>,
    /// What functions that are no part of the interpreter wrote
    pub aside: Box<[(Place, Val)]>,
    /// What only the recording knows
    pub known: Sorted<F>,
    /// Where the program counter was in front of it and behind it
    pub from: Option<f64>,
    pub to: Option<f64>,
}
impl std::ops::Deref for Stretch {
    type Target = Form;
    fn deref(&self) -> &Form {
        &self.form
    }
}
impl Write {
    /// What its form has of it, and what is this stretch's own
    pub fn apart(self) -> (Effect, (Place, Val)) {
        let Write { place, target, f, v, low, since, is_handler, is_unnamed, is_seen } = self;
        let variable = if target.is_some() { None } else { Some(place) };
        (Effect { variable, target, f, low, since, is_handler, is_unnamed, is_seen }, (place, v))
    }
}
impl Stretch {
    pub fn effects(&self) -> impl Iterator<Item = Write> + Clone + '_ {
        self.form.effects.iter().zip(&self.written).map(|(effect, (place, v))| {
            let Effect { target, f, low, since, is_handler, is_unnamed, is_seen, .. } = *effect;
            Write { place: *place, target, f, v: *v, low, since, is_handler, is_unnamed, is_seen }
        })
    }
    pub fn calls(&self) -> impl Iterator<Item = Call<'_>> + Clone {
        self.form.calls.iter().zip(&self.gave).map(|(Called { f, marks }, Gave { v, callee, given, key })| Call {
            f: *f,
            marks: *marks,
            v: *v,
            callee: *callee,
            given,
            key: *key,
        })
    }
    /// What a place held when it was read
    pub fn read(&self, place: Place) -> Option<Val> {
        self.reads.iter().find(|(read, _)| *read == place).map(|(_, v)| *v)
    }
}
/// The numbers of a program, as they were when it was copied
#[derive(Clone)]
pub struct Copy {
    pub object: u32,
    pub numbers: Rc<[f64]>,
}
pub struct Step {
    /// Its opcode. One whose handler was replaced is another one from then on.
    pub kind: Id,
    pub opcode: Val,
    /// What was read there to find it
    pub read: Option<Val>,
    pub pc: f64,
    pub next: Option<f64>,
    pub run: usize,
    /// When it began
    pub at: f64,
    /// The place that its handler was taken from, and the handler
    pub from: Option<(Id, Id)>,
    /// Places that it put another handler into: the handler, and the one that was there
    pub puts: Vec<(Id, Id, Option<Id>)>,
    pub stretches: Box<[Stretch]>,
}
/// The call that started a run from inside of another one
pub struct Caller {
    pub run: usize,
    /// The instruction, the part of it, and which call of that part. There is no such instruction if the trace ended
    /// inside of it.
    pub step: Option<usize>,
    pub stretch: usize,
    pub call: usize,
    /// The function object that was called, if the program made one
    pub callee: Option<Val>,
    /// The built-in function that called it, as `apply` or `map`, and which argument of that it was, from 1. 0 for the
    /// object that it was called on, and more than there are if it was none of them
    pub through: Option<(Id, usize)>,
}
/// Where a place in memory got its first value from, if it was no argument
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Origin {
    /// A constant of the interpreter's code
    Own,
    /// What that calculated, such as a counter
    WorkedOut,
}
/// What lay in a place when a run began
#[derive(Clone, Copy, Debug)]
pub struct Held {
    pub v: Val,
    /// The code of the script says it, and nothing that was given to it
    pub is_said: bool,
}
/// All entries of a list when a run began, also those that nobody read. Nothing for one that is not known
pub struct Entries {
    pub entries: Vec<Option<Held>>,
    /// It came from outside of the script.
    pub is_passed: bool,
}
pub struct Run {
    pub memory: Val,
    /// The number of its program
    pub program: Option<u32>,
    /// The variable that is the program counter
    pub pc: Option<Id>,
    /// Where the first position lay, if that was in a list
    pub home: Option<Place>,
    /// The entry that holds the position at the end, with its object and key as formulas
    pub position: Option<(Place, [F; 2])>,
    /// What the last handler was taken out of
    pub handlers: Option<Val>,
    pub things: Things,
    /// When it began and ended
    pub time: (f64, f64),
    /// The call of the interpreter that it ran in, by its place in the trace
    pub call: u64,
    /// What the script read when it was over
    pub outputs: Vec<F>,
    /// The places of them, one for each
    pub left: Vec<Place>,
    pub constants: HashSet<Id>,
    /// Variables with a list or object that holds something else for another input
    pub unsaid: HashSet<Id>,
    /// Places that hold what the code of the script itself says, `var bits = 0`, and not what was given
    pub said: HashSet<Place>,
    /// Those with an object of the browser that the code names, `Math`
    pub named: HashSet<Place>,
    /// Variables that had something of the program in them before its first instruction began
    pub ahead: Vec<Id>,
    /// The address where it began
    pub entry: f64,
    pub caller: Option<Caller>,
    /// What the call gave that started it, `this` first
    pub values: Option<Vec<Val>>,
    /// How many arguments these are without `this`, if the call shows it. Of the parameters that it left out V8 says
    /// that they are undefined.
    pub brought: Option<usize>,
    /// The lists that V8 made of them: `arguments`, `(...all)`, and copies of these
    pub brought_in: HashSet<u32>,
    /// The number of the newest object at that time
    pub newest: Option<u32>,
    /// Lists and objects of constants that the function of the VM made before its first instruction
    pub made: HashSet<u32>,
    /// The number of the newest object when it began itself
    pub before: Option<u32>,
    /// The lists of the functions around the interpreter, by their numbers
    pub lists: HashMap<u32, Entries>,
    /// The variables of these functions
    pub variables: HashMap<Id, Held>,
    /// What the functions between the call that started it and the interpreter put into places before it
    pub set_up: Vec<(Place, Held)>,
    /// The numbers of which its addresses were made
    pub addressed: HashSet<u32>,
    /// Variables in scopes, with the scope that each was found in
    pub scopes: Vec<(Id, Id)>,
    /// What it returned, and what the call around it gave in the end
    pub gave: Val,
    pub got: Val,
    /// What the script gave when it was over, or the function that the browser called
    pub end: Option<Val>,
}
/// What a function of the script gave that hands out lists and was not followed
#[derive(Clone, Debug)]
pub struct GivenList {
    /// Where the function stands: `function:4:120`
    pub place: Id,
    pub args: Vec<Val>,
    pub list: u32,
}
/// A function that became a handler while the VM ran
#[derive(Clone, Copy, Debug)]
pub struct Made {
    /// Under what it lies in the list of handlers from then on
    pub opcode: Val,
    /// The place of its code
    pub code: Id,
    /// What was given to `new Function()` or to a direct eval, if it was made of a text
    pub text: Option<Id>,
    /// Steps of the script until then
    pub at: f64,
    /// What the script calls the function that did it, as far as that is known
    pub name: Id,
    /// Where: the number of the function, its script and the bytecode
    pub by: (u32, u32, u32),
    /// The instruction that did it: which of all, its opcode and its address
    pub during: (usize, Id, f64),
}
/// An object that shows the bytes of a buffer
#[derive(Clone, Copy, Debug)]
pub struct Shown {
    /// Which buffer, and how many bytes that has, if the script made it with that many
    pub store: u32,
    pub size: Option<f64>,
    pub what: Shows,
    /// Its first byte there
    pub start: Option<f64>,
    pub reach: Reach,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Shows {
    Buffer,
    /// A `DataView`
    Data,
    /// Nothing for a kind that is not known
    Entries(Option<Element>),
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Reach {
    /// As long as its buffer
    ToEnd,
    /// So many numbers, or bytes of a `DataView`
    Count(f64),
    Unknown,
}
/// What else was seen while the VM ran. The printed code tells what it does not know of itself by that.
#[derive(Clone, Debug, Default)]
pub struct Beside {
    /// Opcodes with a sum that was seen with numbers only, though texts can come there
    pub only_added: Vec<Id>,
    /// Methods that changed a list of handlers, and nobody knows how
    pub unfollowed: Vec<Id>,
    /// What wrote something into the program that came in, and nobody knows what
    pub rewritten_by: Vec<Id>,
    /// Calls of functions that are no part of the VM, by their place in the trace
    pub strangers: Vec<u64>,
    /// Values that stood in a place which held another one, and nobody was seen writing them
    pub unseen: Vec<Val>,
    /// Number of an object -> the others that show the same bytes
    pub views: HashMap<u32, Vec<u32>>,
    /// The same objects, and where they lie in their buffer
    pub shown: HashMap<u32, Shown>,
    /// Number of a typed array -> how many entries the script made it with
    pub lengths: HashMap<u32, f64>,
    /// `arguments` of which an entry was written, or a parameter that is another name for one, and its call
    pub shared_arguments: HashMap<u32, u64>,
    /// Texts that became code
    pub evaluated: HashSet<Id>,
    pub made: Vec<Made>,
    pub given_lists: Vec<GivenList>,
    /// The program picked the scope of the interpreter itself out of several.
    pub is_own_picked: bool,
    /// Names that no class of the interpreter has, if an instruction made an object of one
    pub lacks: Option<Vec<Id>>,
    /// The same for those that are no functions
    pub objects_lack: Vec<Id>,
    /// How many instructions there are. Of a very long program not all have formulas.
    pub cut: usize,
    /// Steps of the script, and those of them that were read whole
    pub total: u64,
    pub read: u64,
}
/// The place that picks the code of the next instruction
#[derive(Clone, Debug, Default)]
pub struct Picker {
    /// The number of its function
    pub code: u32,
    /// How often it picked something
    pub count: u64,
    /// How it picks: `table`, `switch`, `compare` or `text`
    pub kind: &'static str,
    /// How many different numbers picked something
    pub opcodes: usize,
    /// How it is named for a person, `switch:12:40`
    pub site: String,
    /// The bytecode that reads the program: where its function begins in the script, and its offset there
    pub fetch: Option<(u32, u32)>,
    /// The other places that look like one, the most used first. They have no others themselves.
    pub others: Vec<Picker>,
}
/// What an object is, as the trace said it when it was seen first
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Kind {
    pub what: Id,
    /// The length of a list, the kind of the numbers of a typed one, the name of a function
    pub about: Id,
}
/// The objects that have a name in formulas
#[derive(Clone, Debug, Default)]
pub struct Things {
    held: HashMap<Id, Val>,
    /// In the order in which they got their names
    pub names: Vec<Id>,
}
impl Things {
    pub fn get(&self, name: Id) -> Option<Val> {
        self.held.get(&name).copied()
    }
    pub fn set(&mut self, name: Id, v: Val) {
        if self.held.insert(name, v).is_none() {
            self.names.push(name);
        }
    }
}
/// How a place of the VM is called
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct StatePlace {
    /// `17.3` for an entry, `c4.2` for a variable that functions share, `0:f3.r4` for a register in run 0
    pub key: Id,
    /// As in the formulas
    pub name: Place,
}
/// What the VM held at every step, also at those that have no formulas
pub struct VmStates {
    pub states: States<StatePlace>,
    pub ids: HashMap<Id, PlaceId>,
    /// The place of each of them in `Lifted::steps`, counted from 1, if it has formulas
    pub with_formulas: Vec<Option<NonZeroU32>>,
    /// The opcodes that are texts. The others are numbers, and written as such.
    pub texts: HashSet<Id>,
    /// As `Lifted::kinds`, of all objects that lay in some place as well
    pub kinds: HashMap<u32, Kind>,
}
impl VmStates {
    pub fn step_of<'l>(&self, lifted: &'l Lifted, n: usize) -> Option<&'l Step> {
        let at = self.with_formulas.get(n).copied().flatten()?;
        lifted.steps.get(at.get() as usize - 1)
    }
}
pub struct Lifted {
    pub runs: Vec<Run>,
    pub steps: Vec<Step>,
    /// Copies of the programs, the newest last
    pub programs: Vec<Copy>,
    /// The objects that are functions with code
    pub code: HashSet<u32>,
    pub arrays: HashSet<u32>,
    /// Objects that are nothing special
    pub plain: HashSet<u32>,
    /// Scopes that one function of the script made more than once
    pub copied: HashSet<u32>,
    /// Functions that the interpreter chose as a handler
    pub handlers: HashSet<u32>,
    /// Objects that lay in a list under a number
    pub listed: HashSet<u32>,
    /// Sorted by their numbers
    pub cuts: Vec<CutText>,
    /// Of all objects that values of it name, and of the functions that were called
    pub kinds: HashMap<u32, Kind>,
    /// Those that a program made as a `Map`, `Set`, `WeakMap` or `WeakSet`
    pub collections: HashMap<u32, Id>,
    /// Number of a program -> the place in the script that makes it anew for each call
    pub sites: HashMap<u32, Id>,
    /// Number of a function -> what it is and where its code is
    pub names: HashMap<u32, Id>,
    /// The same -> its name in formulas, once an instruction has read what is in it
    pub spoken: HashMap<u32, Id>,
    /// Number of an object of the browser -> the name by which the script found it
    pub globals: HashMap<u32, Id>,
    /// Variable of the interpreter -> what its script calls it
    pub variables: HashMap<Id, Id>,
    /// The object that formulas name as the maker of a function -> its text, see core/src/walk/made_functions.rs
    pub makers: HashMap<Id, Id>,
    /// Where a function of the script begins, `4:120` -> where it ends
    pub ends: HashMap<String, usize>,
    pub origins: HashMap<Place, Origin>,
    /// The name of the beginning of an instruction
    pub start: Id,
    /// Its loop runs a few instructions for each call.
    pub is_pausing: bool,
    pub beside: Beside,
    pub before: Before,
    pub picker: Picker,
    /// The loops that are the one of the interpreter: the number of a function, and its first bytecode
    pub heads: Vec<(u32, u32)>,
    /// Nothing if somebody else than the lift made this
    pub states: Option<VmStates>,
}
impl Lifted {
    /// The steps of a run and of the runs that began while it ran, in the order in which they ran: a program can call
    /// one of its own functions, and that is a run as well.
    pub fn steps_during(&self, run: usize) -> Vec<&Step> {
        let (from, until) = self.runs[run].time;
        let is_in = |step: &&Step| step.run == run || crate::repairs::are_on() && step.at >= from && step.at <= until;
        let mut steps: Vec<&Step> = self.steps.iter().filter(is_in).collect();
        steps.sort_by(|a, b| a.at.total_cmp(&b.at));
        steps
    }
    /// All values of the recording in it
    pub fn values(&self, see: &mut impl FnMut(Val)) {
        for run in &self.runs {
            see(run.memory);
            run.handlers.iter().for_each(|v| see(*v));
            run.things.held.values().for_each(|v| see(*v));
            run.values.iter().flatten().for_each(|v| see(*v));
            run.caller.iter().filter_map(|caller| caller.callee).for_each(&mut *see);
            let entries = run.lists.values().flat_map(|list| &list.entries).flatten();
            let set_up = run.set_up.iter().map(|(_, held)| held);
            entries.chain(run.variables.values()).chain(set_up).for_each(|held| see(held.v));
        }
        for step in &self.steps {
            see(step.opcode);
            for s in &step.stretches {
                s.gave.iter().flat_map(|call| [Some(call.v), call.key]).flatten().for_each(&mut *see);
                s.written.iter().chain(&s.reads).chain(&s.began).chain(&s.aside).for_each(|(_, v)| see(*v));
                s.known.iter().for_each(|(_, v)| see(*v));
            }
        }
    }
}
/// `Object.is`, for values that are settled: equal texts can have several numbers before that.
pub fn is_it(a: Val, b: Val) -> bool {
    match (a, b) {
        (Val::Number(a), Val::Number(b)) => a.to_bits() == b.to_bits() || (a.is_nan() && b.is_nan()),
        (Val::Bool(a), Val::Bool(b)) => a == b,
        (Val::BigInt(a), Val::BigInt(b)) => a == b,
        (Val::Text(a), Val::Text(b)) | (Val::Object(a), Val::Object(b)) => a == b,
        (Val::Cut(a), Val::Cut(b)) | (Val::Thing(a), Val::Thing(b)) => a == b,
        _ => std::mem::discriminant(&a) == std::mem::discriminant(&b),
    }
}
