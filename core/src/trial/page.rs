//! The page as an input and as a result of a trial, as in src/trial-page.js. A script can take what its VM reads out of
//! variables of the page, and leave there what comes out. Both the script and its program say what the page holds.

use crate::formula::Formulas;
use crate::lifted::{Key, Lifted, Place, Run};
use crate::value::Val;
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

pub type Text = Rc<[u16]>;
/// What is something else in the page than before: the name of a variable, and what it holds
pub type Page = Vec<(Text, Text)>;
pub const MOST_LOOKED_AT: u32 = 20_000; // Values of the page
const BY_NAME: &str = "global."; // What the trace calls the page where a script names one of its variables

/// JavaScript for both sides. `$c1page.look()` keeps what the page holds, and `$c1page.since(before)` gives what is
/// something else now, as [[name, text]] in the order of the names, or null if the page holds too much.
/// `$c1page.clear()` takes away what a run left. `raw` leads from a list that stops the program to the one behind it,
/// and `held` is an object that stands for the page. Only plain objects and lists are looked into.
pub const LOOK: &str = r#"const $c1page = (() => {
  const { ownKeys, getPrototypeOf, getOwnPropertyDescriptor: about, defineProperty, deleteProperty } = Reflect;
  const { isArray } = Array, { is, prototype } = Object, { stringify } = JSON;
  const tag = Function.prototype.call.bind(prototype.toString);
  const raw = new WeakMap(), first = new Map();
  let left = 0, page = null;
  const keysOf = (v) => ownKeys(v).filter((key) => typeof key === 'string' && !(isArray(v) && key === 'length')).sort();
  const node = (value, open) => {
    const isPlain = value === null || (typeof value !== 'object' && typeof value !== 'function');
    if (isPlain) return { v: value, text: $c1spell(value) };
    const v = raw.get(value) ?? value;
    if (typeof v === 'function') return { v, text: 'a function' };
    if (v === globalThis || v === page) return { v: page, text: 'the page' }; // Such as window.window
    const from = getPrototypeOf(v);
    if (!isArray(v) && from !== null && getPrototypeOf(from) !== null)
      return { v, text: tag(v) === '[object Object]' ? 'an object' : $c1spell(v) };
    if (open.includes(v)) return { v, text: 'itself ' + open.indexOf(v) };
    const kids = new Map(), above = [...open, v];
    for (const key of keysOf(v)) {
      if (--left < 0) return { v, text: '' };
      const how = about(v, key);
      kids.set(key, 'value' in how ? node(how.value, above) : { v: how.get, text: 'a getter' });
    }
    return { v, text: isArray(v) ? 'a list of ' + v.length : 'an object', kids };
  };
  const inside = (own) => '{' + own.map(([key, text]) => stringify(key) + ':' + text).join() + '}';
  const whole = ({ text, kids }) => kids ? text + inside([...kids].map(([key, x]) => [key, whole(x)])) : text;
  // What is different, as a text. An object that is still the same one is asked entry by entry: the recording does not
  // have all of it.
  const change = (a, b) => {
    if (!a) return whole(b);
    if (!b) return 'gone';
    if (!a.kids && !b.kids) return a.text === b.text && (is(a.v, b.v) || typeof b.v !== 'object') ? '' : b.text;
    if (a.v !== b.v || !a.kids || !b.kids) return whole(b);
    const all = [...new Set([...a.kids.keys(), ...b.kids.keys()])].sort();
    const own = all.map((key) => [key, change(a.kids.get(key), b.kids.get(key))]).filter(([, text]) => text);
    if (a.text !== b.text) own.push(['length', b.text]);
    return own.length ? inside(own) : '';
  };
  const look = (held) => {
    left = @{most};
    page = held ? raw.get(held) ?? held : globalThis;
    const all = new Map();
    for (const holder of new Set([globalThis, page]))
      for (const key of keysOf(holder)) {
        const how = about(holder, key);
        const isOld = holder === globalThis && first.has(key);
        if (!('value' in how)) continue;
        all.set(key, isOld ? { v: how.value, text: tag(how.value) } : node(how.value, []));
      }
    return left < 0 ? null : all;
  };
  return {
    raw, look,
    begin() { for (const key of keysOf(globalThis)) first.set(key, about(globalThis, key)); },
    clear() {
      for (const key of keysOf(globalThis)) {
        const how = first.get(key);
        if (!how) deleteProperty(globalThis, key);
        else if ('value' in how && !is(how.value, about(globalThis, key).value)) defineProperty(globalThis, key, how);
      }
    },
    since(before, held) {
      const now = look(held);
      if (!before || !now) return null;
      const names = [...new Set([...before.keys(), ...now.keys()])].sort();
      return names.map((name) => [name, change(before.get(name), now.get(name))]).filter(([, text]) => text)
        .map(([name, text]) => [name, text.length > 200 ? $c1spell(text) : text]);
    },
  };
})();"#;

