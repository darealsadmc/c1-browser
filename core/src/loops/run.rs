//! What an instruction has done after so many rounds, in formulas of what was there before it.

use super::buffers::Buffers;
use super::{Asked, Call, Effect, Ends, Id, Instruction, Known, Tables, To, Told, Unknown, Unrolled, Way};
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::value::Val;
use crate::walk::place::{Set, Table};
use std::collections::HashSet;

/// Parts of a formula. Each round can double it, and nobody reads one of this size.
const LARGEST: u64 = 50_000;
/// Calculations in each other. Dozens of rounds written into one line say less than the loop, and whoever goes
/// through such a formula needs a deep stack.
const DEEPEST: u32 = 64;

#[derive(Clone, Copy, PartialEq)]
enum Is {
    /// What the place holds now
    Last,
    /// Written over, but a call can have seen it
    Seen,
    Gone,
}
struct Write {
    e: Effect,
    /// The formula of the place
    place: F,
    is: Is,
}
/// The writes into one object, by their numbers
#[derive(Default)]
struct Entries {
    /// With a number as their key
    numbered: Vec<usize>,
    others: Vec<usize>,
}
pub struct Run<'a, 't> {
    n: InstructionAt<'a, 't>,
    /// It follows a recording, and so it may ask whether two places are the same.
    asks: bool,
    here: Option<f64>,
    /// The formula for it, if it lay in memory
    kept: Option<F>,
    is_caught: bool,
    /// All of them in their order. The number of a write is its place in here.
    writes: Vec<Write>,
    /// Place -> what was written there last
    last: Table<F, usize>,
    /// Each object that was written into, in the order of the first writes
    objects: Vec<F>,
    entries: Table<F, Entries>,
    /// How long a list is now, for those whose length was written
    lengths: Table<F, F>,
    /// Writes of a length
    cuts: Vec<usize>,
    calls: Vec<Call>,
    /// The round that is worked out now
    going: Option<&'a Way>,
    buffers: Buffers,
    conditions: Vec<Asked>,
    /// Places with a formula that looks into a list which was written to since, or given to a call:
    /// `s += list.join(); list[0] = 1`
    stale: Set<F>,
    /// Places in lists of its own that were read, and only the list itself says what was there
    unsaid: Vec<(F, F)>,
    is_doing: bool,
    /// What has to be true as well so that what was read here is right
    apart: Vec<Asked>,
    next: Option<F>,
    ends: Ends,
}
struct InstructionAt<'a, 't> {
    pc: f64,
    opcode: Val,
    byte: &'a dyn Fn(f64) -> Option<Val>,
    key: &'a Table<F, Val>,
    operands: &'a Table<F, Val>,
    tables: &'t mut dyn Tables,
}

