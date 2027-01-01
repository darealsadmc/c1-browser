//! What an instruction carries with it. Protections mask each program byte with a key that changes at every read, so an
//! operand is not a byte but a calculation. Whatever is made only of program bytes, addresses and such a key is one
//! operand here, with one value at each address, and the key itself is no part of the program.

use super::{name_in, variables_in, Opcode, Way};
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::instructions::fixed::id_of;
use crate::lifted::{is_it, Id, Lifted, Place, Step, Write};
use crate::value::Val;
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};

/// Something that can be a key. Interpreters that keep all they have in one list keep it there as well, at an address
/// that is always the same.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Holder {
    Variable(Id),
    Entry(F, F),
}
impl Holder {
    fn of(e: &Write) -> Option<Holder> {
        match (e.target, e.place) {
            (Some((object, key)), _) => Some(Holder::Entry(object, key)),
            (None, Place::Variable(name)) => Some(Holder::Variable(name)),
            _ => None,
        }
    }
    /// An entry at an address that is always the same, or nothing for any other formula
    fn fixed(all: &Formulas, f: F) -> Option<Holder> {
        let (holder, at) = (all.part(f, 0)?, all.part(f, 1)?);
        let is_named = all.is(holder, Kind::VAR) || all.is(holder, Kind::OBJECT);
        (is_named && all.is(at, Kind::NUM)).then_some(Holder::Entry(holder, at))
    }
}

#[derive(Clone)]
pub struct Operands {
    pub keys: HashSet<Holder>,
    /// Numbers that the script itself put into variables before, `var MUL = 77`, and that no instruction changes
    pub constants: HashSet<Id>,
    /// Lists that hold something else for another input
    unsaid: HashSet<Id>,
    /// Each instruction is a list of its own, and none writes into such a list or hands it to somebody.
    pub has_entries: bool,
    written: HashSet<Id>,
    changing: HashSet<Id>,
    /// What `is` said, for as long as the keys stay
    known: RefCell<HashMap<F, bool>>,
}

/// What was read from the program
fn is_read(kind: Kind) -> bool {
    matches!(kind, Kind::OP | Kind::NEXT | Kind::AT | Kind::OPCODE)
}
fn is_from_program(kind: Kind) -> bool {
    is_read(kind) || matches!(kind, Kind::TO | Kind::PC | Kind::HERE | Kind::NUM)
}
fn is_no_operand(kind: Kind) -> bool {
    let is_place = matches!(kind, Kind::CELL | Kind::CHAR | Kind::OBJECT | Kind::RESULT | Kind::GIVEN | Kind::GLOBAL);
    is_place || matches!(kind, Kind::INVOKE | Kind::THREW | Kind::NEW | Kind::FRESH | Kind::CLOSURE)
}
/// Some programs hold each instruction as a list of its own: an entry of such a list, or of one inside it.
pub fn is_entry(all: &Formulas, mut f: F) -> bool {
    loop {
        let (true, Some(holder), Some(key)) = (all.is(f, Kind::CELL), all.part(f, 0), all.part(f, 1)) else {
            return false;
        };
        if !all.is(key, Kind::NUM) {
            return false;
        }
        if is_read(all.kind(holder)) {
            return true;
        }
        f = holder;
    }
}
/// Built-in functions that give the same for the same
const PURE: [&str; 48] = [
    "imul",
    "fromCharCode",
    "fromCodePoint",
    "charCodeAt",
    "codePointAt",
    "charAt",
    "at",
    "abs",
    "ceil",
    "floor",
    "round",
    "trunc",
    "sign",
    "sqrt",
    "pow",
    "min",
    "max",
    "log",
    "exp",
    "sin",
    "cos",
    "tan",
    "atan",
    "atan2",
    "clz32",
    "fround",
    "hypot",
    "cbrt",
    "log2",
    "log10",
    "String",
    "Number",
    "Boolean",
    "parseInt",
    "parseFloat",
    "toString",
    "valueOf",
    "slice",
    "substring",
    "substr",
    "indexOf",
    "join",
    "concat",
    "bind",
    "keys",
    "isArray",
    "from",
    "get",
];
const PURE_TOO: [&str; 4] = ["has", "hasOwn", "hasOwnProperty", "split"];

