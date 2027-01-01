//! One function of a program: from what the runs that began at one address did to blocks whose places have names. The
//! same as functionOf() in src/decompile.js.

use super::blocks::{block_to, blocks_of};
use super::frame_start::{Constants, FrameStart};
use super::lines::{lines_of, locals_of, Line};
use super::listing::{formulas_in, listing, with_objects, Row};
use super::names::{names_for, needs_of, About as NamesAbout, Names, Naming, Need};
use super::others::{names_at_start, places_in, Others};
use super::own::own_lists;
use super::printer::function_name;
use super::turns::Helpers;
use super::written::written_of;
use crate::before::Before;
use crate::explain::Explained;
use crate::flow::carried::reached;
use crate::flow::frames::{open_frames, Address, Makes, Opened};
use crate::flow::order::{join, reachable};
use crate::flow::places::Places;
use crate::flow::pops::refills;
use crate::flow::settled::{settle, written_in};
use crate::flow::{Block, End, Function, Id, Last};
use crate::formula::kind::Kind;
use crate::formula::text::NoNames;
use crate::formula::{Formulas, Item, F};
use crate::instructions::beginning::Beginning;
use crate::instructions::block::{About, Go, Written};
use crate::instructions::fixed::id_of;
use crate::instructions::functions::address_lists;
use crate::instructions::guests::AllGuests;
use crate::instructions::said::{Elsewhere, ProgramSays, Taken, Targets};
use crate::instructions::scopes::name_scopes;
use crate::instructions::{instructions_of, Instructions, Node, NodeId};
use crate::lifted::Lifted;
use crate::value::{number_of_text, Val};
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

/// Of a program whose calls are followed
const MOST_BLOCKS: usize = 5000;

/// A function of a program
pub struct Part {
    /// Its number among the functions of the recording
    pub guest: usize,
    pub name: String,
    pub runs: Vec<usize>,
    /// What each of its runs found
    pub starts: Vec<Beginning>,
    /// A variable that was made of a place -> that place
    pub begins: HashMap<Id, F>,
    /// Variables that were taken for keys of the program and left out
    pub keys: Vec<F>,
    /// Places with which only the interpreter finds its memory
    pub addresses: Vec<Address>,
    pub names: Names,
    /// The first one is what runs first.
    pub functions: Vec<Function>,
    /// Those of them that have parameters
    pub takes: HashMap<Id, Vec<F>>,
    /// Addresses that no step reached
    pub missing: Vec<Id>,
    /// What was taken for true. The checks that were left out have no place.
    pub taken: Taken,
    /// A check of the interpreter that never failed -> the addresses where it stands
    pub left_out: Vec<(String, Vec<f64>)>,
    pub needs: Vec<Need>,
    instructions: Vec<Written>,
    nodes: HashMap<NodeId, Node>,
}
/// What is the same for all functions of a program
pub struct Whole<'a> {
    pub lifted: &'a Lifted,
    pub guests: &'a AllGuests<'a>,
    pub elsewhere: &'a [Elsewhere<'a>],
}

fn written(all: &mut Formulas, f: F) -> String {
    all.text(f, &NoNames).unwrap_or_default()
}
/// The checks that are left out
struct LeftOut<'a> {
    taken: &'a mut Taken,
    all: Vec<(String, Vec<f64>)>,
}
impl LeftOut<'_> {
    fn add(&mut self, check: String, pc: f64, is_sure: bool) {
        if !self.taken.assumed.iter().any(|(one, _)| *one == check) {
            self.taken.assumed.push((check.clone(), String::new()));
        }
        if !is_sure {
            self.taken.rests_on(check.clone());
        }
        let Some((_, places)) = self.all.iter_mut().find(|(one, _)| *one == check) else {
            self.all.push((check, vec![pc]));
            return;
        };
        if !places.contains(&pc) {
            places.push(pc);
        }
    }
}

