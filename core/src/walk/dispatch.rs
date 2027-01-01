//! Where a number read from memory picks the code that runs next.

use super::code::Code;
use super::decoders::Ordered;
use super::eyes::Eyes;
use super::formula::number;
use super::host::Host;
use super::node::{Op, N, NONE};
use super::place::{Holder, Place, Set, Table};
use super::remembered::{is_memory, lists_of, Lists, Memories, Program, Remembered};
use super::state::{LongTexts, Settings, Shared, State};
use super::words::What;
use super::Walk;
use crate::fault::Fault;
use crate::lifted::Picker;
use crate::value::{Sign, Texts, Val};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

const LEAST: u64 = 6; // Choices of a place
const DIFFERENT: usize = 3; // Things that it picked
const ADDRESSES: usize = 2; // More of them are a program
const MOST_READS: usize = 20; // Of one number
const MOST_PIECES: usize = 100; // Of a text that becomes code
const MOST_PASSED: usize = 200;
const IDLE: u64 = 1000; // Rounds without a choice, after which the second look forgets as well
pub(super) const TABLE: f64 = 1073741823.0; // V8 first checks whether a number fits a jump table at all

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub(super) enum Kind {
    Table,
    Switch,
    Compare,
    Text,
    /// A call that looks like one by what it does, see call_sites.rs
    Calls,
}
impl Kind {
    pub fn name(self) -> &'static str {
        match self {
            Kind::Table => "table",
            Kind::Switch => "switch",
            Kind::Compare => "compare",
            Kind::Text => "text",
            Kind::Calls => "calls",
        }
    }
}
/// A bytecode: the place of its function in `Code`, and its offset
pub(super) type Site = (u32, u32);
type Path = u32; // Its place in `Paths`

/// The ways through formulas to what they read, each once
#[derive(Default)]
pub(super) struct Paths {
    all: Vec<Rc<[u32]>>,
    known: HashMap<Rc<[u32]>, Path>,
    // How a walk came to a node: from which one before it, as which argument
    came: Vec<(u32, u32)>,
    left: Vec<(N, u32)>,
    seen: Vec<u32>, // By node: the last walk that saw it
    walks: u32,
}
impl Paths {
    fn of(&mut self, mut at: u32) -> Path {
        let mut path = Vec::new();
        while at != NONE {
            let (before, n) = self.came[at as usize];
            path.push(n);
            at = before;
        }
        path.reverse();
        if let Some(known) = self.known.get(path.as_slice()) {
            return *known;
        }
        let path: Rc<[u32]> = path.into();
        self.all.push(path.clone());
        self.known.insert(path, self.all.len() as u32 - 1);
        self.all.len() as u32 - 1
    }
    /// Every read of a list or a text that a value was made of
    pub fn reads(&mut self, s: &State, whole: N) -> Vec<(N, Path)> {
        self.walks = self.walks.checked_add(1).unwrap_or_else(|| {
            self.seen.clear();
            1
        });
        self.came.clear();
        self.left.clear();
        self.left.push((whole, NONE));
        let mut out = Vec::new();
        while let Some((node, at)) = self.left.pop() {
            if node == NONE {
                continue;
            }
            if self.seen.len() <= node as usize {
                self.seen.resize((node as usize + 1).max(self.seen.len() * 2), 0);
            }
            if std::mem::replace(&mut self.seen[node as usize], self.walks) == self.walks {
                continue;
            }
            if is_memory(s, node) {
                out.push((node, at));
                if out.len() > MOST_READS {
                    break;
                }
            }
            for (n, arg) in s.nodes.args(node).iter().enumerate().rev() {
                self.came.push((at, n as u32));
                self.left.push((*arg, self.came.len() as u32 - 1));
            }
        }
        out.into_iter().map(|(node, at)| (node, self.of(at))).collect()
    }
    /// What picked a text that becomes code out of a list of texts, also when it was put together with others.
    pub fn picker_of_text(&mut self, s: &State, texts: &[N]) -> Option<N> {
        let (mut left, mut seen) = (texts.to_vec(), Vec::new());
        let is_text = |v: Val| matches!(v, Val::Text(_) | Val::Cut(_));
        while seen.len() < MOST_PIECES {
            let node = left.pop()?;
            if node == NONE || seen.contains(&node) {
                continue;
            }
            seen.push(node);
            if s.nodes.get(node).op != Op::Cell {
                left.extend(s.nodes.args(node));
                continue;
            }
            // A letter of a text is no handler: a program can lie in a text too.
            let object = s.nodes.arg(node, 0);
            if !is_text(s.v(node)) || is_text(s.v(object)) {
                continue;
            }
            if let Some(picker) = picker_of(s, node).or_else(|| picker_of(s, object)) {
                if !self.reads(s, picker).is_empty() {
                    return Some(picker);
                }
            }
            left.push(s.nodes.get(node).from);
        }
        None
    }
}
// A handler has a number, or a name that is no word in the code but was read or put together, such as `'m' + n`.
pub(super) fn is_picked(s: &State, key: N) -> bool {
    match s.v(key) {
        Val::Number(_) => true,
        Val::Text(_) => s.nodes.get(key).op != Op::Const,
        _ => false,
    }
}
// What picked the object that a handler was taken out of, such as `handlers[n].run`, also when the object went through
// other variables on the way.
pub(super) fn picker_of(s: &State, object: N) -> Option<N> {
    let mut node = object;
    while node != NONE && s.nodes.get(node).op == Op::Cell {
        let key = s.nodes.arg(node, 1);
        if is_picked(s, key) {
            return Some(key);
        }
        node = s.nodes.get(node).from;
    }
    None
}
pub(super) fn is_handler(s: &State, v: Val) -> bool {
    s.is_code(v) && s.what(v) != Some(What::Native)
}

