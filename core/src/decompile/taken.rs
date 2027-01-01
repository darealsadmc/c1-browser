//! What a trial asks of a program: its code for a caller that gives everything, and what it takes, with the place where
//! that lay when the program began.

use super::program::Program;
use super::start::Given;
use crate::flow::frames::Address;
use crate::formula::Formulas;
use crate::lifted::{Lifted, Place};
use crate::trial::choice::Decompiled;
use crate::trial::entry::{Param, Taken};
use crate::trial::new_inputs::Made;
use crate::value::Val;

/// Whether a line gives the parameters what the caller said, also where that is undefined
fn is_given(line: &str) -> bool {
    line.starts_with("  [") && line.contains("] = Object.assign([") && line.contains("], arguments);")
}

// A variable in a scope of its own can say when it is read before something is written into it.
const UNREAD: &str = r"  const $unread = (...names) => {
    const held = Object.create(null);
    const set = (name) => (value) => Object.defineProperty(held, name, { value, writable: true });
    const get = (name) => () => stopped('needs ' + name + ', which only code that never ran reads');
    for (const name of names)
      Object.defineProperty(held, name, { get: get(name), set: set(name), configurable: true });
    return held;
  };";

/// What the caller is asked for and the recording does not say: only code that never ran reads it.
fn is_unread(one: &Given) -> bool {
    crate::repairs::are_on() && one.value.is_none()
}

impl Program {
    /// The code for a caller that gives every parameter. In a trace each is an argument then, and nothing else. It stops
    /// where it reads one that the recording does not say.
    pub fn bare(&self) -> String {
        let names: Vec<&str> = self.params.iter().map(|one| one.name.as_str()).collect();
        let heading = format!("function vm({}) {{", names.join(", "));
        let code = self.code();
        let mut lines: Vec<&str> = code.split('\n').collect();
        lines[0] = &heading;
        if let Some(at) = lines.iter().position(|line| is_given(line)) {
            lines.remove(at);
        }
        let unread = self.params.iter().filter(|one| is_unread(one)).map(|one| format!("\"{}\"", one.name));
        let unread = unread.collect::<Vec<_>>().join(", ");
        if unread.is_empty() {
            return lines.join("\n");
        }
        let begins = format!("{UNREAD}\n  with ($unread({unread})) {{");
        lines.insert(1, &begins);
        lines.push("}");
        lines.join("\n")
    }
    /// What the program takes of a caller, and where the recording has it
    pub fn taken(&self, all: &mut Formulas, lifted: &Lifted) -> Taken {
        let start = &self.start;
        let mut params = Vec::new();
        for one in &self.params {
            let place = one.f.and_then(|f| start.place(all, lifted, f));
            let is_unread = is_unread(one);
            let value = one.value.unwrap_or(if is_unread { Val::Undefined } else { Val::Other });
            params.push(Param { name: one.name.clone(), value, is_known: one.f.is_some() && !is_unread, place });
        }
        let cells = start.order.iter().filter(|place| !matches!(place, Place::Variable(_)));
        let address_of = |all: &mut Formulas, address: &Address| match *address {
            Address::Variable(name) => Some(Place::Variable(name)),
            Address::Entry(id, key) => {
                start.value(all, lifted, key).and_then(|key| Place::of(all, Val::Object(id), key))
            }
        };
        Taken {
            params,
            cells: cells.map(|place| (*place, start.initial.places[place])).collect(),
            keys: self.keys.iter().map(|f| start.place(all, lifted, *f)).collect(),
            addresses: self.addresses.iter().filter_map(|address| address_of(all, address)).collect(),
            ..Taken::default()
        }
    }
    /// What the choice of a VM asks for
    pub fn for_choice(self, all: &mut Formulas, lifted: &Lifted) -> Decompiled {
        let taken = self.taken(all, lifted);
        let made = Made { code: self.code(), bare: self.bare(), taken };
        Decompiled { made, rests: self.rests }
    }
}
