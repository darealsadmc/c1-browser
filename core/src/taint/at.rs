//! What src/taint.js keeps while it hears the walk, and what is asked about values and nodes everywhere here.

use super::bytes::{BufferId, Bytes, View};
use super::hand::Wanted;
use super::lists::{self, Known, Lists};
use super::names::Facts;
use super::ordered::Ordered;
use super::promises::{self, Promises};
use super::sets::{Input, Name, Set};
use super::sources;
use super::store::{Label, Of, Store, What};
use crate::regexp::RegExp;
use crate::value::{number_of_text, Val};
use crate::walk::book::Book;
use crate::walk::code::{Rule, Slot};
use crate::walk::host::Finder;
use crate::walk::node::{Node, Op, N, NONE, OPEN};
use crate::walk::place::{Holder, Key, Set as Those, Table};
use crate::walk::state::State;
use crate::walk::words::{What as Class, Word};
use std::rc::Rc;

/// Values that wait for their sources at the same time
pub const MOST_OPEN: usize = 1_000_000;
/// Entries of a list that was made of a text
pub(super) const MOST_PARTS: usize = 2000;
/// Elements that one call writes, one after the other
pub(super) const MOST_FILLED: u64 = 1 << 16;
/// Objects around another one that are looked through
pub(super) const DEEPEST: usize = 400;

/// An object, or the bytes that several of them show: they were touched together.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub(super) enum Thing {
    Object(Holder),
    Bytes(BufferId),
}
/// The built-in calls that made an object or could have changed it: what all of it is made of together, and one entry
/// that nobody saw being written
#[derive(Clone, Copy)]
pub(super) struct Touched {
    pub whole: Of,
    pub entry: Of,
}
/// Typed arrays and buffers that show the same bytes, where those are not followed one by one
#[derive(Clone, Copy, Default)]
pub(super) struct Together {
    pub node: Option<Of>,
    /// What every entry has. None: nothing is in there yet.
    pub sure: Option<Set>,
    /// One entry of `node`, and which node that was
    pub entry: Option<(Of, Of)>,
}
/// A name of a field that a reading chose: None stands for what the reading gave.
pub(super) type Pattern = Vec<Option<Vec<u16>>>;
pub(super) struct Over {
    pub name: Pattern,
    pub by: Of,
    /// Written again after that
    pub since: Those<Key>,
}
/// What gave one entry of an object: the entry, what chose it, and the object
#[derive(Clone, Copy)]
pub(super) struct Got {
    pub from: Of,
    pub key: Option<Of>,
    pub of: Option<Of>,
}
/// The function that really runs, also behind call(), apply() and Reflect.apply()
pub(super) struct Target {
    /// Undefined for what is no object
    pub code: Val,
    /// Empty for one that is not of the language
    pub name: Rc<str>,
    pub facts: Facts,
    pub receiver: Option<Of>,
    pub given: Vec<Of>,
    /// The last one is a list of arguments, which is not known entry by entry.
    pub is_spread: bool,
    /// The same as the script wrote it, where that is another thing: the last one is a list of arguments.
    pub as_given: Option<Vec<Of>>,
}
impl Target {
    pub fn ends_in_list(&self) -> bool {
        self.is_spread || self.as_given.is_some()
    }
}
pub(super) struct Regex {
    pub source: Vec<u16>,
    pub flags: String,
    /// None: the core does not know such a pattern, and its host is asked.
    pub of: Option<Rc<RegExp>>,
    /// The same with the flag g
    pub of_all: Option<Rc<RegExp>>,
}
/// What some functions of the script gave to a built-in or a bytecode that ran them
pub(super) struct Back {
    pub from: Set,
    pub refs: Vec<Of>,
    pub sure: Option<Set>,
    pub all: Vec<Of>,
    pub count: u64,
    pub latest: Of,
}
/// Who runs a function that no code of the script calls
pub(super) enum Each {
    /// `new Promise(run)`
    Settles,
    /// A promise that was settled
    Reacts,
    /// text.replace(what, f)
    Place {
        of: Of,
        place: super::parts::Place,
        /// The letters up to there say that it was found at this place and not at another one
        until: usize,
    },
    Entry(Rc<Entry>),
}
/// A function that runs for the entries of a list, Map or Set, or for the letters of a text
pub(super) struct Entry {
    pub of: Of,
    pub gives: &'static [super::names::Gives],
    /// Stands for one of them
    pub some: Of,
    /// What the last run gave to reduce()
    pub before: Option<Of>,
    /// Which entry it is, if that is known
    pub at: Option<u64>,
}
/// A bytecode without a formula, until it is known what it gave
#[derive(Clone)]
pub(super) struct Opaque {
    pub constructs: bool,
    pub instruction: crate::walk::code::Instruction,
    pub node: Of,
    pub outputs: std::ops::Range<Slot>,
    pub first: Option<Of>,
    pub listed: Vec<Option<Of>>,
    pub last: Option<Of>,
}
/// What is kept beside a function of the walk that runs
#[derive(Default)]
pub(super) struct Running {
    /// What it was given with `...`: `State` knows it only where it saw the entries.
    pub spread: Option<Of>,
    pub each: Option<Each>,
    pub reaction: Option<promises::Reaction>,
    pub opaque: Option<Opaque>,
    pub back: Option<Back>,
    /// A function of the script ran for this bytecode.
    pub ran: bool,
    /// Which run of a function this is, if anybody asks who put something somewhere
    pub run: Option<u32>,
    /// Of `new Promise(run)` that goes on
    pub promise: Option<promises::State>,
    /// Where replace() finds something, for the call that goes on
    pub places: Option<Rc<[super::parts::Place]>>,
    /// Up to which letter the last place hangs on the text that its function was told, and the place
    pub place: Option<(usize, Of)>,
}
/// What is known of a bytecode by its name
pub(super) struct Bytecode {
    pub is_throw: bool,
    pub is_followed: bool,
    pub reads_accumulator: bool,
    pub constructs: bool,
    pub defines: bool,
    pub row: Option<u32>,
}