/// Other views of the same bytes: what is written to one of them is read through another.
struct Views<'a> {
    lifted: &'a Lifted,
    starts: RefCell<Vec<Beginning>>,
    known: RefCell<HashMap<F, Rc<View>>>,
}
struct View {
    ids: Vec<u32>,
    others: HashSet<u32>,
}
impl<'a> Views<'a> {
    fn of(lifted: &'a Lifted, starts: &[Beginning]) -> Option<Rc<Self>> {
        let is_any = !lifted.beside.views.is_empty();
        is_any.then(|| Rc::new(Self { lifted, starts: RefCell::new(starts.to_vec()), known: RefCell::default() }))
    }
    fn about(&self, all: &mut Formulas, list: F) -> Rc<View> {
        if let Some(known) = self.known.borrow().get(&list) {
            return known.clone();
        }
        let starts = self.starts.borrow();
        let ids: Vec<u32> =
            starts.iter().filter_map(|start| start.value(all, self.lifted, list).and_then(id_of)).collect();
        let others = ids.iter().filter_map(|id| self.lifted.beside.views.get(id)).flatten().copied().collect();
        let view = Rc::new(View { ids, others });
        self.known.borrow_mut().insert(list, view.clone());
        view
    }
    fn show_same(&self, all: &mut Formulas, a: F, b: F) -> bool {
        let others = &self.about(all, a).others;
        !others.is_empty() && self.about(all, b).ids.iter().any(|id| others.contains(id))
    }
}

/// Whether other runs of the same call use what is in this list
fn is_shared(all: &mut Formulas, whole: &Whole, starts: &[Beginning], list: F) -> bool {
    starts.iter().any(|start| {
        let v = start.value(all, whole.lifted, list);
        v.is_some_and(|v| whole.guests.is_shared(v, start.run))
    })
}
/// The tops of stacks that are the same number each time an instruction runs. Only such a stack can be written as
/// variables.
fn fixed_tops(all: &mut Formulas, whole: &Whole, made: &Instructions) -> Vec<F> {
    let is_same = |n: &Node, p: F| n.pointers.iter().any(|(f, v)| *f == p && v.len() == 1 && v[0].is_some());
    let mut fixed = Vec::new();
    for p in &made.pointers {
        let is_others = match (all.cell(*p), all.item(*p, 0)) {
            (Some((list, _)), _) => is_shared(all, whole, &made.fixed.starts, list),
            (None, Some(Item::Value(Val::Text(name)))) => whole.guests.shared.contains(&name),
            _ => false,
        };
        if !is_others && made.nodes.values().all(|n| is_same(n, *p)) {
            fixed.push(*p);
        }
    }
    fixed
}
/// The lists that only the interpreter uses, always at places that are known
fn only_own(
    all: &mut Formulas,
    whole: &Whole,
    made: &mut Instructions,
    written: &[Written],
    (others, is_out, views): (&Others, &dyn Fn(&mut Formulas, &Instructions, F) -> bool, Option<&Views>),
) -> HashSet<F> {
    let mut own = own_lists(all, written);
    for list in own.iter().copied().collect::<Vec<_>>() {
        let is_open = is_shared(all, whole, &made.fixed.starts, list)
            || !others.has_one_name(all, &mut made.fixed, list)
            || is_out(all, made, list)
            || made.fixed.starts.iter().any(|start| {
                let id = start.value(all, whole.lifted, list).and_then(id_of);
                id.is_some_and(|id| whole.lifted.beside.shared_arguments.contains_key(&id))
            })
            || views.is_some_and(|views| !views.about(all, list).others.is_empty());
        if is_open {
            own.remove(&list);
        }
    }
    own
}

