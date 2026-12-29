// Compares what an analysis says about single instructions with the known answers, by running both on the same
// registers.
// Two formulas that are written differently and always give the same count as equal; one that only fits the recorded
// values does not, because the registers are changed first.
import { isDeepStrictEqual } from 'node:util';
import { copyOf } from './truth.js';
import { randomFrom } from '../blind/random.js';

const CHANGES = 4; // Changed copies of each state
const NUMBERS = [0, 1, -1, 7, 255, 65536, 2 ** 31, -(2 ** 31), 2 ** 32 - 1, 0.5, 123456789];
const TEXTS = ['', 'a', 'other text', '0'];

class Unknown extends Error {} // The analysis says itself that it does not know
class Unnamed extends Error {} // It uses a name that is no register, so there is nothing to compare

function changed(state, random) {
  const other = copyOf(state);
  const instead = (v) => {
    if (random.below(2)) return v;
    if (typeof v === 'number') return random.pick(NUMBERS);
    if (typeof v === 'string' && !v.startsWith('handler ')) return random.pick(TEXTS);
    if (typeof v === 'boolean') return !v;
    return v;
  };
  for (const key of Object.keys(other)) {
    const v = other[key];
    if (Array.isArray(v) && v.length < 64) other[key] = v.map(instead);
    else other[key] = instead(v);
  }
  return other;
}

/** The states an instruction is tried on: what it had in real runs, and changed copies of that. */
export function statesFor(states, seed) {
  const random = randomFrom(seed);
  return states.flatMap((state) => [state, ...Array.from({ length: CHANGES }, () => changed(state, random))]);
}

// Variables of the interpreter are written as s2.7 in a listing, which is no name in JavaScript.
const asCode = (text) => text.replace(/\b([sof]\d+)\.(?=\w)/g, '$1_');

const fail = (name) => {
  throw new Unnamed(name);
};
// Counts as 7, but whoever asks for a field of it depends on what it is. A number would only say undefined.
const thing = new Proxy(
  { counts: 7 },
  { get: (_, field) => (field === Symbol.toPrimitive ? () => 7 : fail(String(field))) },
);
// For a variable of the interpreter that is no register. If the registers come out the same with each, it does not matter.
const ANYTHING = [7, 0, -123457, thing];

const runs = new Map();
function compiled(code) {
  if (!runs.has(code)) runs.set(code, new Function('$', `with ($) { ${asCode(code)} }`));
  return runs.get(code);
}

const PLATFORM = new Set(['Math', 'String', 'Array', 'Object', 'JSON', 'Number', 'undefined', 'NaN', 'Infinity']);

/**
 * Runs one line of a listing. `ways` are { when, calls, does, go, ran } in JavaScript with registers r0, r1, …
 * `lists` are lists of constants that the listing uses by name, such as { f2_a2: [...] }.
 * `unnamed(name)` gives the value of a name that is neither.
 */
export function runRow(row, r, lists = {}, unnamed = fail) {
  if (!row.explained) throw new Unknown();
  const results = [];
  const out = {};
  const stop = () => {
    throw new Unknown();
  };
  const names = new Proxy(out, {
    has: (_, name) => typeof name === 'string' && !(PLATFORM.has(name) || (name in globalThis && !/^r\d+$/.test(name))),
    get(_, name) {
      if (typeof name !== 'string') return undefined;
      if (name === 'stopped' || name === 'unexplained') return stop;
      if (/^r\d+$/.test(name)) return r[name.slice(1)];
      if (/^result\d+$/.test(name)) return results[name.slice(6)];
      if (name in out) return out[name];
      if (name in lists) return lists[name];
      return unnamed(name);
    },
    set(_, name, value) {
      if (/^r\d+$/.test(name)) r[name.slice(1)] = value;
      else out[name] = value;
      return true;
    },
  });
  const valueOf = (code) => {
    compiled(`$value = (${code});`)(names);
    return out.$value;
  };
  for (const way of row.ways) {
    if (way.when && !valueOf(way.when)) continue;
    if (!way.ran) throw new Unknown();
    for (const call of way.calls) results.push(valueOf(call));
    compiled(way.does)(names);
    const next = /^-> (\d+)$/.exec(way.go ?? '');
    if (next) return { next: Number(next[1]) };
    const returns = /^return (.*)$/s.exec(way.go ?? '');
    if (returns) return { returns: valueOf(returns[1]) };
    return {};
  }
  throw new Unknown();
}

// As `runRow`, but a variable that makes no difference to the registers may be read. It changes `r` in the same way.
function runWithout(row, r, lists) {
  const began = copyOf(r);
  let isRead = false;
  const answers = ANYTHING.map((value, n) => {
    if (n > 0 && !isRead) return null;
    const registers = n === 0 ? r : copyOf(began);
    const said = runRow(row, registers, lists, (name) => {
      if (!/^[sof]\d+_\w+$/.test(name)) fail(name);
      isRead = true;
      return value;
    });
    return { said, registers };
  });
  if (isRead && !answers.every((answer) => isSame(answer, answers[0]))) throw new Unnamed();
  return answers[0].said;
}

const isSame = (one, other) => isDeepStrictEqual(one, other);
// A register that was never written and one that holds undefined are the same to a program.
const without = (r, hidden) =>
  Object.fromEntries(Object.entries(r).filter(([key, v]) => v !== undefined && !hidden.includes(Number(key))));

// 'right', 'wrong', 'unknown' or null when the instruction itself fails on these registers.
function tryOnce(layer, at, row, state, lists) {
  const [mine, theirs] = [copyOf(state), copyOf(state)];
  let truth;
  try {
    truth = layer.step(at, mine);
  } catch {
    return null;
  }
  if (truth.inner || truth.other) return 'other';
  let said;
  try {
    said = runWithout(row, theirs, lists);
  } catch (error) {
    if (error instanceof Unknown) return 'unknown';
    if (error instanceof Unnamed) return 'other';
    return 'wrong';
  }
  const hidden = layer.hidden ?? [];
  if ('returns' in truth) {
    const given = 'returns' in said ? said.returns : theirs[layer.result];
    return isSame(given, truth.returns) ? 'right' : 'wrong';
  }
  if (said.next !== undefined && said.next !== truth.next) return 'wrong';
  if (!isSame(without(mine, hidden), without(theirs, hidden))) return 'wrong';
  return said.next === undefined ? 'unknown' : 'right';
}

/**
 * What a listing says about one instruction:
 *   right          the same as the known answer on all states
 *   partly         the same wherever it answers, but for some states it says that it does not know
 *   wrong          something else at least once, without saying that it does not know
 *   unknown        it does not know, or does not have the instruction
 *   not compared   it depends on names that are no registers, or the instruction calls into the program
 */
export function judge(layer, at, rows, states, lists) {
  if (!rows?.length) return { verdict: 'unknown' };
  if (!layer.step) return { verdict: rows.every((row) => row.explained) ? 'not compared' : 'unknown' };
  const seen = new Set();
  let example;
  for (const state of states) {
    for (const row of rows) {
      const answer = tryOnce(layer, at, row, state, lists);
      if (answer === 'wrong' && !seen.has('wrong')) example = { row: row.ways, state };
      if (answer) seen.add(answer);
    }
  }
  if (seen.has('wrong')) return { verdict: 'wrong', example };
  if (seen.has('other') || !seen.size) return { verdict: 'not compared' };
  if (seen.has('right')) return { verdict: seen.has('unknown') ? 'partly' : 'right' };
  return { verdict: 'unknown' };
}
