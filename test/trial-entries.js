// Where another input can go into a script, asked of Rust and of src/trial-entry.js: what c1-compare reads of a lift
// and its decompiled program, and what both say.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { liftQuestion } from '../src/core.js';
import { decodersOf } from '../src/decoders.js';
import { evaluate, UNKNOWN } from '../src/formula.js';
import { tracedName } from '../src/scope-copies.js';
import { Ref, stepsOf } from '../src/shadow.js';
import { placeText } from '../src/trial-entry.js';
import { programOf } from './built-core.js';
import { valueOf } from './told-lifts.js';

const MOST_PLACES = 4; // Places that pick code, the most used first, among which the one of a lift is looked for
const given = (v) => (typeof v === 'symbol' ? { x: 0 } : valueOf(v, true));
// The place of a variable or an entry, as the program names it
function placeOf(f, at) {
  if (f?.[0] === 'var') return f[1];
  if (f?.[0] !== 'cell') return null;
  const [object, key] = [evaluate(f[1], at), evaluate(f[2], at)];
  return object instanceof Ref && key !== UNKNOWN ? `${tracedName(object.id)}.${String(key)}` : null;
}
/** What the decompiler made of a lift, for `c1-compare entry`. `names`: what its script calls each object */
export function takenOf(lifted, made, names, isFoundPicked = false) {
  const before = made.initial.at({ program: lifted.runs[0].memory });
  return {
    params: made.params.map(({ name, value, f }) => [name, given(value), !!f, placeOf(f, before)]),
    cells: [...made.initial.cells].map(([place, v]) => [place, given(v)]),
    names: [...names],
    keys: (made.keys ?? []).map((f) => placeOf(f, before)),
    addresses: (made.addresses ?? []).map(({ name, list, k }) => name ?? `${tracedName(list.slice(1))}.${k}`),
    picked: isFoundPicked,
  };
}

const texts = (path) => path.map(String);
const plain = (v) => [typeof v, `${Object.is(v, -0) ? 0 : v}`];
export const unchangedOf = (all = []) => all.map(({ name, why, isInput = false }) => [name, why, isInput]);
/** What src/trial-entry.js says, as c1-compare writes it */
export function saidOf(entry) {
  const { why, detail = null, isPicked = false, unchanged } = entry;
  if (why) return { why, detail, picked: isPicked, unchanged: unchangedOf(unchanged) };
  const { frame, loop, inputs, objects, ofProgram, others } = entry;
  return {
    frame: [frame.code.number, frame.nth],
    inner: [loop.code.number, loop.nth],
    given: frame.given.length,
    inputs: inputs.map(({ path, value, params, cells }) => [
      ...[texts(path), placeText(path), plain(value), params],
      cells.map(([id, key]) => [id, `${key}`]),
    ]),
    objects: objects.map(({ path, id, isList, length, isHeld }) => [texts(path), id, isList, length, isHeld]),
    ofProgram: [...ofProgram].sort().map((path) => JSON.parse(path)),
    unchanged: unchangedOf(unchanged),
    others: others.map(texts),
  };
}
/**
 * What Rust says of the same lift, or null if it finds no such place in the trace. `mode`: which part of c1-compare is
 * asked
 */
export function inRust(records, { dispatch, runs }, taken, mode = 'entry') {
  const folder = mkdtempSync(path.join(tmpdir(), 'c1-entry-'));
  const [question, steps, line] = ['question', 'steps', 'line'].map((name) => path.join(folder, name));
  const site = JSON.stringify([dispatch.code, runs[0].from]);
  try {
    writeFileSync(steps, stepsOf(records));
    writeFileSync(line, JSON.stringify({ question, steps, ...taken }));
    for (let which = 1; which <= MOST_PLACES; which++) {
      writeFileSync(question, liftQuestion(records, decodersOf(records), { which }));
      const out = execFileSync(programOf('c1-compare'), [mode, line], { encoding: 'utf8', maxBuffer: 1 << 28 });
      const found = JSON.parse(out);
      if (!Array.isArray(found)) return found && { fault: found.fault };
      const [[code, , from], said] = found;
      if (JSON.stringify([code, from]) === site) return said;
    }
    return null;
  } finally {
    rmSync(folder, { recursive: true });
  }
}