/// SEEN: `load` was told of this read. UNDER_OTHER: the script wrote this variable of the page under its other name.
pub(super) const SEEN: u8 = 1;
pub(super) const UNDER_OTHER: u8 = 2;

#[derive(Default)]
pub(super) struct Notes {
    /// The step at which it was read or called
    pub when: Book<u64>,
    /// The same for a source that is no node of the walk
    pub told: Table<Of, u64>,
    /// The step in which it was met first, if anybody asks for steps
    pub step: Book<u64>,
    pub flags: Book<u8>,
    /// A read that nobody wrote here: what it was made of
    pub by: Book<Of>,
    /// A node of the walk that only stands for one of the others. The walk makes copies of it with another value, and
    /// those are noted when they are put into a register.
    pub stands_for: Book<Of>,
    /// The same read without what chose its place
    pub plain: Book<N>,
    /// A call: what functions of the script gave while it ran, all together and one by one
    pub back: Table<N, Rc<[Of]>>,
    pub answers: Table<N, Rc<[Of]>>,
    pub got: Table<N, Got>,
    pub targets: Table<N, Rc<Target>>,
    /// The sources of each letter of a text
    pub letters: Table<Of, Rc<[Set]>>,
    /// What a text was put together of, if anybody asks
    pub kids: Table<Of, Rc<[super::parts::Kid]>>,
    /// Where each letter begins that `for of` gives
    pub starts: Table<Of, Rc<[u32]>>,
}