/// Every function of the interpreter's own calls has copies of the blocks that it can reach.
struct Bodies {
    blocks: HashMap<Id, Block>,
    next_id: u32,
}
impl Bodies {
    /// The blocks that can be reached from one of them without calling anything
    fn from(&mut self, from: Id) -> Vec<Block> {
        let (mut seen, mut todo, mut out) = (HashSet::new(), vec![from], Vec::new());
        while let Some(id) = todo.pop() {
            let Some(b) = self.blocks.get(&id).filter(|_| seen.insert(id)) else { continue };
            todo.extend(b.end.lasts().into_iter().filter_map(|last| last.go));
            let mut b = b.clone();
            for s in &mut b.body {
                self.next_id += 1;
                s.id = self.next_id;
            }
            out.push(b);
        }
        out
    }
    fn functions(&mut self, main: Id, entry: Id) -> Vec<Function> {
        let mut functions = vec![Function { id: main, entry, blocks: self.from(entry) }];
        let mut n = 0;
        while let Some(one) = functions.get(n) {
            n += 1;
            let runs: Vec<Id> = one.blocks.iter().flat_map(|b| &b.body).filter_map(|s| s.runs).collect();
            for id in runs {
                if !functions.iter().any(|one| one.id == id) {
                    functions.push(Function { id, entry: id, blocks: self.from(id) });
                }
            }
        }
        functions
    }
}
/// The addresses that blocks go to and no step reached
fn missing_in(blocks: &[Block]) -> Vec<Id> {
    let there: HashSet<Id> = blocks.iter().map(|b| b.id).collect();
    let mut missing = Vec::new();
    for go in blocks.iter().flat_map(|b| b.end.lasts()).filter_map(|last| last.go) {
        if !there.contains(&go) && !missing.contains(&go) {
            missing.push(go);
        }
    }
    missing
}
fn never_ran(all: &mut Formulas, id: Id) -> Block {
    let name = all.written(id);
    let end = End::Last(Last { stop: Some(format!("never ran: {name}")), ..Last::default() });
    Block { id, pc: number_of_text(&name), body: Vec::new(), end }
}

fn formulas_of(functions: &[Function]) -> Vec<F> {
    let mut out = Vec::new();
    for b in functions.iter().flat_map(|one| &one.blocks) {
        out.extend(b.body.iter().flat_map(|s| [Some(s.f), Some(s.to), s.flag]).flatten());
        out.extend(b.end.formulas());
    }
    out
}
/// What the functions of a program use that is not only their own
fn shared_formulas(
    all: &mut Formulas,
    functions: &[Function],
    takes: &HashMap<Id, Vec<F>>,
    shared: &HashSet<Id>,
) -> Vec<F> {
    let nothing = all.number(0.0);
    let mut out = Vec::new();
    for one in functions {
        let formulas = formulas_of(std::slice::from_ref(one));
        let Some(takes) = takes.get(&one.id) else {
            out.extend(formulas);
            continue;
        };
        let own: HashSet<F> = locals_of(all, &one.blocks, takes, shared).into_iter().chain(takes.clone()).collect();
        for f in formulas {
            out.push(all.change(f, |_, g| if own.contains(&g) { nothing } else { g }));
        }
    }
    out
}

