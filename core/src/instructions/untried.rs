//! A key and the height of a stack are built into the program as numbers, since each address always had the same ones.
//! That is true for every way that is put together from recorded ones. A way that nobody recorded can lead to an
//! address that is known and arrive there with other numbers: then what stands behind it is not right for it. The same
//! as src/untried-ways.js.

use super::{is_same, place_of, Agreed, Instructions, Node, NodeId, Spot, WayId};
use crate::formula::evaluate::Moment;
use crate::formula::{Formulas, Item, F};
use crate::lifted::{is_it, Id};
use crate::value::{CutText, Val};

/// An instruction before it runs, of whose memory nothing is known but the program
struct Before<'a> {
    pc: f64,
    opcode: Val,
    next: Option<f64>,
    program: Val,
    byte: &'a dyn Fn(f64) -> Option<Val>,
}
impl Moment for Before<'_> {
    fn read(&mut self, all: &mut Formulas, object: Val, key: Val) -> Option<Val> {
        let Val::Number(address) = key else { return None };
        is_it(all.settled(object), all.settled(self.program)).then(|| (self.byte)(address)).flatten()
    }
    fn variable(&mut self, _: &mut Formulas, _: Id) -> Option<Val> {
        None
    }
    fn object(&mut self, _: &mut Formulas, _: Id) -> Option<Val> {
        None
    }
    fn known(&self, _: F) -> Option<Val> {
        None
    }
    fn result(&self, _: f64) -> Option<Val> {
        None
    }
    fn is_code(&self, _: Val) -> bool {
        false
    }
    fn cuts(&self) -> &[CutText] {
        &[]
    }
    fn program(&self) -> Val {
        self.program
    }
    fn pc(&self) -> f64 {
        self.pc
    }
    fn next(&self) -> Option<f64> {
        self.next
    }
    fn here(&self) -> Option<f64> {
        None
    }
    fn opcode(&self) -> Option<Val> {
        Some(self.opcode)
    }
    fn threw(&self) -> Option<Val> {
        None
    }
}

/// What a place always held. One that nobody asked about counts as one with nothing in it.
fn held(n: &Node, place: F) -> Agreed {
    n.holds.get(&place).copied().unwrap_or(Some(Val::Undefined))
}
/// A formula with what the instruction found in its places
fn filled(all: &mut Formulas, n: &Node, f: F) -> F {
    match n.holds.get(&f) {
        Some(Some(v)) => return all.constant(*v),
        Some(None) => return all.make("fresh", &[]), // It is not known, whatever is calculated with it
        None => {}
    }
    let items: Vec<Item> = all.items(f).to_vec();
    let parts = items.into_iter().map(|item| match item {
        Item::Formula(part) => Item::Formula(filled(all, n, part)),
        value => value,
    });
    let parts: Vec<Item> = parts.collect();
    all.make_as(all.kind(f), &parts)
}
fn as_number(v: Option<Val>) -> Option<f64> {
    match v {
        Some(Val::Number(n)) if !n.is_nan() => Some(n),
        _ => None,
    }
}
/// One address has several entries if its code changed, and also if some visits did not read all of its operands.
fn is_same_code(a: &Node, b: &Node) -> bool {
    let is_like = |(f, v): (&F, &Agreed)| {
        let other = b.operands.get(f);
        v.is_none() || other.is_some_and(|other| other.is_none() || is_same(*v, *other))
    };
    a.id == b.id || a.operands.iter().all(is_like)
}
fn is_same_handler(place: Id, a: &Node, b: &Node) -> bool {
    let in_place = |n: &Node| n.handlers.as_ref().and_then(|held| held.get(&place).copied().flatten());
    in_place(a).is_some_and(|handler| in_place(b) == Some(handler))
}
fn is_same_entry(a: &Node, b: &Node) -> bool {
    let is_like = || is_same_code(a, b) && a.several.iter().all(|place| is_same_handler(*place, a, b));
    a.id == b.id || (a.kind == b.kind && is_like())
}

impl Instructions<'_> {
    /// What a place holds behind a way, if that can be known. `byte`: what is at an address of the program
    pub(super) fn held_behind(
        &self,
        all: &mut Formulas,
        n: &Node,
        (way, place): (WayId, F),
        byte: &dyn Fn(f64) -> Option<Val>,
    ) -> Agreed {
        let way = &self.ways[way].way;
        let Some(effect) = way.effects.iter().rev().find(|e| place_of(all, e.to) == place) else {
            return held(n, place);
        };
        let program = self.fixed.lifted.runs[self.fixed.starts[0].run].memory;
        let mut now = Before { pc: n.pc, opcode: n.opcode, next: None, program, byte };
        // A key can begin anew from the address that the program goes to.
        if let Some(next) = way.next {
            let next = filled(all, n, next);
            now.next = as_number(all.evaluate(next, &mut now));
        }
        let f = filled(all, n, effect.f);
        as_number(all.evaluate(f, &mut now)).map(|v| all.settled(Val::Number(v)))
    }
    /// The entries of an address
    fn nodes_at(&self, pc: f64) -> Vec<&Node> {
        let at = |version| NodeId { spot: Spot { pc: pc.to_bits(), version }, at: self.start };
        (0..).map_while(|version| self.nodes.get(&at(version))).collect()
    }
    /// Which entry of an address a way leads to, or nothing if that cannot be said. `to` is one of them. If no step
    /// went from here to there, all `places` have to hold there what they held when it ran, and its code and the
    /// handlers that its numbers lead to have to be the same.
    pub fn joined(&self, all: &mut Formulas, from: NodeId, way: WayId, to: NodeId, places: &[F]) -> Option<NodeId> {
        let (node, to) = (self.nodes.get(&from)?, self.nodes.get(&to)?);
        let others = self.nodes_at(to.pc).into_iter().filter(|n| n.id != to.id);
        let entries: Vec<&Node> = [to].into_iter().chain(others).collect();
        let here = self.nodes_at(node.pc);
        let is_went = |n: &Node| {
            let leads = |o: &Node| o.next.get(&way).is_some_and(|next| next.contains(&n.id.spot));
            n.id.at == self.start && [node].iter().chain(&here).any(|o| leads(o) && is_same_entry(o, node))
        };
        let went: Vec<&Node> = entries.iter().copied().filter(|n| is_went(n)).collect();
        // What lies there changed while the program ran, and nothing here says which one is meant.
        if let Some(first) = went.first() {
            return went.iter().all(|n| is_same_entry(n, first)).then_some(first.id);
        }
        if entries.iter().any(|n| entries.iter().any(|o| o.kind == n.kind && !is_same_code(n, o))) {
            return None;
        }
        // What an instruction puts into a place is only known where it ran.
        let leads_to = |n: &Node| {
            let is_there = || n.leads.iter().all(|place| is_same_handler(*place, node, n));
            self.handlers.is_fixed() || (!self.handlers.puts_any(node.kind) && is_there())
        };
        let byte = |address: f64| self.byte_at(address);
        let mut is_held = |n: &Node, place: F| {
            let v = self.held_behind(all, node, (way, place), &byte);
            v.is_some() && is_same(v, held(n, place))
        };
        entries.into_iter().find(|n| leads_to(n) && places.iter().all(|place| is_held(n, *place))).map(|n| n.id)
    }
}
