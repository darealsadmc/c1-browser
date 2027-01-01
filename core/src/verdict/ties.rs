//! Whether the pieces of code that numbers pick have to do with one another, as src/ordinary-picks.js asks it. An
//! instruction of a VM works on what others left in the registers or on the stack, or it says where to go on. A list of
//! templates, renderers or loaders looks the same from outside, but each piece only takes its own entry, and the loop
//! puts the results together: `out = out + …` is there for every number alike.

use super::{text_of_place, Written};
use crate::formula::kind::Kind;
use crate::formula::{Formulas, Item, F};
use crate::lifted::{Id, Lifted, Place, Stretch};
use crate::value::Val;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

const MOST_PARTS: usize = 2000; // Of the formulas of one stretch. What is larger counts as an instruction of its own

/// What ties the pieces together
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Tie {
    /// At most one number does something of its own with what lies in memory, or with the way that is taken.
    Nothing,
    /// No operand out of the program and no jump, only a value that each takes and gives back changed. A reducer does
    /// that, `state = H[actions[i]](state)`, and so does a small VM.
    OneValue,
    More,
}
/// What an opcode does with a thing that steps left, or where it goes on -> the thing
type Uses = HashMap<String, Option<Rc<str>>>;

/// What a step can find that another one left
struct Left {
    written: HashSet<Rc<str>>,
    /// Functions that go on from one step to the next, as the one with the loop does. The registers of a function that
    /// was picked are its own, and have another name in each.
    staying: HashSet<String>,
}
/// The function of `f12.r3`
fn frame_of(name: &str) -> Option<&str> {
    let (frame, _) = name.split_once('.')?;
    let digits = frame.strip_prefix('f')?;
    (!digits.is_empty() && digits.bytes().all(|c| c.is_ascii_digit())).then_some(frame)
}
impl Left {
    fn by(all: &mut Formulas, written: &mut Written, lifted: &Lifted) -> Self {
        let mut left = Left { written: HashSet::new(), staying: HashSet::from([format!("f{}", lifted.picker.code)]) };
        let mut walked = HashSet::new();
        for x in lifted.steps.iter().flat_map(|step| &step.stretches) {
            for e in x.effects() {
                let name = match e.target {
                    Some((object, _)) => written.text(all, object),
                    None => text_of_place(all, e.place).into(),
                };
                left.written.insert(name);
            }
            if x.at != lifted.start {
                continue;
            }
            for f in x.effects.iter().map(|e| e.f).chain(x.conditions.iter().map(|(f, _)| *f)) {
                if !walked.insert(f) {
                    continue;
                }
                for g in all.within(f) {
                    let name = if all.is(g, Kind::VAR) { all.name(g, 0) } else { None };
                    left.staying.extend(name.as_deref().and_then(frame_of).map(str::to_owned));
                }
            }
        }
        left
    }
    fn is_own(&self, name: &str) -> bool {
        frame_of(name).is_some_and(|frame| !self.staying.contains(frame))
    }
    fn has(&self, name: &str) -> bool {
        self.written.contains(name) && !self.is_own(name)
    }
}

