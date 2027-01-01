//! One number for all that the eyes of a walk hear, to compare it with `Shadow` of src/shadow.js: which eye it was, in
//! which step, and every formula it got as a whole, with all values in it. test/core-walk.js does the same there.

use super::closures::Taken;
use super::eyes::{Eyes, Glanced};
use super::helped::{Helped, Said};
use super::node::{Call, Node, Op, CHAR, MADE, N, NONE, OPEN};
use super::place::{Holder, Key, Place, Table, BOXES, UNNUMBERED};
use super::search::settings;
use super::state::{Called, Frame, LongTexts, Settings, Shared, State, CALL};
use super::words::{What, Word};
use super::{code, Walk};
use crate::fault::Fault;
use crate::table::Bytes;
use crate::value::{Texts, Val};
use std::rc::Rc;

const SOME: usize = 24; // Letters of each end of a text that are looked at
const PROGRAM: u32 = 1;
const PRECISE: u32 = 2;
const MEMORY: u32 = 4;
const CUT: u32 = 8; // At the beginning of a round
const CUT_ROUND: u32 = 16;
const CUT_INSIDE: u32 = 32; // Also in the middle of a bytecode
const GLANCE: u32 = 64;
const QUIET: u32 = 128; // Only walks, to measure the time
const HELPED: u32 = 2048; // Also what the helpers of the lift say to it
const SOURCES: u32 = 256; // With the eyes of whoever asks where a value came from
const FOR_CODE: u32 = 512; // With those of whoever makes a program of the formulas
const FOR_SOME: u32 = 1024; // And only some objects are new, some functions are outside, and so on
const BEGINS: u32 = 8192; // In several places in the middle, one after the other
const KEEPS: u32 = 4096; // By a rule some nodes stay known, some functions are cut on their own, and lists are told whole

#[inline]
pub fn mix(h: u32, x: u32) -> u32 {
    let h = (h ^ x).wrapping_mul(0x9E37_79B1);
    h ^ h >> 15
}
fn of_units(units: &[u16]) -> u32 {
    let mut h = mix(7, units.len() as u32);
    if units.len() <= 2 * SOME {
        return units.iter().fold(h, |h, u| mix(h, *u as u32));
    }
    for u in units[..SOME].iter().chain(&units[units.len() - SOME..]) {
        h = mix(h, *u as u32);
    }
    h
}
fn of_text(text: &str) -> u32 {
    of_units(&text.encode_utf16().collect::<Vec<_>>())
}
fn of_number(x: f64) -> u32 {
    let bits = if x.is_nan() { 0x7ff8 << 48 } else { x.to_bits() };
    mix(mix(4, bits as u32), (bits >> 32) as u32)
}