/// The blocks of one function while they get shorter
struct Shorter<'a, 'b> {
    places: Places<'a>,
    functions: Vec<Function>,
    takes: HashMap<Id, Vec<F>>,
    main: Id,
    next_id: u32,
    /// The places that are read before they are written
    live: Vec<F>,
    made: &'b Instructions<'b>,
}
impl Shorter<'_, '_> {
    fn shorten(&mut self) {
        let next_id = &mut self.next_id;
        self.live = self.places.shortest(&mut self.functions, self.main, &self.takes, &mut || {
            *next_id += 1;
            *next_id
        });
    }
    /// What always goes one way since numbers stand in it is left out.
    fn carry(&mut self, says: &mut ProgramSays, first: &HashMap<Id, Val>) {
        loop {
            let mut is_changed = false;
            for one in &mut self.functions {
                let first = if one.id == self.main { first.clone() } else { HashMap::new() };
                if self.places.carry_numbers(&mut one.blocks, one.entry, says, first) {
                    one.blocks = join(reached(std::mem::take(&mut one.blocks), one.entry), one.entry);
                    is_changed = true;
                }
            }
            if !is_changed {
                return;
            }
            self.shorten();
        }
    }
    /// Takes out the questions whether Math.imul is there. `lifted`: of the program
    fn ask_no_methods(&mut self, lifted: &Lifted, left_out: &mut LeftOut) {
        let written_to = written_in(&self.functions);
        let start = &self.made.fixed.starts[0];
        let mut is_text = |all: &mut Formulas, f: F| {
            matches!(all.value(f), Some(Item::Value(Val::Text(_))))
                || all.is(f, Kind::TEXT)
                || all.is(f, Kind::VAR)
                    && !written_to.contains(&f)
                    && matches!(start.value(all, lifted, f), Some(Val::Text(_)))
        };
        let mut leave = |all: &mut Formulas, f: F, pc: f64| {
            let check = format!("{} is there", written(all, f));
            left_out.add(check, pc, true);
        };
        let mut is_found = false;
        for one in &mut self.functions {
            if self.places.without_known_methods(&mut one.blocks, &mut is_text, &mut leave) {
                one.blocks = join(reachable(std::mem::take(&mut one.blocks), one.entry), one.entry);
                is_found = true;
            }
        }
        if is_found {
            self.shorten();
        }
    }
    fn join_letters(&mut self, evaluated: &HashSet<Id>) {
        let (main, takes, next_id) = (self.main, &self.takes, &mut self.next_id);
        let mut shorten = |places: &mut Places, functions: &mut [Function]| {
            places.shortest(functions, main, takes, &mut || {
                *next_id += 1;
                *next_id
            })
        };
        let live = std::mem::take(&mut self.live);
        self.live = self.places.join_letters(&mut self.functions, live, evaluated, &mut shorten);
    }
    fn run_loops(&mut self) {
        for n in 0..self.functions.len() {
            let next_id = &mut self.next_id;
            let one = &mut self.functions[n];
            let is_found = self.places.run_loops(&mut one.blocks, &mut || {
                *next_id += 1;
                *next_id
            });
            if is_found {
                one.blocks = join(reached(std::mem::take(&mut one.blocks), one.entry), one.entry);
                self.shorten();
            }
        }
    }
    /// `keeps`: gets the lists that others can have as well
    fn refill(&mut self, helpers: &mut Helpers) -> Vec<F> {
        let (own, next_id) = (&self.places.own, &mut self.next_id);
        let mut kept = Vec::new();
        for b in self.functions.iter_mut().flat_map(|one| &mut one.blocks) {
            b.body = refills(
                self.places.all,
                &b.body,
                &mut |all| helpers.make(all),
                &mut || {
                    *next_id += 1;
                    *next_id
                },
                &mut |list| kept.extend((!own.contains(&list)).then_some(list)),
            );
        }
        kept
    }
}