/// What an opcode is, so that the same one is known again
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Opcode {
    Number(u64),
    Text(u32), // Its name in `Keys`
    Object(Holder),
    BigInt(u32),
    Else(u8),
}
fn opcode(s: &mut State, v: Val) -> Opcode {
    match v {
        Val::Number(x) => Opcode::Number(if x.is_nan() { f64::NAN } else { x + 0.0 }.to_bits()),
        Val::Text(_) => s.key(v).map_or(Opcode::Else(0), Opcode::Text),
        Val::Object(_) | Val::Cut(_) => s.id_of(v).map_or(Opcode::Else(0), Opcode::Object),
        Val::Bool(is) => Opcode::Else(1 + is as u8),
        Val::BigInt(n) => Opcode::BigInt(n),
        Val::Undefined => Opcode::Else(3),
        Val::Null => Opcode::Else(4),
        Val::Other | Val::Thing(_) => Opcode::Else(5),
    }
}
struct Way {
    path: Path,
    keys: Set<u64>,          // The addresses that were read this way
    lists: Ordered<Program>, // And what was read at them
    fetch: Option<Site>,
    rewritten: u64, // How often what is read there had been written since the last choice
}
/// A place that picks code, or all places that take a function out of one list
struct Chooser {
    kind: Kind,
    site: Site,
    places: Ordered<(Kind, Site)>,
    count: u64,
    opcodes: HashSet<Opcode>,
    ways: Vec<Way>,
    lists: Ordered<Program>, // Those that its numbers were read from
    heads: Option<Vec<u32>>, // Loops that are passed between every two choices
    passed: Passed,          // The same, but each set of them that was passed
    last: u64,
    answers: [bool; 2], // Of a comparison: whether it ever said no, and yes
    took: Took,         // What it took out of the objects that its numbers picked
    behind: Vec<u32>,   // Comparisons that asked for a number before this one did, by their places in `sites`
}
/// The functions that were found in picked objects
#[derive(Clone, Copy, PartialEq, Eq)]
enum Took {
    Nothing,
    One(Holder),
    Several,
}
/// Sets of loops as they came first
#[derive(Default)]
struct Passed {
    all: Vec<Rc<[u32]>>,
    known: HashSet<Rc<[u32]>>,
}

