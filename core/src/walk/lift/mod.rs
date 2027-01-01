//! From a recording to the instructions of the VM that ran in it: The eyes of a walk see where an instruction begins,
//! and what each one did becomes formulas.
//!
//! `order.rs` has the maps that keep their order, `formulas.rs` how a value becomes a formula, `close.rs` how a stretch
//! ends, `select.rs` how an instruction begins, `writes.rs` what is written and what a call sees of it, `eyes.rs` what
//! is heard of the walk, and `passes.rs` the two walks that a lift needs.

mod around;
mod close;
mod eyes;
mod formulas;
mod order;
pub(super) mod passes;
mod select;
mod states;
mod writes;

use super::before_run::{BeforeRun, Spot};
use super::book::Book;
use super::code_literals::CodeLiterals;
use super::counted::Counted;
use super::cutting::{EachStep, Handlers, Site};
use super::ends::ListEnds;
use super::from_input::FromInput;
use super::given::{Given, Source};
use super::kept::{KeptByInstruction, KeptFormulas, Rewritten};
use super::made_functions::MadeFunctions;
use super::moved::CopiedLists;
use super::names::{is_index, is_kept, Names, Pieces, PlaceName, Program, Unit};
use super::node::{N, NONE};
use super::place::{Holder, Key, Place, PIECES};
use super::scope_copies::ScopeCopies;
use super::remembered::Lists;
use super::state::{Called, State};
use super::unproven::UnprovenNumbers;
use super::values_before::{Name as ValueName, ValuesBefore};
use super::views::ViewsOfBytes;
use super::words::Word;
use crate::fault::Fault;
use crate::formula::{Formulas, F};
use crate::lifted::{self, Beside, Id, Origin, Seen, Things};
use crate::value::Val;
use formulas::{Home, Sizes};
use order::InOrder;
use std::collections::{HashMap, HashSet};
use std::num::NonZeroU32;
use std::rc::Rc;

/// A place that an instruction read or wrote
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum At {
    Variable(PlaceName),
    Cell(Place),
    /// A name that nobody knows, such as `object[[]]`
    Unnamed(Holder, Word),
    /// A name that a `with` looked up
    With(Word),
}

/// What the first walk finds out and the second one needs
#[derive(Default)]
pub struct About {
    pub names: Names,
    pub handlers: Handlers,
    /// Variables that an instruction put a function into
    pub chosen: HashSet<Spot>,
    pub literals: CodeLiterals,
    /// Places in the code where `at` got a position that an input is in
    pub with_input: HashSet<Site>,
    /// Those where a name of the program led to one of its getters or setters
    pub accesses: HashSet<Site>,
    /// Those that handlers make and that the program calls
    pub functions: MadeFunctions,
    /// What was set up before the first run
    pub before: BeforeRun,
    pub rewritten: Rewritten,
    pub each_step: EachStep<Head>,
    /// Where something that came in decided what the program is from then on
    pub rewriting: HashSet<Site>,
    /// Functions that were called, by the place of their code
    pub ran: HashSet<String>,
    /// Where pieces of a program come from
    pub pieces: Pieces,
    pub counters: Vec<Option<PlaceName>>,
    pub factors: Vec<f64>,
    pub copies: ScopeCopies,
    /// Places in the code that count up something which another input makes a text
    pub as_texts: HashSet<Site>,
    pub moving: Moving,
    pub is_apart: bool,
    /// Iterators of lists that the program itself goes on with
    pub iterating: HashSet<Holder>,
}
/// Whether each call of the program has its position in another place of a list
#[derive(Clone, Copy, PartialEq, Eq, Default)]
pub enum Moving {
    #[default]
    No,
    Yes,
    /// Each gets new memory: `memory = []; memory[4] = address`. Then the entry is always the same.
    Fresh,
}
/// A loop inside of an instruction, and the calls that led to it from the function with the loop of the interpreter
pub type Head = (Site, Rc<[Site]>);

/// What picks the code of an instruction
pub struct Chosen {
    pub places: HashSet<(super::dispatch::Kind, Site)>,
    /// See `Dispatch`
    pub checks: Vec<Site>,
    pub paths: Vec<Rc<[u32]>>,
    pub heads: Vec<Site>,
    pub is_kept: bool,
    pub is_pausing: bool,
    pub memories: Option<Rc<Lists>>,
    pub picker: crate::lifted::Picker,
    pub by_call: Option<ByCall>,
}
/// A call that runs the handlers. The function that it calls is the opcode, and the address is what lies in the place
/// that was found to tell it.
pub struct ByCall {
    pub site: Site,
    pub position: Position,
    pub program: Holder,
    /// Number of a function -> its name, if each run has functions of its own
    pub names: Option<HashMap<Holder, u32>>,
}
#[derive(Clone, Copy)]
pub enum Position {
    Register(u32),
    /// The entry of the object with this number, or of the one of this kind that got such an entry last
    Entry(Option<Holder>, Word, Val),
}
/// What is known of such a call while a walk goes on
#[derive(Default)]
struct Moved {
    opcodes: HashMap<u32, u32>, // Number or name of a function -> the number that stands for it
    has_stayed: bool,
    joined: usize, // Handlers that ran as a part of the instruction before them
    holder: Option<Holder>, // The object that holds the position now
    position: Option<N>,    // As the last instruction found it
}