/// The formulas that each of them gets, in the order in which they were found
type Written = Vec<(Holder, Vec<F>)>;

impl Operands {
    pub fn new(all: &Formulas, opcodes: &[Opcode], lasting: &HashSet<Id>, lifted: &Lifted) -> Self {
        let ways: Vec<&Way> = opcodes.iter().flat_map(|o| &o.blocks).flat_map(|(_, ways)| ways).collect();
        let varied = varied_places(all, lifted);
        let mut written: Written = Vec::new();
        let mut numbers: HashMap<Holder, usize> = HashMap::new();
        let mut lost = HashSet::new();
        for e in ways.iter().flat_map(|w| &w.effects) {
            let Some(holder) = Holder::of(e) else { continue };
            if varied.contains(&e.place) {
                lost.insert(holder);
            }
            let n = *numbers.entry(holder).or_insert_with(|| {
                written.push((holder, Vec::new()));
                written.len() - 1
            });
            written[n].1.push(e.f);
        }
        let mut one = Self {
            keys: HashSet::new(),
            constants: HashSet::new(),
            unsaid: lifted.runs.iter().flat_map(|run| run.unsaid.iter().copied()).collect(),
            has_entries: ways.iter().all(|w| leaves_instructions(all, w)),
            written: written.iter().filter_map(|(holder, _)| holder.name()).collect(),
            changing: with_views(lists_that_change(all, &ways), lifted),
            known: RefCell::default(),
        };
        one.constants = constants_of(lifted);
        one.constants.retain(|name| !one.written.contains(name) && !one.changing.contains(name));
        let can_be_key = |holder: &Holder| match *holder {
            Holder::Variable(name) => lasting.contains(&name),
            Holder::Entry(object, key) => is_fixed(all, object, key) && !lost.contains(holder),
        };
        one.keys = written.iter().map(|(holder, _)| *holder).filter(can_be_key).collect();
        one.keep_keys(all, &written, &ways);
        let varying = keys_that_vary(&one.keys, lifted);
        if !varying.is_empty() {
            one.keys.retain(|key| !varying.contains(key));
            one.known.borrow_mut().clear();
            one.keep_keys(all, &written, &ways);
        }
        one
    }
    /// Whether nothing writes a variable, or into what it holds
    fn is_fixed_name(&self, name: Id) -> bool {
        !self.written.contains(&name) && !self.changing.contains(&name)
    }
    /// Drops what is no key, until nothing is left that depends on something else.
    fn keep_keys(&mut self, all: &Formulas, written: &Written, ways: &[&Way]) {
        let mut is_changed = true;
        while is_changed {
            is_changed = false;
            for (holder, formulas) in written {
                if !self.keys.contains(holder) {
                    continue;
                }
                if formulas.iter().all(|f| self.is(all, *f)) && self.only_decodes(all, *holder, ways, formulas) {
                    continue;
                }
                self.keys.remove(holder);
                self.known.borrow_mut().clear();
                is_changed = true;
            }
        }
    }
    /// A key is only used to decode what was read from the program. The height of a stack is calculated from the
    /// program too, but it is an address of its own.
    /// It is made of what was read, or moves on by itself, `key * 77 + 41`: then something has to be decoded with it.
    fn only_decodes(&self, all: &Formulas, holder: Holder, ways: &[&Way], formulas: &[F]) -> bool {
        #[derive(Clone, Copy)]
        struct Part {
            has_key: bool,
            is_read: bool,
            decodes: bool,
        }
        let mut known: HashMap<F, Part> = HashMap::new();
        let mut look = |f: F| {
            if let Some(part) = known.get(&f) {
                return *part;
            }
            for g in all.within(f) {
                if known.contains_key(&g) {
                    continue;
                }
                let kind = all.kind(g);
                let is_it = match kind {
                    Kind::VAR => name_in(all, g).map(Holder::Variable) == Some(holder),
                    Kind::CELL => Holder::fixed(all, g) == Some(holder),
                    _ => false,
                };
                let parts: Vec<Part> = all.parts(g).map(|part| known[&part]).collect();
                let has_key = is_it || parts.iter().any(|part| part.has_key);
                let is_read = is_read(kind) || parts.iter().any(|part| part.is_read);
                let decodes = !has_key || if self.is(all, g) { is_read } else { parts.iter().all(|part| part.decodes) };
                known.insert(g, Part { has_key, is_read, decodes });
            }
            known[&f]
        };
        let is_from_byte = |f: &F| all.within(*f).into_iter().any(|g| matches!(all.kind(g), Kind::OP | Kind::NEXT));
        let mut is_used = formulas.iter().any(is_from_byte);
        for w in ways {
            let others = w.effects.iter().filter(|e| Holder::of(e) != Some(holder));
            let others = others.flat_map(|e| [Some(e.f), e.target.map(|t| t.0), e.target.map(|t| t.1)]).flatten();
            let asked = w.conditions.iter().map(|(f, _)| *f);
            let mut is_decoding = true;
            for f in others.chain(asked).chain(w.calls.iter().copied()).chain(w.next).chain(w.returns()) {
                let part = look(f);
                is_used |= part.has_key;
                is_decoding &= part.decodes;
            }
            if !is_decoding {
                return false;
            }
        }
        is_used
    }
    /// Gives keys the names that `spell` knows, and tells where all keys and constants lie.
    pub fn name_keys(&mut self, all: &mut Formulas, mut spell: impl FnMut(&mut Formulas, F) -> F) -> Vec<F> {
        let mut places = Vec::new();
        for key in self.keys.iter().copied().collect::<Vec<_>>() {
            let place = match key {
                Holder::Variable(name) => all.variable(name),
                Holder::Entry(object, key) => all.make_as(Kind::CELL, &[Item::Formula(object), Item::Formula(key)]),
            };
            let place = spell(all, place);
            places.push(place);
            let named = match (all.kind(place), all.part(place, 0), all.part(place, 1)) {
                (Kind::VAR, ..) => name_in(all, place).map(Holder::Variable),
                (_, Some(object), Some(key)) => Some(Holder::Entry(object, key)),
                _ => None,
            };
            self.keys.extend(named);
        }
        self.known.borrow_mut().clear();
        for name in self.constants.iter().copied().collect::<Vec<_>>() {
            places.push(all.variable(name));
        }
        places
    }
    /// The same for a place
    pub fn is_key_at(&self, to: crate::loops::To) -> bool {
        self.keys.contains(&match to {
            crate::loops::To::Entry(object, key) => Holder::Entry(object, key),
            crate::loops::To::Variable(name) => Holder::Variable(name),
        })
    }
    /// Constants alone keep their names. An address is none, `here + 3`: it is another number for each instruction.
    fn is_constant(&self, all: &Formulas, f: F) -> bool {
        all.within(f).into_iter().all(|g| match all.kind(g) {
            Kind::VAR => name_in(all, g).is_some_and(|name| self.constants.contains(&name)),
            kind => !is_from_program(kind),
        })
    }
    /// The largest parts of a formula that are operands, each once
    pub fn within(&self, all: &Formulas, f: F) -> Vec<F> {
        let (mut open, mut seen, mut found) = (vec![f], HashSet::new(), Vec::new());
        while let Some(g) = open.pop() {
            if !seen.insert(g) {
                continue;
            }
            if !self.is(all, g) {
                open.extend(all.parts(g).rev());
            } else if !all.is(g, Kind::NUM) && !self.is_constant(all, g) {
                found.push(g);
            }
        }
        found
    }
    /// Calls `make` for the largest parts of a formula that are operands.
    pub fn replace(&self, all: &mut Formulas, f: F, mut make: impl FnMut(&mut Formulas, F) -> F) -> F {
        let (mut open, mut seen) = (vec![f], HashSet::from([f]));
        while let Some(g) = open.pop() {
            if !self.is(all, g) {
                open.extend(all.parts(g).filter(|part| seen.insert(*part)));
            }
        }
        let mut parts: Vec<F> = seen.into_iter().collect();
        parts.sort_unstable(); // What it is made of was there before it
        let mut now: HashMap<F, F> = HashMap::new();
        for g in parts {
            let is_kept = all.is(g, Kind::NUM) || (self.is(all, g) && self.is_constant(all, g));
            let made = if is_kept {
                g
            } else if self.is(all, g) {
                make(all, g)
            } else {
                let changed = |item: &Item| match item {
                    Item::Formula(part) => Item::Formula(now[part]),
                    item => *item,
                };
                let items: Vec<Item> = all.items(g).iter().map(changed).collect();
                all.make_as(all.kind(g), &items)
            };
            now.insert(g, made);
        }
        now[&f]
    }
    /// Whether an effect only moves the key on.
    pub fn is_key(&self, e: &Write) -> bool {
        Holder::of(e).is_some_and(|holder| self.keys.contains(&holder))
    }
    /// Whether a formula depends on nothing but the instruction and the key
    pub fn is(&self, all: &Formulas, f: F) -> bool {
        if let Some(is) = self.known.borrow().get(&f) {
            return *is;
        }
        for g in all.within(f) {
            if !self.known.borrow().contains_key(&g) {
                let is = self.is_one(all, g);
                self.known.borrow_mut().insert(g, is);
            }
        }
        self.known.borrow()[&f]
    }
    /// The same where that is known of its parts
    fn is_one(&self, all: &Formulas, f: F) -> bool {
        let known = self.known.borrow();
        let kind = all.kind(f);
        if is_from_program(kind) {
            return true;
        }
        let is_constant = |name| self.constants.contains(&name);
        match kind {
            Kind::VAR => {
                return name_in(all, f).is_some_and(|n| self.keys.contains(&Holder::Variable(n)) || is_constant(n))
            }
            Kind::CELL => {
                let is_key = Holder::fixed(all, f).is_some_and(|holder| self.keys.contains(&holder));
                return is_key || (self.has_entries && is_entry(all, f));
            }
            Kind::CALL => {
                // A look into a list that never changes, such as "does a new key begin here"
                if let Some(Item::Formula(object)) = all.item(f, 1) {
                    if all.is(object, Kind::VAR) {
                        let is_fixed = name_in(all, object)
                            .is_some_and(|name| self.is_fixed_name(name) && !self.unsaid.contains(&name));
                        return is_fixed && all.parts(f).skip(1).all(|part| known[&part]);
                    }
                }
                let is_pure = |name| PURE.iter().chain(&PURE_TOO).any(|pure| all.is_word(name, pure));
                if !name_in(all, f).is_some_and(is_pure) {
                    return false;
                }
            }
            kind if is_no_operand(kind) => return false,
            _ => {}
        }
        all.parts(f).all(|part| known[&part])
    }
}
impl Holder {
    fn name(self) -> Option<Id> {
        if let Holder::Variable(name) = self {
            Some(name)
        } else {
            None
        }
    }
}
impl Way {
    pub(super) fn returns(&self) -> Option<F> {
        if let crate::lifted::Ends::Returns(f) = self.ends {
            Some(f)
        } else {
            None
        }
    }
}

