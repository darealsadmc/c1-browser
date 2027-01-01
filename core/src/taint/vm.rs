//! Tells what the functions of a VM made from what the code around it did, where the VM is the only source that is
//! asked for. Before that it was src/sent-by-caller.js.

use super::at::At;
use super::sets::{How, Name, Set};
use super::store::Of;
use crate::lifted::Lifted;
use crate::walk::node::{N, NONE};
use crate::walk::place::{Set as Those, Table};

/// What the VM made, and what was seen before anybody asked who made it
const BY_VM: u8 = 4;
const BY_OTHERS: u8 = 8;

/// What a lift knows of the functions of a VM, by the position of their call in the trace
#[derive(Default)]
pub struct Vm {
    /// They are called by an instruction and carry out none.
    pub strangers: Those<u64>,
    /// An interpreter, and the step in which its first run began
    pub began: Table<u64, u64>,
    pub(super) mine: Those<u64>, // Those of it that go on
    pub(super) name: Name,
    pub(super) is_inside: bool,
}
impl Vm {
    /// An interpreter with these strangers and runs, each with its call and the step in which it began
    pub fn new(strangers: impl IntoIterator<Item = u64>, runs: impl IntoIterator<Item = (u64, u64)>) -> Self {
        let mut vm = Vm { strangers: strangers.into_iter().collect(), ..Vm::default() };
        for (id, from) in runs {
            vm.began.entry(id).and_modify(|first| *first = from.min(*first)).or_insert(from);
        }
        vm
    }
    pub fn of(lifted: &Lifted) -> Self {
        let runs = lifted.runs.iter().map(|run| (run.call, run.time.0 as u64));
        Vm::new(lifted.beside.strangers.iter().copied(), runs)
    }
}

impl super::at::Taint {
    /// How what the VM made went into something with these sources
    pub fn how_by_vm(&self, set: Set) -> Option<How> {
        self.store.sets.how(set, self.vm.as_ref()?.name)
    }
}
impl At<'_, '_, '_> {
    /// Whether this function carries out instructions now
    fn is_in_vm(&self, frame: Option<u64>) -> bool {
        let Some((vm, id)) = self.t.vm.as_ref().zip(frame) else { return false };
        vm.mine.contains(&id) && self.s.steps >= vm.began.get(&id).copied().unwrap_or(0)
    }
    pub fn vm_enters(&mut self) {
        let mut ids = self.s.frames.iter().rev().map(|frame| frame.id);
        let (id, caller) = (ids.next(), ids.next());
        let (Some(vm), Some(id)) = (self.t.vm.as_mut(), id) else { return };
        // The lift knows which functions carry out instructions and which only are called by one.
        let is_inside = caller.is_some_and(|caller| vm.mine.contains(&caller)) && !vm.strangers.contains(&id);
        if is_inside || vm.began.contains_key(&id) {
            vm.mine.insert(id);
        }
    }
    pub fn vm_leaves(&mut self, gone: u64) {
        let above = self.s.frames.last().map(|frame| frame.id);
        let is_inside = self.is_in_vm(above);
        if let Some(vm) = self.t.vm.as_mut() {
            vm.mine.remove(&gone);
            vm.is_inside = is_inside;
        }
    }
    /// A bytecode begins, and this is what the one before it gave.
    pub fn vm_goes_on(&mut self, acc: N) {
        let is_inside = self.is_in_vm(self.s.frames.last().map(|frame| frame.id));
        if let Some(vm) = self.t.vm.as_mut() {
            vm.is_inside = is_inside;
            self.vm_saw(acc, is_inside);
        }
    }
    /// Whoever was there first made it. What a function is given was there before it.
    pub fn vm_saw(&mut self, n: N, is_by_vm: bool) {
        if self.t.vm.is_some() && n != NONE && self.flags(n) & (BY_VM | BY_OTHERS) == 0 {
            self.flag(n, if is_by_vm { BY_VM } else { BY_OTHERS });
        }
    }
    pub fn is_vm(&self, of: Of) -> bool {
        self.t.vm.is_some() && of.in_walk().is_some_and(|n| self.flags(n) & BY_VM != 0)
    }
}