/// Something that was asked: `outcome` is what came out
#[derive(Clone, Copy)]
struct Asked {
    node: N,
    outcome: bool,
    mark: Mark,
}
/// What it adds to the name of the way
#[derive(Clone, Copy)]
enum Mark {
    Branch(Site),
    Threw(Site),
    Case(Site, Val),
    Is(Site, Val),
    IsThere(Site),
    Empty,
}
#[derive(Clone, Copy)]
struct Write {
    node: N,
    target: Option<[N; 2]>,
    v: Val,
    since: usize, // How many calls were made before
    turn: usize,  // Which write into an object it is, from 1 on: two of them can have the same target
    looks: usize,
    is_handler: bool,
    is_seen: Seen,
}
impl Write {
    fn new(node: N, target: Option<[N; 2]>, v: Val, since: usize) -> Self {
        Write { node, target, v, since, turn: 0, looks: 0, is_handler: false, is_seen: Seen::No }
    }
}
/// A read of a list that was written before in this stretch: did it read what was written?
#[derive(Clone, Copy)]
struct Meeting {
    read: N,
    written: N,
    is_over: bool,
    is_write: bool,
}
/// A call without effects that was given a list or an object
#[derive(Clone, Copy)]
struct Look {
    node: N,
    since: usize,
}
/// What was read behind a call that wrote into the list, or looked at in front of one
struct Late {
    node: N,
    since: usize,
    at: u32,
    /// The targets written until then
    written: HashSet<usize>, // Turns of the writes that were there before
    /// It is a step also if only a question needs it.
    is_asked: bool,
}
/// One stretch between two cuts while it runs
#[derive(Default)]
struct Stretch {
    at: Option<Head>,  // Nothing for the beginning of the instruction
    here: Option<f64>, // The program counter when this began, for loops
    same_as: HashMap<PlaceName, N>, // Register -> the variable of the interpreter whose object it holds
    conditions: Vec<Asked>,
    writes: InOrder<At, Write>,
    turns: usize,
    ends: ListEnds, // What it puts at the end of a list and takes away again
    meetings: Vec<Meeting>,
    calls: Vec<N>,
    looks: Vec<Look>,
    as_steps: HashSet<N>,  // Those that count as calls all the same, see looked_at()
    as_first: HashSet<N>,  // Those of them that saw everything as it was when the stretch began
    seen: Vec<(At, Write)>, // What such a call saw in a place that was written again behind it
    makes: Vec<N>,         // Functions that were put into the list of handlers
    aside: Vec<(Place, Val, bool)>, // What functions of others wrote, and whether the code says it
    shortest: HashMap<Holder, f64>, // How long a list was when it was shortest, if anything took entries off
    shorter: InOrder<Holder, [f64; 2]>, // The same for one that was made shorter, and how long it was before
    changed: states::Changed,           // What a function of the language changed, for the states
    unnamed: HashSet<Holder>, // Objects that it wrote to under a name that nobody knows
    known: HashMap<F, Val>,
    reads: InOrder<At, Val>,
    asked: HashMap<Holder, Option<f64>>, // A list that something was read from -> how long it was then
    shifted: HashMap<Holder, N>,         // Lists that a call wrote into -> the last such call
    late: Vec<Late>,
    parents: Vec<usize>, // Runs of another program that a call in it began
    moves: HashSet<N>,   // These calls
    began: Option<InOrder<At, Val>>, // What lists held that a built-in function got, before it moved what lies in them
    moved: N,            // What it put into the program counter last
}
impl Stretch {
    fn new(at: Option<Head>, here: Option<f64>, same_as: HashMap<PlaceName, N>) -> Self {
        Stretch { at, here, same_as, moved: NONE, ..Stretch::default() }
    }
}
struct Step {
    read: N,
    pc: f64,
    opcode: Opcode,
    n: usize, // Among all, also those without formulas
    out: lifted::Step,
    stretches: Vec<lifted::Stretch>, // Of `out`, until it is over
}
/// An opcode, as its number, its text or its object
type Opcode = Id;
/// Whose objects an instruction makes
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Class {
    Of(Holder),
    Unknown,
    Function,
}
/// What stays known when a stretch ends
enum Rule {
    /// The number that picked the instruction
    Node(N),
    Instruction(Box<KeptByInstruction>),
}