/// The number of the object that holds the variables of the page, if the script ever had it
pub fn page_of(all: &mut Formulas, lifted: &Lifted) -> Option<u32> {
    let is_page = |name: &[u16]| {
        ["globalThis", "window", "self", "frames"].iter().any(|one| one.encode_utf16().eq(name.iter().copied()))
    };
    let mut found = lifted.globals.iter().filter(|(_, name)| is_page(all.texts.units(**name))).map(|(id, _)| *id);
    let first = found.next()?;
    Some(found.fold(first, u32::min))
}
// The variable of the page that a place is
fn variable_at(all: &mut Formulas, place: Place, page: Option<u32>) -> Option<Text> {
    match place {
        Place::Entry(id, key) if Some(id) == page => Some(match key {
            Key::Index(n) => n.to_string().encode_utf16().collect(),
            Key::Name(name) => all.texts.units(name).into(),
        }),
        Place::Entry(..) => None,
        Place::Variable(name) | Place::Named(name) => {
            let by_name: Vec<u16> = BY_NAME.encode_utf16().collect();
            all.texts.units(name).strip_prefix(&by_name[..]).map(Text::from)
        }
    }
}
/// The variables of the page that a run wrote, or a function of the program that it called, with what they held in the
/// end. `run`: its place among the runs
pub fn written_by(all: &mut Formulas, lifted: &Lifted, run: usize) -> HashMap<Text, Val> {
    let page = page_of(all, lifted);
    let steps = lifted.steps_during(run);
    let effects = steps.into_iter().flat_map(|step| &step.stretches).flat_map(|stretch| stretch.effects());
    effects.filter_map(|effect| Some((variable_at(all, effect.place, page)?, effect.v))).collect()
}
/// Whether all that a run left for the script lies in the page
pub fn is_left_in_page(all: &mut Formulas, lifted: &Lifted, run: &Run) -> bool {
    let page = page_of(all, lifted);
    run.left.iter().all(|place| variable_at(all, *place, page).is_some())
}

/// Compares the page after the script and after its program, for the recorded input: the names that only the
/// interpreter changes, such as its stack, or nothing if the two do not fit. `written`: what written_by() gives
pub fn state_of(script: Option<&Page>, program: Option<&Page>, written: &HashSet<Text>) -> Option<HashSet<Text>> {
    let (script, program) = (script?, program?);
    if program.iter().any(|one| !script.contains(one)) {
        return None;
    }
    let is_ours = |name: &Text| program.iter().any(|(other, _)| other == name);
    let state: HashSet<Text> = script.iter().map(|(name, _)| name).filter(|name| !is_ours(name)).cloned().collect();
    // A value that is written once more changes nothing. What an instruction changed has to be in both.
    state.is_disjoint(written).then_some(state)
}
/// What is left of a page without the state of the interpreter. What the program writes counts always.
pub fn without_state(script: &Page, program: Option<&Page>, state: &HashSet<Text>) -> Page {
    let is_ours = |name: &Text| program.is_some_and(|program| program.iter().any(|(other, _)| other == name));
    script.iter().filter(|(name, _)| !state.contains(name) || is_ours(name)).cloned().collect()
}