fn is_making(all: &mut Formulas, f: F) -> bool {
    match all.kind(f) {
        Kind::NEW | Kind::FRESH => true,
        Kind::CALL => is_item(all, f, "Array"),
        _ => false,
    }
}
fn is_item(all: &Formulas, f: F, word: &str) -> bool {
    matches!(all.item(f, 0), Some(Item::Value(Val::Text(n))) if all.is_word(n, word))
}
fn is_whole(n: f64) -> bool {
    n.is_finite() && n.fract() == 0.0
}
/// `new Array(3)`: with one number it says how long the list is, with anything else what is in it. Of `[1, 2]` the
/// entries are written one by one.
fn length_made(all: &Formulas, f: F) -> Option<f64> {
    if all.is(f, Kind::FRESH) {
        return is_item(all, f, "array").then_some(0.0);
    }
    let what = all.part(f, 0).filter(|what| all.is(f, Kind::NEW) && all.is(*what, Kind::GLOBAL))?;
    if !is_item(all, what, "Array") || all.items(f).len() != 2 {
        return None;
    }
    let is_length = |n: &f64| is_whole(*n) && (0.0..=f64::from(u32::MAX)).contains(n) && !n.is_sign_negative();
    all.part(f, 1).and_then(|length| all.as_number(length)).filter(is_length)
}
fn is_name(all: &Formulas, f: F) -> bool {
    matches!(all.value(f), Some(Item::Value(Val::Text(_))))
}
fn is_length(all: &Formulas, key: F) -> bool {
    is_name(all, key) && is_item(all, key, "length")
}
/// Whether it gives a number, so that it names an entry and no method
fn is_count(all: &Formulas, f: F) -> bool {
    match (all.kind(f), all.part(f, 0), all.part(f, 1)) {
        (Kind::NUM, ..) => all.as_number(f).is_some(),
        (Kind::CELL, _, Some(key)) => is_length(all, key),
        (Kind::ADD, Some(a), Some(b)) => is_count(all, a) && is_count(all, b),
        (kind, ..) => [
            Kind::SUBTRACT,
            Kind::MULTIPLY,
            Kind::REMAINDER,
            Kind::AND,
            Kind::OR,
            Kind::XOR,
            Kind::LEFT,
            Kind::RIGHT,
            Kind::UNSIGNED,
            Kind::NEG,
        ]
        .contains(&kind),
    }
}
/// Whether a key can be no name of a function that every list has, such as 'push'. With a number behind it, it is a
/// number or a text that ends with one.
fn is_entry_key(all: &Formulas, f: F) -> bool {
    let behind = all.part(f, 1).filter(|_| all.is(f, Kind::ADD));
    all.as_number(behind.unwrap_or(f)).is_some()
}
fn is_yes_or_no(all: &Formulas, f: F) -> bool {
    let kind = all.kind(f);
    kind == Kind::NOT
        || (Kind::EQUAL.0..=Kind::AT_LEAST.0).contains(&kind.0)
        || matches!(all.value(f), Some(Item::Value(Val::Bool(_))))
}
/// What it counts from, and how far from there. A constant that stands alone counts from itself.
fn offset_of(all: &Formulas, f: F) -> (F, f64) {
    match (all.part(f, 0), all.part(f, 1).and_then(|n| all.as_number(n))) {
        (Some(base), Some(n)) if all.is(f, Kind::ADD) => (base, n),
        _ => (f, 0.0),
    }
}
/// The same, with all numbers counted from nothing
fn from_base(all: &Formulas, f: F) -> (Option<F>, f64) {
    if let Some(n) = all.as_number(f) {
        return (None, n);
    }
    let (base, n) = offset_of(all, f);
    (Some(base), n)
}
/// Whether a key names an entry that is found from the end of its list, `list[list.length - 1]`
fn is_before_end(all: &Formulas, key: F, length: F) -> bool {
    let (base, n) = offset_of(all, key);
    base == length && n < 0.0
}
/// The length of a list, by what is known of it, behind a write to an entry of it
fn longer_by(all: &mut Formulas, length: F, key: F) -> Told<F> {
    if is_yes_or_no(all, key) {
        return Err(Unknown); // `list[true]` is a name and no entry
    }
    let is_max = all.is(length, Kind::CALL) && is_item(all, length, "max");
    let mut ends: Vec<F> = if is_max { all.parts(length).skip(1).collect() } else { vec![length] };
    let one = all.number(1.0);
    let after = all.make_as(Kind::ADD, &[Item::Formula(key), Item::Formula(one)]);
    let after = all.fold(after);
    let (base, at) = from_base(all, after);
    // Each round of a loop can write there.
    match ends.iter().position(|f| from_base(all, *f).0 == base) {
        None => ends.push(after),
        Some(same) if at > from_base(all, ends[same]).1 => ends[same] = after,
        Some(_) => return Ok(length),
    }
    if let [end] = ends[..] {
        return Ok(end);
    }
    let (max, nothing) = (all.word("max"), all.constant(Val::Undefined));
    let mut items = vec![Item::Value(Val::Text(max)), Item::Formula(nothing)];
    items.extend(ends.into_iter().map(Item::Formula));
    Ok(all.make_as(Kind::CALL, &items))
}
fn text_of(all: &mut Formulas, f: F) -> Option<u32> {
    let Some(Item::Value(v)) = all.value(f) else { return None };
    let text = all.text_of_value(v);
    match all.settled(Val::Text(text)) {
        Val::Text(text) => Some(text),
        _ => None,
    }
}
/// Whether two keys of one object never name the same place
fn is_other_key(all: &mut Formulas, a: F, b: F) -> bool {
    if all.is(a, Kind::NUM) && all.is(b, Kind::NUM) {
        return a != b && text_of(all, a) != text_of(all, b);
    }
    if is_name(all, a) && is_count(all, b) || is_name(all, b) && is_count(all, a) {
        return true;
    }
    let ((base, x), (other, y)) = (offset_of(all, a), offset_of(all, b));
    base == other && x != y && is_count(all, a) && is_count(all, b)
}
/// Two names that the code spells out differ in every object. The length of a list follows from its entries.
fn are_other_names(all: &Formulas, a: F, b: F) -> bool {
    a != b && is_name(all, a) && is_name(all, b) && !is_length(all, a) && !is_length(all, b)
}
/// The number of a key that names one entry and nothing else. `list[-0]` is `list[0]`.
fn is_numbered(all: &Formulas, key: F) -> bool {
    all.as_number(key).is_some_and(|n| n != 0.0 || !n.is_sign_negative())
}

