//! The state of the VM while its steps are gone through, and what a formula needs to know at one of them.

use crate::formula::evaluate::Moment;
use crate::formula::{Formulas, F};
use crate::lifted::{Id, Lifted, Place, Step, Stretch};
use crate::value::{CutText, Val};
use std::collections::HashMap;

#[derive(Clone, Default)]
pub struct Memory {
    pub places: HashMap<Place, Val>,
}
impl Memory {
    /// What is known gives way: functions that the VM calls can change its memory too.
    pub fn found(&mut self, reads: &HashMap<Place, Val>) {
        self.places.extend(reads.iter().map(|(place, v)| (*place, *v)));
    }
}

#[derive(Clone, Copy)]
pub struct Now<'a> {
    pub memory: &'a Memory,
    pub lifted: &'a Lifted,
    pub step: &'a Step,
    pub stretch: &'a Stretch,
    pub has_thrown: bool,
}
impl Moment for Now<'_> {
    fn read(&mut self, all: &mut Formulas, object: Val, key: Val) -> Option<Val> {
        if let (Val::Text(text), Val::Number(n)) = (object, key) {
            let unit = all.texts.units(text).get(n as usize).filter(|_| n >= 0.0);
            return Some(Val::Number(unit.map_or(f64::NAN, |unit| f64::from(*unit))));
        }
        let place = Place::of(all, object, key)?;
        self.memory.places.get(&place).copied()
    }
    fn variable(&mut self, _: &mut Formulas, name: Id) -> Option<Val> {
        self.memory.places.get(&Place::Variable(name)).copied()
    }
    fn object(&mut self, _: &mut Formulas, name: Id) -> Option<Val> {
        self.lifted.runs[self.step.run].things.get(&name).copied()
    }
    fn known(&self, f: F) -> Option<Val> {
        self.stretch.known.get(&f).copied()
    }
    fn result(&self, n: f64) -> Option<Val> {
        self.stretch.calls.get(n as usize).filter(|_| n >= 0.0).map(|(_, v)| *v)
    }
    fn is_code(&self, object: Val) -> bool {
        matches!(object, Val::Object(id) if self.lifted.code.contains(&id))
    }
    fn cuts(&self) -> &[CutText] {
        &self.lifted.cuts
    }
    fn program(&self) -> Val {
        self.lifted.runs[self.step.run].memory
    }
    fn pc(&self) -> f64 {
        self.step.pc
    }
    fn next(&self) -> Option<f64> {
        self.step.next
    }
    fn here(&self) -> Option<f64> {
        self.stretch.from
    }
    fn opcode(&self) -> Option<Val> {
        Some(self.step.opcode)
    }
    fn threw(&self) -> Option<Val> {
        Some(Val::Bool(self.has_thrown))
    }
}