/// What two stretches have to share to use the same things
type Same = (Id, Vec<F>, Vec<(Option<Place>, F)>);
fn same_of(opcode: Id, x: &Stretch) -> Same {
    let asked = x.conditions.iter().map(|(f, _)| *f);
    let formulas = asked.chain([F::MAX]).chain(x.calls.iter().map(|call| call.f)).chain([F::MAX]).chain(x.next);
    let targets = x.effects.iter().filter_map(|e| e.target).flat_map(|(object, key)| [object, key]);
    let effects = x.effects().map(|e| (if e.target.is_some() { None } else { Some(e.place) }, e.f));
    (opcode, formulas.chain([F::MAX]).chain(targets).collect(), effects.collect())
}
pub fn tie_of(all: &mut Formulas, lifted: &Lifted) -> Tie {
    let mut written = Written::default();
    let left = Left::by(all, &mut written, lifted);
    let mut uses: Vec<(Id, Uses)> = Vec::new();
    let (mut at, mut met, mut done) = (HashMap::new(), HashSet::new(), HashSet::new());
    for step in &lifted.steps {
        let n = *at.entry(step.kind).or_insert_with(|| {
            uses.push((step.kind, Uses::new()));
            uses.len() - 1
        });
        for x in &step.stretches {
            if met.insert((step.kind, Rc::as_ptr(&x.form))) && done.insert(same_of(step.kind, x)) {
                uses_of(all, &mut written, x, &left, &mut uses[n].1);
            }
        }
    }
    let Some(((_, first), others)) = uses.split_first() else { return Tie::More };
    if others.len() < 2 {
        return Tie::More;
    }
    let of_loop: HashSet<&String> =
        first.keys().filter(|one| others.iter().all(|(_, those)| those.contains_key(*one))).collect();
    let mut things: HashSet<Option<&Rc<str>>> = HashSet::new();
    let mut with_own = 0;
    for (_, those) in &uses {
        let mut own = those.iter().filter(|(one, _)| !of_loop.contains(one)).peekable();
        with_own += usize::from(own.peek().is_some());
        things.extend(own.map(|(_, thing)| thing.as_ref()));
    }
    if with_own < 2 {
        Tie::Nothing
    } else if things.len() == 1 && !things.contains(&None) && !has_operands(all, lifted) {
        Tie::OneValue
    } else {
        Tie::More
    }
}
/// Whether a piece reads more of the list than its own number
fn has_operands(all: &Formulas, lifted: &Lifted) -> bool {
    let mut asked = HashSet::new();
    let mut is_read = |f: F| {
        let is_operand = |g: F| {
            let is_other = !matches!(all.item(g, 0), Some(Item::Value(Val::Number(n))) if n == 0.0);
            matches!(all.kind(g), Kind::OP | Kind::NEXT) && is_other
        };
        asked.insert(f) && all.within(f).into_iter().any(is_operand)
    };
    lifted.steps.iter().flat_map(|step| &step.stretches).any(|x| {
        let targets = x.effects.iter().filter_map(|e| e.target);
        let mut targets = targets.flat_map(|(object, key)| [object, key]);
        targets.any(&mut is_read)
            || x.effects.iter().any(|e| is_read(e.f))
            || x.conditions.iter().any(|(f, _)| is_read(*f))
            || x.calls.iter().any(|call| is_read(call.f))
    })
}
/// Each use is the calculation around the thing, without what else goes into it: `out + …`.
fn uses_of(all: &mut Formulas, written: &mut Written, x: &Stretch, left: &Left, uses: &mut Uses) {
    let mut todo: Vec<(F, String, bool)> = Vec::new();
    for e in x.effects() {
        let around = match e.target {
            Some((object, key)) => format!("{}.{} = ", written.text(all, object), written.text(all, key)),
            None => {
                let name = text_of_place(all, e.place);
                if left.is_own(&name) {
                    "own = ".into()
                } else {
                    format!("{name} = ")
                }
            }
        };
        todo.push((e.f, around, false));
    }
    todo.extend(x.effects.iter().filter_map(|e| e.target).map(|(_, key)| (key, "at ".into(), false)));
    todo.extend(x.conditions.iter().map(|(f, _)| (*f, "if ".into(), false)));
    todo.extend(x.calls.iter().map(|call| (call.f, "call ".into(), true)));
    if let Some(next) = x.next {
        uses.insert(format!("to {}", written.text(all, next)), None);
    }
    let mut most = MOST_PARTS;
    while let Some((f, around, is_call)) = todo.pop() {
        if most == 0 {
            uses.insert(format!("large {around}"), None);
            return;
        }
        most -= 1;
        let kind = all.kind(f);
        let thing: Option<Rc<str>> = match (kind, all.part(f, 0)) {
            (Kind::VAR, _) => all.name(f, 0).map(Rc::from),
            (Kind::CELL, Some(object)) => Some(written.text(all, object)),
            _ => None,
        };
        let thing = thing.filter(|name| left.has(name));
        // Where a value came from is not known, or a call can change what it is given, and the recording does not say it.
        let is_hidden = matches!(kind, Kind::GIVEN | Kind::NEW | Kind::GUEST | Kind::THREW);
        if thing.is_some() || is_hidden || (is_call && kind == Kind::OBJECT) {
            uses.insert(format!("{around}{}", written.text(all, f)), thing);
        }
        let items: Vec<Item> = all.items(f).to_vec();
        for (n, item) in items.iter().enumerate() {
            let Item::Formula(part) = item else { continue };
            let mut beside = Vec::new();
            for (_, other) in items.iter().enumerate().filter(|(k, _)| *k != n) {
                match other {
                    Item::Formula(other) if all.is(*other, Kind::NUM) => beside.push(written.text(all, *other)),
                    Item::Formula(_) => {}
                    Item::Value(v) => {
                        let text = all.texts.text_of(*v);
                        beside.push(all.written(text).into());
                    }
                    Item::BigInt(digits) => beside.push(all.written(*digits).into()),
                }
            }
            todo.push((*part, format!("{around}{}{n}({}) ", kind.name(), beside.join(",")), is_call));
        }
    }
}