pub struct Taint {
    pub store: Store,
    pub(super) notes: Notes,
    pub(super) lists: Lists,
    pub(super) raw: Bytes,
    pub(super) promises: Promises,
    pub(super) running: Vec<Running>,
    /// Object -> name of a field -> the sources of that name
    pub(super) names: Table<Holder, Ordered<Key, Of>>,
    /// What was written under symbols and private names
    pub(super) symbols: Table<Holder, Of>,
    /// Objects that were put into it by built-in calls
    pub(super) holds: Table<Holder, Ordered<Holder, Of>>,
    pub(super) touched: Table<Thing, Touched>,
    /// Math, JSON and the like
    pub(super) language: Those<Holder>,
    /// Objects that were made while the script was watched: what they hold is known.
    pub(super) born: Those<Holder>,
    pub(super) together: Vec<Together>,
    pub(super) in_together: Table<Holder, usize>,
    /// Objects that others can inherit from
    pub(super) parents: Ordered<Holder, ()>,
    pub(super) dates: Those<Holder>,
    /// The object whose properties are the variables of the page
    pub(super) page: Option<Holder>,
    pub(super) patterns: Table<Holder, Rc<Regex>>,
    pub(super) thrown: Option<Of>,
    /// For the variable of a `catch`
    pub(super) caught: Table<lists::MapKey, Of>,
    /// What chose how many entries a list or bytes have, and none of the entries
    pub(super) counts: Table<Holder, Of>,
    pub(super) over: Table<Holder, Vec<Over>>,
    /// What a reading chose the object for that this one lies in, and where that wrote something
    pub(super) around: Table<Holder, (Of, Option<Key>)>,
    /// Object -> the ones that a reading took it out of, and that reading
    pub(super) chosen: Table<Holder, Vec<(Val, Of)>>,
    /// Objects of which nobody knows whether something was written to them
    pub(super) shared: Those<Holder>,
    /// The same parts of a number give the same node each time.
    pub(super) joined: std::collections::HashMap<(Vec<Option<Of>>, Option<u64>), Of>,
    pub(super) splitting: Those<Of>,
    pub(super) nested: usize,
    // What never changes
    pub(super) constant: Of,
    pub(super) some_object: Of,
    pub(super) some_function: Of,
    stopped_name: Name,
    /// `what` of a node of the walk that stands for one of these
    alias: Word,
    pub(super) bytecodes: Vec<Bytecode>,
    /// What the trace calls each function, and which one has such a name
    pub(super) codes: Vec<Word>,
    pub(super) by_name: Table<Word, u32>,
    facts: Table<Word, Facts>,
    // What comes out
    pub(super) handed: Vec<super::hand::Handed>,
    pub(super) calls: u64,
    pub(super) read: Ordered<Name, super::hand::Steps>,
    pub(super) stopped: bool,
    /// Searches with a pattern that neither the core knows nor its host
    pub(super) refused: u64,
    pub(super) most: usize,
    /// Who is asked about each text that is handed out, and what came of it
    pub(super) wanted: Wanted,
    pub(super) found: Vec<super::hand::Found>,
    pub(super) origins: Vec<Vec<super::origins::Origin>>,
    /// The same calculation goes through several functions of the browser on its way out.
    pub(super) asked: Table<Of, (Vec<u16>, usize)>,
    pub(super) runs: super::origins::Runs,
    /// The step in which the script wrote a field, or without a name in which it made the object
    pub(super) written: Table<(Holder, Option<Key>), u64>,
    pub(super) vm: Option<super::vm::Vm>,
    /// What happened to values and objects, if the calculations behind something are asked for
    pub(super) history: Option<Box<super::history::History>>,
    pub(super) finds: Finder,
}