/// `guest`: the number of the function. `is_main`: it is the one that was asked for, and not one that it calls.
pub fn function_of(
    all: &mut Formulas,
    whole: &Whole,
    explained: &Explained,
    (guest, is_main): (usize, bool),
    naming: &mut Naming,
    before: &mut Before,
) -> Part {
    let Whole { lifted, guests, elsewhere } = *whole;
    let runs = guests.all[guest].runs.clone();
    let seen = guests.seen_from(all, runs[0]);
    let lists = address_lists(all, explained);
    let mut made = instructions_of(all, lifted, explained, &runs);
    let views = Views::of(lifted, &made.fixed.starts);
    let fixed = fixed_tops(all, whole, &made);
    let operands = &Rc::clone(&made.operands);
    let functions = made.functions(all, &lifted.steps, operands);
    let lists = if functions.is_some() { lists } else { HashSet::new() };
    let mut taken = Taken::default();
    // A place that holds other things as well can be written over, and then a return goes somewhere else.
    for f in functions.iter().flat_map(|one| &one.from).filter(|f| !lists.contains(f)) {
        taken.rests_on(format!("an address to go back to left alone in {}", written(all, *f)));
    }
    let shared = &lifted.beside.shared_arguments;
    let mut inner = runs.iter().map(|run| &lifted.runs[*run]).filter(|run| run.caller.is_some());
    if inner.any(|run| shared.values().any(|call| *call == run.call)) {
        // An entry is the same as a parameter only if the call brought one. The script starts its program in one way.
        taken.rests_on("each call bringing as many parameters as the recorded ones, which share `arguments`".into());
    }
    let outputs = &lifted.runs[runs[0]].outputs;
    let about = About { operands, fixed: &fixed, functions: functions.as_ref(), lists: &lists, guests: &seen, outputs };
    let mut instructions = written_of(all, lifted, &mut made, &about);
    let mut left_out = LeftOut { taken: &mut taken, all: Vec::new() };
    for one in instructions.iter().flat_map(|b| &b.left_out) {
        let check = written(all, one.f);
        left_out.add(if one.answer { check } else { format!("!({check})") }, one.pc, one.is_sure);
    }
    let left_out = left_out.all;
    let scopes = name_scopes(all, &mut instructions, &mut made.fixed);
    if scopes.as_ref().is_some_and(|scopes| !scopes.is_sure()) {
        taken.rests_on("nothing else changes the variables of the closures".into());
    }
    let named = places_in(all, &instructions);
    let objects = names_at_start(all, &named, &made.fixed);
    let others = Others::of(all, &named, &made.fixed, &objects);
    let is_out = |all: &mut Formulas, made: &Instructions, list: F| {
        scopes.as_ref().is_some_and(|scopes| scopes.is_out(all, &made.fixed, list))
    };
    let own = only_own(all, whole, &mut made, &instructions, (&others, &is_out, views.as_deref()));
    let main = all.word("main");
    let entry = made.visits.first().map(|visit| NodeId { spot: visit.spot, at: lifted.start });
    let entry = entry.map_or(main, |node| block_to(all, lifted.start, &Go::Node(node)));

    let seen_by = views.clone();
    let shows_same = move |all: &mut Formulas, a: F, b: F| seen_by.as_ref().is_some_and(|v| v.show_same(all, a, b));
    let mut places = Places::new(all, own, guests.shared.clone(), Box::new(shows_same));
    for names in objects.values().filter(|names| names.len() > 1) {
        let variables: Vec<F> = names.iter().copied().filter(|f| places.all.is(*f, Kind::VAR)).collect();
        places.moving.extend(variables);
    }
    let mut helpers = Helpers { next: Some(0) };
    let opcodes: HashMap<NodeId, Val> = made.nodes.iter().map(|(id, n)| (*id, n.opcode)).collect();
    let mut next_id = 0;
    let (instructions, mut blocks) =
        blocks_of(&mut places, &mut helpers, instructions, lifted.start, |id| opcodes[id], &mut next_id);
    let missing = missing_in(&blocks);
    blocks.extend(missing.iter().map(|id| never_ran(places.all, *id)).collect::<Vec<_>>());
    let mut bodies = Bodies { blocks: blocks.into_iter().map(|b| (b.id, b)).collect(), next_id };
    let mut functions = bodies.functions(main, entry);
    let mut next_id = bodies.next_id;

    // What belongs to one call of a function is variables of it, where that can be shown.
    let count: usize = functions.iter().map(|one| one.blocks.len()).sum();
    let is_shown = made.fixed.starts.len() == 1 && count <= MOST_BLOCKS;
    let opened = if is_shown {
        let mut start = FrameStart::new(lifted, &made.fixed.starts[0], guests, before);
        let mut id = || {
            next_id += 1;
            next_id
        };
        let name = |all: &mut Formulas, id: Id| {
            let name = function_name(all, id);
            all.word(&name)
        };
        let mut makes = Makes { helper: &mut |all| helpers.make(all), id: &mut id, name: &name };
        open_frames(places.all, &functions, main, &mut start, &mut makes, &mut 0)
    } else {
        None
    };
    let (mut takes, mut begins, mut addresses) = (HashMap::new(), HashMap::new(), Vec::new());
    if let Some(Opened { functions: now, takes: given, own, begins: from, taken: granted, addresses: at }) = opened {
        (functions, takes, addresses) = (now, given, at);
        places.own.extend(own);
        granted.into_iter().for_each(|check| taken.rests_on(check));
        for (name, place) in from {
            begins.insert(name, place);
            if let Some(v) = made.fixed.starts[0].value(places.all, lifted, place) {
                made.fixed.starts[0].begins_with(name, v);
                if let Some(views) = &views {
                    views.starts.borrow_mut()[0].begins_with(name, v);
                }
            }
        }
    }
    for one in &mut functions {
        one.blocks = join(std::mem::take(&mut one.blocks), one.entry);
    }
    let mut left_out = LeftOut { taken: &mut taken, all: left_out };
    let mut short = Shorter { places, functions, takes, main, next_id, live: Vec::new(), made: &made };
    short.shorten();
    let is_own = |all: &Formulas, f: F| all.own_name(f).is_none_or(|name| !guests.shared.contains(&name));
    let first = made.fixed.read_ahead(short.places.all, &is_own);
    short.carry(&mut ProgramSays::new(&made.fixed), &first);
    let elsewhere = if is_main { elsewhere } else { &[] };
    let targets = Targets::of(short.places.all, made.explained, &made.fixed);
    let mut constants = Constants::default();
    let mut start = is_shown.then(|| FrameStart::new(lifted, &made.fixed.starts[0], guests, before));
    let mut know = |all: &mut Formulas, functions: &[Function], f: F| {
        let mut said = |all: &mut Formulas, f: F| constants.said_for(all, f, start.as_mut()?, &made.fixed, functions);
        made.fixed.always(all, f, (&targets, elsewhere), &mut said, left_out.taken)
    };
    if settle(short.places.all, &mut short.functions, &short.live, &mut know) {
        short.shorten();
    }
    short.ask_no_methods(lifted, &mut left_out);
    short.join_letters(&lifted.beside.evaluated);
    short.run_loops();
    let left_out = left_out.all;
    // A list of the interpreter alone holds what the program put there.
    for list in short.refill(&mut helpers) {
        taken.rests_on(format!("{} having entries for each pop()", written(short.places.all, list)));
    }

    let Shorter { places, functions, takes, live, .. } = short;
    let Places { all, own, .. } = places;
    let formulas = formulas_of(&functions);
    let targets = written_in(&functions);
    let about = NamesAbout {
        own: &own,
        shared: &guests.shared,
        written: &targets,
        program: lifted.runs[runs[0]].memory,
        fixed: &fixed,
        variables: &lifted.variables,
        registers: made.fixed.registers(),
        lifted,
    };
    let start = &made.fixed.starts[0];
    let names = names_for(all, &formulas, naming, &about, |all, f| start.value(all, lifted, f));
    let live = live.into_iter().collect();
    let shared = shared_formulas(all, &functions, &takes, &guests.shared);
    let needs = needs_of(all, &shared, &names, &live, &targets);
    let name = if is_main { "vm".into() } else { guests.all[guest].name.clone() };
    let Instructions { nodes, fixed, keys, .. } = made;
    let starts = fixed.starts;
    Part {
        guest,
        name,
        runs,
        starts,
        begins,
        keys,
        addresses,
        names,
        functions,
        takes,
        missing,
        taken,
        left_out,
        needs,
        instructions,
        nodes,
    }
}

impl Part {
    pub fn blocks(&self) -> impl Iterator<Item = &Block> + Clone {
        self.functions.iter().flat_map(|one| &one.blocks)
    }
    /// Its code, once all names are settled
    pub fn lines(&mut self, all: &mut Formulas, shared: &HashSet<Id>) -> Vec<Line> {
        lines_of(all, std::mem::take(&mut self.functions), &self.names, &self.takes, shared)
    }
    pub fn listing(&self, all: &mut Formulas, lifted: &Lifted) -> Vec<Row> {
        let formulas: Vec<F> = self.instructions.iter().flat_map(|b| &b.ways).flat_map(formulas_in).collect();
        let names = with_objects(all, lifted, &self.names, &formulas, &self.starts[0]);
        listing(all, lifted.start, &self.instructions, &self.nodes, &names)
    }
}
