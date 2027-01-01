//! The two walks of a lift: which variable is the program counter shows only after some
//! steps, but the first step needs it too. And what the second one gives.

use super::super::cutting::{with_loop_around, Began};
use super::super::dispatch::{Found, Trace};
use super::super::given::Given;
use super::super::in_text::InText;
use super::super::made_functions::MadeFunctions;
use super::super::names::{place_name, GivenNames, Names, PlaceName, Program, Site};
use super::super::one_name::{give_one_name, name_outputs};
use super::super::place::{Holder, Key, Set, BOXES, GLOBAL, PIECES};
use super::super::remembered::Remembered;
use super::super::state::{Settings, State};
use super::super::values_before::Name as ValueName;
use super::super::ways::{writers, Silent, Ways};
use super::super::words::What;
use super::close::Ending;
use super::formulas::told_id;
use super::order::InOrder;
use super::{About, At, ByCall, Chosen, Class, Lift, Moving, Run};
use crate::before::Before;
use crate::fault::Fault;
use crate::formula::{Formulas, F};
use crate::lifted::{self, Beside, Id, Lifted, Origin, Place};
use crate::value::{CutText, Val};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

const ALWAYS: f64 = 0.95; // Of all fetches

/// What the script calls the variables of a scope, by the number of the scope
pub type Scopes = HashMap<Holder, HashMap<Key, Vec<u16>>>;
/// What a lift is asked, beside the trace
pub struct Asked {
    /// What every page has, by its name
    pub standard: Set<Key>,
    pub silent: Silent,
    /// No more steps of the trace than these
    pub most: u64,
    /// Instructions behind the first ones of this number have no formulas.
    pub most_formulas: usize,
    pub scopes: Scopes,
    pub in_text: Rc<[InText]>,
    /// The place that a person calls the position in the program, as formulas name it: `s4.10`
    pub position: Option<String>,
}