impl Taint {
    pub fn new(s: &mut State, most: usize, wanted: Wanted, mut vm: Option<super::vm::Vm>, finds: Finder) -> Self {
        let mut store = Store::default();
        let constant = store.add(What::Fixed(Set::EMPTY), Vec::new(), Val::Other);
        let mut source = |what: &str| {
            let name = store.sets.name(&units(what));
            store.add(What::Source(name), Vec::new(), Val::Other)
        };
        let some_object = source("unknown: a field of an object");
        let some_function = source("unknown: a function");
        let stopped_name = store.sets.name(&units("unknown: stopped, more sources may exist"));
        if let Some(vm) = &mut vm {
            vm.name = store.sets.name(&units("the VM"));
        }
        let code = s.code;
        let codes: Vec<_> = code.functions.iter().map(|function| s.words.of(&function.about)).collect();
        let by_name = codes.iter().enumerate().map(|(n, word)| (*word, n as u32)).collect();
        let bytecodes = code.names.iter().map(|name| {
            let text = name.text.as_str();
            let constructs = text.starts_with("Construct");
            Bytecode {
                is_throw: matches!(text, "Throw" | "ReThrow"),
                is_followed: name.rule == Rule::Made || constructs || matches!(text, "ToObject" | "ResumeGenerator"),
                reads_accumulator: super::names::reads_accumulator(text),
                constructs,
                defines: text.starts_with("Define"),
                row: super::names::row_of(text).map(|n| n as u32),
            }
        });
        let bytecodes = bytecodes.collect();
        Taint {
            store,
            notes: Notes::default(),
            lists: Lists::default(),
            raw: Bytes::default(),
            promises: Promises::default(),
            running: Vec::new(),
            names: Table::default(),
            symbols: Table::default(),
            holds: Table::default(),
            touched: Table::default(),
            language: Those::default(),
            born: Those::default(),
            together: Vec::new(),
            in_together: Table::default(),
            parents: Ordered::default(),
            dates: Those::default(),
            page: None,
            patterns: Table::default(),
            thrown: None,
            caught: Table::default(),
            counts: Table::default(),
            over: Table::default(),
            around: Table::default(),
            chosen: Table::default(),
            shared: Those::default(),
            joined: Default::default(),
            splitting: Those::default(),
            nested: 0,
            constant,
            some_object,
            some_function,
            stopped_name,
            alias: s.words.of("one of the nodes beside the walk"),
            bytecodes,
            codes,
            by_name,
            facts: Table::default(),
            handed: Vec::new(),
            calls: 0,
            read: Ordered::default(),
            stopped: false,
            refused: 0,
            most,
            wanted,
            found: Vec::new(),
            origins: Vec::new(),
            asked: Table::default(),
            runs: Default::default(),
            written: Table::default(),
            vm,
            history: None,
            finds,
        }
    }
    pub(super) fn with<'t, 's, 'a>(&'t mut self, s: &'s mut State<'a>) -> At<'t, 's, 'a> {
        At { t: self, s }
    }

    // ---- What nobody can reach any more
    /// Marks what is named by the tables that nobody forgets, and gives the nodes of the walk among that.
    pub(super) fn roots(&mut self) -> Vec<N> {
        self.store.begin_marks();
        let mut all = vec![self.constant, self.some_object, self.some_function];
        all.extend(self.lists.nodes());
        all.extend(self.raw.nodes());
        all.extend(self.promises.nodes());
        all.extend(self.names.values().chain(self.holds.values()).flat_map(|own| own.iter().map(|(_, of)| *of)));
        all.extend(self.symbols.values().chain(self.caught.values()).chain(self.counts.values()));
        all.extend(self.touched.values().flat_map(|touched| [touched.whole, touched.entry]));
        all.extend(self.together.iter().flat_map(|one| one.node.into_iter().chain(one.entry.map(|(entry, _)| entry))));
        all.extend(self.history.iter().flat_map(|history| history.nodes()));
        all.extend(self.thrown);
        all.extend(self.over.values().flatten().map(|over| over.by));
        all.extend(self.around.values().map(|(by, _)| *by));
        all.extend(self.chosen.values().flatten().map(|(_, by)| *by));
        for one in &self.running {
            all.extend(one.spread);
            all.extend(one.place.map(|(_, by)| by));
            match &one.each {
                Some(Each::Place { of, .. }) => all.push(*of),
                Some(Each::Entry(entry)) => all.extend([entry.of, entry.some].into_iter().chain(entry.before)),
                _ => {}
            }
            all.extend(one.reaction.iter().flat_map(|reaction| reaction.nodes.iter()));
            for Opaque { node, first, listed, last, .. } in one.opaque.iter() {
                all.push(*node);
                all.extend(listed.iter().chain([first, last]).flatten());
            }
            for Back { refs, all: gave, latest, .. } in one.back.iter() {
                all.extend(refs.iter().chain(gave).chain([latest]));
            }
        }
        let mut walk = Vec::new();
        for of in all {
            self.store.mark(of, &mut walk);
        }
        walk
    }
    /// What is noted about a node stays with it.
    pub(super) fn hangs_on(&mut self, n: N, left: &mut Vec<N>) {
        if let Some(of) = self.notes.stands_for.get(n) {
            self.store.mark(of, left);
        }
        left.extend(self.notes.plain.get(n));
        if let Some(by) = self.notes.by.get(n) {
            self.store.mark(by, left);
        }
        let Notes { back, answers, got, targets, .. } = &self.notes;
        for all in [back.get(&n), answers.get(&n)].into_iter().flatten() {
            for of in all.iter() {
                self.store.mark(*of, left);
            }
        }
        if let Some(got) = got.get(&n) {
            for of in [Some(got.from), got.key, got.of].into_iter().flatten() {
                self.store.mark(of, left);
            }
        }
        if let Some(kids) = self.notes.kids.get(&Of::walk(n)) {
            for of in kids.iter().filter_map(|kid| kid.node) {
                self.store.mark(of, left);
            }
        }
        if let Some(target) = targets.get(&n) {
            for of in target.given.iter().chain(&target.receiver).chain(target.as_given.iter().flatten()) {
                self.store.mark(*of, left);
            }
        }
    }
    pub(super) fn swept(&mut self, s: &State) {
        let nodes = &s.nodes;
        let is_free = |n: &N| nodes.get(*n).op == Op::Free;
        let Notes {
            when,
            told,
            step,
            flags,
            by,
            stands_for,
            plain,
            back,
            answers,
            got,
            targets,
            letters,
            kids,
            starts,
        } = &mut self.notes;
        when.swept(nodes);
        if let Some(history) = &mut self.history {
            history.swept(nodes, &self.store);
        }
        step.swept(nodes);
        flags.swept(nodes);
        by.swept(nodes);
        stands_for.swept(nodes);
        plain.swept(nodes);
        back.retain(|n, _| !is_free(n));
        answers.retain(|n, _| !is_free(n));
        got.retain(|n, _| !is_free(n));
        targets.retain(|n, _| !is_free(n));
        let store = &self.store;
        let is_there = |of: &Of| of.in_walk().map_or_else(|| store.is_marked(*of), |n| !is_free(&n));
        told.retain(|of, _| is_there(of));
        letters.retain(|of, _| is_there(of));
        kids.retain(|of, _| is_there(of));
        self.asked.retain(|of, _| is_there(of));
        starts.retain(|of, _| is_there(of));
        self.joined.retain(|_, of| is_there(of));
        let letters = letters.values().flat_map(|all| all.iter().copied());
        let backs = self.running.iter().filter_map(|one| one.back.as_ref());
        let backs = backs.flat_map(|back| [Some(back.from), back.sure].into_iter().flatten());
        let sure = self.together.iter().filter_map(|one| one.sure);
        let handed = self.handed.iter().flat_map(|one| one.pieces.iter().map(|piece| piece.from));
        let origins = self.origins.iter().flatten().filter_map(|one| one.sources);
        let sets: Vec<_> = letters.chain(backs).chain(sure).chain(handed).chain(origins).collect();
        self.store.swept(nodes, sets);
    }
    pub(super) fn aliased(&self, node: &Node) -> Option<Of> {
        (node.op == Op::Given && node.p == self.alias).then(|| Of::numbered(node.q))
    }

    pub(super) fn stopped_name(&self) -> Name {
        self.stopped_name
    }
    pub(super) fn is_open(&self, id: Holder) -> bool {
        self.lists.is_chosen(id) || self.shared.contains(&id)
    }
    pub(super) fn is_shared(&self, s: &State, v: Val) -> bool {
        let Some(id) = s.id_of(v) else { return false };
        self.raw.view_of(id).is_some_and(|view| self.raw.is_shared(&view)) || self.is_open(id)
    }
}
pub(super) fn units(text: &str) -> Vec<u16> {
    text.encode_utf16().collect()
}
/// The interface of an object of the browser, such as Navigator
pub(super) fn interface<'s>(s: &'s State, v: Val) -> Option<&'s str> {
    let object = s.object(v).filter(|object| object.what == Class::Object)?;
    Some(s.words.text(object.about)).filter(|about| !about.is_empty())
}
/// Whose places the browser fills: the name before the point
pub(super) fn owner<'s>(s: &'s State, v: Val) -> Option<&'s str> {
    match s.object(v) {
        Some(object) if object.what == Class::Scope => (!s.words.text(object.about).is_empty()).then_some("global"),
        _ => interface(s, v),
    }
}