struct Run {
    memory: Val,
    kept: super::kept::Run,
    is_child: bool,
    parent: Option<Parent>,
    frame: u64,
    entry: f64,
    home: Option<Place>, // Where the first position lay, if that was in a list
    from: u64,
    until: Option<u64>,
    values: Option<Vec<Val>>,
    brought: Option<usize>,
    newest: Option<Holder>,
    made: Vec<Holder>,
    before: Holder,
    scopes: InOrder<PlaceName, Holder>,
    things: Things,
    written: HashSet<At>,
    outputs: InOrder<At, F>,
    lengths: HashMap<Holder, u32>, // How often a length was read afterwards for something else than an entry
    unsaid: Vec<ValueName>,
    said: Vec<ValueName>,
    constants: Vec<ValueName>,
    named: Vec<ValueName>,
    ahead: Vec<ValueName>,
    gave: Val,
    got: Val,
    end: Option<Val>,
    calls: Vec<PlaceName>, // Where the position of each caller lies, for a program that calls itself
    position: Option<(At, [F; 2])>,
    handlers: Val, // What the last handler was taken out of
    looks: usize, // Entries of lists that were looked at
    wholes: HashSet<Holder>,
    homes: InOrder<Place, u64>,     // How often the position was read there, from the first pass
    positions: InOrder<Place, u64>, // The same without an entry that is never another one
    fetches: u64,
    counters: Vec<Counted>,
    began: Option<(Option<u64>, u32)>, // The call around it and the function of its loop, from the first pass
    goes_on: Option<Vec<Site>>,
    around: around::Around,
}
struct Parent {
    run: usize,
    step: usize,
    stretch: usize,
    call: usize,
    callee: Val,
    through: Option<(Id, usize)>,
}
/// A run that stands still because one of its instructions started the interpreter again
struct Waiting {
    run: usize,
    step: Step,
    stretch: Stretch,
    opcode_node: N,
    handler: Val,
    counter: Option<f64>,
    keyed: Option<Counted>,
    rule: u32,
    left: Vec<u64>, // The functions from where the VM was left up to the loop of the run inside
}
/// What the function that started the last run did since then, only in the first look
struct SinceEnd {
    run: usize,
    heads: Vec<Site>,
    is_busy: bool,
}