/// What a lift leaves for the one of another recording of the same VM, so that both call everything the same
pub struct Left {
    /// The loops of the dispatcher, with the one around it if the interpreter pauses
    pub heads: Vec<Site>,
    pub is_pausing: bool,
    names: GivenNames,
    versions: HashMap<Id, Vec<u32>>,
    works: HashMap<Vec<u8>, u32>,
}
/// Goes through the trace twice, and says what each instruction of the VM did.
pub fn lift(
    trace: &mut Trace,
    known: &Settings,
    plain: &Settings,
    dispatch: Found,
    by_call: Option<ByCall>,
    asked: &Asked,
    like: Option<(Formulas, &Left)>,
) -> Result<(Formulas, Lifted, Left), Fault> {
    let code = trace.code;
    let settings = if dispatch.is_plain { plain } else { known };
    let Found { is_kept, is_pausing, memories, chosen: one, others, .. } = dispatch;
    let mut chosen = Chosen {
        places: one.places.iter().copied().collect(),
        checks: one.checks.clone(),
        paths: one.paths.clone(),
        heads: one.heads.clone(),
        is_kept,
        is_pausing,
        memories,
        picker: one.described(code, &others),
        by_call,
    };
    let begins = |trace: &mut Trace| {
        let words = trace.shared.words.get_or_insert_default();
        let names = like.as_ref().map_or_else(Names::default, |(_, left)| Names::like(&left.names, code, words));
        About { names, functions: MadeFunctions::new(code, asked.in_text.clone()), ..About::default() }
    };
    let mut about = begins(trace);
    trace.look = 0;
    let wider = pass(trace, settings, &mut about, &chosen, asked, None, |lift, s| {
        let runs: Vec<Began> = lift.runs.iter().map(Run::beginning).collect();
        let wider = with_loop_around(&lift.chosen.heads, &one.passed, &runs);
        if wider.is_none() {
            lift.settles(s, asked.position.as_deref());
        }
        wider
    })?;
    if let Some(heads) = wider {
        (chosen.heads, chosen.is_pausing) = (heads, true);
        about = begins(trace);
        pass(trace, settings, &mut about, &chosen, asked, None, |lift, s| lift.settles(s, asked.position.as_deref()))?;
    }
    trace.look = 1;
    let second = Second { like };
    pass(trace, settings, &mut about, &chosen, asked, Some(second), |lift, s| {
        let (all, lifted) = lift.given_back(s, &asked.scopes);
        let (versions, works) = (std::mem::take(&mut lift.versions), std::mem::take(&mut lift.works));
        let Chosen { heads, is_pausing, .. } = lift.chosen;
        (
            all,
            lifted,
            Left { heads: heads.clone(), is_pausing: *is_pausing, names: lift.about.names.given(s), versions, works },
        )
    })
}
/// The walk that gives the lift
struct Second<'a> {
    like: Option<(Formulas, &'a Left)>,
}
fn pass<T>(
    trace: &mut Trace,
    settings: &Settings,
    about: &mut About,
    chosen: &Chosen,
    asked: &Asked,
    second: Option<Second>,
    result: impl FnOnce(&mut Lift, &mut State) -> T,
) -> Result<T, Fault> {
    let (code, keys) = (trace.code, &mut trace.shared.keys);
    let mut words = trace.shared.words.take().unwrap_or_default();
    let writers = writers(code, &asked.silent, keys, &mut trace.texts)?;
    let given = Given::new(Ways::new(code), writers, asked.standard.clone(), &mut words);
    trace.shared.words = Some(words);
    let lists = chosen.memories.as_ref().map(|memories| memories.lists.all.iter().copied().collect());
    let as_texts = std::mem::take(&mut about.as_texts);
    about.before.walks_again();
    let begin = |s: &mut State| {
        s.nodes.keep_notes();
        s.remembered = lists.map(Remembered::new);
        s.as_texts = as_texts;
    };
    let mut eyes = Lift::new(second.is_none(), about, chosen, given, asked.most_formulas);
    if let Some((all, Left { versions, works, .. })) = second.and_then(|second| second.like) {
        (eyes.all, eyes.versions, eyes.works) = (all, versions.clone(), works.clone());
    }
    trace.walk(settings, eyes, asked.most, begin, |lift, s, _| {
        if let Some(fault) = lift.fault.take() {
            return Err(fault);
        }
        if let Some(first) = s.frames.first().filter(|_| asked.most > s.steps) {
            let (acc, last) = (first.acc, first.last);
            lift.ends_with(s, acc, last); // The last one has nothing behind it to end it
        }
        lift.finish(s, Ending::Open);
        let result = result(lift, s);
        s.shared.words = Some(s.words.clone());
        Ok(result)
    })?
}
fn is_always(count: u64, fetches: u64) -> bool {
    count as f64 >= fetches as f64 * ALWAYS
}
/// The most frequent one, of equal ones the first
fn most_of<T: Copy + PartialEq>(all: impl Iterator<Item = T>) -> Option<T> {
    let mut counts: Vec<(T, usize)> = Vec::new();
    for one in all {
        match counts.iter_mut().find(|(other, _)| *other == one) {
            Some((_, count)) => *count += 1,
            None => counts.push((one, 1)),
        }
    }
    first_most(counts.into_iter())
}
fn first_most<T>(all: impl Iterator<Item = (T, usize)>) -> Option<T> {
    let most = all.reduce(|most, one| if one.1 > most.1 { one } else { most });
    most.map(|(one, _)| one)
}
impl Run {
    fn beginning(&self) -> Began {
        Began { caller: self.began.and_then(|(caller, _)| caller), goes_on: self.goes_on.clone() }
    }
    // After a jump the address comes out of the program or off a stack, so it counts only if it lies in the list always.
    fn is_moving(&self) -> bool {
        let is_program = |id: Holder| self.kept.program == Program::Object(id);
        let lists = grouped(self.positions.iter().map(|(cell, count)| (cell.holder(), *count)));
        lists.iter().any(|(id, cells, count)| !is_program(*id) && *cells > 1 && is_always(*count, self.fetches))
    }
    // The same entry of several objects, and no other place is read for it.
    fn is_fresh(&self) -> bool {
        let entries = grouped(self.homes.iter().map(|(cell, count)| (cell.key(), *count)));
        entries.iter().any(|(_, cells, count)| *cells > 1 && is_always(*count, self.fetches))
    }
    fn home(&self) -> Option<super::super::place::Place> {
        let mut all = self.homes.iter();
        let (cell, count) = all.next()?;
        (all.next().is_none() && is_always(*count, self.fetches)).then_some(cell)
    }
}
// How many there are of each, and how often they were read
fn grouped(all: impl Iterator<Item = (u32, u64)>) -> Vec<(u32, usize, u64)> {
    let mut groups: Vec<(u32, usize, u64)> = Vec::new();
    for (key, count) in all {
        match groups.iter_mut().find(|(other, ..)| *other == key) {
            Some((_, cells, sum)) => (*cells, *sum) = (*cells + 1, *sum + count),
            None => groups.push((key, 1, count)),
        }
    }
    groups
}