/// The tables and the walk together
pub(super) struct At<'t, 's, 'a> {
    pub t: &'t mut Taint,
    pub s: &'s mut State<'a>,
}
/// What src/taint-promises.js has to know of a value
pub(super) struct Seen<'x, 'a> {
    s: &'x mut State<'a>,
    store: &'x Store,
    codes: &'x Table<Word, u32>,
}
impl promises::Values for Seen<'_, '_> {
    fn v(&self, of: Of) -> Val {
        value(self.s, self.store, of)
    }
    fn is_same(&mut self, a: Val, b: Val) -> bool {
        self.s.is_same(a, b)
    }
    fn object(&self, v: Val) -> Option<Holder> {
        self.s.object(v).map(|object| object.id)
    }
    fn is_promise(&self, v: Val) -> bool {
        self.s.object(v).is_some_and(|object| object.what == Class::Object && self.s.words.text(object.about) == "")
    }
    fn is_class(&self, v: Val) -> bool {
        self.s.what(v) == Some(Class::Native) && self.s.about(v) == "Promise"
    }
    fn function(&self, v: Val) -> Option<u32> {
        let object = self.s.object(v).filter(|object| object.what == Class::Function)?;
        self.codes.get(&object.about).copied()
    }
}
fn value(s: &State, store: &Store, of: Of) -> Val {
    match of.in_walk() {
        Some(n) => s.v(n),
        None => store.get(of).map_or(Val::Other, |own| own.v),
    }
}