pub struct Digest<const IS_PROGRAM: bool> {
    how: u32,
    every: u64,
    log: (u64, u64),
    nodes: Vec<u32>, // By their number, 0 for one that nobody asked for
    words: Vec<u32>,
    keys: Table<Key, u32>,
    left: Vec<N>,
    found: Vec<Holder>, // The scopes that were found last
    rules: u32,         // How many there were
    aside: Vec<u64>,    // The functions that are cut on their own
    a: u32,
    b: u32,
    events: u64,
    chunks: Vec<(u32, u64)>, // The number, and the step
    lines: String,
    helped: Helped,
}
impl<const IS_PROGRAM: bool> Digest<IS_PROGRAM> {
    fn word(&mut self, s: &State, word: u32) -> u32 {
        while self.words.len() <= word as usize {
            let known = self.words.len() as u32;
            self.words.push(of_text(s.words.text(known)));
        }
        self.words[word as usize]
    }
    fn holder(s: &State, holder: Holder) -> u32 {
        match s.id_text(holder) {
            Ok(id) => mix(11, id),
            Err(text) => of_text(&text),
        }
    }
    fn place(&mut self, s: &State, place: Place) -> u32 {
        if !place.is_some() {
            return 0;
        }
        let key = place.key();
        let of_key = *self.keys.entry(key).or_insert_with(|| of_units(&s.keys.text_of(key)));
        mix(Self::holder(s, place.holder()), of_key)
    }
    fn value(&mut self, s: &mut State, v: Val) -> u32 {
        match v {
            Val::Undefined => 0x100,
            Val::Null => 0x101,
            Val::Bool(b) => 0x102 + b as u32,
            Val::Number(x) => of_number(x),
            Val::Text(n) => of_units(s.texts.units(n)),
            Val::BigInt(n) => mix(0x106, of_text(&s.texts.big_of(n).text())),
            Val::Other => 0x104,
            Val::Thing(_) => 0x105,
            Val::Cut(n) => {
                let (id, beginning) = (s.cuts[n as usize].id as u32, s.cuts[n as usize].beginning);
                mix(mix(mix(11, id), of_text("text")), of_units(s.texts.units(beginning)))
            }
            Val::Object(_) => {
                let Some(object) = s.object(v).copied() else { return 0 };
                let (what, about) = (self.word(s, object.what_word), self.word(s, object.about));
                mix(mix(Self::holder(s, object.id), what), about)
            }
        }
    }
    fn known(&self, n: N) -> u32 {
        if n == NONE {
            1
        } else {
            self.nodes.get(n as usize).copied().unwrap_or(0)
        }
    }
    fn node(&mut self, s: &mut State, n: N) -> u32 {
        if self.known(n) != 0 {
            return self.known(n);
        }
        self.left.push(n);
        while let Some(n) = self.left.last().copied() {
            let node = *s.nodes.get(n);
            let before = self.left.len();
            if self.known(n) == 0 {
                let callee = s.nodes.call(n).map_or(NONE, |call| call.callee);
                for part in s.nodes.args(n).iter().chain([&node.from, &callee]) {
                    if self.known(*part) == 0 {
                        self.left.push(*part);
                    }
                }
                if self.left.len() > before {
                    continue;
                }
                let h = self.made(s, n);
                if self.nodes.len() <= n as usize {
                    self.nodes.resize(n as usize + 1, 0);
                }
                self.nodes[n as usize] = if h < 2 { 2 } else { h };
            }
            self.left.pop();
        }
        self.known(n)
    }
    // All parts of it are known.
    fn made(&mut self, s: &mut State, n: N) -> u32 {
        let node = *s.nodes.get(n);
        let mut h = mix(of_text(node.op.name()), self.value(s, node.v));
        for arg in s.nodes.args(n) {
            h = mix(h, self.known(*arg));
        }
        h = mix(h, self.known(node.from));
        h = mix(h, node.is(CHAR) as u32 + 2 * node.is(MADE) as u32);
        match node.op {
            Op::Cell => h = mix(h, self.place(s, node.cell)),
            Op::Reg => {
                let of = &s.code.functions[node.p as usize];
                let (kind, number) = of.register_name(node.q);
                h = mix(mix(mix(h, of.number), kind), number);
            }
            Op::Global => h = mix(h, self.word(s, node.p)),
            Op::Given => h = mix(h, if node.p == NONE { 0 } else { self.word(s, node.p) }),
            _ => {}
        }
        if let Some(call) = s.nodes.call(n).filter(|_| node.op == Op::Call) {
            let flags = [call.is_pure, call.is_namesake, call.is_literal, call.is_passed];
            let flags = flags.iter().rev().fold(0, |all, is| 2 * all + yes(*is));
            let (callee, name, kind, length) = (call.callee, call.name, call.kind, call.length);
            h = mix(mix(h, self.known(callee)), self.word(s, name));
            h = mix(mix(mix(h, flags), of_text(kind.name())), of_number(length));
        }
        match s.nodes.itself(n) {
            Some(v) => mix(h, self.value(s, v)),
            None => h,
        }
    }
    // One call of an eye. `parts`: what it got, as numbers.
    fn heard(&mut self, s: &mut State, eye: &str, parts: &[u32]) {
        if self.how & QUIET != 0 {
            return;
        }
        let mut h = mix(of_text(eye), s.steps as u32);
        for part in parts {
            h = mix(h, *part);
        }
        self.a = mix(self.a, h);
        self.b = mix(self.b ^ 0x5bd1_e995, h.rotate_left(9));
        self.events += 1;
        if self.events % self.every == 0 {
            self.chunks.push((self.a, s.steps));
        }
        if self.events > self.log.0 && self.events <= self.log.1 {
            self.lines += &format!("{} {eye} step {} {:08x}", self.events, s.steps, h);
        }
    }
    fn is_logged(&self) -> bool {
        self.events > self.log.0 && self.events <= self.log.1
    }
    fn hear(&mut self, s: &mut State, eye: &str, nodes: &[N], more: &[u32]) {
        if self.how & QUIET != 0 {
            return;
        }
        let mut parts: Vec<u32> = nodes.iter().map(|n| self.node(s, *n)).collect();
        parts.extend(more);
        self.heard(s, eye, &parts);
        if self.is_logged() {
            for n in nodes {
                let told = self.told(s, *n, 0);
                self.lines += " | ";
                self.lines += &told;
            }
            self.lines += &format!(" | {more:x?}\n");
        }
    }
    // What the helpers of the lift say to what was heard just now
    fn help(&mut self, s: &mut State, ask: impl FnOnce(&mut Helped, &mut State) -> Said) {
        if self.how & HELPED == 0 {
            return;
        }
        let Said { nodes, values, numbers, places } = ask(&mut self.helped, s);
        let mut more: Vec<u32> = values.into_iter().map(|v| self.value(s, v)).collect();
        more.extend(numbers.into_iter().map(of_number));
        more.extend(places.into_iter().map(|cell| self.place(s, cell)));
        self.hear(s, "helped", &nodes, &more);
    }
    fn help_quietly(&mut self, s: &mut State, tell: impl FnOnce(&mut Helped, &mut State)) {
        if self.how & HELPED != 0 {
            tell(&mut self.helped, s);
        }
    }
    // A formula in words, for a program of our own that shows a difference
    fn told(&mut self, s: &mut State, n: N, depth: u32) -> String {
        if n == NONE {
            return "-".into();
        }
        let node = *s.nodes.get(n);
        let v = match node.v {
            Val::Text(n) => {
                let beginning = String::from_utf16_lossy(s.texts.units(n)).chars().take(30).collect::<String>();
                format!("{beginning:?}")
            }
            Val::Number(x) => crate::value::text_of_number(x),
            Val::BigInt(n) => format!("{}n", s.texts.big_of(n).text()),
            Val::Object(_) => s.object(node.v).map_or("?".into(), |o| match s.id_text(o.id) {
                Ok(id) => format!("#{id} {}", s.words.text(o.about)),
                Err(text) => format!("#{text}"),
            }),
            v => format!("{v:?}"),
        };
        let name = s.name_of(n).to_string();
        let mut told = format!("{}{name}={v}", node.op.name());
        if depth < 3 {
            for part in s.nodes.args(n).to_vec() {
                told += &format!(" ({})", self.told(s, part, depth + 1));
            }
            if node.from != NONE {
                told += &format!(" from ({})", self.told(s, node.from, depth + 1));
            }
        }
        told
    }
    fn cut_inside(&mut self, s: &mut State) {
        if self.how & CUT_INSIDE != 0 && s.steps % 7 == 3 {
            s.cut_round();
        }
    }
    // By their number, so that both languages choose the same objects
    fn is_chosen(&self, s: &State, v: Val, part: u32) -> bool {
        self.how & SOURCES != 0 && s.id_of(v).and_then(|id| s.id_text(id).ok()).is_some_and(|id| id % part == part / 2)
    }
    fn number(s: &State, v: Val) -> u32 {
        s.id_of(v).and_then(|id| s.id_text(id).ok()).unwrap_or(0)
    }
    fn is_for_some(&self, n: u32, part: u32) -> bool {
        self.how & FOR_SOME != 0 && n % part == part / 2
    }
    // None of those that only the formulas have
    fn is_some_object(&self, s: &State, n: N, part: u32) -> bool {
        let is_box = s.id_of(s.v(n)).is_some_and(|id| (BOXES..UNNUMBERED).contains(&id));
        !is_box && self.is_for_some(Self::number(s, s.v(n)), part)
    }
    fn aside(&self, s: &State) -> Vec<u32> {
        if self.how & FOR_CODE != 0 {
            vec![yes(s.is_aside)]
        } else {
            Vec::new()
        }
    }
    fn cut_keeping(&mut self, s: &mut State) {
        self.rules += 1;
        s.cut_keeping(self.rules, |s, rule, node| self.keeps(s, rule, node, Place::NONE));
    }
    fn tells_contents(&mut self, s: &mut State, node: N) {
        if self.how & KEEPS == 0 {
            return;
        }
        // The object it was called on, and what it was given first
        let all: Vec<Val> = s.nodes.args(node).iter().take(2).map(|n| s.v(*n)).collect();
        for whole in all {
            let mut more = Vec::new();
            for (cell, v) in s.contents_of(whole, s.steps % 2 == 0) {
                more.extend([self.place(s, cell), self.value(s, v)]);
            }
            self.hear(s, "contents", &[], &more);
        }
    }
    fn place_now(s: &State) -> [u32; 2] {
        s.top().map_or([0, 0], |f| [s.function(f).number, f.last.map_or(0, |i| i.offset + 1)])
    }
}
// A scope is called `c12`.
pub(super) fn scope_number(s: &State, scope: Holder) -> u32 {
    s.id_text(scope).err().and_then(|name| name[1..].parse().ok()).unwrap_or(0)
}
fn level_of(level: Option<i64>) -> u32 {
    level.map_or(0, |level| (level + 1000) as u32)
}
fn yes(is: bool) -> u32 {
    is as u32
}
impl<const IS_PROGRAM: bool> Eyes for Digest<IS_PROGRAM> {
    const IS_PROGRAM: bool = IS_PROGRAM;
    fn is_memory(&self, _: Holder) -> bool {
        self.how & MEMORY != 0
    }
    fn keeps(&mut self, s: &mut State, rule: u32, node: N, cell: Place) -> bool {
        (self.node(s, node) >> 4).wrapping_add(rule) % 3 == 0 && !(cell.is_some() && s.nodes.get(node).cell == cell)
    }
    fn is_for_code(&self) -> bool {
        self.how & FOR_CODE != 0
    }
    fn is_new(&self, s: &State, v: Val) -> bool {
        if self.how & FOR_CODE == 0 {
            return false;
        }
        let holder = s.id_of(v).unwrap_or(0);
        let id = Self::number(s, v);
        (BOXES..UNNUMBERED).contains(&holder)
            || !(self.is_for_some(id, 5) || (s.what(v) == Some(What::Function) && id % 3 == 1))
    }
    fn is_in_step(&self, s: &State) -> bool {
        self.how & FOR_CODE != 0 && !self.is_for_some((s.steps >> 6) as u32, 4)
    }
    fn outside(&mut self, s: &mut State, _: &Called, code: u32) -> bool {
        self.help_quietly(s, |helped, s| helped.calls_from(s, code));
        self.is_for_some(s.code.functions[code as usize].number, 7)
    }
    fn is_access(&self, s: &State, object: N) -> bool {
        self.is_some_object(s, object, 9)
    }
    fn is_chosen(&self, s: &State, n: N) -> bool {
        self.is_some_object(s, n, 11)
    }
    // Of the scopes that were found last, whatever the function really uses
    fn takes_of(&self, s: &mut State, v: Val) -> Option<Rc<[Taken]>> {
        let id = Self::number(s, v);
        if self.how & FOR_CODE == 0 || id % 4 == 3 {
            return None;
        }
        let some = self.found.iter().take(1 + id as usize % 3).zip(0..);
        let takes = some.map(|(scope, n)| Taken {
            scope: Some(*scope),
            level: n as i64,
            slot: 2 + (id + n) % 2,
            is_fixed: (id + n) % 3 != 0,
            is_written: (id + n) % 5 == 4,
            name: s.words.of(&format!("v{n}")),
        });
        Some(takes.collect())
    }
    fn is_written(&self, s: &State, v: Val) -> bool {
        Self::number(s, v) % 2 == 0
    }
    fn is_one_of_many(&self, s: &State, v: Val) -> bool {
        Self::number(s, v) % 4 == 3
    }
    fn is_copy(&self, s: &State, scope: Holder) -> bool {
        self.how & FOR_SOME != 0 && scope_number(s, scope) % 6 == 3
    }
    fn asks_scopes(&self) -> bool {
        self.how & FOR_CODE != 0
    }
    fn uses_scope(&mut self, s: &mut State, level: i64, scope: Val) {
        let more = [level_of(Some(level)), self.value(s, scope)];
        self.hear(s, "usesScope", &[], &more);
        self.help_quietly(s, |helped, s| helped.uses_scope(s, level, scope));
    }
    fn uses_own_scope(&mut self, s: &mut State, level: Option<i64>, scope: Val) {
        let more = [level_of(level), self.value(s, scope)];
        self.hear(s, "usesOwnScope", &[], &more);
        self.help_quietly(s, |helped, s| helped.uses_own_scope(s, level, scope));
    }
    fn finds_scope(&mut self, s: &mut State, level: Option<i64>, scope: Holder) {
        let more = [level_of(level), scope_number(s, scope)];
        self.hear(s, "findsScope", &[], &more);
        self.help_quietly(s, |helped, s| helped.finds_scope(s, level, scope));
        self.found.retain(|one| *one != scope);
        self.found.insert(0, scope);
        self.found.truncate(3);
    }
    fn rewrote(&mut self, s: &mut State, node: N, ids: &[Holder]) {
        if self.how & FOR_CODE != 0 {
            let more: Vec<u32> = ids.iter().map(|id| Self::holder(s, *id)).collect();
            self.hear(s, "rewrote", &[node], &more);
        }
    }
    fn view(&mut self, s: &mut State, v: Val, buffer: Val, start: Val, about: Word) {
        if self.how & FOR_CODE != 0 {
            let more = [self.value(s, v), self.value(s, buffer), self.value(s, start), self.word(s, about)];
            self.hear(s, "view", &[], &more);
            self.help(s, |helped, s| helped.view(s, v, buffer, start, s.words.text(about)));
        }
    }
    fn buffer_of(&mut self, s: &mut State, view: Val, buffer: Val) {
        let more = [self.value(s, view), self.value(s, buffer)];
        self.hear(s, "bufferOf", &[], &more);
        self.help(s, |helped, s| helped.buffer_of(s, view, buffer));
    }
    fn part(&mut self, s: &mut State, of: Val, start: Val, v: Val) {
        if self.how & FOR_CODE != 0 {
            let more = [self.value(s, of), self.value(s, start), self.value(s, v)];
            self.hear(s, "part", &[], &more);
            self.help(s, |helped, s| helped.part(s, of, start, v));
        }
    }
    fn counts(&mut self, s: &mut State, node: N) {
        if self.how & FOR_CODE != 0 {
            self.hear(s, "counts", &[node], &[]);
        }
    }
    fn is_own_list(&mut self, s: &mut State, list: Val) -> bool {
        let is_box = s.id_of(list).is_some_and(|id| (BOXES..UNNUMBERED).contains(&id));
        !is_box && self.is_for_some(Self::number(s, list), 4)
    }
    fn takes_as_many(&mut self, s: &mut State, count: N) {
        if self.how & FOR_CODE != 0 {
            self.hear(s, "takesAsMany", &[count], &[]);
        }
    }
    fn is_input(&mut self, s: &mut State, at: N, _: N) -> bool {
        matches!(s.v(at), Val::Number(x) if self.how & FOR_SOME != 0 && x % 5.0 == 2.0)
    }
    fn takes(&mut self, s: &mut State, nodes: &[N]) {
        if self.how & FOR_CODE != 0 {
            self.hear(s, "takes", nodes, &[]);
        }
    }
    fn makes(&mut self, s: &mut State, v: Val) {
        let more = [self.value(s, v)];
        self.hear(s, "makes", &[], &more);
        self.help_quietly(s, |helped, s| helped.makes(s, v));
    }
    fn numbered(&mut self, s: &mut State, was: Val, v: Val) {
        let more = [self.value(s, was), self.value(s, v)];
        self.hear(s, "numbered", &[], &more);
        self.help_quietly(s, |helped, s| helped.numbered(s, was, v));
    }
    fn at(&mut self, s: &mut State) {
        let more = Self::place_now(s);
        self.hear(s, "at", &[], &more);
    }
    fn head(&mut self, s: &mut State, offset: u32) {
        self.hear(s, "head", &[], &[offset]);
        self.help_quietly(s, |helped, s| helped.head(s));
        if self.how & KEEPS != 0 {
            self.cut_keeping(s);
        } else if self.how & CUT != 0 {
            s.cut();
        }
        if self.how & CUT_ROUND != 0 {
            s.cut_round();
        }
    }
    fn put(&mut self, s: &mut State, register: u32, node: N) {
        let (kind, number) = s.top().map_or((9, 9), |f| s.function(f).register_name(register));
        self.hear(s, "put", &[node], &[kind, number]);
        self.help(s, |helped, s| helped.put(s, register, node));
    }
    fn aged(&mut self, s: &mut State, node: N, was: N) {
        self.hear(s, "aged", &[node, was], &[]);
    }
    fn folded(&mut self, s: &mut State, node: N, a: N, b: N) {
        self.hear(s, "folded", &[node, a, b], &[]);
        self.help(s, |helped, s| helped.folded(s, node, a, b));
    }
    fn branch(&mut self, s: &mut State, node: N, answer: bool, at: u32) {
        self.hear(s, "branch", &[node], &[yes(answer), at]);
        self.help_quietly(s, |helped, s| helped.branch(s, node, at));
        self.help_quietly(s, |helped, s| helped.asks(s, node));
        self.cut_inside(s);
    }
    fn pick(&mut self, s: &mut State, node: N) {
        self.hear(s, "pick", &[node], &[]);
        self.cut_inside(s);
    }
    fn asked(&mut self, s: &mut State, node: N) {
        self.hear(s, "asked", &[node], &[]);
    }
    fn touch(&mut self, s: &mut State, object: N, key: N) {
        self.hear(s, "touch", &[object, key], &[]);
    }
    fn load(&mut self, s: &mut State, node: N, object: N, key: N) {
        self.hear(s, "load", &[node, object, key], &[]);
        self.help(s, |helped, s| helped.load(s, node, object, key));
        self.help_quietly(s, |helped, s| helped.asks(s, key));
        self.cut_inside(s);
    }
    fn write(&mut self, s: &mut State, cell: Place, node: N, object: N, key: N, was: Option<f64>) {
        if self.how & QUIET != 0 {
            return;
        }
        let mut more = vec![self.place(s, cell), was.map_or(0, of_number), yes(s.is_in_literal)];
        more.extend(self.aside(s));
        self.hear(s, "write", &[node, object, key], &more);
        if self.how & KEEPS != 0 && s.steps % 3 == 0 {
            s.results.insert(cell);
        }
        self.help(s, |helped, s| helped.write(s, cell, [node, object, key]));
    }
    fn surprise(&mut self, s: &mut State, object: N, key: N, v: Val, is_new: bool) {
        if self.how & QUIET == 0 {
            let more = [self.value(s, v), yes(is_new)];
            self.hear(s, "surprise", &[object, key], &more);
        }
        if !is_new {
            self.help_quietly(s, |helped, s| helped.surprise(s, object, key));
        }
    }
    fn lost(&mut self, s: &mut State, name: Option<Word>) {
        self.hear(s, "lost", &[], &[name.is_some().into()]);
        self.help_quietly(s, |helped, _| helped.lost());
    }
    fn call(&mut self, s: &mut State, node: N) {
        let more = self.aside(s);
        self.hear(s, "call", &[node], &more);
        self.help(s, |helped, s| helped.call(s, node));
        self.tells_contents(s, node);
    }
    fn makes_code(&mut self, s: &mut State, nodes: &[N]) {
        self.hear(s, "makesCode", nodes, &[]);
    }
    fn enter(&mut self, s: &mut State) -> Option<u32> {
        let f = s.top()?;
        let (passed, given, spread) = (f.passed.clone(), f.given.clone(), f.spread);
        let (itself, number, id, newest) = (f.itself, s.function(f).number, f.id, f.newest);
        if self.how & QUIET == 0 {
            let mut more = vec![number, id as u32, newest, self.value(s, itself)];
            for v in &given {
                more.push(self.value(s, *v));
            }
            if self.how & SOURCES != 0 {
                more.push(spread.map_or(0, |(_, at)| at as u32 + 1));
            }
            self.hear(s, "enter", &passed, &more);
        }
        self.help_quietly(s, |helped, s| helped.enter(s));
        if self.how & KEEPS != 0 && id % 4 == 1 {
            self.aside.push(id);
            s.set_aside();
            self.cut_keeping(s);
        }
        let is_glance = self.how & GLANCE != 0 && s.frames.len() > 1 && id % 5 == 2;
        is_glance.then(|| s.texts.add_str("glance"))
    }
    fn leave(&mut self, s: &mut State, gone: &mut Frame) {
        let more = [gone.id as u32, yes(gone.is_ghost), gone.last.map_or(0, |i| i.offset + 1), gone.newest];
        self.hear(s, "leave", &[gone.acc], &more);
        // Some give what they gave in another node, as where a reading chose the function.
        if self.how & SOURCES != 0 && gone.id % 3 == 1 && gone.acc != NONE {
            let node = s.nodes.add_call(Op::Given, Call { args: vec![gone.acc], ..CALL }, s.v(gone.acc));
            s.nodes.get_mut(node).p = s.words.of("picked");
            gone.acc = node;
        }
        if self.how & KEEPS != 0 {
            let last = s.unseen.all.last().copied().unwrap_or(Val::Undefined);
            let more = [s.unseen.all.len() as u32, self.value(s, last)];
            self.hear(s, "unseen", &[], &more);
        }
        if self.aside.last() == Some(&gone.id) {
            self.aside.pop();
            s.go_on();
        }
    }
    fn caught(&mut self, s: &mut State, is_known: bool, by: N) {
        if self.how & (SOURCES | FOR_CODE) != 0 {
            let acc = s.top().map_or(NONE, |f| f.acc);
            self.hear(s, "caught", &[acc, by], &[yes(is_known)]);
        }
    }
    fn runs_with(&mut self, s: &mut State, runs: &[u64], v: Val) -> Vec<u64> {
        if self.how & SOURCES == 0 {
            return Vec::new();
        }
        let mut more = vec![self.value(s, v)];
        more.extend(runs.iter().map(|id| *id as u32));
        self.hear(s, "runsWith", &[], &more);
        runs.to_vec()
    }
    fn one_of(&mut self, s: &mut State, nodes: &[N]) -> N {
        self.hear(s, "oneOf", nodes, &[]);
        let first = s.v(nodes[0]);
        if nodes.iter().all(|n| *n == nodes[0]) {
            return nodes[0];
        }
        let is_one = nodes.iter().all(|n| !s.v(*n).is_other() && s.is_same(s.v(*n), first));
        let node = s.nodes.add_call(Op::Given, Call { args: nodes.to_vec(), ..CALL }, Val::Other);
        let of = Node { p: s.words.of("one"), ..*s.nodes.get(node) };
        *s.nodes.get_mut(node) = if is_one { Node { v: first, ..of } } else { Node { flags: OPEN, ..of } };
        node
    }
    fn is_shared(&self, s: &State, v: Val) -> bool {
        self.is_chosen(s, v, 7)
    }
    fn is_asked(&self, s: &State, v: Val) -> bool {
        self.is_chosen(s, v, 5)
    }
    fn is_every_read(&self) -> bool {
        self.how & SOURCES != 0
    }
    fn glanced(&mut self, s: &mut State, frame: &Frame, range: Glanced) {
        let Glanced { from, to, gone, is_ghost, steps } = range;
        let more = [frame.id as u32, from as u32, to as u32, gone as u32, yes(is_ghost), steps as u32];
        self.hear(s, "glanced", &[], &more);
    }
    fn finds(&mut self, s: &mut State, expression: Holder, text: Val) {
        if self.how & QUIET == 0 {
            let more = [Self::holder(s, expression), self.value(s, text)];
            self.hear(s, "finds", &[], &more);
        }
    }
    fn empty(&mut self, s: &mut State, length: N) {
        self.hear(s, "empty", &[length], &[]);
    }
    fn nodes(&mut self) -> Vec<N> {
        self.helped.nodes()
    }
    fn swept(&mut self, s: &mut State) {
        self.helped.swept(s);
        for (n, h) in self.nodes.iter_mut().enumerate() {
            if s.nodes.get(n as N).op == Op::Free {
                *h = 0;
            }
        }
    }
}