impl<'r> Lift<'r> {
    pub(super) fn new(
        is_first: bool,
        about: &'r mut About,
        chosen: &'r Chosen,
        inputs: Given<'r>,
        most_formulas: usize,
    ) -> Self {
        let none = super::super::node::NONE;
        Lift {
            is_first,
            holding: (!is_first).then(Box::default),
            about,
            chosen,
            most_formulas,
            all: Formulas::new(),
            ids: HashMap::new(),
            register_ids: HashMap::new(),
            name_ids: HashMap::new(),
            texts: HashMap::new(),
            sizes: Default::default(),
            steps: Vec::new(),
            forms: lifted::Forms::default(),
            step_at: Vec::new(),
            runs: Vec::new(),
            added: Vec::new(),
            joined: HashSet::new(),
            beside: Beside::default(),
            lacks: InOrder::default(),
            class_of: HashMap::new(),
            started: HashMap::new(),
            run: None,
            step: None,
            stretch: None,
            waiting: Vec::new(),
            opcode_node: none,
            handler: Val::Null,
            table: Val::Undefined,
            tables: HashSet::new(),
            ended: None,
            since_end: None,
            counter: None,
            upcoming: None,
            keyed: None,
            written: none,
            total: 0,
            has_formulas: true,
            leaving: Val::Undefined,
            through: None,
            outside: Default::default(),
            passed_on: Default::default(),
            copied: Default::default(),
            began: InOrder::default(),
            worked_out: HashSet::new(),
            listed: Vec::new(),
            is_listed: HashSet::new(),
            inside: HashMap::new(),
            part_of: Rc::new(HashMap::new()),
            unsaid: HashMap::new(),
            made_before: HashSet::new(),
            unsaid_functions: HashMap::new(),
            made_in: HashMap::new(),
            unproven: Default::default(),
            incoming: Default::default(),
            units: Default::default(),
            kept: Default::default(),
            rules: HashMap::new(),
            last_rule: 0,
            inputs,
            held: HashMap::new(),
            globals: InOrder::default(),
            homes: HashMap::new(),
            page: Val::Undefined,
            fixed_lengths: Default::default(),
            unclear: Default::default(),
            taken_away: Default::default(),
            finders: HashSet::new(),
            views: Default::default(),
            versions: HashMap::new(),
            contents: HashMap::new(),
            works: HashMap::new(),
            numbers: HashMap::new(),
            placed: HashMap::new(),
            aside_before: HashMap::new(),
            of_handlers: HashSet::new(),
            rounds: HashMap::new(),
            asks_aside: false,
            same_as: HashMap::new(),
            selections: Default::default(),
            lists_of: HashMap::new(),
            walked_in: Default::default(),
            moved: Default::default(),
            fault: None,
        }
    }
    // The first look is over: what it says about names, and about where each run has its position.
    /// `said`: the place that a person calls the position
    fn settles(&mut self, s: &mut State, said: Option<&str>) {
        let About { copies, functions, names, .. } = &mut *self.about;
        copies.settle();
        functions.settle(s.code, |of| copies.is_copied(&of.about));
        names.settle(s, |function| functions.is_asked(function));
        let names = &self.about.names;
        let mut counted: Vec<Vec<(Option<PlaceName>, f64)>> = Vec::new();
        for run in &self.runs {
            counted.push(run.counters.iter().map(|one| (place_name(s, names, one.node), one.by)).collect());
        }
        let mut total: HashMap<PlaceName, usize> = HashMap::new();
        for (name, _) in counted.iter().flatten() {
            if let Some(name) = name {
                *total.entry(*name).or_default() += 1;
            }
        }
        // What a person says counts alone, and so does the position by which a call that runs the handlers was found.
        let position = said.and_then(|text| PlaceName::of_text(s, text));
        let position = position.or_else(|| self.moved.position.and_then(|node| place_name(s, names, node)));
        // A short run says little, so among its own candidates the one that all runs prefer is taken.
        let counters: Vec<Option<PlaceName>> = counted
            .iter()
            .map(|own| {
                position
                    .or_else(|| first_most(own.iter().filter_map(|(name, _)| name.map(|name| (name, total[&name])))))
            })
            .collect();
        // How many places of the program one step of the counter is: 4 for `C[p * 4]`.
        let factors = counted.iter().zip(&counters).map(|(all, name)| {
            let is_own = |one: &&(Option<PlaceName>, f64)| one.0.is_some() && one.0 == *name;
            let has_own = all.iter().any(|one| is_own(&one));
            let own = all.iter().filter(|one| !has_own || is_own(one)).map(|(_, by)| *by);
            most_of(own.filter(|by| *by != 0.0 && !by.is_nan())).unwrap_or(1.0)
        });
        self.about.factors = factors.collect();
        self.about.moving = if position.is_some() {
            Moving::No
        } else if self.runs.iter().any(Run::is_moving) {
            Moving::Yes
        } else if self.runs.iter().any(Run::is_fresh) {
            Moving::Fresh
        } else {
            Moving::No
        };
        // The interpreter started itself again, each time with a position in memory of its own.
        let mut inner = self.runs.iter().filter_map(|run| run.parent.as_ref().map(|parent| (run, parent))).peekable();
        self.about.is_apart = inner.peek().is_some()
            && inner.all(|(run, parent)| run.home().is_some_and(|home| self.runs[parent.run].home() != Some(home)));
        // An address is a number of the program, whatever the interpreter was called with.
        for (site, nodes) in &self.unproven.sites {
            let mut names_of = nodes.values().map(|node| place_name(s, &self.about.names, *node));
            if names_of.any(|name| name.is_none() || !counters.contains(&name)) {
                self.about.as_texts.insert(*site);
            }
        }
        self.about.counters = counters;
    }