struct Search {
    is_kept: bool,
    memories: Option<Rc<Lists>>,
    noted: Set<Holder>, // The same as sets
    listed: Set<Holder>,
    paths: Paths,
    claimed: Table<u32, u32>, // Numbers that were compared already, and where that was the last time
    current: Site,
    hits: Vec<(Site, u64)>, // Beginning of a loop, and the last time it was passed
    hit_at: Table<u64, u32>,
    changed: Table<Place, u64>, // The last time something was written there
    time: u64,
    idle: u64, // Rounds of loops since the last choice
    sites: Vec<Chooser>,
    site_at: HashMap<(Kind, Site), u32>,
    behind_at: HashMap<Site, u32>, // The same for numbers that a check had compared before
    tables: Vec<Chooser>,          // A list of functions with all places that take one out of it, as if they were one
    table_at: Table<Holder, u32>,
    finding: Memories,
}
impl Search {
    fn new(is_kept: bool, memories: Option<Rc<Lists>>) -> Self {
        let set = |all: Option<&Ordered<Holder>>| all.into_iter().flat_map(|all| &all.all).copied().collect();
        Search {
            is_kept,
            noted: set(memories.as_ref().map(|m| &m.notes)),
            listed: set(memories.as_ref().map(|m| &m.lists)),
            memories,
            paths: Paths::default(),
            claimed: Table::default(),
            current: (0, 0),
            hits: Vec::new(),
            hit_at: Table::default(),
            changed: Table::default(),
            time: 0,
            idle: 0,
            sites: Vec::new(),
            site_at: HashMap::new(),
            behind_at: HashMap::new(),
            tables: Vec::new(),
            table_at: Table::default(),
            finding: Memories::default(),
        }
    }
    // `table`: the list that the function comes from
    fn offer(&mut self, s: &mut State, kind: Kind, value: N, table: Option<Val>) -> Option<u32> {
        let reads = self.paths.reads(s, value);
        let (first, _) = reads.first()?;
        // Of a chain of comparisons with one number only the first counts. It is the number itself that was compared
        // before, not something on the way to it: `while (p >= 0)` compares the address of the next one.
        let site = self.current;
        let number = s.nodes.serial_of(*first);
        let before = self.claimed.get(&number).copied().filter(|_| kind == Kind::Compare);
        if before.is_some_and(|before| !self.goes_on(before, site)) {
            return None;
        }
        self.time += 1;
        if self.memories.is_none() {
            let addresses: Vec<N> = reads.iter().map(|(node, _)| s.nodes.arg(*node, 1)).collect();
            for cell in self.finding.picked(s, addresses.into_iter()) {
                self.changed.remove(&cell);
            }
        }
        let new = || Chooser {
            kind,
            site,
            places: Ordered::default(),
            count: 0,
            opcodes: HashSet::new(),
            ways: Vec::new(),
            lists: Ordered::default(),
            heads: None,
            passed: Passed::default(),
            last: 0,
            answers: [false; 2],
            took: Took::Nothing,
            behind: Vec::new(),
        };
        let add = || {
            self.sites.push(new());
            self.sites.len() as u32 - 1
        };
        let at = match before {
            Some(_) => *self.behind_at.entry(site).or_insert_with(add),
            None => *self.site_at.entry((kind, site)).or_insert_with(add),
        };
        if kind == Kind::Compare {
            self.claimed.insert(number, at);
        }
        let mut all = vec![&mut self.sites[at as usize]];
        if let Some(before) = before.filter(|before| !all[0].behind.contains(before)) {
            all[0].behind.push(before);
        }
        if let Some(id) = table.and_then(|table| s.id_of(table)) {
            let at = *self.table_at.entry(id).or_insert_with(|| {
                self.tables.push(new());
                self.tables.len() as u32 - 1
            });
            all.push(&mut self.tables[at as usize]);
        }
        for chooser in all {
            chooser.places.add((kind, site));
            chooser.count(s, value, &reads, &self.changed, &self.hits);
            chooser.last = self.time;
        }
        if self.is_kept && before.is_none() {
            s.cut();
        }
        self.idle = 0;
        Some(at)
    }
    /// Whether a number that was compared at the place `before` can still pick something at this one. A check where the
    /// number is read, such as `b < 255 ? b : 0`, says the same each time and picks nothing.
    fn goes_on(&self, before: u32, site: Site) -> bool {
        let one = &self.sites[before as usize];
        let is_idle = |n: &u32| self.sites[*n as usize].is_idle();
        crate::repairs::are_on() && one.site != site && one.is_idle() && one.behind.iter().all(is_idle)
    }
    /// The checks that stand before the one at `n`, or nothing if one of them picks something itself. Then that one is
    /// the first of the chain. So it is with one that sees the same numbers.
    fn checks_before(&self, n: usize) -> Option<Vec<Site>> {
        let (mut all, mut left) = (vec![], self.sites[n].behind.clone());
        while let Some(at) = left.pop() {
            let one = &self.sites[at as usize];
            if !one.is_idle() || one.count <= self.sites[n].count {
                return None;
            }
            if !all.contains(&one.site) {
                all.push(one.site);
                left.extend(&one.behind);
            }
        }
        Some(all)
    }
}
impl Chooser {
    /// Whether it gave one answer only
    fn is_idle(&self) -> bool {
        self.kind == Kind::Compare && self.answers != [true; 2]
    }
    fn count(
        &mut self,
        s: &mut State,
        value: N,
        reads: &[(N, Path)],
        changed: &Table<Place, u64>,
        hits: &[(Site, u64)],
    ) {
        self.count += 1;
        self.opcodes.insert(opcode(s, s.v(value)));
        for (node, path) in reads {
            let at = self.ways.iter().position(|way| way.path == *path).unwrap_or_else(|| {
                self.ways.push(Way {
                    path: *path,
                    keys: Set::default(),
                    lists: Ordered::default(),
                    fetch: None,
                    rewritten: 0,
                });
                self.ways.len() - 1
            });
            let way = &mut self.ways[at];
            way.keys.insert((number(s.v(s.nodes.arg(*node, 1))).unwrap_or(0.0) + 0.0).to_bits());
            let (code, offset) = s.nodes.note(*node).by;
            way.fetch = (code > 0).then(|| (code - 1, offset - 1));
            let written = changed.get(&s.nodes.get(*node).cell);
            way.rewritten += written.is_some_and(|time| *time > self.last) as u64;
            for (n, one) in lists_of(s, *node).enumerate() {
                self.lists.add(one);
                if n == 0 {
                    way.lists.add(one);
                }
            }
        }
        if self.count == 1 {
            return;
        }
        let last = self.last;
        let passed = hits.iter().enumerate().filter(|(_, (_, time))| *time > last).map(|(n, _)| n as u32);
        let passed: Vec<u32> = passed.collect();
        match &mut self.heads {
            Some(heads) => heads.retain(|head| passed.binary_search(head).is_ok()),
            None => self.heads = Some(passed.clone()),
        }
        let Passed { all, known } = &mut self.passed;
        if known.len() < MOST_PASSED && !known.contains(passed.as_slice()) {
            let passed: Rc<[u32]> = passed.into();
            all.push(passed.clone());
            known.insert(passed);
        }
    }
}