// ---- The question and its answer
struct Question<'a> {
    how: u32,
    every: u64,
    log: (u64, u64),
    settings: Settings,
    steps: &'a [u8],
    /// Where it begins, if that is not at the beginning
    parts: &'a [u8],
}
/// What test/core-walk.js asks, and what it gets.
pub fn answer(question: &[u8], clock: &dyn Fn() -> u64) -> Result<Vec<u8>, Fault> {
    let bytes = &mut Bytes::new(question);
    let mut texts = Texts::new();
    let code = code::read(bytes, &mut texts)?;
    let constants = crate::table::long_texts(bytes, &mut texts)?;
    let in_source = crate::table::long_texts(bytes, &mut texts)?;
    let how = bytes.number()?;
    let every = bytes.long()?.max(1);
    let log = (bytes.long()?, bytes.long()?);
    let mut keys = super::place::Keys::default();
    let settings = settings(bytes, &mut texts, &mut keys)?;
    let settings = Settings { is_precise: how & PRECISE != 0, ..settings };
    let walks = bytes.number()?;
    let size = bytes.number()? as usize;
    let steps = bytes.take(size)?;
    let size = bytes.number()? as usize;
    let parts = bytes.take(size)?;
    let in_text: Rc<[_]> = super::made_functions::read(bytes)?.into();
    let asked = Question { how, every, log, settings, steps, parts };
    let mut shared = Shared { keys, ..Shared::default() };
    let mut out = Vec::new();
    for _ in 0..walks {
        let long = LongTexts::new(&constants, in_source.clone(), &shared, &mut texts);
        let state = State::new(&code, &asked.settings, &mut shared, std::mem::take(&mut texts), long);
        let helped = Helped::new(&code, in_text.clone());
        let walked = if how & PROGRAM != 0 { walked::<true> } else { walked::<false> };
        (out, texts) = walked(state, &asked, helped, clock);
    }
    Ok(out)
}
fn run_parts<E: Eyes>(walk: &mut Walk<'_, E>, parts: &[u8]) -> Result<(), Fault> {
    let bytes = &mut Bytes::new(parts);
    walk.state.read_things(bytes)?;
    for _ in 0..bytes.number()? {
        walk.state.steps = bytes.long()?;
        let end = bytes.long()? as usize;
        let beginning = walk.state.read_beginning(bytes)?;
        walk.begin(beginning, end);
        walk.run()?;
    }
    Ok(())
}
fn walked<const IS_PROGRAM: bool>(
    state: State,
    asked: &Question,
    helped: Helped,
    clock: &dyn Fn() -> u64,
) -> (Vec<u8>, Texts) {
    let eyes = Digest::<IS_PROGRAM> {
        how: asked.how,
        every: asked.every,
        log: asked.log,
        nodes: Vec::new(),
        words: Vec::new(),
        keys: Table::default(),
        left: Vec::new(),
        found: Vec::new(),
        rules: 0,
        aside: Vec::new(),
        a: 1,
        b: 2,
        events: 0,
        chunks: Vec::new(),
        lines: String::new(),
        helped,
    };
    let begun = clock();
    let mut walk = Walk::new(state, eyes, &asked.steps, asked.steps.len());
    let fault = if asked.how & BEGINS == 0 { walk.run() } else { run_parts(&mut walk, asked.parts) }.err();
    let took = clock() - begun;
    let Walk { state: mut s, mut eyes, .. } = walk;
    eyes.help(&mut s, |helped, s| helped.ends(s));
    // Neither side counts them in an order that has to be kept.
    let unwatched = std::mem::take(&mut s.unwatched);
    let unwatched = unwatched.iter().fold(0, |h, (word, n)| h ^ mix(eyes.word(&s, *word), *n as u32));
    let mut out = Vec::new();
    let mut put = |n: u64| out.extend_from_slice(&n.to_le_bytes());
    let unhandled = s.unhandled.values().sum();
    let [kind, first, second] = fault.as_ref().map_or([-1; 3], Fault::numbers);
    let own = [unhandled, unwatched as u64, s.defined.len() as u64, s.newest as u64];
    let counts = [s.steps, s.skipped, s.compared, s.odd].into_iter().chain(own);
    let ends = [eyes.events, eyes.a as u64, eyes.b as u64, took, s.nodes.most_at_once() as u64];
    counts.chain(ends).chain([kind, first, second].map(|n| n as u64)).for_each(&mut put);
    put(eyes.chunks.len() as u64);
    for (number, step) in &eyes.chunks {
        put(*number as u64);
        put(*step);
    }
    out.extend_from_slice(eyes.lines.as_bytes());
    s.shared.keys = std::mem::take(&mut s.keys);
    (out, s.texts)
}
