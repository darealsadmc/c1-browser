//! What a trial asks of a program: its code for a caller that gives everything, and what it takes, with the place where
//! that lay when the program began.

use super::program::Program;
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

impl Program {
    /// The code for a caller that gives every parameter. In a trace each is an argument then, and nothing else.
    pub fn bare(&self) -> String {
        let names: Vec<&str> = self.params.iter().map(|one| one.name.as_str()).collect();
        let heading = format!("function vm({}) {{", names.join(", "));
        let code = self.code();
        let mut lines: Vec<&str> = code.split('\n').collect();
        lines[0] = &heading;
        if let Some(at) = lines.iter().position(|line| is_given(line)) {
            lines.remove(at);
        }
        lines.join("\n")
    }
    /// What the program takes of a caller, and where the recording has it
    pub fn taken(&self, all: &mut Formulas, lifted: &Lifted) -> Taken {
        let start = &self.start;
        let mut params = Vec::new();
        for one in &self.params {
            let place = one.f.and_then(|f| start.place(all, lifted, f));
            let (name, value) = (one.name.clone(), one.value.unwrap_or(Val::Other));
            params.push(Param { name, value, is_known: one.f.is_some(), place });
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
