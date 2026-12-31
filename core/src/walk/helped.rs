//! For test/core-helped.test.js: what the helpers of the lift say to everything that a walk hears. test/core-walk.js
//! asks those of src/ the same. Which object is the program and what was never written, numbers decide here.

use super::counted::counted_from;
use super::ends::ListEnds;
use super::flows::PossibleFlows;
use super::from_input::{FromInput, Source};
use super::moved::{changer_of, CopiedLists};
use super::node::{Kind, N};
use super::place::Place;
use super::state::{Frame, State};
use super::unproven::UnprovenNumbers;
use super::views::ViewsOfBytes;
use super::words::What;
use crate::value::Val;

const OUTSIDE: usize = 2; // Functions in one another until the VM would run

#[derive(Default)]
pub struct Said {
    pub nodes: Vec<N>,
    pub values: Vec<Val>,
    pub numbers: Vec<f64>,
    pub places: Vec<Place>,
}
pub struct Helped {
    unproven: UnprovenNumbers,
    input: FromInput,
    flows: [PossibleFlows<(u32, u32)>; 2],
    // These two begin anew with each round of a loop, as they do with each stretch in the lift.
    ends: ListEnds,
    calls: Vec<N>,
    copied: CopiedLists,
    views: ViewsOfBytes,
}
impl Default for Helped {
    fn default() -> Self {
        let flows = [PossibleFlows::new(true), PossibleFlows::new(false)];
        Helped {
            unproven: UnprovenNumbers::default(),
            input: FromInput::default(),
            flows,
            ends: ListEnds::default(),
            calls: Vec::new(),
            copied: CopiedLists::default(),
            views: ViewsOfBytes::default(),
        }
    }
}
fn is_program(s: &State, object: Val, _: N) -> bool {
    match object {
        Val::Text(n) => s.texts.length(n) % 5 == 1,
        _ => s.id_of(object).and_then(|id| s.id_text(id).ok()).is_some_and(|id| id % 7 == 3),
    }
}
// One number for a text
fn of_units(units: impl IntoIterator<Item = u16>) -> f64 {
    f64::from(units.into_iter().fold(7u32, |h, unit| h.wrapping_mul(31).wrapping_add(u32::from(unit))))
}
fn is_unwritten(_: &State, _: Val, key: Val) -> bool {
    matches!(key, Val::Number(n) if n % 3.0 == 1.0)
}
const ASKS: (&super::unproven::IsProgram, &super::flows::IsUnwritten) = (&is_program, &is_unwritten);