fn is_fixed(all: &Formulas, object: F, key: F) -> bool {
    let is_named = all.is(object, Kind::VAR) || all.is(object, Kind::OBJECT);
    is_named && all.is(key, Kind::NUM)
}
/// Places in memory that an instruction wrote to at an address that it calculated. Such a one is no key.
fn varied_places(all: &Formulas, lifted: &Lifted) -> HashSet<Place> {
    let effects = lifted.steps.iter().flat_map(|step| &step.stretches).flat_map(|s| s.effects());
    effects.filter(|e| e.target.is_some_and(|(_, key)| !all.is(key, Kind::NUM))).map(|e| e.place).collect()
}
fn constants_of(lifted: &Lifted) -> HashSet<Id> {
    let Some((first, others)) = lifted.runs.split_first() else { return HashSet::new() };
    first.constants.iter().copied().filter(|name| others.iter().all(|run| run.constants.contains(name))).collect()
}
fn leaves_instructions(all: &Formulas, w: &Way) -> bool {
    let is_instruction = |object: F| is_read(all.kind(object)) || is_entry(all, object);
    let hands_on = |f: F| all.parts(f).any(|part| is_read(all.kind(part)) && !all.is(part, Kind::OPCODE));
    !w.effects.iter().any(|e| e.target.is_some_and(|(object, _)| is_instruction(object)))
        && !w.calls.iter().any(|f| hands_on(*f))
}
/// Variables whose list or object an instruction writes into, or hands to something that could
fn lists_that_change(all: &Formulas, ways: &[&Way]) -> HashSet<Id> {
    let mut names = HashSet::new();
    for w in ways {
        let objects = w.effects.iter().filter_map(|e| e.target).map(|(object, _)| object);
        names.extend(objects.filter(|f| all.is(*f, Kind::VAR)).filter_map(|f| name_in(all, f)));
        names.extend(w.calls.iter().flat_map(|f| variables_in(all, *f)));
    }
    names
}
/// The same with the variables that show the bytes of such a list through another view: `words[0] = x; bytes.join()`
fn with_views(mut names: HashSet<Id>, lifted: &Lifted) -> HashSet<Id> {
    let views = &lifted.beside.views;
    if views.is_empty() || !crate::repairs::are_on() {
        return names;
    }
    let stretches = || lifted.steps.iter().flat_map(|step| &step.stretches);
    let named = |(place, v): &(Place, Val)| match place {
        Place::Variable(name) => Some((*name, id_of(*v)?)),
        _ => None,
    };
    let held: HashSet<(Id, u32)> = stretches().flat_map(|s| s.reads.iter().filter_map(named)).collect();
    let written = stretches().flat_map(|s| &s.written).filter_map(|(place, _)| match place {
        Place::Entry(id, _) => Some(*id),
        _ => None,
    });
    let changed: HashSet<u32> =
        written.chain(held.iter().filter(|(name, _)| names.contains(name)).map(|(_, id)| *id)).collect();
    let shown: HashSet<u32> = changed.iter().filter_map(|id| views.get(id)).flatten().copied().collect();
    names.extend(held.iter().filter(|(_, id)| shown.contains(id)).map(|(name, _)| *name));
    names
}