pub struct Lift<'r> {
    is_first: bool,
    about: &'r mut About,
    chosen: &'r Chosen,
    /// Steps behind the first ones of this number have no formulas.
    most_formulas: usize,

    all: Formulas,
    ids: HashMap<Word, Id>,
    register_ids: HashMap<(u32, u32), Id>,
    name_ids: HashMap<PlaceName, Id>,
    texts: HashMap<u32, Id>,
    sizes: Sizes,

    steps: Vec<lifted::Step>,
    forms: lifted::Forms, // Of their stretches
    step_at: Vec<Option<NonZeroU32>>, // Number of a step among all -> its place in these, counted from 1
    runs: Vec<Run>,
    added: Vec<Opcode>, // Opcodes by what their sums of unproven parts gave
    joined: HashSet<Opcode>,
    beside: Beside,
    lacks: InOrder<Class, InOrder<Id, ()>>, // What the classes of the interpreter were seen not to have
    class_of: HashMap<Holder, Class>,   // Of each object that an instruction made
    started: HashMap<u64, usize>,       // A call that left the VM -> the run that began in it
    run: Option<usize>,
    step: Option<Step>,
    stretch: Option<Stretch>,
    waiting: Vec<Waiting>,
    opcode_node: N,
    handler: Val, // The function that the last selection picked
    table: Val,   // The list that it came from
    tables: HashSet<Holder>,
    ended: Option<usize>, // The last run that is over
    since_end: Option<SinceEnd>,
    counter: Option<f64>,   // The address that the program counter stands for now
    upcoming: Option<f64>,  // The same for a run that has not begun yet
    keyed: Option<Counted>, // What the address of this instruction was counted from
    written: N,             // What the program counter got last
    total: usize,           // Steps so far
    has_formulas: bool,
    leaving: Val, // The function that a call led to, out of the VM
    through: Option<(Id, usize)>,
    outside: ValuesBefore,
    passed_on: Book<()>, // Values that a function was called with, and what was calculated from them
    copied: CopiedLists,
    began: InOrder<Place, Option<Origin>>, // Cell that got its first value beside the VM
    worked_out: HashSet<Place>, // Variables in a scope that hold what the code calculated from no argument
    listed: Vec<Holder>, // Objects that were put into a list, before the VM began as well
    is_listed: HashSet<Holder>,
    inside: HashMap<Holder, Vec<Holder>>, // The objects that were ever put into one
    part_of: Rc<HashMap<Holder, Program>>, // A list that is a piece of a program
    /// Objects that something was put into which another input or visit changes, and the call that it was given to
    unsaid: HashMap<Holder, Source>,
    made_before: HashSet<Holder>, // Objects that a call made before the first step: what is in them is known
    unsaid_functions: HashMap<String, Source>, // By what a function says it is: those that give something else then
    made_in: HashMap<Holder, u64>, // Lists and objects of constants, and the call of a function that made each
    unproven: UnprovenNumbers,
    incoming: FromInput,
    units: Book<Unit>,
    kept: KeptFormulas,
    rules: HashMap<u32, Rule>, // By the number that the state has of each
    last_rule: u32,
    inputs: Given<'r>,
    held: HashMap<PlaceName, f64>, // The last number in a place of a list, for runs whose position moves in one
    globals: InOrder<Holder, Key>, // An object -> its name, if the script found it by that name
    homes: HashMap<Holder, Home>,
    page: Val,
    fixed_lengths: Notes, // Reads of a length that is the same for every input
    unclear: Notes,       // Reads of what an instruction may have written itself, under a name nobody knows
    taken_away: Notes,    // What a step read behind the end of a list that it had made shorter
    finders: HashSet<Holder>, // Regular expressions that read the program
    views: ViewsOfBytes,
    versions: HashMap<Opcode, Vec<u32>>, // What the handlers of an opcode did, each other one once
    contents: HashMap<String, u32>,     // Place of a function in the script -> what it does
    works: HashMap<Vec<u8>, u32>,       // The same bytecode has the same number
    numbers: HashMap<u32, usize>,       // What a handler does -> its number in the lift
    placed: HashMap<Place, Val>,        // Place -> the function that was written there last
    aside_before: HashMap<u64, usize>, // Call that left the VM -> how much of the stretch others had written by then
    of_handlers: HashSet<Holder>, // Functions that instructions made, in the first pass
    rounds: HashMap<u64, (Rc<Called>, i64)>, // Function -> its call that runs, and how often that called back
    asks_aside: bool, // Whether such a call has asked something that its code does not say
    same_as: HashMap<PlaceName, N>,
    selections: select::Selections,
    lists_of: HashMap<u64, Vec<(Val, bool)>>, // The lists that each call made, and whether they hold what it was given
    walked_in: Book<usize>, // A node that an address was made of -> the run
    moved: Moved,
    holding: Option<Box<states::Holding>>, // What the VM held at every step, in the second pass
    /// What went wrong while a hook ran
    pub fault: Option<Fault>,
}
/// A set of nodes
#[derive(Default)]
struct Notes(Book<()>);
impl Notes {
    fn has(&self, n: N) -> bool {
        self.0.get(n).is_some()
    }
    fn add(&mut self, n: N) {
        self.0.set(n, ());
    }
}

impl Lift<'_> {
    fn run(&self) -> &Run {
        &self.runs[self.run.expect("only asked while an instruction runs")]
    }
    fn run_mut(&mut self) -> &mut Run {
        &mut self.runs[self.run.expect("only asked while an instruction runs")]
    }
    fn stretch(&self) -> &Stretch {
        self.stretch.as_ref().expect("only asked while an instruction runs")
    }
    fn stretch_mut(&mut self) -> &mut Stretch {
        self.stretch.as_mut().expect("only asked while an instruction runs")
    }
    fn step(&self) -> &Step {
        self.step.as_ref().expect("only asked while an instruction runs")
    }
    fn by(&self) -> f64 {
        self.run().kept.by
    }
    /// The place of an entry of the program
    fn cell_in(&self, s: &mut State, program: Program, address: f64, cell: Place) -> At {
        match (program, s.key(Val::Number(address))) {
            (Program::Pieces(n), Some(key)) => At::Cell(Place::new(PIECES + n, key)),
            _ => At::Cell(cell),
        }
    }
    /// Whether an entry lies where the instruction took another one off, with a built-in function as well: what is
    /// there now was moved or put there since.
    fn was_taken(&self, holder: Option<Holder>, key: Val) -> bool {
        let (Some(id), Val::Number(key)) = (holder, key) else { return false };
        self.stretch().shortest.get(&id).is_some_and(|length| key >= *length)
    }
}