impl Eyes for Search {
    const IS_PROGRAM: bool = true; // Which one it is shows only at the end
    fn is_memory(&self, id: Holder) -> bool {
        self.memories.is_none() || self.noted.contains(&id)
    }
    fn at(&mut self, s: &mut State) {
        if let Some((code, i)) = s.top().and_then(|f| Some((f.code, f.last?))) {
            self.current = (code, i.offset);
        }
    }
    fn load(&mut self, s: &mut State, node: N, object: N, key: N) {
        let (code, offset) = self.current;
        let note = s.nodes.note(node);
        if note.by.0 == 0 {
            note.by = (code + 1, offset + 1);
        }
        if !is_handler(s, s.v(node)) {
            return;
        }
        if is_picked(s, key) {
            self.offer(s, Kind::Table, key, Some(s.v(object)));
        } else if let Some(picker) = picker_of(s, object) {
            let at = self.offer(s, Kind::Table, picker, None);
            if let Some((at, function)) = at.zip(s.id_of(s.v(node))) {
                let took = &mut self.sites[at as usize].took;
                *took = match *took {
                    Took::Nothing => Took::One(function),
                    Took::One(other) if other == function => Took::One(function),
                    _ => Took::Several,
                };
            }
        }
    }
    // A Map of handlers
    fn call(&mut self, s: &mut State, node: N) {
        let is_get = s.nodes.call(node).is_some_and(|call| call.args.len() == 2 && s.words.text(call.name) == "get");
        if !is_get || !is_handler(s, s.v(node)) {
            return;
        }
        let [map, key] = [s.nodes.arg(node, 0), s.nodes.arg(node, 1)];
        if is_picked(s, key) {
            self.offer(s, Kind::Table, key, Some(s.v(map)));
        }
    }
    fn pick(&mut self, s: &mut State, node: N) {
        self.offer(s, Kind::Switch, node, None);
    }
    fn makes_code(&mut self, s: &mut State, nodes: &[N]) {
        if let Some(picker) = self.paths.picker_of_text(s, nodes) {
            self.offer(s, Kind::Text, picker, None);
        }
    }
    fn branch(&mut self, s: &mut State, node: N, answer: bool, _: u32) {
        use Sign::{AtLeast, AtMost, Equal, Less, More, Same};
        if !matches!(s.nodes.get(node).op, Op::Two(Same | Equal | Less | More | AtMost | AtLeast)) {
            return;
        }
        let [a, b] = s.nodes.get(node).args;
        let (value, limit) = if s.nodes.get(b).op == Op::Const { (a, b) } else { (b, a) };
        let is_small = number(s.v(limit)).is_some_and(|x| x.abs() < TABLE);
        if s.nodes.get(limit).op == Op::Const && is_small && number(s.v(value)).is_some() {
            self.offer(s, Kind::Compare, value, None);
            let site = self.current;
            for at in [self.site_at.get(&(Kind::Compare, site)), self.behind_at.get(&site)].into_iter().flatten() {
                self.sites[*at as usize].answers[usize::from(answer)] = true;
            }
        }
    }
    fn write(&mut self, s: &mut State, cell: Place, node: N, object: N, key: N, _: Option<f64>) {
        if self.memories.is_none() && !s.is_in_literal {
            self.finding.write(s, cell, node, object, key);
        }
        if !s.id_of(s.v(object)).is_some_and(|id| self.listed.contains(&id)) {
            self.time += 1;
            self.changed.insert(cell, self.time);
        }
    }
    fn head(&mut self, s: &mut State, offset: u32) {
        let Some(code) = s.top().map(|f| f.code) else { return };
        self.time += 1;
        let hits = &mut self.hits;
        let at = *self.hit_at.entry((code as u64) << 32 | offset as u64).or_insert_with(|| {
            hits.push(((code, offset), 0));
            hits.len() as u32 - 1
        });
        self.hits[at as usize].1 = self.time;
        if !self.is_kept {
            s.cut_round();
            return;
        }
        self.idle += 1;
        if self.idle % IDLE == 0 {
            s.cut();
        }
    }
    fn nodes(&mut self) -> Vec<N> {
        self.finding.nodes().collect()
    }
}