/// The program is the same each time an address is reached, so its key is as well, over whichever way it came. A place
/// that ever held something else there is a value that the program calculates, also when it does that with nothing but
/// its own numbers: `m = 5` on one way and `m = 9` on the other. If each address always had the same, that holds for
/// all ways that can be put together from the recorded ones.
fn keys_that_vary(keys: &HashSet<Holder>, lifted: &Lifted) -> HashSet<Holder> {
    let mut varying = HashSet::new();
    if keys.is_empty() {
        return varying;
    }
    let writes = |step: &Step| -> Vec<(Holder, Place, Val)> {
        let effects = step.stretches.iter().flat_map(|s| s.effects());
        let of = |e: Write| Some((Holder::of(&e).filter(|holder| keys.contains(holder))?, e.place, e.v));
        effects.filter_map(of).collect()
    };
    // For each run where a key lies, and what it holds, if anything wrote or read it yet
    let place = |holder: &Holder| holder.name().map(Place::Variable);
    let fresh: HashMap<Holder, (Option<Place>, Option<Val>)> =
        keys.iter().map(|holder| (*holder, (place(holder), None))).collect();
    let mut held = vec![fresh; lifted.runs.len()];
    let steps: Vec<_> = lifted.steps.iter().map(|step| (step, writes(step))).collect();
    for (step, writes) in &steps {
        for (holder, place, _) in writes {
            held[step.run].entry(*holder).or_default().0 = Some(*place);
        }
    }
    let mut before: HashMap<(Option<u32>, u64, Id, Holder), Option<Val>> = HashMap::new();
    for (step, writes) in &steps {
        for (holder, (place, v)) in &mut held[step.run] {
            // Before anything wrote it, only a read shows what is in there.
            let read = step.stretches.first().zip(*place).and_then(|(s, place)| s.read(place));
            *v = read.or(*v);
            let at = (lifted.runs[step.run].program, step.pc.to_bits(), step.kind, *holder);
            let was = *before.entry(at).or_insert(*v);
            let is_same = match (was, *v) {
                (Some(a), Some(b)) => is_it(a, b),
                (a, b) => a.is_none() && b.is_none(),
            };
            if !is_same {
                varying.insert(*holder);
            }
        }
        for (holder, _, v) in writes {
            held[step.run].entry(*holder).or_default().1 = Some(*v);
        }
    }
    varying
}