impl<'a, 't> Run<'a, 't> {
    pub fn new(n: &Instruction<'a>, tables: &'t mut dyn Tables, asks: bool) -> Self {
        let Instruction { pc, opcode, byte, key, operands, .. } = *n;
        Run {
            n: InstructionAt { pc, opcode, byte, key, operands, tables },
            asks,
            here: None,
            kept: None,
            is_caught: n.is_caught,
            writes: Vec::new(),
            last: Table::default(),
            objects: Vec::new(),
            entries: Table::default(),
            lengths: Table::default(),
            cuts: Vec::new(),
            calls: Vec::new(),
            going: None,
            buffers: Buffers::default(),
            conditions: Vec::new(),
            stale: Set::default(),
            unsaid: Vec::new(),
            is_doing: false,
            apart: Vec::new(),
            next: None,
            ends: Ends::Open,
        }
    }
    fn byte(&self, all: &mut Formulas, address: f64) -> Option<F> {
        (self.n.byte)(address).filter(|v| v.is_plain()).map(|v| all.constant(v))
    }
    fn held(all: &mut Formulas, held: &Table<F, Val>, place: F) -> Option<F> {
        held.get(&place).filter(|v| v.is_plain()).map(|v| all.constant(*v))
    }
    /// A formula of one round, in formulas of what was there before the instruction. Each part is worked out behind its
    /// own parts, from left to right: that is the order in which the instruction asks its questions.
    fn fill(&mut self, all: &mut Formulas, f: F, calls: usize) -> Told<F> {
        let (mut open, mut done): (Vec<F>, Table<F, F>) = (vec![f], Table::default());
        while let Some(one) = open.last().copied() {
            if done.contains_key(&one) {
                open.pop();
                continue;
            }
            let left = all.parts(one).find(|part| !done.contains_key(part));
            if let Some(part) = left {
                open.push(part);
                continue;
            }
            let items = all.items(one).iter();
            let items: Vec<Item> = items
                .map(|item| if let Item::Formula(part) = item { Item::Formula(done[part]) } else { *item })
                .collect();
            let g = all.make_as(all.kind(one), &items);
            let g = self.filled(all, g, calls)?;
            done.insert(one, g);
        }
        let filled = all.fold(done[&f]);
        if all.size(filled) > LARGEST || all.depth(filled) > DEEPEST {
            Err(Unknown)
        } else {
            Ok(filled)
        }
    }
    fn filled(&mut self, all: &mut Formulas, g: F, calls: usize) -> Told<F> {
        let kind = all.kind(g);
        let offset = all.offset(g);
        Ok(match (kind, offset) {
            (Kind::PC, Some(n)) => all.number(self.n.pc + n),
            (Kind::OPCODE, _) => all.constant(self.n.opcode),
            (Kind::OP, Some(n)) => self.byte(all, self.n.pc + n).unwrap_or(g),
            (Kind::HERE, Some(n)) => match self.kept {
                Some(kept) if n == 0.0 => kept,
                Some(kept) => {
                    let by = all.number(n);
                    all.make_as(Kind::ADD, &[Item::Formula(kept), Item::Formula(by)])
                }
                None => all.number(self.here.ok_or(Unknown)? + n),
            },
            (Kind::AT, Some(n)) => self.byte(all, self.here.ok_or(Unknown)? + n).unwrap_or(g),
            (Kind::RESULT | Kind::THREW, Some(n)) => {
                let n = n as i64 + calls as i64;
                let told = usize::try_from(n).ok().filter(|_| kind == Kind::RESULT).and_then(|n| self.buffers.told(n));
                told.unwrap_or_else(|| step_of(all, kind, n))
            }
            (Kind::VAR, _) if self.stale.contains(&g) => return Err(Unknown),
            (Kind::VAR, _) => match self.last.get(&g) {
                Some(at) => self.writes[*at].e.f,
                None => Self::held(all, self.n.key, g).unwrap_or(g),
            },
            (Kind::IN, _) => {
                self.is_untouched(all, all.part(g, 1))?;
                g
            }
            (Kind::CALL, _) => {
                let asked = match all.name(g, 0).as_deref() {
                    Some("hasOwn") => Some(all.part(g, 2)),
                    Some("hasOwnProperty" | "in") => Some(all.part(g, 1)),
                    _ => None,
                };
                asked.map_or(Ok(()), |asked| self.is_untouched(all, asked))?;
                g
            }
            (Kind::CELL, _) => {
                if is_operand(all, g) {
                    return Ok(Self::held(all, self.n.operands, g).unwrap_or(g));
                }
                let (Some(object), Some(key)) = (all.part(g, 0), all.part(g, 1)) else { return Ok(g) };
                let (object, key) = (all.fold(object), all.fold(key));
                self.read(all, object, key)?
            }
            _ => g,
        })
    }
    /// Those that stay a call, in the round that is worked out now as well
    fn call(&self, n: i64) -> Option<F> {
        let n = usize::try_from(n).ok()?;
        match self.calls.get(n) {
            Some(call) => Some(call.f),
            None => self.going.and_then(|way| way.calls.get(n - self.calls.len())).map(|call| call.f),
        }
    }
    fn is_made(&self, all: &mut Formulas, f: F) -> bool {
        all.result(f).and_then(|n| self.call(n)).is_some_and(|f| is_making(all, f))
    }
    /// The last writes into an object
    fn written_into(&self, object: F) -> impl DoubleEndedIterator<Item = usize> + use<'_, 'a, 't> {
        let entries = self.entries.get(&object);
        let all = entries.into_iter().flat_map(|of| of.numbered.iter().chain(&of.others));
        all.copied().filter(|at| self.writes[*at].is == Is::Last)
    }
    fn key_of(&self, at: usize) -> F {
        if let To::Entry(_, key) = self.writes[at].e.to {
            key
        } else {
            self.writes[at].place
        }
    }
    /// The keys of the last writes into an object, in their order
    fn keys(&self, object: F) -> Vec<F> {
        let mut all: Vec<usize> = self.written_into(object).collect();
        all.sort_unstable();
        all.into_iter().map(|at| self.key_of(at)).collect()
    }
    /// Whether something else can have come by an object that this instruction made
    fn is_handed_on(&self, all: &Formulas, made: F) -> bool {
        self.calls.iter().any(|call| mentions(all, call.f, made)) || self.is_stored(all, made)
    }
    fn is_stored(&self, all: &Formulas, made: F) -> bool {
        let is_in = |w: &Write| w.is == Is::Last && matches!(w.e.to, To::Entry(..)) && mentions(all, w.e.f, made);
        self.writes.iter().any(is_in)
    }
    /// How long an array is after entries were written that can lie behind its end, or nothing if there are none. Two
    /// of `list[list.length] = 5` in one instruction are two entries.
    fn length_after(&mut self, all: &mut Formulas, list: F, length: F) -> Told<Option<F>> {
        let mut keys = self.keys(list);
        keys.retain(|key| !is_name(all, *key) && !is_before_end(all, *key, length));
        if keys.is_empty() {
            return Ok(None);
        }
        if !self.n.tables.is_array(all, list) {
            return Err(Unknown);
        }
        keys.into_iter().try_fold(length, |length, key| longer_by(all, length, key)).map(Some)
    }
    /// The same for a list of which this instruction has set the length before, such as one that it took an entry from
    fn grow(&mut self, all: &mut Formulas, list: F, key: F, since: usize) -> Told<()> {
        let Some(length) = self.lengths.get(&list).copied().filter(|_| !is_name(all, key)) else { return Ok(()) };
        let longer = longer_by(all, length, key)?;
        self.lengths.insert(list, longer);
        // What stands right behind the end takes the place of an entry that was taken off. With a gap in between, or a
        // call that saw the shorter list, that length is written first, and the entry makes the list longer again.
        let place = length_of(all, list);
        if let Some(at) = self.last.get(&place).copied() {
            let is_behind = self.writes[at].e.f == length && all.fold(key) == length;
            if is_behind && !self.is_looked_at(all, at, since) {
                self.writes[at].e.f = longer;
            }
        }
        Ok(())
    }
    /// An entry of a list that was made shorter can be gone, if it is not found from the end. The shortest that the
    /// list was since counts, also if other entries made it longer again.
    fn is_still_there(&mut self, all: &mut Formulas, list: F, key: F, own: Option<usize>) -> Told<()> {
        if is_name(all, key) {
            return Ok(());
        }
        let mut shortest: Vec<(Option<F>, F, f64)> = Vec::new(); // What a length counts from, it, and how far from there
        for cut in self.cuts.clone() {
            let Write { e: Effect { to: To::Entry(object, _), f, .. }, .. } = self.writes[cut] else { continue };
            if own.is_some_and(|own| cut < own) {
                continue;
            }
            if object != list {
                if !self.is_apart(all, object, list) {
                    return Err(Unknown);
                }
                continue;
            }
            if is_before_end(all, key, f) {
                continue;
            }
            let (base, at) = from_base(all, f);
            match shortest.iter_mut().find(|(one, ..)| *one == base) {
                Some(one) if at < one.2 => (one.1, one.2) = (f, at),
                Some(_) => {}
                None => shortest.push((base, f, at)),
            }
        }
        for (_, f, _) in shortest {
            let asked = all.make_as(Kind::LESS, &[Item::Formula(key), Item::Formula(f)]);
            let asked = all.fold(asked);
            match all.value(asked) {
                Some(v) if !is_true(all, v) => return Err(Unknown),
                Some(_) => {}
                None => self.needs(Asked { f: asked, answer: true, is_place: false }),
            }
        }
        Ok(())
    }
    fn needs(&mut self, asked: Asked) {
        if !self.apart.iter().any(|one| one.f == asked.f && one.is_place == asked.is_place) {
            self.apart.push(asked);
        }
    }
    /// Two names can hold one list, and then what is written by one of them changes the length of the other one.
    fn is_length_known(&mut self, all: &mut Formulas, list: F) -> Told<()> {
        for object in self.objects.clone() {
            let changes_length = |key: F| !is_name(all, key) || is_length(all, key);
            let is_met = object != list && self.written_into(object).any(|at| changes_length(self.key_of(at)));
            if is_met && !self.is_apart(all, object, list) {
                return Err(Unknown);
            }
        }
        Ok(())
    }
    /// What a list holds that this instruction made itself, as long as nobody else had it: its length, and nothing in
    /// an entry that was not written
    fn in_made(&self, all: &mut Formulas, made: F, key: F) -> Option<F> {
        if !self.is_made(all, made) {
            return None;
        }
        let n = all.result(made)?;
        let length = length_made(all, self.call(n)?)?;
        if !self.is_alone(all, n) {
            return None;
        }
        if !is_length(all, key) {
            return is_entry_key(all, key).then(|| all.constant(Val::Undefined));
        }
        // One that gets an entry behind its end is longer. If the way that asks for it makes the list as well, nothing
        // says what came first.
        let entry = |all: &Formulas, key: F| all.as_number(key).filter(|at| is_whole(*at) && *at >= 0.0);
        let own = n - self.calls.len() as i64;
        for e in self.going.into_iter().flat_map(|way| &way.effects) {
            let To::Entry(object, key) = e.to else { continue };
            if all.result(object) == Some(own) && !entry(all, key).is_some_and(|at| at < length) {
                return None;
            }
        }
        let into: Option<Vec<f64>> = self.keys(made).into_iter().map(|key| entry(all, key)).collect();
        Some(all.number(into?.into_iter().fold(length, |length, at| length.max(at + 1.0))))
    }
    /// Whether nothing can have changed an object since it was made but what is written here: no call was given it, and
    /// if it lies anywhere, nothing was called that could look there. The calls of this round have numbers that begin
    /// with 0.
    fn is_alone(&self, all: &mut Formulas, n: i64) -> bool {
        let before = self.calls.len() as i64;
        let (here, there) = (result_of(all, n), result_of(all, n - before));
        let earlier = self.calls.iter().skip((n + 1) as usize).map(|call| (call.f, here));
        let going = self.going.into_iter().flat_map(|way| &way.calls);
        let going = going.skip((n + 1 - before).max(0) as usize).map(|call| (call.f, there));
        let others: Vec<(F, F)> = earlier.chain(going).collect();
        let mut is_only_making = true;
        for (f, own) in others {
            let is_making = is_making(all, f);
            if (!is_making || all.items(f).len() > 1) && mentions(all, f, own) {
                return false;
            }
            is_only_making &= is_making;
        }
        is_only_making || !self.is_stored(all, here)
    }
    /// What a way asks. An object that this instruction made itself is there: `{} && 5`.
    fn question(&mut self, all: &mut Formulas, f: F) -> Told<F> {
        let g = self.fill(all, f, self.calls.len())?;
        Ok(if self.is_made(all, g) { all.constant(Val::Bool(true)) } else { g })
    }
    /// Whether two formulas stand for different objects. A list made by this instruction is none that was there before,
    /// and what is still a place in memory here was read there before the instruction.
    fn is_apart(&mut self, all: &mut Formulas, a: F, b: F) -> bool {
        let (new_a, new_b) = (self.is_made(all, a), self.is_made(all, b));
        if new_a && new_b {
            return a != b;
        }
        if new_a || new_b {
            let (made, other) = if new_a { (a, b) } else { (b, a) };
            if all.is(other, Kind::CALL) {
                return !self.is_handed_on(all, made) && !mentions(all, other, made);
            }
            return matches!(all.kind(other), Kind::CELL | Kind::VAR | Kind::OBJECT);
        }
        let tables = &mut self.n.tables;
        all.is(a, Kind::CELL) && tables.is_kept(all, b)
            || all.is(b, Kind::CELL) && tables.is_kept(all, a)
            || tables.is_apart(all, a, b)
    }
    /// A question about an object is asked before the instruction, so nothing may have written into it since.
    fn is_untouched(&mut self, all: &mut Formulas, asked: Option<F>) -> Told<()> {
        for object in self.objects.clone() {
            if self.written_into(object).next().is_some() && !self.is_apart(all, object, asked.ok_or(Unknown)?) {
                return Err(Unknown);
            }
        }
        Ok(())
    }
    /// A place in memory, with what this instruction has already written there
    fn read(&mut self, all: &mut Formulas, object: F, key: F) -> Told<F> {
        let g = all.make_as(Kind::CELL, &[Item::Formula(object), Item::Formula(key)]);
        let (is_length, written) = (is_length(all, key), self.last.get(&g).copied());
        if is_length {
            self.is_length_known(all, object)?;
            if let Some(length) = self.lengths.get(&object) {
                return Ok(*length);
            }
        } else {
            self.is_still_there(all, object, key, written)?;
        }
        if let Some(at) = written {
            self.is_last(all, object, key, Some(at))?;
            return Ok(self.writes[at].e.f);
        }
        if let Some(held) = Self::held(all, self.n.key, g) {
            return Ok(held);
        }
        if let Some(byte) = self.buffers.read(all, object, key) {
            return Ok(byte);
        }
        if is_length {
            let own = self.in_made(all, object, key);
            if let Some(length) = if own.is_some() { own } else { self.length_after(all, object, g)? } {
                return Ok(length);
            }
        }
        self.is_last(all, object, key, None)?;
        let own = self.in_made(all, object, key);
        if own.is_none() && self.is_doing && self.is_made(all, object) {
            self.unsaid.push((object, key));
        }
        Ok(own.unwrap_or(g))
    }
    /// A list that is made here was not there before the instruction, so a formula cannot ask for what it held then. It
    /// asks for what it holds now, and that must not change any more.
    fn is_left_alone(&mut self, all: &mut Formulas, object: F, to: F) -> Told<()> {
        for (list, key) in self.unsaid.clone() {
            let is_changed = if object != list {
                !are_other_names(all, to, key) && !self.is_apart(all, object, list)
            } else if is_length(all, key) {
                !is_name(all, to) || is_length(all, to)
            } else if is_length(all, to) {
                !is_name(all, key)
            } else {
                !is_other_key(all, to, key)
            };
            if is_changed {
                return Err(Unknown);
            }
        }
        Ok(())
    }
    /// Nothing that was written since `own`, or since the instruction began, can have been written to the same place.
    fn is_last(&mut self, all: &mut Formulas, list: F, key: F, own: Option<usize>) -> Told<()> {
        let is_since = |at: &usize| own.is_none_or(|own| *at > own);
        // Of two different numbers in one list nothing has to be asked.
        let entries = self.entries.get(&list);
        let numbered = entries.filter(|_| !is_numbered(all, key)).map_or(&[][..], |of| &of.numbered);
        let others = entries.map_or(&[][..], |of| &of.others);
        let mut met: Vec<usize> = numbered.iter().chain(others).copied().filter(is_since).collect();
        met.retain(|at| self.writes[*at].is == Is::Last && !self.n.key.contains_key(&self.writes[*at].place));
        met.sort_unstable();
        for at in met {
            let to = self.key_of(at);
            if is_other_key(all, to, key) {
                continue;
            }
            // Two places of one list, such as in the registers of the caller and of what it calls.
            if !self.asks {
                return Err(Unknown);
            }
            let f = all.make_as(Kind::SAME, &[Item::Formula(to), Item::Formula(key)]);
            self.needs(Asked { f, answer: false, is_place: true });
        }
        for object in self.objects.clone() {
            let is_met = |at: usize| {
                let is_key = self.n.key.contains_key(&self.writes[at].place);
                is_since(&at) && !is_key && !are_other_names(all, self.key_of(at), key)
            };
            if object != list && self.written_into(object).rev().any(is_met) && !self.is_apart(all, object, list) {
                return Err(Unknown);
            }
        }
        Ok(())
    }
    /// The variables that hold a constant now, and where in the program it goes on reading
    pub fn numbers(&self, all: &Formulas) -> Known {
        let held = self.writes.iter().filter(|w| w.is == Is::Last && matches!(w.e.to, To::Variable(_)));
        let variables = held.filter(|w| all.is(w.e.f, Kind::NUM)).map(|w| (w.place, w.e.f)).collect();
        Known { here: self.here, variables }
    }
    /// Whether it can go this way. What depends on more than the program, such as a check of the interpreter itself, is
    /// kept as a condition of the whole instruction.
    pub fn goes(&mut self, all: &mut Formulas, way: &'a Way) -> Told<bool> {
        self.going = Some(way);
        // What it asks can rest on a look that is a step of this way. Only `does` keeps what the steps made, and a step
        // that cannot be done here says nothing about a way that is not taken.
        let is_look = way.calls.iter().any(|call| all.is(call.f, Kind::CELL));
        let asks_step = |asked: &Asked| all.within(asked.f).into_iter().any(|f| all.is(f, Kind::RESULT));
        if !is_look || !way.conditions.iter().any(asks_step) {
            return self.answers(all, way);
        }
        let kept = self.buffers.clone();
        if self.steps(all, way).is_err() {
            self.buffers.clone_from(&kept);
        }
        let goes = self.answers(all, way);
        self.buffers = kept;
        goes
    }
    fn answers(&mut self, all: &mut Formulas, way: &'a Way) -> Told<bool> {
        for asked in &way.conditions {
            if all.is(asked.f, Kind::THREW) && !self.is_caught {
                return Ok(false); // It did not do so here
            }
            let f = self.question(all, asked.f)?;
            if all.value(f).is_some_and(|v| is_true(all, v) != asked.answer) {
                return Ok(false);
            }
        }
        Ok(true)
    }
    /// The calls of a way, filled in
    fn steps(&mut self, all: &mut Formulas, way: &'a Way) -> Told<Vec<Call>> {
        let before = self.calls.len();
        let mut calls = Vec::new();
        for (n, call) in way.calls.iter().enumerate() {
            let look = if all.is(call.f, Kind::CELL) { self.looked(all, way, n)? } else { None };
            let f = match look {
                Some(number) => number,
                None => self.fill(all, call.f, before)?,
            };
            self.buffers.call(all, before + n, f);
            if let Some(number) = look {
                self.buffers.tell(before + n, number);
            }
            calls.push(Call { f, ..*call });
        }
        Ok(calls)
    }
    /// What step `n` of a way sees in bytes that are made here. It sees what this round wrote before it, and all other
    /// formulas speak of what was there when the round began. Only the bytes say so: the last write into one list knows
    /// nothing of those into another one that shows them too.
    fn looked(&mut self, all: &mut Formulas, way: &'a Way, n: usize) -> Told<Option<F>> {
        let before = self.calls.len();
        let (Some(object), Some(key)) = (all.part(way.calls[n].f, 0), all.part(way.calls[n].f, 1)) else {
            return Ok(None);
        };
        let (object, key) = (self.fill(all, object, before)?, self.fill(all, key, before)?);
        if !self.buffers.is_shown(all, object) {
            return Ok(None);
        }
        let mut now = self.buffers.clone();
        for e in way.effects.iter().filter(|e| e.since <= n) {
            let To::Entry(object, key) = e.to else { continue };
            let at = (self.fill(all, object, before)?, self.fill(all, key, before)?);
            let f = self.fill(all, e.f, before)?;
            now.write(all, at, f);
        }
        Ok(now.read(all, object, key))
    }
    pub fn does(&mut self, all: &mut Formulas, way: &'a Way) -> Told<()> {
        let before = self.calls.len();
        (self.going, self.is_doing) = (Some(way), true);
        let calls = self.steps(all, way)?;
        // When a look was made does not matter once its number is known.
        if way.calls.iter().enumerate().any(|(n, call)| call.marks.moves && self.buffers.told(before + n).is_none()) {
            return Err(Unknown);
        }
        for asked in &way.conditions {
            let f = self.question(all, asked.f)?;
            if !all.is(f, Kind::NUM) {
                self.conditions.push(Asked { f, ..*asked });
            }
        }
        let mut effects = Vec::new();
        for e in &way.effects {
            let to = match e.to {
                To::Entry(object, key) => To::Entry(self.fill(all, object, before)?, self.fill(all, key, before)?),
                to => to,
            };
            effects.push(Effect { to, f: self.fill(all, e.f, before)?, since: e.since + before, ..*e });
        }
        self.next = way.next.map(|f| self.fill(all, f, before)).transpose()?;
        self.ends = match way.ends {
            Ends::Returns(f) => Ends::Returns(self.fill(all, f, before)?),
            ends => ends,
        };
        let here = way.here.map(|f| self.fill(all, f, before)).transpose()?;
        self.calls.extend(calls);
        (self.going, self.is_doing) = (None, false);
        for (e, own) in effects.into_iter().zip(&way.effects) {
            self.is_fresh(all, own.f)?;
            self.write(all, e)?;
        }
        let first = way.effects.iter().filter(|e| matches!(e.to, To::Entry(..))).map(|e| e.since).min();
        for call in first.and_then(|first| way.calls.get(first..)).unwrap_or(&[]) {
            self.is_fresh(all, call.f)?;
        }
        for call in self.calls[before..].iter().map(|call| call.f).collect::<Vec<F>>() {
            let given: Vec<F> = all.parts(call).filter(|f| matches!(all.kind(*f), Kind::VAR | Kind::OBJECT)).collect();
            given.into_iter().for_each(|object| self.is_stale_behind(all, object));
        }
        self.here = here.and_then(|f| all.as_number(f));
        self.kept = here.filter(|f| all.is(*f, Kind::CELL));
        Ok(())
    }
    fn write(&mut self, all: &mut Formulas, e: Effect) -> Told<()> {
        if let To::Entry(object, key) = e.to {
            self.is_left_alone(all, object, key)?;
        }
        let at = self.writes.len();
        let place = match e.to {
            To::Entry(object, key) => all.make_as(Kind::CELL, &[Item::Formula(object), Item::Formula(key)]),
            To::Variable(name) => all.variable(name),
        };
        if let Some(earlier) = self.last.insert(place, at) {
            self.writes[earlier].is = if self.is_seen(all, earlier, &e) { Is::Seen } else { Is::Gone };
        }
        self.writes.push(Write { e, place, is: Is::Last });
        self.stale.remove(&place);
        let To::Entry(object, key) = e.to else { return Ok(()) };
        self.is_stale_behind(all, object);
        if !self.entries.contains_key(&object) {
            self.objects.push(object);
        }
        let entries = self.entries.entry(object).or_default();
        if is_numbered(all, key) { &mut entries.numbered } else { &mut entries.others }.push(at);
        if is_length(all, key) {
            self.lengths.insert(object, e.f);
            self.cuts.push(at);
        }
        self.grow(all, object, key, e.since)?;
        self.buffers.write(all, (object, key), e.f);
        Ok(())
    }
    /// Nothing in a formula stands for a look that is no longer what the list says.
    fn is_fresh(&self, all: &Formulas, f: F) -> Told<()> {
        if !self.stale.is_empty() && all.within(f).iter().any(|g| self.stale.contains(g)) {
            return Err(Unknown);
        }
        Ok(())
    }
    /// What looked into this object saw what was there before.
    fn is_stale_behind(&mut self, all: &mut Formulas, object: F) {
        let held = self.writes.iter().filter(|w| w.is == Is::Last && matches!(w.e.to, To::Variable(_)));
        for (place, f) in held.map(|w| (w.place, w.e.f)).collect::<Vec<_>>() {
            let looks = all.within(f).into_iter().filter(|g| all.looks_into(*g));
            let into: Vec<F> = looks.flat_map(|g| all.parts(g).collect::<Vec<F>>()).collect();
            let is_it = |my: &mut Self, all: &mut Formulas, one: F| {
                one == object || matches!(all.kind(one), Kind::VAR | Kind::OBJECT) && !my.is_apart(all, one, object)
            };
            if into.into_iter().any(|one| is_it(self, all, one)) {
                self.stale.insert(place);
            }
        }
    }
    /// Whether a write matters that another one to the same place follows: a call between them can have looked there, or
    /// it made a list shorter that an entry made longer again since, with nothing in between.
    fn is_seen(&mut self, all: &mut Formulas, earlier: usize, next: &Effect) -> bool {
        let Effect { to: To::Entry(object, key), f, .. } = self.writes[earlier].e else { return false };
        is_length(all, key) && self.lengths.get(&object) != Some(&f) || self.is_looked_at(all, earlier, next.since)
    }
    fn is_looked_at(&mut self, all: &mut Formulas, earlier: usize, until: usize) -> bool {
        let Effect { to: To::Entry(object, _), since, .. } = self.writes[earlier].e else { return false };
        is_looked_at(all, object, self.calls.get(since..until).unwrap_or(&[]), &mut *self.n.tables)
    }
    /// `lasting`: the variables that matter behind the instruction, or nothing for all
    pub fn result(
        self,
        all: &mut Formulas,
        first: &'a Way,
        last: &'a Way,
        lasting: Option<&HashSet<Id>>,
    ) -> Unrolled<'a> {
        let is_left = |w: &Write| {
            let is_used = |name: Id| lasting.is_none_or(|lasting| lasting.contains(&name));
            w.is != Is::Gone && if let To::Variable(name) = w.e.to { is_used(name) } else { true }
        };
        let effects = self.writes.iter().filter(|w| is_left(w));
        let effects = effects.map(|w| Effect { is_seen: w.e.is_seen || w.is == Is::Seen, ..w.e }).collect();
        let conditions = self.conditions.into_iter().chain(self.apart).collect();
        let (calls, next, ends) = (self.calls, self.next, self.ends);
        let mut made = Unrolled { first, last, conditions, effects, calls, next, ends };
        if !self.buffers.is_empty() {
            without_buffers(all, &mut made, &self.buffers);
        }
        made
    }
}
/// Buffers that nothing is left of but the number they gave are gone, with all that was written into them.
fn without_buffers(all: &mut Formulas, made: &mut Unrolled, buffers: &Buffers) {
    let made_in = |all: &Formulas, e: &Effect| match e.to {
        To::Entry(object, _) => {
            all.result(object).and_then(|n| usize::try_from(n).ok()).filter(|n| buffers.has(*n)).is_some()
        }
        To::Variable(_) => false,
    };
    let of_effect = |e: &Effect| if let To::Entry(object, key) = e.to { vec![object, key, e.f] } else { vec![e.f] };
    let is_gone = |n: usize| buffers.has(n) || buffers.told(n).is_some();
    let kept = made.calls.iter().enumerate().filter(|(n, _)| !is_gone(*n)).map(|(_, call)| call.f);
    let mut open: Vec<F> = kept.chain(made.conditions.iter().map(|asked| asked.f)).chain(made.next).collect();
    open.extend(if let Ends::Returns(f) = made.ends { Some(f) } else { None });
    open.extend(made.effects.iter().filter(|e| !made_in(all, e)).flat_map(of_effect));
    let (mut seen, mut used) = (HashSet::new(), HashSet::new());
    while let Some(f) = open.pop() {
        if !seen.insert(f) {
            continue;
        }
        open.extend(all.parts(f));
        if let Some(n) = all.result(f).and_then(|n| usize::try_from(n).ok()).filter(|n| used.insert(*n)) {
            open.extend(made.calls.get(n).map(|call| call.f));
        }
    }
    // A view that is used takes the writes into all others with it: they may share their bytes.
    let is_used = used.iter().any(|n| buffers.has(*n));
    let is_gone = |n: usize| buffers.told(n).is_some() || !is_used && buffers.has(n);
    made.effects.retain(|e| is_used || !made_in(all, e));
    let mut numbers = vec![0; made.calls.len() + 1]; // How many of the calls before it are left
    for n in 0..made.calls.len() {
        numbers[n + 1] = numbers[n] + usize::from(!is_gone(n));
    }
    let mut renumber = |f: &mut F| {
        *f = all.change(*f, |all, g| {
            let kind = all.kind(g);
            let n = all.offset(g).filter(|_| matches!(kind, Kind::RESULT | Kind::THREW));
            n.and_then(|n| numbers.get(n as usize)).map_or(g, |n| step_of(all, kind, *n as i64))
        });
    };
    let mut n = 0;
    made.calls.retain(|_| {
        n += 1;
        !is_gone(n - 1)
    });
    made.calls.iter_mut().for_each(|call| renumber(&mut call.f));
    made.conditions.iter_mut().for_each(|asked| renumber(&mut asked.f));
    made.next.as_mut().map(&mut renumber);
    if let Ends::Returns(f) = &mut made.ends {
        renumber(f);
    }
    for e in &mut made.effects {
        if let To::Entry(object, key) = &mut e.to {
            renumber(object);
            renumber(key);
        }
        renumber(&mut e.f);
        e.since = numbers[e.since.min(numbers.len() - 1)];
    }
}
fn is_true(all: &Formulas, v: Item) -> bool {
    match v {
        Item::Value(v) => all.texts.truth(v),
        Item::BigInt(digits) => !all.is_word(digits, "0"),
        Item::Formula(_) => true,
    }
}
fn mentions(all: &Formulas, f: F, what: F) -> bool {
    f == what || f > what && all.within(f).binary_search(&what).is_ok()
}
/// Whether one of these calls can look into a list: it was given it, or not only the interpreter has it
pub fn is_looked_at(all: &mut Formulas, list: F, calls: &[Call], tables: &mut dyn Tables) -> bool {
    // What makes a list reads another one only if it is given it, `[...list]`.
    let is_read = |f: F| all.cell(f).is_some_and(|(object, _)| object == list);
    if calls.iter().any(|call| is_given(all, call.f, list) || is_read(call.f)) {
        return true;
    }
    // A read that failed, `null[x]`, is a step and looks at nothing.
    let runs_nothing =
        |all: &Formulas, call: &Call| call.marks.is_tried && matches!(all.kind(call.f), Kind::CELL | Kind::GLOBAL);
    calls.iter().any(|call| !is_making(all, call.f) && !runs_nothing(all, call)) && !tables.is_kept(all, list)
}
/// Whether a call gets an object itself, and not only something that lies in it
fn is_given(all: &Formulas, f: F, object: F) -> bool {
    let (mut open, mut seen) = (vec![f], Set::default());
    while let Some(one) = open.pop() {
        if one == object {
            return true;
        }
        if seen.insert(one) {
            open.extend(all.parts(one).skip(usize::from(all.is(one, Kind::CELL))));
        }
    }
    false
}
fn result_of(all: &mut Formulas, n: i64) -> F {
    step_of(all, Kind::RESULT, n)
}
/// What the nth call gave, or whether it failed
fn step_of(all: &mut Formulas, kind: Kind, n: i64) -> F {
    all.make_as(kind, &[Item::Value(Val::Number(n as f64))])
}
fn length_of(all: &mut Formulas, list: F) -> F {
    let length = all.word("length");
    let length = all.constant(Val::Text(length));
    all.make_as(Kind::CELL, &[Item::Formula(list), Item::Formula(length)])
}
/// Whether it is an entry of what was read from the program
fn is_operand(all: &Formulas, f: F) -> bool {
    let (Some(object), Some(key)) = (all.part(f, 0), all.part(f, 1)) else { return false };
    let is_read = matches!(all.kind(object), Kind::OP | Kind::NEXT | Kind::AT | Kind::OPCODE);
    all.is(f, Kind::CELL) && all.is(key, Kind::NUM) && (is_read || is_operand(all, object))
}
