// The page as an input and as a result of a trial: a script can take what its VM reads out of variables of the page,
// and leave there what comes out. src/trial.js runs the script and its decompiled program, and this is what both of
// them say about the page.

/** The first part of a path that leads into the page: `['page', 'input']` is its variable `input`. */
export const PAGE = 'page';
/** What the trace calls the page where a script names one of its variables without an object: `global.input`. */
export const BY_NAME = 'global';
const NAMES = /^(globalThis|window|self|frames)$/;

/** The number of the object that holds the variables of the page, or null if the script never had it. */
export function pageOf(globals) {
  return [...globals].find(([, name]) => NAMES.test(name))?.[0] ?? null;
}

/** The variables of the page that the instructions of a run wrote: name -> the last value. */
export function writtenBy(lifted, run) {
  const page = String(pageOf(lifted.globals));
  const written = new Map();
  for (const step of lifted.steps) {
    if (step.run !== run.index) continue;
    for (const { place, v } of step.stretches.flatMap((x) => x.effects)) {
      const name = variableAt(place, page);
      if (name !== null) written.set(name, v);
    }
  }
  return written;
}
const variableAt = (place, page) => {
  const [, holder, name] = /^([^.]*)\.(.*)$/s.exec(place ?? '') ?? [];
  return holder === BY_NAME || holder === page ? name : null;
};
/** Whether all that a run left for the script lies in the page. */
export function leftInPage(lifted, run) {
  const page = String(pageOf(lifted.globals));
  return [...run.outputs.keys()].every((place) => variableAt(place, page) !== null);
}

const MOST = 20_000; // Values of the page that are looked at
/**
 * JavaScript for both sides. `$c1page.look()` keeps what the page holds, and `$c1page.since(before)` gives what is
 * something else now, as [[name, text]] in the order of the names, or null if the page holds too much.
 * `$c1page.clear()` takes away what a run left. `raw` leads from a list that stops the program to the one behind it,
 * and `held` is an object that stands for the page. Only plain objects and lists are looked into. Needs $c1spell.
 */
export const LOOK = `const $c1page = (() => {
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
    left = ${MOST};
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
})();`;

/**
 * Compares the page after the script and after its program, for the recorded input: { state } with the names that only
 * the interpreter changes, such as its stack, or null if the two do not fit. `written`: what writtenBy() gives.
 */
export function stateOf(script, program, written) {
  if (!script || !program) return null;
  const mine = new Map(program);
  const theirs = new Map(script);
  if (program.some(([name, text]) => theirs.get(name) !== text)) return null;
  const state = new Set([...theirs.keys()].filter((name) => !mine.has(name)));
  // A value that is written once more changes nothing. What an instruction changed has to be in both.
  return [...state].some((name) => written.has(name)) ? null : state;
}
/** What is left of a page without the state of the interpreter. What the program writes counts always. */
export const withoutState = (script, program, state) => {
  const mine = new Map(program ?? []);
  return script?.filter(([name]) => !state.has(name) || mine.has(name)) ?? null;
};