    // ---- What the second look gives
    fn given_back(&mut self, s: &mut State, scopes: &HashMap<Holder, HashMap<Key, Vec<u16>>>) -> (Formulas, Lifted) {
        let start = self.all.word("start");
        let runs = std::mem::take(&mut self.runs);
        let mut steps = std::mem::take(&mut self.steps);
        give_one_name(&mut self.all, &mut steps);
        let mut variables = HashMap::new();
        let mut words = HashMap::new();
        for run in &runs {
            for (name, scope) in run.scopes.iter() {
                if let (PlaceName::Variable(word, _), true) = (name, *scope != GLOBAL && crate::repairs::are_on()) {
                    words.entry(*scope).or_insert(word);
                }
                let (PlaceName::Variable(_, key) | PlaceName::Entry(_, key)) = name else { continue };
                if let Some(called) = scopes.get(scope).and_then(|names| names.get(&key)) {
                    let called = self.all.text_of(called);
                    variables.insert(self.id_of_name(s, name), called);
                }
            }
        }
        let mut sites = HashMap::new();
        for run in &runs {
            if let Program::Object(id) = run.kept.program {
                if let Some(site) = self.copied.site_of(id) {
                    sites.insert(id, self.all.text_of(site));
                }
            }
        }
        let origins = self.began.iter().filter_map(|(cell, origin)| origin.map(|origin| (cell, origin)));
        let origins: Vec<(super::super::place::Place, Origin)> = origins.collect();
        let origins = origins.into_iter().map(|(cell, origin)| (self.place_of(s, At::Cell(cell)), origin)).collect();
        let globals = self.globals.iter().map(|(id, key)| (id, self.all.text_of(&s.keys.text_of(*key)))).collect();
        let runs = runs.into_iter().enumerate();
        let runs: Vec<lifted::Run> = runs.map(|(n, run)| self.run_of(s, run, n, &steps)).collect();
        let makers = self.about.functions.texts(s.code);
        let makers = makers.map(|(about, text)| (self.all.word(&format!("maker:{about}")), self.all.text_of(text)));
        let makers = makers.collect();
        let mut ends = HashMap::new();
        for function in &s.code.functions {
            ends.entry(function.about.clone()).or_insert(function.end as usize);
        }
        let mut lifted = Lifted {
            runs,
            steps,
            programs: Vec::new(),
            code: HashSet::new(),
            arrays: HashSet::new(),
            plain: HashSet::new(),
            copied: HashSet::new(),
            handlers: HashSet::new(),
            listed: self.listed.iter().copied().collect(),
            cuts: Vec::new(),
            kinds: HashMap::new(),
            collections: HashMap::new(),
            sites,
            names: HashMap::new(),
            spoken: HashMap::new(),
            globals,
            variables,
            makers,
            ends,
            origins,
            start,
            is_pausing: self.chosen.is_pausing,
            beside: self.beside_of(s),
            before: Before::default(),
            states: self.held(s, &words),
            picker: self.chosen.picker.clone(),
            heads: self
                .chosen
                .heads
                .iter()
                .map(|(at, offset)| (s.code.functions[*at as usize].number, *offset))
                .collect(),
        };
        self.describes(s, &mut lifted);
        self.tells_before(s, &mut lifted);
        crate::explain::unused::drop_unused(&mut self.all, &mut lifted);
        (std::mem::take(&mut self.all), lifted)
    }
    fn beside_of(&mut self, s: &State) -> Beside {
        let mut beside = std::mem::take(&mut self.beside);
        beside.only_added = self.added.iter().copied().filter(|opcode| !self.joined.contains(opcode)).collect();
        beside.is_own_picked = self.about.copies.is_own_picked;
        // In the order in which the first class was asked for them, since the code has them in a row
        let mut lacks = self.lacks.iter().map(|(_, names)| names);
        beside.lacks = lacks.next().map(|first| {
            let others: Vec<_> = lacks.collect();
            first.iter().map(|(name, ())| name).filter(|name| others.iter().all(|names| names.has(*name))).collect()
        });
        if crate::repairs::are_on() {
            let mut objects = self.lacks.iter().filter(|(class, _)| *class != Class::Function).map(|(_, names)| names);
            if let Some(first) = objects.next() {
                let others: Vec<_> = objects.collect();
                let names = first.iter().map(|(name, ())| name);
                beside.objects_lack = names.filter(|name| others.iter().all(|names| names.has(*name))).collect();
            }
        }
        (beside.cut, beside.total) = (self.total + self.moved.joined, s.steps);
        beside.read = s.steps.saturating_sub(s.skipped + 1);
        let shared = s.forms.shared.iter().filter(|_| crate::repairs::are_on());
        beside.shared_arguments = shared.filter_map(|(id, call)| Some((s.id_text(*id).ok()?, *call))).collect();
        beside
    }
    // What is known of the objects that are named in it
    fn describes(&mut self, s: &mut State, lifted: &mut Lifted) {
        let mut met: HashSet<u32> = HashSet::new();
        let mut cuts: HashSet<u32> = HashSet::new();
        lifted.values(&mut |v| match v {
            Val::Object(id) => _ = met.insert(id),
            Val::Cut(id) => _ = cuts.insert(id),
            _ => {}
        });
        for n in 0..s.objects.len() {
            let v = Val::Object(n as u32);
            let Some(id) = told_id(s, v).filter(|id| met.contains(id)) else { continue };
            if s.is_code(v) {
                lifted.code.insert(id);
            }
            lifted.beside.lengths.extend(self.views.length(s, v).map(|length| (id, length)));
            let others = self.views.others(s, v).into_iter().filter_map(|other| told_id(s, other));
            let others: Vec<u32> = others.collect();
            if !others.is_empty() {
                lifted.beside.views.insert(id, others);
                lifted.beside.shown.extend(self.views.shown(s, v).map(|shown| (id, shown)));
            }
            match s.what(v) {
                Some(What::Copied) => _ = lifted.copied.insert(id),
                Some(What::Array) => _ = lifted.arrays.insert(id),
                Some(What::Object) => _ = lifted.plain.insert(id),
                _ => {}
            }
            if s.id_of(v).is_some_and(|holder| self.about.handlers.was_picked(holder)) {
                lifted.handlers.insert(id);
            }
        }
        let called = lifted.steps.iter().flat_map(|step| &step.stretches).flat_map(|x| &x.gave);
        let ids = |v: Val| if let Val::Object(id) = v { Some(id) } else { None };
        met.extend(called.filter_map(|call| call.callee).filter_map(ids));
        met.extend(
            lifted.runs.iter().flat_map(|run| [Some(run.gave), Some(run.got), run.end]).flatten().filter_map(ids),
        );
        // A program that lies in pieces is no object of the script.
        let pieces = lifted::Kind { what: self.all.word("pieces"), about: self.all.word("") };
        let from = s.id_text(PIECES).unwrap_or_default();
        lifted.kinds.extend(met.iter().filter(|id| (from..BOXES).contains(*id)).map(|id| (*id, pieces)));
        for n in 0..s.objects.len() {
            let Some(id) = told_id(s, Val::Object(n as u32)).filter(|id| met.contains(id)) else { continue };
            let object = &s.objects[n];
            let [what, about] = [object.what_word, object.about].map(|word| self.all.word(s.words.text(word)));
            lifted.kinds.entry(id).or_insert(lifted::Kind { what, about });
            if let Some(kind) = s.id_of(Val::Object(n as u32)).and_then(|holder| self.unproven.collection(holder)) {
                lifted.collections.insert(id, self.all.word(kind));
            }
        }
        // A program in pieces has a number, but no object of the script stands behind it.
        let first = s.id_text(PIECES).unwrap_or(u32::MAX);
        for run in &lifted.runs {
            let (Some(id), Val::Object(memory)) = (run.program, run.memory) else { continue };
            if id != memory || id < first {
                continue;
            }
            let [what, about] = ["pieces", ""].map(|word| self.all.word(word));
            lifted.kinds.entry(id).or_insert(lifted::Kind { what, about });
        }
        lifted.beside.unseen = s.unseen.all.clone().into_iter().map(|v| self.value(s, v)).collect();
        let callees: Vec<u32> = lifted
            .runs
            .iter()
            .filter_map(|run| match run.caller.as_ref()?.callee {
                Some(Val::Object(id)) => Some(id),
                _ => None,
            })
            .collect();
        for n in 0..s.objects.len() {
            let v = Val::Object(n as u32);
            let Some(id) = told_id(s, v).filter(|id| callees.contains(id)) else { continue };
            let object = &s.objects[n];
            let name = format!("{}:{}", s.words.text(object.what_word), s.words.text(object.about));
            let name = self.all.word(&name);
            let spoken = self.name_of(s, v);
            if spoken != name {
                lifted.spoken.insert(id, spoken);
            }
            lifted.names.insert(id, name);
        }
        if let Some(held) = &mut lifted.states {
            let mut lay: HashSet<u32> = HashSet::new();
            held.states.each_value(|v| match v {
                Val::Object(id) => _ = lay.insert(id),
                Val::Cut(id) => _ = cuts.insert(id),
                _ => {}
            });
            held.kinds = lifted.kinds.clone();
            for n in 0..s.objects.len() {
                let Some(id) = told_id(s, Val::Object(n as u32)).filter(|id| lay.contains(id)) else { continue };
                let [what, about] = [s.objects[n].what_word, s.objects[n].about];
                let [what, about] = [what, about].map(|word| self.all.word(s.words.text(word)));
                held.kinds.entry(id).or_insert(lifted::Kind { what, about });
            }
        }
        for n in 0..s.cuts.len() {
            let CutText { id, length, beginning } = s.cuts[n];
            if cuts.remove(&(id as u32)) {
                let beginning = self.all.text_of(s.texts.units(beginning));
                lifted.cuts.push(CutText { id, length, beginning });
            }
        }
        lifted.cuts.sort_unstable_by_key(|cut| cut.id);
    }
    fn run_of(&mut self, s: &mut State, run: Run, n: usize, steps: &[lifted::Step]) -> lifted::Run {
        let mut outputs: Vec<(Place, F)> = Vec::new();
        for (at, f) in run.outputs.iter() {
            outputs.push((self.place_of(s, at), *f));
        }
        name_outputs(&mut self.all, steps, n, &mut outputs);
        let caller = run.parent.as_ref().map(|parent| lifted::Caller {
            run: parent.run,
            step: self.step_at.get(parent.step).copied().flatten().map(|at| at.get() as usize - 1),
            stretch: parent.stretch,
            call: parent.call,
            callee: parent.callee.is_ref().then(|| self.value(s, parent.callee)),
            through: parent.through,
        });
        let mut names = |all: &[ValueName]| all.iter().map(|name| self.id_of_value(s, *name)).collect::<Vec<Id>>();
        let (constants, unsaid, ahead) = (names(&run.constants), names(&run.unsaid), names(&run.ahead));
        let mut places = |all: &[ValueName]| all.iter().map(|name| self.place_of_value(s, *name)).collect();
        let (said, named) = (places(&run.said), places(&run.named));
        let scopes = run.scopes.iter().map(|(name, scope)| {
            let scope = s.id_text(*scope).map_or_else(|name| name, |id| id.to_string());
            (self.id_of_name(s, name), self.all.word(&scope))
        });
        let scopes = scopes.collect();
        // A program in pieces is no object, but it has a number like one.
        let program = match run.kept.program {
            Program::Object(id) => Some(id),
            Program::Pieces(n) => s.id_text(PIECES + n).ok(),
            _ => None,
        };
        let is_whole = !matches!(run.kept.program, Program::Pieces(_));
        let memory = program.filter(|_| !is_whole).map_or_else(|| self.value(s, run.memory), Val::Object);
        let mut out = lifted::Run {
            home: run.home.map(|home| self.place_of(s, At::Cell(home))),
            position: run.position.map(|(at, target)| (self.place_of(s, at), target)),
            handlers: Some(run.handlers).filter(|v| !matches!(v, Val::Undefined)).map(|v| self.value(s, v)),
            memory,
            program,
            pc: run.kept.pc.map(|name| self.id_of_name(s, name)),
            things: run.things,
            time: (run.from as f64, run.until.map_or(f64::INFINITY, |until| until as f64)),
            call: run.frame,
            left: outputs.iter().map(|(at, _)| *at).collect(),
            outputs: outputs.into_iter().map(|(_, f)| f).collect(),
            constants: constants.into_iter().collect(),
            unsaid: unsaid.into_iter().collect(),
            said,
            named,
            ahead,
            entry: run.entry,
            caller,
            gave: run.gave,
            got: run.got,
            end: run.end,
            values: run.values.map(|values| values.into_iter().map(|v| self.value(s, v)).collect()),
            brought: run.brought,
            newest: run.newest,
            made: run.made.iter().filter_map(|id| s.id_text(*id).ok()).collect(),
            before: Some(run.before),
            scopes,
            lists: HashMap::new(),
            variables: HashMap::new(),
            set_up: Vec::new(),
            addressed: HashSet::new(),
            brought_in: HashSet::new(),
        };
        self.tells_around(s, run.around, &mut out);
        out
    }
    fn place_of_value(&mut self, s: &mut State, name: ValueName) -> Place {
        let name = match name {
            ValueName::Cell(cell) => return self.place_of(s, At::Cell(cell)),
            ValueName::Of(word, key) => PlaceName::Variable(word, key),
            ValueName::Register(function, register) => PlaceName::Register(function, register),
        };
        Place::Variable(self.id_of_name(s, name))
    }
    pub(super) fn id_of_value(&mut self, s: &mut State, name: ValueName) -> Id {
        match self.place_of_value(s, name) {
            Place::Variable(id) | Place::Named(id) => id,
            Place::Entry(id, key) => {
                let mut units: Vec<u16> = format!("{id}.").encode_utf16().collect();
                match key {
                    lifted::Key::Index(n) => units.extend(n.to_string().encode_utf16()),
                    lifted::Key::Name(name) => units.extend(self.all.texts.units(name).to_vec()),
                }
                self.all.text_of(&units)
            }
        }
    }
}