/// A place that picks the code of the next instruction
#[derive(Clone)]
pub(super) struct Dispatch {
    pub kind: Kind,
    /// The one that was seen first, and all of them
    pub site: Site,
    pub places: Vec<(Kind, Site)>,
    pub count: u64,
    pub opcodes: usize,
    /// The way from the number that picks to the program, and behind it others that lead to the same program where
    /// this one is not there: some of its numbers can be decoded and others not.
    pub paths: Vec<Rc<[u32]>>,
    /// The bytecode that reads the program
    pub fetch: Option<Site>,
    pub heads: Vec<Site>,
    pub passed: Vec<Vec<Site>>,
    /// Comparisons that see its numbers before it does and always say the same
    pub checks: Vec<Site>,
}
impl Dispatch {
    /// The same place in another recording, whose functions have the numbers of this one. Nothing if its function did not
    /// run there.
    pub fn within(&self, known: &Code, code: &Code) -> Option<Self> {
        let there = |site: &Site| Some((*code.numbered.get(&known.functions[site.0 as usize].number)?, site.1));
        let all = |sites: &[Site]| sites.iter().filter_map(there).collect::<Vec<_>>();
        Some(Dispatch {
            site: there(&self.site)?,
            places: self.places.iter().filter_map(|(kind, site)| Some((*kind, there(site)?))).collect(),
            fetch: self.fetch.as_ref().and_then(there),
            heads: all(&self.heads),
            passed: self.passed.iter().map(|sites| all(sites)).collect(),
            checks: all(&self.checks),
            ..self.clone()
        })
    }
    /// For whoever reads the lift. `others`: the places that look like one as well
    pub fn described(&self, code: &Code, others: &[Dispatch]) -> Picker {
        let (number, kind) = (code.functions[self.site.0 as usize].number, self.kind.name());
        let more = if self.places.len() > 1 { format!("+{}", self.places.len() - 1) } else { String::new() };
        let site = format!("{kind}:{number}:{}{more}", self.site.1);
        let fetch = self.fetch.map(|(function, offset)| (code.functions[function as usize].start, offset));
        let others = others.iter().map(|one| one.described(code, &[])).collect();
        Picker { code: number, count: self.count, kind, opcodes: self.opcodes, site, fetch, others }
    }
}
#[derive(Clone)]
pub(super) struct Found {
    pub is_plain: bool,
    pub is_kept: bool,
    /// The loop around the interpreter is among those of the chosen one already, see cutting.rs.
    pub is_pausing: bool,
    pub memories: Option<Rc<Lists>>,
    /// The one that was asked for, and the others, the most used first
    pub chosen: Dispatch,
    pub others: Vec<Dispatch>,
}
/// What is looked for
pub(super) struct Asked {
    /// 1 is the most used one.
    pub which: usize,
    /// Where the function begins that reads the program, and the offset of the bytecode, if a person knows it
    pub fetch: Option<(u32, u32)>,
    /// What decodes texts leaves less of the trace for a search without it.
    pub steps: u64,
    pub plain_steps: u64,
    pub has_decoders: bool,
}
/// A trace, and what the walks through it leave for one another
pub(super) struct Trace<'a> {
    pub code: &'a Code,
    pub host: &'a dyn Host,
    pub size: usize,
    pub constants: Vec<u32>,
    pub in_source: Vec<u32>,
    pub texts: Texts,
    pub shared: Shared,
    pub unwatched: Vec<(String, u64)>,
    /// How many walks looked for it already with another idea of what stays known
    pub look: u32,
    /// Why a search for the dispatcher did not see all of it
    pub cut: Option<String>,
    /// How many steps there were when whoever asked wanted no more, without those that were left out. Nothing reads on
    /// behind that: what came before is worked out.
    pub stopped: Option<u64>,
}
impl Trace<'_> {
    // Goes through it once and lets `look` see what came out, and whether it had to end early.
    pub fn walk<E: Eyes, T>(
        &mut self,
        settings: &Settings,
        eyes: E,
        most: u64,
        begin: impl FnOnce(&mut State),
        look: impl FnOnce(&mut E, &mut State, bool) -> T,
    ) -> Result<T, Fault> {
        let mut texts = std::mem::take(&mut self.texts);
        let long = LongTexts::new(&self.constants, self.in_source.clone(), &self.shared, &mut texts);
        let mut state = State::new(self.code, settings, &mut self.shared, texts, long);
        begin(&mut state);
        let mut walk = Walk::new(state, eyes, self.host, self.size);
        walk.look = self.look;
        let is_ended = match walk.run_to(most.min(self.stopped.unwrap_or(u64::MAX))) {
            Err(Fault::Stopped) => {
                // A limit ends one walk, and the next one may need less.
                if self.host.is_stopped() {
                    self.stopped = Some((walk.state.steps - walk.state.skipped).saturating_sub(1));
                }
                true
            }
            read => read.map(|()| false)?,
        };
        let Walk { state: mut s, mut eyes, .. } = walk;
        let found = look(&mut eyes, &mut s, is_ended);
        self.unwatched = s.unwatched_in_order();
        s.shared.keys = std::mem::take(&mut s.keys);
        self.texts = std::mem::take(&mut s.texts);
        Ok(found)
    }
}

