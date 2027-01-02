// Reads what a page wrote to the console out of a recording: docs/RECORDING.md, "Console", lists the forms. What is
// shown is worked out as developer tools do it; nothing is judged.
import { cutOf } from './cut-values.js';

export const LEVELS = ['error', 'warn', 'info', 'log', 'debug', 'gap'];
const LEVEL = {
  assert: 'error',
  error: 'error',
  rejected: 'error',
  uncaught: 'error',
  warn: 'warn',
  info: 'info',
  debug: 'debug',
};
/** How loud a method is. `gap` stands for lines that were only counted. */
export const levelOf = (method) => LEVEL[method] ?? 'log';

const THROWN = new Set(['uncaught', 'rejected']); // Nobody called these
const [LINE, AGAIN, LEFT_OUT, HANDLED] = [1, 2, 3, 4];
const LONGEST = 4000; // Characters of a line in a list. The values are kept whole beside it
const IN_LIST = 5; // Properties of an object inside of a line
const LIST = 100;
const LETTERS = 100; // Of a string inside of an object

const cut = (text, most) => (text.length > most ? `${text.slice(0, most)}…` : text);
const unread = { k: 'unread' };

/** A value as the record has it, in the form that previews have inside. */
export function valueOf(value, kind = '') {
  if (kind === 'preview') {
    try {
      const read = JSON.parse(value);
      return read === undefined ? unread : read;
    } catch {
      return typeof value === 'string' ? value : unread; // Taken out of a recording that was given away, or lost
    }
  }
  if (kind === 'undefined') return { k: 'undefined' };
  if (kind === 'null') return null;
  if (kind === 'boolean') return !!value;
  if (typeof value === 'number') {
    if (Number.isFinite(value) && !Object.is(value, -0)) return value;
    return { k: 'number', t: Object.is(value, -0) ? '-0' : String(value) };
  }
  if (typeof value !== 'string') return unread;
  const whole = cutOf(kind)?.size;
  return whole > value.length ? { k: 'text', t: value, n: whole } : value;
}

