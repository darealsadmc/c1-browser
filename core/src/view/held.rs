//! What a VM held at every step: one step, what changed between two, a time line, the history of one value, where it
//! came from and what became of it. Nothing is made before it is asked for, and a list is only read as far as it is
//! shown. src/vm-view.js.
//!
//! Steps count from 0 through all runs. A slot is `#17.3` for a cell of object 17, `#17` for all of it, or the name of
//! a variable of the interpreter, such as `s0.4`, as it was in the run of that step. All texts can hold what a page
//! wrote.

use super::follow::{place_of_variable, Follower, Found, How as Went, Link};
use super::moments::{apart, digits, At, Moments};
use super::out::{Out, Record};
use super::roles::{roles_of, Role};
use super::timeline::Ranks;
use crate::explain::Explained;
use crate::formula::kind::Kind;
use crate::formula::text::{quoted, Names};
use crate::formula::{Formulas, Item, F};
use crate::lifted::{is_it, Id, Key, Lifted, Place};
use crate::value::{number_of_text, text_of_number, Val};
use crate::walk::vm_states::{How, PlaceId, Write};
use crate::walk::who_put::Cell;
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

const CELLS: usize = 64; // Of one list, if nothing else is asked for
pub(super) const LONG: usize = 80;
const LONGER: usize = 2000; // For the one value that was asked for
pub(super) const UNSEEN: &str = "(not seen)";
const TOO_LONG: &str = "(too long to be written)";

/// What `View::step` shows besides
pub struct Shown {
    /// Numbers of objects to show as well
    pub open: Vec<u32>,
    /// The cells that are left out, and how many follow
    pub after: usize,
    pub cells: usize,
}
impl Default for Shown {
    fn default() -> Self {
        Shown { open: Vec::new(), after: 0, cells: CELLS }
    }
}
/// With which other step one is compared
pub enum Against {
    Last,
    /// The last time the same run was at this address
    Here,
    Step(usize),
}
/// The names of the roles in formulas
struct Naming {
    variables: HashMap<String, String>,
    objects: HashMap<String, String>,
    lists: HashMap<F, String>,
}
impl Names for Naming {
    fn variable(&self, name: &str) -> Option<String> {
        if let Some(own) = self.variables.get(name) {
            return Some(own.clone());
        }
        let (scope, rest) = name.strip_prefix('s')?.split_once('.')?;
        let is_word = rest.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_' || c == '$');
        (digits(scope) && is_word).then(|| rest.to_owned())
    }
    fn object(&self, name: &str) -> Option<String> {
        self.objects.get(name).cloned()
    }
    fn list(&self, holder: F) -> Option<String> {
        self.lists.get(&holder).cloned()
    }
}

pub struct View {
    pub moments: Rc<Moments>,
    pub roles: Vec<Role>,
    /// The variable that is the position
    position: Option<Id>,
    /// Slots of the roles, for those that are variables
    slots: HashSet<Id>,
    naming: Naming,
    /// The places in each object
    cells: Rc<HashMap<u32, Vec<PlaceId>>>,
    /// Number of an object -> the role that it has
    by_object: HashMap<u32, usize>,
    follower: Option<Follower>,
    pub(super) ranks: Option<Ranks>,
}
/// What the states say of who wrote into a cell when no instruction of the VM did
pub enum Put {
    Unknown,
    /// A built-in function that an instruction called: its number, if it is one of the script, and its name
    BuiltIn {
        code: Option<u32>,
        name: String,
    },
    /// Code around the VM: only the trace can tell.
    InTrace(Cell),
}
impl View {
    /// `choices`: what a person says that a slot is. Nothing if the lift does not say what the VM held
    pub fn new(
        all: &mut Formulas,
        lifted: Rc<Lifted>,
        explained: Rc<Explained>,
        choices: &HashMap<String, String>,
    ) -> Option<Self> {
        let moments = Moments::new(lifted, explained)?;
        let roles = roles_of(all, &moments, choices);
        let mut cells: HashMap<u32, Vec<PlaceId>> = HashMap::new();
        for (id, place) in moments.held().states.places().iter().enumerate() {
            if let Some((holder, _)) = apart(&all.written(place.name.key)) {
                cells.entry(holder).or_default().push(id as PlaceId);
            }
        }
        let mut naming = Naming { variables: HashMap::new(), objects: HashMap::new(), lists: HashMap::new() };
        let (mut slots, mut by_object, mut position) = (HashSet::new(), HashMap::new(), None);
        for (n, role) in roles.iter().enumerate() {
            let slot = all.word(&role.slot);
            slots.insert(slot);
            if role.role == "position" && role.slot != "position" {
                position = position.or(Some(slot));
            }
            let Some(list) = &role.list else {
                naming.variables.insert(role.slot.clone(), role.name.clone());
                continue;
            };
            for f in &list.formulas {
                naming.lists.insert(*f, role.name.clone());
                if let (Kind::OBJECT, Some(name)) = (all.kind(*f), all.name(*f, 0)) {
                    naming.objects.insert(name, role.name.clone());
                }
            }
            for (_, v) in &list.objects {
                if let Val::Object(id) | Val::Cut(id) = v {
                    by_object.insert(*id, n);
                }
            }
        }
        let (moments, cells) = (Rc::new(moments), Rc::new(cells));
        Some(View { moments, roles, position, slots, naming, cells, by_object, follower: None, ranks: None })
    }
    pub(super) fn steps(&self) -> usize {
        self.moments.held().states.len()
    }
    pub fn meta(&self) -> Out {
        let (held, lifted) = (self.moments.held(), &self.moments.lifted);
        let roles = self.roles.iter().map(|one| {
            let about = Record::default().with("role", one.role).with("name", one.name.as_str());
            let about = about.with("slot", one.slot.as_str()).with("sure", one.sure);
            about.with("why", one.why.as_str()).with("uses", one.uses)
        });
        let meta = Record::default().with("steps", held.states.len()).with("with_formulas", lifted.steps.len());
        let meta = meta.with("runs", lifted.runs.len()).with("changes", held.states.writes());
        meta.with("roles", Out::list(roles)).into()
    }