impl<'a> At<'_, '_, 'a> {
    // ---- Values
    pub fn id(&self, v: Val) -> Option<Holder> {
        self.s.id_of(v)
    }
    pub fn what(&self, v: Val) -> Option<Class> {
        self.s.what(v)
    }
    pub fn is_native(&self, v: Val) -> bool {
        self.what(v) == Some(Class::Native)
    }
    pub fn is_function(&self, v: Val) -> bool {
        self.what(v) == Some(Class::Function)
    }
    pub fn is_list(&self, v: Val) -> bool {
        matches!(self.what(v), Some(Class::Array | Class::Typed))
    }
    pub fn is_scope(&self, v: Val) -> bool {
        self.what(v) == Some(Class::Scope)
    }
    /// An object that belongs to the script or the language, and not to the browser
    pub fn is_plain(&mut self, v: Val) -> bool {
        let Some(object) = self.s.object(v).copied() else { return false };
        match object.what {
            Class::Array | Class::Typed => true,
            Class::Object => self.is_buffer(v) || self.facts_of(object.about).has(Facts::HOLDS),
            _ => false,
        }
    }
    /// An object that the trace says nothing about can be a buffer.
    pub fn is_buffer(&self, v: Val) -> bool {
        self.what(v) == Some(Class::Object) && self.s.about(v).is_empty()
    }
    pub fn facts_of(&mut self, word: Word) -> Facts {
        let State { words, .. } = &*self.s;
        *self.t.facts.entry(word).or_insert_with(|| Facts::of(words.text(word)))
    }
    /// What is known of the class or function by its name
    pub fn facts(&mut self, v: Val) -> Facts {
        match self.s.object(v).map(|object| object.about) {
            Some(about) => self.facts_of(about),
            None => Facts::default(),
        }
    }
    pub fn is_same(&mut self, a: Val, b: Val) -> bool {
        self.s.is_same(a, b)
    }
    pub fn list_of(&self, v: Val) -> Option<lists::Object> {
        let object = self.s.object(v)?;
        let is_list = object.what == Class::Array;
        let first = is_list.then(|| number_of_text(self.s.words.text(object.about))).and_then(whole);
        Some(lists::Object { id: object.id, is_list, first })
    }
    pub fn units_of(&mut self, v: Val) -> Vec<u16> {
        match v {
            Val::Text(n) => self.s.texts.units(n).to_vec(),
            _ => Vec::new(),
        }
    }
    pub fn text(&mut self, units: Vec<u16>) -> Val {
        Val::Text(self.s.texts.add(units))
    }
    /// `String(v)`, or nothing for an object and what is not kept
    pub fn as_text(&mut self, v: Val) -> Option<Vec<u16>> {
        if v.is_other() || v.is_ref() {
            return None;
        }
        let text = self.s.texts.text_of(v);
        Some(self.s.texts.units(text).to_vec())
    }
    pub fn name_of_key(&mut self, v: Val) -> Key {
        match self.s.key(v) {
            Some(key) => key,
            None => self.s.keys.named("a symbol"),
        }
    }
    /// The name of a place in a sentence: `Navigator.userAgent`
    pub fn place_named(&mut self, of: &str, key: Val) -> Vec<u16> {
        let key = self.name_of_key(key);
        let mut name = units(of);
        name.push(u16::from(b'.'));
        name.extend(self.s.keys.text_of(key));
        name
    }