const quoted = (text) => `'${cut(text, LETTERS).replace(/[\\']/g, '\\$&').replace(/\n/g, '\\n')}'`;
const nameOf = (name) => (/^[\w$]+$|^Symbol\(/.test(name) ? name : quoted(String(name)));
const more = (v) => (v.m ? ', …' : '');

function propertiesOf(v, most) {
  const list = v.p ?? [];
  const shown = list.slice(0, most).map(([name, value]) => `${nameOf(name)}: ${brief(value, 1)}`);
  return { text: shown.join(', ') + (list.length > most || v.m ? ', …' : ''), isEmpty: !list.length && !v.m };
}
function listed(v, deep) {
  const named = v.c && v.c !== 'Array' ? `${v.c}(${v.n})` : v.n > 1 || deep ? `(${v.n})` : '';
  if (deep) return v.c === 'Array' ? `Array(${v.n})` : named;
  const shown = (v.p ?? []).slice(0, LIST).map(([name, value]) => {
    return typeof name === 'number' ? brief(value, 1) : `${nameOf(name)}: ${brief(value, 1)}`;
  });
  return `${named}${named && ' '}[${shown.join(', ')}${(v.p ?? []).length > LIST ? ', …' : more(v)}]`;
}
function entries(v, deep) {
  if (deep) return `${v.c}(${v.n})`;
  const shown = (v.e ?? []).slice(0, LIST).map((entry) => {
    return v.k === 'map' ? `${brief(entry[0], 1)} => ${brief(entry[1], 1)}` : brief(entry, 1);
  });
  return `${v.c}(${v.n}) {${shown.join(', ')}${v.n > shown.length ? ', …' : ''}}`;
}
const dateOf = (v) => {
  const date = new Date(typeof v.n === 'number' ? v.n : NaN);
  return Number.isNaN(date.getTime()) ? 'Invalid Date' : date.toISOString();
};
const errorName = (v) => v.name ?? v.c;
const errorLine = (v) => `${errorName(v)}${v.t ? `: ${v.t}` : ''}`;

const BRIEF = {
  again: (v) => `[Circular ${v.c}]`,
  array: listed,
  bigint: (v) => (v.t === undefined ? `a BigInt of ${v.n} bits` : `${v.t}n`),
  boxed: (v) => `${v.c} {${brief(v.v, 1)}}`,
  browser: (v) => v.c,
  bytes: (v) => `${v.c}(${v.n})${v.t ? ` ${cut(v.t, 32)}` : ''}`,
  closed: (v) => `${v.c} {…}`,
  date: dateOf,
  error: (v) => errorLine(v),
  function: (v) => `ƒ ${v.t || '(no name)'}`,
  getter: () => '(getter, not read)',
  hole: () => 'empty',
  map: entries,
  node: (v) => v.t,
  number: (v) => v.t,
  object: (v, deep) => {
    const named = v.c === 'Object' ? '' : `${v.c} `;
    const { text, isEmpty } = propertiesOf(v, IN_LIST);
    if (v.closed) return `${named}(not read)`;
    return deep ? `${named}{${isEmpty ? '' : '…'}}` : `${named}{${text}}`;
  },
  promise: (v) => `Promise {<${v.t}>${v.v === undefined ? '' : `: ${brief(v.v, 1)}`}}`,
  proxy: () => 'Proxy (not read)',
  regexp: (v) => v.t,
  set: entries,
  symbol: (v) => `Symbol(${v.t})`,
  text: (v) => `${quoted(v.t)} (${v.n} characters)`,
  undefined: () => 'undefined',
};
/** One value in one line, as developer tools shorten it. `deep`: it lies inside of another one. */
export function brief(v, deep = 0) {
  if (typeof v === 'string') return quoted(v);
  if (v === null || typeof v !== 'object') return String(v);
  return Object.hasOwn(BRIEF, v.k) ? BRIEF[v.k](v, deep) : '(not read)';
}

const frameLine = ([script, line, column, fn]) => `    at ${fn ? `${fn} ` : ''}(script ${script}:${line}:${column})`;
// V8 numbers its scripts itself. Which of a recording they are is looked up once, for all that a value names.
function scriptsIn(values, scriptOf) {
  const found = {};
  const look = (v) => {
    if (!v || typeof v !== 'object') return;
    const named = v.k === 'function' && v.at ? [v.at[0]] : v.k === 'error' ? (v.s ?? []).map(([script]) => script) : [];
    for (const script of named) {
      const { url = '', script: id, isHidden } = scriptOf(script) ?? {};
      found[script] ??= { url, ...(id !== undefined && { script: id }), ...(isHidden && { isHidden }) };
    }
    Object.values(v).forEach(look);
  };
  values.forEach(look);
  return found;
}
/** A frame of an error as C1 names code everywhere. `places`: what belongs to the record. */
export const whoAt = ([script, line, column, fn = ''], places = {}) => {
  const place = places[script] ?? { url: '' };
  return place.isHidden ? { ...place, line: 0, column: 0, fn: '' } : { ...place, line, column, fn };
};
const writerOf = (places) => (frame) => {
  const { url, line, column, fn } = whoAt(frame, places);
  return frameLine([0, line, column, fn]).replace('script 0', () => url || `script ${frame[0]}`);
};
// The calls that an error was made in. Once the page has read `stack`, V8 keeps only that text.
const callsOf = (v, placed) => v.s?.map(placed) ?? (v.st ?? '').split('\n').filter((line) => /^ +at /.test(line));
// At the top of a line a string has no quotes, and an error shows where it came from.
function whole(v, placed) {
  if (typeof v === 'string') return v;
  if (v?.k === 'text') return v.t + `… (${v.n} characters)`;
  if (v?.k === 'error') return [errorLine(v), ...callsOf(v, placed)].join('\n');
  return brief(v);
}
const asNumber = (v) => (typeof v === 'number' ? String(v) : v?.k === 'number' ? v.t : 'NaN');

/** What a call wrote. `placed` writes a frame of an error: [script, line, column, function]. */
export function textOf(values, placed = frameLine) {
  const rest = [...values];
  let text = '';
  if (typeof rest[0] === 'string' && rest.length > 1) {
    const format = rest.shift();
    text = format.replace(/%([sdifoOc_%])/g, (found, letter) => {
      if (letter === '%') return '%';
      if (!rest.length) return found;
      const v = rest.shift();
      if (letter === 'c' || letter === '_') return '';
      if (letter === 's') return whole(v, placed);
      return 'dif'.includes(letter) ? asNumber(v) : brief(v);
    });
    if (rest.length) text += ' ';
  }
  return text + rest.map((v) => whole(v, placed)).join(' ');
}

const millis = (ms) => (ms < 1000 ? `${Number(ms.toFixed(3))} ms` : `${Number((ms / 1000).toFixed(3))} s`);

// What one global has open: its groups, its counters and its timers.
class Desk {
  depth = 0;
  counts = new Map();
  timers = new Map();

  say(method, values, time, placed) {
    const text = textOf(values, placed);
    const label = values.length && values[0]?.k !== 'undefined' ? whole(values[0], placed) : 'default';
    if (method === 'assert') return text ? `Assertion failed: ${text}` : 'Assertion failed';
    if (method === 'clear') return 'Console was cleared';
    if (method === 'count') {
      this.counts.set(label, (this.counts.get(label) ?? 0) + 1);
      return `${label}: ${this.counts.get(label)}`;
    }
    if (method === 'countReset') {
      this.counts.delete(label);
      return `${label}: 0`;
    }
    if (method === 'time') {
      if (!this.timers.has(label)) this.timers.set(label, time);
      return `${label}: started`;
    }
    if (method === 'timeEnd' || method === 'timeLog') {
      const began = this.timers.get(label);
      if (method === 'timeEnd') this.timers.delete(label);
      const further = values.length > 1 ? ` ${textOf(values.slice(1), placed)}` : '';
      return `${label}: ${began === undefined ? 'was never started' : millis(time - began)}${further}`;
    }
    return text || `console.${method}`;
  }
}

/** Turns the records of a recording into lines. One for all its threads. */
export class ConsoleLines {
  #desks = new Map();
  #left = new Map(); // How many lines of a method were only counted so far

  /**
   * `f`: the fields of a record, `realm`: a name for the global, `time` in ms, `scriptOf(number)`: a script of V8.
   * Gives nothing for a record that only ends a group.
   */
  read(f, { realm, time, scriptOf = () => undefined }) {
    if (f.type === AGAIN) return { kind: 'later', of: f.edge, line: { count: f.count, ms: f.offset / 1e6 } };
    if (f.type === HANDLED) return { kind: 'later', of: f.edge, line: { isHandled: true } };
    if (f.type === LEFT_OUT) return this.#gap(f, realm);
    if (f.type !== LINE) return undefined;
    if (!this.#desks.has(realm)) this.#desks.set(realm, new Desk());
    const desk = this.#desks.get(realm);
    if (f.name === 'groupEnd') {
      desk.depth = Math.max(0, desk.depth - 1);
      return undefined;
    }
    // What `assert` looked at is not part of what it says.
    const unsaid = f.name === 'assert' ? 1 : 0;
    const given = (f.arguments ?? []).slice(unsaid);
    const total = f.total - unsaid;
    const values = given.map(({ value, kind }) => valueOf(value, kind));
    const places = scriptsIn(values, scriptOf);
    const placed = writerOf(places);
    const indent = desk.depth;
    if (f.name === 'group' || f.name === 'groupCollapsed') desk.depth++;
    const isThrown = THROWN.has(f.name);
    const text = isThrown ? thrown(f, values, placed) : desk.say(f.name, values, time, placed);
    return {
      kind: 'console',
      name: f.name,
      level: levelOf(f.name),
      value: cut(text, LONGEST),
      ...(indent && { indent }),
      ...(total > values.length && { unseen: total - values.length }),
      ...(isThrown && f.flags && { isPrevented: true }),
      raw: { args: given.map((a) => a.value), kinds: given.map((a) => a.kind), places },
    };
  }

  #gap(f, realm) {
    const key = `${realm} ${f.name}`;
    const left = f.total - (this.#left.get(key) ?? 0);
    this.#left.set(key, f.total);
    if (left <= 0) return undefined;
    return { kind: 'console', name: f.name, level: 'gap', left, value: saidOfGap(f.name, left) };
  }
}
const nameOfMethod = (method) => (THROWN.has(method) ? 'errors' : `console.${method}`);
/** What stands in place of lines that were only counted. */
export const saidOfGap = (method, n) =>
  `${n} more ${n === 1 ? 'line' : 'lines'} of ${nameOfMethod(method)} only counted, there were too many at once`;

// The message is the browser's own, the value is what was thrown.
function thrown(f, [value], placed) {
  const said = typeof f.reason === 'string' && f.reason ? f.reason : `Uncaught ${whole(value, placed)}`;
  const message = f.name === 'rejected' ? said.replace(/^Uncaught (?!\(in promise\))/, 'Uncaught (in promise) ') : said;
  const frames = value?.k === 'error' && !message.includes('\n') ? callsOf(value, placed) : [];
  return [message, ...frames].join('\n');
}

/** Every string inside of a preview. */
export function textsIn(value, kind) {
  if (kind !== 'preview' || typeof value !== 'string') return [];
  const found = [];
  const look = (v) => {
    if (typeof v === 'string') found.push(v);
    else if (v && typeof v === 'object') Object.values(v).forEach(look);
  };
  look(valueOf(value, kind));
  return found;
}

/** What a later record says about a line that was written `at` this moment. */
export const laterOf = ({ count, ms, isHandled }, at) =>
  isHandled ? { isHandled } : { count, until: Math.round((at + ms) * 10) / 10 };

/** What is inside of a value, for a tree: [name, value] pairs, and what is missing. */
export function insideOf(v) {
  if (v === null || typeof v !== 'object') return { list: [], more: 0 };
  const list = [];
  if (v.k === 'map') (v.e ?? []).forEach(([key, value]) => list.push([`${brief(key, 1)} =>`, value]));
  if (v.k === 'set') (v.e ?? []).forEach((value, i) => list.push([i, value]));
  const unseen = v.e ? v.n - v.e.length : 0;
  for (const pair of v.p ?? []) list.push(pair);
  if (v.v !== undefined) list.push([v.k === 'promise' ? '[[PromiseResult]]' : '[[PrimitiveValue]]', v.v]);
  if (v.cause !== undefined) list.push(['cause', v.cause]);
  return { list, more: unseen + (v.m ?? 0) };
}