    // ---- Values and names
    /// A value as a person reads it, with no more than so many letters
    pub(super) fn show(&self, all: &mut Formulas, v: Val, most: usize) -> Vec<u16> {
        let text = match v {
            Val::Other | Val::Thing(_) => "?".into(),
            Val::Object(id) => {
                let kind = self.moments.held().kinds.get(&id).copied();
                let (what, about) = kind
                    .map_or(("object".into(), String::new()), |kind| (all.written(kind.what), all.written(kind.about)));
                let what = if self.moments.is_code(all, v) {
                    format!("{what} {}", if about.is_empty() { "(no name)" } else { &about })
                } else if what == "object" && !about.is_empty() {
                    about
                } else {
                    what
                };
                return format!("{what} #{id}").encode_utf16().collect();
            }
            Val::Cut(id) => {
                let cuts = &self.moments.lifted.cuts;
                let cut = cuts.binary_search_by_key(&u64::from(id), |cut| cut.id).ok();
                cut.map_or("?".into(), |at| quoted(all.texts.units(cuts[at].beginning)))
            }
            Val::Text(n) => quoted(all.texts.units(n)),
            Val::Number(n) if n == 0.0 && n.is_sign_negative() => "-0".into(),
            v => {
                let text = all.texts.text_of(v);
                all.written(text)
            }
        };
        let mut units: Vec<u16> = text.encode_utf16().collect();
        if units.len() > most {
            let length = units.len() - 2;
            units.truncate(most);
            units.extend(format!("... ({length})").encode_utf16());
        }
        units
    }
    /// `{ slot, name, role }` of a place
    pub(super) fn describe(&self, all: &mut Formulas, id: PlaceId) -> Record {
        let (key, name) = self.names_of(id);
        let key = all.written(key);
        let Some((holder, field)) = apart(&key) else {
            let name = name.map_or_else(|| key.clone(), |name| all.written(name));
            let role = self.roles.iter().find(|role| role.slot == name);
            let (called, kind) = role.map_or((name.as_str(), "unknown"), |role| (role.name.as_str(), role.role));
            return Record::default().with("slot", name.as_str()).with("name", called).with("role", kind);
        };
        let role = self.by_object.get(&holder).map(|n| &self.roles[*n]);
        let of = role.map_or_else(|| format!("#{holder}"), |role| role.name.clone());
        let name = if digits(field) { format!("{of}[{field}]") } else { format!("{of}.{field}") };
        let about = Record::default().with("slot", format!("#{key}")).with("name", name);
        about.with("role", role.map_or("object", |role| role.role))
    }
    // Its key, and its name in formulas if it is a variable
    fn names_of(&self, id: PlaceId) -> (Id, Option<Id>) {
        let place = self.moments.held().states.places()[id as usize].name;
        let (Place::Variable(name) | Place::Named(name) | Place::Entry(_, Key::Name(name))) = place.name else {
            return (place.key, None);
        };
        (place.key, Some(name))
    }
    fn of_key(&self, all: &mut Formulas, key: &str) -> Vec<PlaceId> {
        let key = all.word(key);
        self.moments.id(key).into_iter().collect()
    }
    /// The places a slot stands for at a step
    pub fn places_of(&self, all: &mut Formulas, slot: &str, n: usize) -> Vec<PlaceId> {
        let index = self.moments.held().states.run(n) as usize;
        let lifted = self.moments.lifted.clone();
        let run = &lifted.runs[index];
        let cells_of = |id: Option<u32>| id.and_then(|id| self.cells.get(&id)).cloned().unwrap_or_default();
        if let Some(id) = slot.strip_prefix('#').filter(|id| digits(id)) {
            return cells_of(id.parse().ok());
        }
        let in_brackets = |text: &str| -> Option<(String, String)> {
            let (list, cell) = text.strip_suffix(']')?.split_once('[')?;
            let is_name = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '$' | '#');
            (!list.is_empty() && list.chars().all(is_name)).then(|| (list.to_owned(), cell.to_owned()))
        };
        if let Some((list, cell)) = in_brackets(slot) {
            let role = self.roles.iter().filter(|role| role.name == list).find_map(|role| role.list.as_ref());
            if let Some(role) = role {
                let holder = role.object(index);
                return holder.map(|id| self.of_key(all, &format!("{id}.{cell}"))).unwrap_or_default();
            }
        }
        let named = self.roles.iter().find(|role| role.name == slot || role.slot == slot);
        if let Some(list) = named.and_then(|role| role.list.as_ref()) {
            return cells_of(list.object(index));
        }
        if let Some(key) = slot.strip_prefix('#') {
            return self.of_key(all, key);
        }
        let place = named.map_or(slot, |role| role.slot.as_str());
        // The position can be an entry of a list, such as `o11[0]`.
        if let (Some("position"), Some((cell, _))) = (named.map(|role| role.role), run.position) {
            let key = self.moments.key_of(all, cell, index);
            return self.moments.id(key).into_iter().collect();
        }
        if let Some((object, property)) = in_brackets(place) {
            let object = all.word(&object);
            if let Some(Val::Object(id) | Val::Cut(id)) = run.things.get(object) {
                return self.of_key(all, &format!("{id}.{property}"));
            }
        }
        if apart(place).is_some() {
            return self.of_key(all, place);
        }
        let name = all.word(place);
        let place = place_of_variable(all, name);
        let key = self.moments.key_of(all, place, index);
        self.moments.id(key).into_iter().collect()
    }

    // ---- One step
    /// Its address, what it did, and what every value held when it began
    pub fn step(&self, all: &mut Formulas, n: usize, how: &Shown) -> Out {
        let states = &self.moments.held().states;
        let (run, pc) = (states.run(n) as usize, states.address(n));
        let mut values: Vec<Out> = Vec::new();
        for role in &self.roles {
            let about = Record::default().with("role", role.role).with("name", role.name.as_str());
            let about = about.with("slot", role.slot.as_str()).with("sure", role.sure);
            if role.role == "position" {
                values.push(about.with("value", text_of_number(pc)).into());
            } else if let Some(list) = &role.list {
                let Some(v) = list.in_run(run) else { continue };
                // Of the program, only what comes next
                let from = if role.role == "program" { pc } else { 0.0 };
                let cells = if role.role == "handlers" { 0 } else { how.cells };
                values.push(about.and(self.list(all, v, n, how.after, cells, from)).into());
            } else if let Some(id) = self.places_of(all, &role.slot, n).first() {
                let Some(v) = states.value(*id, n) else { continue };
                let about = about.with("value", self.show(all, v, LONG));
                values.push(about.and(self.since(*id, n)).into());
            }
        }
        let mut opened: Vec<Out> = Vec::new();
        for id in &how.open {
            let list = self.list(all, Val::Object(*id), n, how.after, how.cells, 0.0);
            opened.push(Record::default().with("slot", format!("#{id}")).and(list).into());
        }
        let about = self.row(all, n).with("values", Out::List(values)).with("opened", Out::List(opened));
        about.with("does", self.does(all, n)).with("wrote", self.wrote(all, n)).into()
    }
    pub fn row(&self, all: &mut Formulas, n: usize) -> Record {
        let states = &self.moments.held().states;
        let row = Record::default().with("n", n).with("address", states.address(n));
        let kind = all.written(states.kind(n));
        let number = number_of_text(&kind);
        let is_number = text_of_number(number) == kind && !self.moments.held().texts.contains(&states.kind(n));
        let opcode = if is_number { Out::Number(number) } else { kind.into() };
        row.with("opcode", opcode).with("run", states.run(n) as usize + 1).with("v8_step", states.at(n))
    }
    fn since(&self, id: PlaceId, n: usize) -> Record {
        let Some(by) = self.moments.held().states.writer(id, n) else { return Record::default() };
        let since = Record::default().with("step", by.step);
        since.with_some("outside", (by.how == How::Outside).then_some(true))
    }
    // The cells of an object that were known at a step
    fn list(&self, all: &mut Formulas, v: Val, n: usize, after: usize, cells: usize, from: f64) -> Record {
        let states = &self.moments.held().states;
        let id = match v {
            Val::Object(id) | Val::Cut(id) => id,
            Val::Text(text) => {
                let units = all.texts.units(text);
                let size = units.len();
                let begin = if from < 0.0 { (size as f64 + from).max(0.0) } else { from };
                let units = units[(begin as usize).min(size)..].to_vec();
                let rest = all.text_of(&units);
                return Record::default().with("text", self.show(all, Val::Text(rest), LONG)).with("size", size);
            }
            _ => return Record::default(),
        };
        let length = self.of_key(all, &format!("{id}.length")).first().and_then(|id| states.value(*id, n));
        let length = if let Some(Val::Number(length)) = length { Some(length) } else { None };
        let mut known: Vec<(Vec<u16>, PlaceId, Val)> = Vec::new();
        for cell in self.cells.get(&id).into_iter().flatten() {
            let key = all.written(self.names_of(*cell).0);
            let Some((_, key)) = apart(&key) else { continue };
            let number = number_of_text(key);
            let is_past = digits(key) && length.is_some_and(|length| number >= length);
            if key == "length" || is_past || number < from {
                continue;
            }
            let Some(v) = states.value(*cell, n) else { continue };
            // Methods such as push are found in the list too, but nobody put them there.
            let is_method = self.is_native(all, v) && states.times_written(*cell) == 0;
            if !is_method {
                known.push((key.encode_utf16().collect(), *cell, v));
            }
        }
        known.sort_by(|(a, ..), (b, ..)| order_of(a, b));
        let count = known.len();
        let mut shown: Vec<Out> = Vec::new();
        for (key, cell, v) in known.into_iter().skip(after).take(cells) {
            let about = Record::default().with("key", key).with("value", self.show(all, v, LONG));
            shown.push(about.and(self.since(cell, n)).into());
        }
        let about = Record::default().with("object", id as usize).with_some("length", length);
        about.with("known", count).with("cells", Out::List(shown))
    }
    fn is_native(&self, all: &Formulas, v: Val) -> bool {
        let Val::Object(id) = v else { return false };
        self.moments.held().kinds.get(&id).is_some_and(|kind| all.is_word(kind.what, "native"))
    }
    // A formula of a step as text. Operands stand in it as the values they had.
    fn say(&self, all: &mut Formulas, f: F, at: &At) -> String {
        let explained = self.moments.explained.clone();
        let f = explained.operands.replace(all, f, |all, operand| {
            let v = self.moments.evaluate(all, operand, at).filter(|v| !v.is_ref() && !v.is_other());
            v.map_or(operand, |v| all.constant(v))
        });
        all.text(f, &self.naming).unwrap_or_else(|| TOO_LONG.into())
    }
    /// What a step did: a line for each thing it wrote
    fn does(&self, all: &mut Formulas, n: usize) -> Out {
        let mut lines: Vec<String> = Vec::new();
        for part in self.moments.parts(all, n).unwrap_or_default() {
            let at = &part.at;
            for (k, call) in part.calls.iter().enumerate() {
                lines.push(format!("result{k} = {}", self.say(all, call.f, at)));
            }
            for e in &part.effects {
                let place = match (e.target, e.place) {
                    (Some((object, key)), _) => {
                        let cell = all.make_as(Kind::CELL, &[Item::Formula(object), Item::Formula(key)]);
                        self.say(all, cell, at)
                    }
                    (None, Place::Variable(name) | Place::Named(name)) if self.lasts(name) => {
                        let variable = all.variable(name);
                        all.text(variable, &self.naming).unwrap_or_default()
                    }
                    _ => continue,
                };
                lines.push(format!("{place} = {}", self.say(all, e.f, at)));
            }
            lines.extend(part.next.map(|f| format!("position = {}", self.say(all, f, at))));
            lines.extend(part.returns().map(|f| format!("return {}", self.say(all, f, at))));
            if part.way.is_none() {
                lines.push("not explained".into());
            }
        }
        Out::list(lines)
    }
    // Variables that only one step uses, for itself, are no part of what the VM holds.
    fn lasts(&self, name: Id) -> bool {
        self.moments.explained.state.lasting.contains(&name) || self.slots.contains(&name)
    }
    // The position is shown as the address of the step.
    fn is_shown(&self, all: &mut Formulas, id: PlaceId) -> bool {
        let (key, name) = self.names_of(id);
        let key = all.written(key);
        let is_variable = || name.is_some_and(|name| self.lasts(name) && Some(name) != self.position);
        apart(&key).is_some() || key.starts_with("global.") || is_variable()
    }
    fn own_writes(&self, all: &mut Formulas, n: usize) -> Vec<(PlaceId, Val)> {
        let mut writes = self.moments.held().states.own_writes(n);
        writes.retain(|(id, _)| self.is_shown(all, *id));
        writes
    }
    fn wrote(&self, all: &mut Formulas, n: usize) -> Out {
        let writes = self.own_writes(all, n).into_iter();
        Out::list(writes.map(|(id, v)| self.describe(all, id).with("value", self.show(all, v, LONG))))
    }

    // ---- Two steps
    /// What differs when a step begins from when another one began
    pub fn changes(&self, all: &mut Formulas, n: usize, against: &Against) -> Out {
        let states = &self.moments.held().states;
        let other = match against {
            Against::Last => n.checked_sub(1),
            Against::Here => states.last_here(n),
            Against::Step(other) => Some(*other),
        };
        let row = self.row(all, n);
        let Some(other) = other else {
            return Record::default()
                .with("step", row)
                .with("from", Out::Null)
                .with("changes", Out::List(Vec::new()))
                .into();
        };
        let (from, to) = (other.min(n), other.max(n));
        let at = self.row(all, other);
        let (mine, theirs) = (states.run(n) as usize, states.run(other) as usize);
        let mut out: Vec<(usize, String, Out)> = Vec::new();
        let order = |role: &str| self.roles.iter().position(|one| one.role == role).map_or(0, |at| at + 1);
        if !is_it(Val::Number(states.address(other)), Val::Number(states.address(n))) {
            let slot = self.position.map_or("position".into(), |name| all.written(name));
            let about = Record::default().with("slot", slot.as_str()).with("name", "position").with("role", "position");
            let about = about.with("before", text_of_number(states.address(other)));
            out.push((order("position"), slot, about.with("after", text_of_number(states.address(n))).into()));
        }
        for id in states.written(from, to) {
            if !self.is_shown(all, id) {
                continue;
            }
            let (key, name) = self.names_of(id);
            let run = states.places()[id as usize].run;
            let is_private = all.written(key).starts_with(&format!("{run}:"));
            if is_private && run as usize != mine {
                continue;
            }
            // A variable of its own in each run is held against the one with its name in the other run.
            let same = match name.filter(|_| is_private && mine != theirs) {
                Some(name) => {
                    let place = place_of_variable(all, name);
                    let key = self.moments.key_of(all, place, theirs);
                    self.moments.id(key)
                }
                None => Some(id),
            };
            let (before, after) = (same.and_then(|same| states.value(same, other)), states.value(id, n));
            if before.zip(after).is_some_and(|(a, b)| is_it(a, b)) {
                continue;
            }
            let step = states.writer(id, to).map(|by| by.step);
            let [before, after] =
                [before, after].map(|v| v.map_or_else(|| UNSEEN.encode_utf16().collect(), |v| self.show(all, v, LONG)));
            let about = self.describe(all, id);
            let (slot, role) = self.slot_and_role(all, id);
            let about = about.with("before", before).with("after", after).with_some("step", step);
            out.push((order(role), slot, about.into()));
        }
        out.sort_by(|(a, x, _), (b, y, _)| a.cmp(b).then_with(|| x.encode_utf16().cmp(y.encode_utf16())));
        let changes = Out::List(out.into_iter().map(|(.., one)| one).collect());
        Record::default().with("step", row).with("from", at).with("changes", changes).into()
    }
    fn slot_and_role(&self, all: &mut Formulas, id: PlaceId) -> (String, &'static str) {
        let (key, name) = self.names_of(id);
        let key = all.written(key);
        if let Some((holder, _)) = apart(&key) {
            let role = self.by_object.get(&holder).map_or("object", |n| self.roles[*n].role);
            return (format!("#{key}"), role);
        }
        let slot = name.map_or(key, |name| all.written(name));
        let role = self.roles.iter().find(|role| role.slot == slot).map_or("unknown", |role| role.role);
        (slot, role)
    }
    /// The address of a step, if there are so many
    pub fn address(&self, n: usize) -> Option<f64> {
        let states = &self.moments.held().states;
        (n < states.len()).then(|| states.address(n))
    }
    /// Which step was going on at a step of V8, for what follows the values of the whole script. Nothing if other code
    /// of the page ran. A run stands still while one of its instructions calls something, so the innermost run is the
    /// one that did it. `stepOf()` of src/vm-sent.js
    pub fn going_on(&self, at: f64) -> Option<usize> {
        let states = &self.moments.held().states;
        let n = states.step_at(at)?;
        let mut run = states.run(n) as usize;
        loop {
            let of = &self.moments.lifted.runs[run];
            if at <= of.time.1 {
                return (0..=n).rev().find(|n| states.run(*n) as usize == run);
            }
            run = of.caller.as_ref()?.run;
        }
    }
    /// Which instructions ran in these steps of V8: run, from 1 on -> address -> how many of its steps these were, both
    /// in the order of the first time, as `[[1, [[0, 2]]]]`. `instructionsIn()` of src/payload.js, which is wrong where
    /// runs are nested (#640).
    pub fn ran_in(&self, steps: &[f64]) -> Out {
        let states = &self.moments.held().states;
        let mut runs: Vec<(u32, Vec<(f64, usize)>)> = Vec::new();
        let (mut places, mut addresses, mut seen) = (HashMap::new(), HashMap::new(), HashSet::new());
        for n in steps.iter().filter_map(|at| self.going_on(*at)) {
            if !seen.insert(n) {
                continue;
            }
            let (run, pc) = (states.run(n), states.address(n));
            let place = *places.entry(run).or_insert(runs.len());
            if place == runs.len() {
                runs.push((run, Vec::new()));
            }
            let all = &mut runs[place].1;
            let address = *addresses.entry((run, pc.to_bits())).or_insert(all.len());
            if address == all.len() {
                all.push((pc, 0));
            }
            all[address].1 += 1;
        }
        let pair = |of: Out, all: Out| Out::List(vec![of, all]);
        Out::list(runs.into_iter().map(|(run, all)| {
            let all = all.into_iter().map(|(pc, times)| pair(pc.into(), times.into()));
            pair((run as usize + 1).into(), Out::list(all))
        }))
    }
    /// Rows for a time line: how deep the runs are nested, and how many places each step wrote
    pub fn near(&self, all: &mut Formulas, from: usize, to: usize) -> Out {
        let states = &self.moments.held().states;
        Out::list((from..to.min(states.len())).map(|n| {
            let depth = self.depth(states.run(n) as usize);
            let wrote = self.own_writes(all, n).len();
            self.row(all, n).with("depth", depth).with("wrote", wrote)
        }))
    }
    fn depth(&self, mut run: usize) -> usize {
        let mut depth = 0;
        while let Some(caller) = &self.moments.lifted.runs[run].caller {
            (run, depth) = (caller.run, depth + 1);
        }
        depth
    }
    /// One value at one step: what it was, who wrote it, when it changes next, and all it was
    pub fn value(&self, all: &mut Formulas, slot: &str, n: usize, after: usize, limit: usize) -> Result<Out, String> {
        let ids = self.places_of(all, slot, n);
        let Some(id) = ids.first().copied() else { return Err(format!("Nothing was seen at {slot}")) };
        if ids.len() > 1 || is_whole(slot) {
            return Err(format!("{slot} is a list: say which cell, such as {slot}.0"));
        }
        let states = &self.moments.held().states;
        let value = match (states.value(id, n), states.following(id, n)) {
            (Some(v), _) => self.show(all, v, LONGER),
            (None, None) => UNSEEN.encode_utf16().collect(),
            // Something changed the place, or nobody looked at it before. A later value is never told as the one of
            // now.
            (None, Some(next)) => {
                let how = if next.how == How::Outside { "read" } else { "written" };
                let mut text: Vec<u16> =
                    format!("(not seen here, next {how} at step {}: ", next.step).encode_utf16().collect();
                text.extend(self.show(all, next.v.unwrap_or(Val::Other), 200));
                text.push(u16::from(b')'));
                text
            }
        };
        let next = states.following(id, n).map_or(-1.0, |next| next.step as f64);
        let about = self.describe(all, id).with("step", self.row(all, n)).with("value", value);
        let about = about.with("written_by", states.writer(id, n).map(|by| by.step)).with("next_change", next);
        let times = states.history(id).count();
        let mut history: Vec<Out> = Vec::new();
        for write in states.history(id).skip(after).take(limit) {
            let one = Record::default().with("step", write.step);
            let one = one.with("value", self.show(all, write.v.unwrap_or(Val::Other), LONG));
            let one = one.with_some("outside", (write.how == How::Outside).then_some(true));
            let by = if let How::BuiltIn(by) = write.how { Some(all.written(by.name)) } else { None };
            history.push(one.with_some("by", by).into());
        }
        Ok(about.with("times", times).with("history", Out::List(history)).into())
    }

    // ---- Where a value came from, and what became of it
    /// Who gave a cell the value that it has at a step, if no instruction did
    pub fn put_by(&self, all: &mut Formulas, slot: &str, n: usize) -> Put {
        let [id] = self.places_of(all, slot, n)[..] else { return Put::Unknown };
        let states = &self.moments.held().states;
        let step = match states.writer(id, n) {
            Some(Write { how: How::BuiltIn(by), .. }) => {
                return Put::BuiltIn { code: by.code, name: all.written(by.name) };
            }
            Some(by) if by.how == How::Outside => by.step,
            Some(_) => return Put::Unknown,
            None => match states.places()[id as usize].seen {
                Some(seen) => seen,
                None => return Put::Unknown,
            },
        };
        let key = all.written(states.places()[id as usize].name.key);
        let cell =
            key.split_once('.').and_then(|(id, name)| Some((id.parse().ok()?, name.encode_utf16().collect(), step)));
        cell.map_or(Put::Unknown, Put::InTrace)
    }
    fn follower(&mut self, all: &mut Formulas) -> &mut Follower {
        let (moments, cells) = (self.moments.clone(), self.cells.clone());
        self.follower.get_or_insert_with(|| Follower::new(all, moments, cells))
    }
    fn name_of(&self, all: &mut Formulas, key: Option<Id>) -> Option<String> {
        let id = self.moments.id(key?)?;
        Some(self.called(all, id))
    }
    // What lies under a symbol is no place of the states, as nobody can ask for it by name.
    fn name_by_symbol(&self, all: &mut Formulas, key: Option<Id>) -> Option<String> {
        let key = all.written(key?);
        let (holder, _) = apart(&key)?;
        let role = self.by_object.get(&holder).map(|n| self.roles[*n].name.clone());
        Some(format!("{}[a symbol]", role.unwrap_or_else(|| format!("#{holder}"))))
    }
    fn called(&self, all: &mut Formulas, id: PlaceId) -> String {
        let (key, name) = self.names_of(id);
        let key = all.written(key);
        if let Some((holder, field)) = apart(&key) {
            let of = self.by_object.get(&holder);
            let of = of.map_or_else(|| format!("#{holder}"), |n| self.roles[*n].name.clone());
            return if digits(field) { format!("{of}[{field}]") } else { format!("{of}.{field}") };
        }
        let name = name.map_or(key, |name| all.written(name));
        let role = self.roles.iter().find(|role| role.slot == name);
        role.map(|role| role.name.clone()).unwrap_or(name)
    }
    fn key_of(&self, all: &mut Formulas, slot: &str, n: usize) -> Result<Id, String> {
        match self.places_of(all, slot, n)[..] {
            [id] if !is_whole(slot) => Ok(self.names_of(id).0),
            _ => Err(format!("{slot} is not one value that was seen at step {n}")),
        }
    }
    /// Back over the instructions that made a value. `slot` can also be `argument2`: what the call of this step was
    /// given. `from` has the positions in `made` that went into it or picked something for it; the first one is the
    /// value itself. `of`: the positions of those that went into it
    pub fn origin(&mut self, all: &mut Formulas, slot: &str, n: usize) -> Result<Out, String> {
        let argument = slot.strip_prefix("argument").filter(|count| digits(count));
        let Found { nodes, ends, is_cut } = match argument {
            Some(count) => {
                let place = count.parse::<usize>().ok().and_then(|count| count.checked_sub(1));
                let follower = self.follower(all);
                let given = place.and_then(|place| follower.given_to(all, n, place));
                let found = given.and_then(|(f, part)| follower.back_from(all, f, n, part));
                found.ok_or_else(|| format!("Step {n} called nothing with {count} arguments"))?
            }
            None => {
                let key = self.key_of(all, slot, n)?;
                self.follower(all).back(all, key, n)
            }
        };
        let place_of: HashMap<usize, usize> = ends.iter().enumerate().map(|(k, (at, _))| (*at, k)).collect();
        let mut told: Vec<Out> = Vec::new();
        for (_, end) in &ends {
            let name = end.name.clone().or_else(|| self.name_of(all, end.key));
            let about = Record::default().with("kind", end.kind).with("how", end.how.name()).with("name", name);
            told.push(about.with("value", self.show(all, end.v, LONG)).with("step", end.step).into());
        }
        let mut made: Vec<Out> = Vec::new();
        for node in &nodes {
            let name = self.name_of(all, node.key).or_else(|| node.call.clone()).unwrap_or_default();
            let address = self.moments.held().states.address(node.step);
            let about = Record::default().with("step", node.step).with("address", address).with("name", name);
            let about = about.with("formula", self.say(all, node.f, &node.at));
            let about = about.with("value", self.show(all, node.v, LONG)).with("how", node.how.name());
            let to_node = |link: &Link| if let Link::Node(n) = link { Some(*n) } else { None };
            let to_end = |link: &Link| if let Link::End(n) = link { place_of.get(n).copied() } else { None };
            let from = each_once(node.from.iter().filter_map(|(link, _)| to_node(link)));
            let direct = || node.from.iter().filter(|(_, how)| *how == Went::Value).map(|(link, _)| link);
            let of = Record::default().with("made", each_once(direct().filter_map(to_node)));
            let of = of.with("ends", each_once(direct().filter_map(to_end)));
            made.push(about.with("from", from).with("of", of).into());
        }
        let out = Record::default().with("ends", Out::List(told)).with("made", Out::List(made));
        Ok(out.with("isCut", is_cut).into())
    }
    /// Forward to everything a value went into
    pub fn uses(&mut self, all: &mut Formulas, slot: &str, n: usize) -> Result<Out, String> {
        let key = self.key_of(all, slot, n)?;
        let (uses, is_cut) = self.follower(all).forward(all, key, n);
        let mut told: Vec<Out> = Vec::new();
        for one in uses {
            let id = one.key.and_then(|key| self.moments.id(key));
            if one.kind == "made" && id.is_some_and(|id| !self.is_shown(all, id)) {
                continue;
            }
            let given = match one.argument {
                None => "inside a list".to_owned(),
                Some(-1) => "this".to_owned(),
                Some(n) => format!("argument {}", n + 1),
            };
            let name = match one.kind {
                "made" => self.name_of(all, one.key).or_else(|| self.name_by_symbol(all, one.key)),
                "call" => Some(format!("{}({given})", one.name.unwrap_or_default())),
                _ => Some(String::new()),
            };
            let address = self.moments.held().states.address(one.step);
            let about = Record::default().with("step", one.step).with("address", address).with("kind", one.kind);
            let about = about.with("how", one.how.name()).with("name", name);
            let about = about.with("formula", self.say(all, one.f, &one.at)).with("value", self.show(all, one.v, LONG));
            told.push(about.with_some("isOutside", (one.kind == "call").then_some(one.is_outside)).into());
        }
        Ok(Record::default().with("uses", Out::List(told)).with("isCut", is_cut).into())
    }
}
fn is_whole(slot: &str) -> bool {
    slot.strip_prefix('#').is_some_and(digits)
}
fn each_once(all: impl Iterator<Item = usize>) -> Out {
    let mut seen = HashSet::new();
    Out::list(all.filter(|n| seen.insert(*n)))
}
// Numbers by their size, and names as texts. What begins with a sign such as `$` comes in front of them.
fn order_of(a: &[u16], b: &[u16]) -> Ordering {
    let rank = |key: &[u16]| {
        let number = number_of_text(&String::from_utf16_lossy(key));
        match key.first() {
            _ if !number.is_nan() => (1, number),
            Some(first) if *first < u16::from(b'0') => (0, 0.0),
            _ => (2, 0.0),
        }
    };
    let ((group, x), (other, y)) = (rank(a), rank(b));
    group.cmp(&other).then(x.total_cmp(&y)).then_with(|| a.cmp(b))
}