impl Helped {
    // What both say about a value
    fn about(&mut self, s: &mut State, n: N) -> Said {
        let mut said = Said { numbers: vec![f64::from(self.unproven.has(s, &is_program, n))], ..Said::default() };
        match self.input.source_of(s, &is_program, n) {
            Source::Nowhere => said.numbers.push(0.0),
            Source::Outside => said.numbers.push(1.0),
            Source::Of(v) => said.values.push(v),
        }
        said.numbers.push(f64::from(self.input.has(s, &is_program, n)) + 2.0 * f64::from(self.input.was_passed(n)));
        said
    }
    pub fn load(&mut self, s: &mut State, node: N, object: N, key: N) -> Said {
        self.unproven.read(s, &is_program, node);
        let mut said = self.about(s, node);
        for is_here in [false, true] {
            let counted = counted_from(&s.nodes, key, is_here);
            said.nodes.push(counted.node);
            said.numbers.push(counted.by);
        }
        let Some(id) = s.id_of(s.v(object)) else { return said };
        if s.is_length(s.v(key)) {
            said.numbers.push(f64::from(self.ends.is_fixed(s, id, s.v(node), &self.calls)));
        } else if let Some(length) = self.ends.cut_to(s, id, key) {
            said.nodes.push(length);
        }
        said.numbers.push(self.copied.site_of(id).map_or(0.0, |site| of_units(site.iter().copied())));
        said
    }
    pub fn write(&mut self, s: &mut State, cell: Place, [node, object, key]: [N; 3]) -> Said {
        let is_outside = s.frames.len() <= OUTSIDE;
        self.unproven.write(s, &is_program, cell, [node, object, key], is_outside);
        self.input.write(s, &is_program, cell, [node, object], is_outside);
        self.flows.iter_mut().for_each(|flow| flow.write(s, ASKS, [node, object, key]));
        let mut said = self.about(s, node);
        self.copied.write(s, [node, object, key]);
        let list = s.v(object);
        let Some(id) = s.id_of(list).filter(|_| cell.is_some() && s.what(list) == Some(What::Array)) else {
            return said;
        };
        if matches!(s.v(key), Val::Number(_)) {
            let length = s.length_of(list);
            self.ends.put(s, id, cell, key, length);
        } else if s.is_length(s.v(key)) {
            said.places = self.ends.cut(s, id, node, &self.calls);
        }
        said
    }
    pub fn head(&mut self) {
        self.ends = ListEnds::default();
        self.calls.clear();
    }
    pub fn numbered(&mut self, s: &State, was: Val, v: Val) {
        if let (Some(was), Some(id)) = (s.id_of(was), s.id_of(v)) {
            self.ends.numbered(was, id);
        }
    }
    // Who shows the same bytes now, and of whom nothing is certain any more
    fn beside(&self, s: &State, v: Val, lost: Vec<Val>) -> Said {
        let count = lost.len() as f64;
        Said {
            values: self.views.others(s, v).into_iter().chain(lost).collect(),
            numbers: vec![count],
            ..Said::default()
        }
    }
    pub fn view(&mut self, s: &State, v: Val, buffer: Val, start: Val, about: &str) -> Said {
        let lost = self.views.made(s, v, buffer, start, about);
        self.beside(s, v, lost)
    }
    pub fn buffer_of(&mut self, s: &State, view: Val, buffer: Val) -> Said {
        let lost = self.views.behind(s, view, buffer);
        self.beside(s, buffer, lost)
    }
    pub fn part(&mut self, s: &State, from: Val, first: Val, v: Val) -> Said {
        let lost = self.views.part(s, from, first, v);
        self.beside(s, v, lost)
    }
    /// The nodes that they still ask about
    pub fn nodes(&self) -> Vec<N> {
        self.ends.nodes().chain(self.calls.iter().copied()).collect()
    }
    pub fn put(&mut self, s: &mut State, register: u32, node: N) -> Said {
        let Some((frame, code)) = s.top().map(|f| (f.id, f.code)) else { return Said::default() };
        self.unproven.put(s, &is_program, frame, register, node);
        self.input.put(s, &is_program, frame, register, node);
        self.flows.iter_mut().for_each(|flow| flow.put(s, ASKS, code, register, node));
        self.about(s, node)
    }
    pub fn folded(&mut self, s: &mut State, node: N, a: N, b: N) -> Said {
        self.input.folded(s, &is_program, node, a, b);
        self.about(s, node)
    }
    pub fn enter(&mut self, s: &mut State) {
        let is_outside = s.frames.len() <= OUTSIDE + 1;
        let caller = s.frames.len().checked_sub(2).map(|n| s.frames[n].id);
        let Some(frame) = s.frames.pop() else { return };
        self.unproven.enter(s, &is_program, &frame, is_outside);
        self.input.enter(s, &is_program, &frame, caller, is_outside);
        self.flows.iter_mut().for_each(|flow| flow.enter(s, ASKS, &frame, is_outside));
        s.frames.push(frame);
    }
    pub fn call(&mut self, s: &mut State, node: N) -> Said {
        self.unproven.call(s, node, &|_, _| Vec::new());
        self.copied.call(s, node);
        let Some(call) = s.nodes.call(node) else { return Said::default() };
        if s.words.text(call.name) == "fresh" && call.kind == Kind::Array && call.args.is_empty() {
            if let Some(id) = s.id_of(s.v(node)) {
                self.ends.made(id, call.length);
            }
        }
        if !call.is_pure {
            self.calls.push(node);
        }
        let name = changer_of(s, call, |id| id % 3 == 1).unwrap_or_default();
        Said { numbers: vec![of_units(name.encode_utf16())], ..Said::default() }
    }
    pub fn surprise(&mut self, s: &mut State, object: N, key: N) {
        self.unproven.spoil(s, s.v(object), s.v(key));
        if let Some(id) = s.id_of(s.v(object)) {
            self.ends.lose(id);
        }
    }
    pub fn lost(&mut self) {
        self.unproven.forget();
    }
    pub fn asks(&mut self, s: &mut State, node: N) {
        let site = s.top().map_or((0, 0), |f: &Frame| (s.function(f).number, f.last.map_or(0, |i| i.offset + 1)));
        self.flows.iter_mut().for_each(|flow| flow.asks(s, ASKS, site, &[node]));
    }
    pub fn swept(&mut self, s: &State) {
        self.unproven.swept(s);
        self.input.swept(s);
    }
    /// At the end: the places in the code that something from outside could reach
    pub fn ends(&self) -> Said {
        let sites = self.flows.iter().flat_map(|flow| flow.reached().into_iter().chain([(0, 0)]));
        Said { numbers: sites.flat_map(|(code, at)| [f64::from(code), f64::from(at)]).collect(), ..Said::default() }
    }
}