    // ---- Nodes
    pub fn v(&self, of: Of) -> Val {
        value(self.s, &self.t.store, of)
    }
    pub fn v_of(&self, of: Option<Of>) -> Val {
        of.map_or(Val::Undefined, |of| self.v(of))
    }
    /// A node of the walk that only stands for one of these is that one, with a value of its own.
    pub fn real(&self, of: Of) -> Of {
        of.in_walk().and_then(|n| self.t.aliased(self.s.nodes.get(n))).unwrap_or(of)
    }
    /// The number of a node of the walk, unless it only stands for one of these
    pub fn in_walk(&self, of: Of) -> Option<N> {
        of.in_walk().filter(|n| self.t.aliased(self.s.nodes.get(*n)).is_none())
    }
    pub fn node(&self, of: Of) -> Option<&Node> {
        self.in_walk(of).map(|n| self.s.nodes.get(n))
    }
    pub fn op(&self, of: Of) -> Option<Op> {
        self.node(of).map(|node| node.op)
    }
    pub fn own(&self, of: Of) -> Option<What> {
        self.t.store.get(self.real(of)).map(|own| own.what)
    }
    pub fn args(&self, of: Of) -> Vec<Of> {
        match self.t.store.get(self.real(of)) {
            Some(own) => own.args.clone(),
            None => self.in_walk(of).map_or(Vec::new(), |n| self.of_walk(self.s.nodes.args(n))),
        }
    }
    pub fn of_walk(&self, nodes: &[N]) -> Vec<Of> {
        nodes.iter().filter(|n| **n != NONE).map(|n| Of::walk(*n)).collect()
    }
    pub fn some(n: N) -> Option<Of> {
        (n != NONE).then(|| Of::walk(n))
    }
    /// The word of a call: src/shadow.js names it.
    pub fn call_name(&self, of: Of) -> &str {
        self.in_walk(of).and_then(|n| self.s.nodes.call(n)).map_or("", |call| self.s.words.text(call.name))
    }
    /// A literal, or `new` of a class of the browser: the walk shows them as calls.
    pub fn is_new(&self, of: Of) -> bool {
        matches!(self.call_name(of), "fresh" | "new")
    }
    /// What came from somewhere that the walk did not see. A text too long for the trace looks like a constant there.
    pub fn is_given(&self, of: Of) -> bool {
        self.node(of)
            .is_some_and(|node| node.op == Op::Given || (node.op == Op::Const && matches!(node.v, Val::Cut(_))))
    }
    pub fn is_const(&self, of: Of) -> bool {
        self.op(of) == Some(Op::Const)
    }

    pub fn add(&mut self, what: What, args: Vec<Of>) -> Of {
        self.t.store.add(what, args, Val::Other)
    }
    pub fn made(&mut self, args: Vec<Of>) -> Of {
        self.add(What::Made(Label::Plain), args)
    }
    pub fn together(&mut self, args: Vec<Of>) -> Of {
        self.add(What::Together, args)
    }
    pub fn maybe(&mut self, of: Of) -> Of {
        self.add(What::Maybe(Set::EMPTY), vec![of])
    }
    pub fn maybe_with(&mut self, of: Of, sure: Set) -> Of {
        self.add(What::Maybe(sure), vec![of])
    }
    pub fn fixed(&mut self, sources: Set) -> Of {
        self.add(What::Fixed(sources), Vec::new())
    }
    pub fn picked(&mut self, of: Of, by: Of) -> Of {
        let v = self.v(of);
        self.t.store.add(What::Picked, vec![of, by], v)
    }
    pub fn part_of(&mut self, text: Of, start: usize, v: Val) -> Of {
        self.t.store.add(What::Part(start as u32), vec![text], v)
    }
    pub fn source(&mut self, name: &[u16]) -> Of {
        let name = self.t.store.sets.name(name);
        self.add(What::Source(name), Vec::new())
    }
    pub fn unknown(&mut self, what: &str) -> Of {
        self.source(&units(&format!("unknown: {what}")))
    }
    /// Something the browser told now
    pub fn told_now(&mut self, name: &[u16]) -> Of {
        let of = self.source(name);
        self.t.notes.told.insert(of, self.s.steps);
        of
    }
    /// A node of the walk that stands for this one. `is_open`: whoever is given it has the value V8 says.
    pub fn into_walk(&mut self, of: Of, is_open: bool) -> N {
        of.in_walk().unwrap_or_else(|| {
            let flags = if is_open { OPEN } else { 0 };
            let mut node = Node::new(Op::Given, self.v(of));
            (node.p, node.q, node.flags) = (self.t.alias, of.number(), flags);
            let n = self.s.add(node);
            self.t.notes.stands_for.set(n, of);
            n
        })
    }