/// What searches found, for whoever asks for another place afterwards. The order is that of `find`.
#[derive(Default)]
pub(super) struct Searches(Vec<Choosers>);
/// The place that picks the code of the next instruction, or nothing if there is none.
pub(super) fn find(
    trace: &mut Trace,
    searches: &mut Searches,
    known: &Settings,
    plain: &Settings,
    asked: &Asked,
) -> Result<Option<Found>, Fault> {
    let mut done = 0;
    // The last instruction can read the number of the next one before the loop begins again. Then only a second look
    // finds it, which forgets nothing between two choices.
    for is_kept in [false, true] {
        let mut is_there = false;
        // First without what decodes texts, which looks like an interpreter and runs far more often.
        for is_plain in [false, true] {
            let (settings, most) = if is_plain { (plain, asked.plain_steps) } else { (known, asked.steps) };
            if !is_plain && !asked.has_decoders {
                continue;
            }
            if searches.0.len() == done {
                trace.look = is_kept as u32;
                searches.0.push(search(trace, settings, most, asked.fetch, is_kept)?);
            }
            let (found, memories) = &searches.0[done];
            done += 1;
            is_there |= !found.is_empty();
            if (1..=found.len()).contains(&asked.which) {
                let (mut others, memories) = (found.clone(), memories.clone());
                let chosen = others.remove(asked.which - 1);
                return Ok(Some(Found { is_plain, is_kept, is_pausing: false, memories, chosen, others }));
            }
        }
        if is_there || trace.stopped.is_some() {
            break;
        }
    }
    Ok(None)
}
type Choosers = (Vec<Dispatch>, Option<Rc<Lists>>);
fn search(
    trace: &mut Trace,
    settings: &Settings,
    most: u64,
    fetch: Option<(u32, u32)>,
    is_kept: bool,
) -> Result<Choosers, Fault> {
    let mut memories = None;
    loop {
        let lists = memories.as_ref().map(|m: &Rc<Lists>| m.lists.all.iter().copied().collect());
        let begin = |s: &mut State| {
            s.nodes.keep_notes();
            s.remembered = lists.map(Remembered::new);
        };
        let eyes = Search::new(is_kept, memories.clone());
        let mut is_cut = false;
        let (found, more) = trace.walk(settings, eyes, most, begin, |eyes, s, is_ended| {
            // Some numbers came out of the program, and others out of a list that remembers what was decoded from it.
            is_cut = is_ended;
            let mut more = Lists::default();
            if eyes.memories.is_none() && !is_ended {
                eyes.sites.iter().filter_map(|one| eyes.finding.among(&one.lists)).for_each(|one| more.join(one));
            }
            let found = if more.lists.all.is_empty() { eyes.found(s.code, fetch) } else { Vec::new() };
            (found, more)
        })?;
        if is_cut {
            trace.cut = trace.host.ended();
        }
        if more.lists.all.is_empty() {
            return Ok((found, memories));
        }
        memories = Some(Rc::new(more));
    }
}
impl Search {
    // All that can be a dispatcher, the most used one first
    fn found(&mut self, code: &Code, fetch: Option<(u32, u32)>) -> Vec<Dispatch> {
        // Each handler can pick the next one by itself, `return H[C[p++]]`. Then no place sees more than a part of the
        // program. One that picks most of the time is the dispatcher alone: the others are then something that its
        // instructions do.
        let is_shared = |table: &Chooser| {
            let is_small = |place| self.sites[self.site_at[place] as usize].count * 2 < table.count;
            table.places.all.len() > 1 && table.places.all.iter().all(is_small)
        };
        let is_asked = |way: &Way| match (fetch, way.fetch) {
            (Some(asked), Some((function, offset))) => (code.functions[function as usize].start, offset) == asked,
            _ => false,
        };
        // As long as it is when it is written, `.0.1`
        let length = |way: &Way| {
            let path = &self.paths.all[way.path as usize];
            path.iter().map(|n| 2 + n.checked_ilog10().unwrap_or(0)).sum::<u32>()
        };
        let sites = |heads: &[u32]| heads.iter().map(|n| self.hits[*n as usize].0).collect::<Vec<Site>>();
        let mut found = Vec::new();
        for (n, one) in self.sites.iter().chain(self.tables.iter().filter(|table| is_shared(table))).enumerate() {
            if one.count < LEAST || one.opcodes.len() < DIFFERENT {
                continue;
            }
            // `points[n].add(k)` runs the same function for each number: these pick what it works with, and no code.
            if matches!(one.took, Took::One(_)) && crate::repairs::are_on() {
                continue;
            }
            // The program is what is read at many addresses. In TABLE[program[pc]] both are, and the inner one is
            // meant. A program is only read: what changes between two choices is a position, one for each open call.
            let moving = one.ways.iter().filter(|way| way.keys.len() > ADDRESSES && way.rewritten * 2 < one.count);
            let mut moving: Vec<&Way> = moving.collect();
            let asked = moving.iter().find(|way| is_asked(way)).copied();
            if fetch.is_some() && asked.is_none() {
                continue;
            }
            moving.sort_by_key(|way| std::cmp::Reverse(length(way)));
            let Some(way) = asked.or(moving.first().copied()) else { continue };
            let is_same =
                |other: &&Way| other.path != way.path && way.lists.all.iter().any(|one| other.lists.has(*one));
            let mut ways: Vec<&Way> = one.ways.iter().filter(is_same).collect();
            ways.sort_by_key(|way| std::cmp::Reverse(length(way)));
            ways.insert(0, way);
            let Some(checks) = (if n < self.sites.len() { self.checks_before(n) } else { Some(Vec::new()) }) else {
                continue;
            };
            found.push(Dispatch {
                kind: one.kind,
                site: one.site,
                places: one.places.all.clone(),
                count: one.count,
                opcodes: one.opcodes.len(),
                paths: ways.iter().map(|way| self.paths.all[way.path as usize].clone()).collect(),
                fetch: way.fetch,
                heads: sites(one.heads.as_deref().unwrap_or_default()),
                passed: one.passed.all.iter().map(|heads| sites(heads)).collect(),
                checks,
            });
        }
        // A place can be the first that compares a number and come behind a check as well. Only what it did more often
        // counts.
        let counts: Vec<_> = found.iter().map(|one| (one.kind, one.site, one.count, one.checks.is_empty())).collect();
        found.retain(|one| {
            let is_more = |other: &(Kind, Site, u64, bool)| {
                let is_first = other.2 > one.count || other.2 == one.count && other.3 && !one.checks.is_empty();
                (other.0, other.1) == (one.kind, one.site) && is_first
            };
            one.kind != Kind::Compare || !counts.iter().any(is_more)
        });
        // A VM can make each handler right before it takes it out of its table. The table says more: which function it
        // is.
        found.sort_by_key(|one| (std::cmp::Reverse(one.count), one.kind == Kind::Text, std::cmp::Reverse(one.opcodes)));
        found
    }
}