    // ---- What is noted
    pub fn by(&self, of: Of) -> Option<Of> {
        self.t.notes.by.get(of.in_walk()?)
    }
    pub fn set_by(&mut self, of: Of, by: Of) {
        if let Some(n) = of.in_walk() {
            self.t.notes.by.set(n, by);
        }
    }
    pub fn flags(&self, n: N) -> u8 {
        self.t.notes.flags.get(n).unwrap_or(0)
    }
    pub fn flag(&mut self, n: N, flag: u8) {
        let all = self.flags(n) | flag;
        self.t.notes.flags.set(n, all);
    }
    pub fn note_read(&mut self, name: Name, step: Option<u64>) {
        if !self.t.read.has(name) {
            self.t.read.set(name, Default::default());
        }
        if let (Some(step), Some(steps)) = (step, self.t.read.get_mut(name)) {
            steps.add(step);
        }
    }

    // ---- Sets of sources
    pub fn sources(&mut self, of: Of) -> Set {
        sources::sources(self, of)
    }
    pub fn union(&mut self, a: Set, b: Set) -> Set {
        self.t.store.sets.union(a, b)
    }
    pub fn union_of(&mut self, all: impl IntoIterator<Item = Set>) -> Set {
        all.into_iter().fold(Set::EMPTY, |all, one| self.union(all, one))
    }
    pub fn as_choice(&mut self, set: Set) -> Set {
        self.t.store.sets.as_choice(set)
    }
    /// What is in there for certain
    pub fn certain(&mut self, set: Set) -> Set {
        self.t.store.sets.only(set, |_, how| how == super::sets::How::Value)
    }
    /// The names that are in both. None: there was nothing yet.
    pub fn both(&mut self, a: Option<Set>, b: Set) -> Set {
        let Some(a) = a else { return b };
        let b: Those<Name> = self.t.store.sets.of(b).map(|(name, _)| name).collect();
        self.t.store.sets.only(a, |name, _| b.contains(&name))
    }
    /// Whether the second set says all that the first one does
    pub fn is_covered(&self, set: Set, by: Set) -> bool {
        let sets = &self.t.store.sets;
        set == by || sets.of(set).all(|(name, how)| sets.how(by, name).is_some_and(|other| other as u8 >= how as u8))
    }

    // ---- The tables of others
    pub fn known(&mut self) -> (&mut Lists, Known<'_>) {
        let Taint { lists, store, .. } = &mut *self.t;
        let State { nodes, keys, .. } = &mut *self.s;
        (lists, Known { nodes, store, keys })
    }
    pub fn promises(&mut self) -> (&mut Promises, Seen<'_, 'a>) {
        let Taint { promises, store, by_name, .. } = &mut *self.t;
        (promises, Seen { s: &mut *self.s, store, codes: by_name })
    }
    pub fn view(&self, v: Val) -> Option<View> {
        self.t.raw.view_of(self.s.object(v)?.id)
    }
    pub fn thing(&self, id: Holder) -> Thing {
        self.t.raw.view_of(id).map_or(Thing::Object(id), |view| Thing::Bytes(view.buffer))
    }
    pub fn touched(&self, id: Holder) -> Option<Touched> {
        self.t.touched.get(&self.thing(id)).copied()
    }
    pub fn is_known(&self, v: Val) -> bool {
        self.id(v).is_some_and(|id| self.t.born.contains(&id))
    }
    pub fn count_of(&self, v: Val) -> Option<Of> {
        let of_list = self.t.counts.get(&self.id(v)?).copied();
        of_list.or_else(|| self.t.raw.length_from(&self.view(v)?))
    }
    /// The same without the bytes of a text: each of its letters brings its own, as in `[...text]`, and nothing chose how
    /// many there are beside them.
    pub fn chosen_count(&self, v: Val) -> Option<Of> {
        self.count_of(v).filter(|count| !matches!(self.v(*count), Val::Text(_)))
    }
    pub fn running(&mut self) -> &mut Running {
        if self.t.running.is_empty() {
            self.t.running.push(Running::default());
        }
        let last = self.t.running.len() - 1;
        &mut self.t.running[last]
    }
}
/// A number of entries or bytes
pub(super) fn whole(n: f64) -> Option<u64> {
    (n >= 0.0 && n.fract() == 0.0 && n < 9e15).then_some(n as u64)
}
pub(super) type Inputs = Vec<(Of, Input)>;
