// core/src/taint follows whole traces as src/taint.js does: what is handed to the outside, with the sources of each
// piece, and when each of them was read. `C1_SEED` and `C1_COUNT` choose other random programs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { followInJavaScript } from '../src/taint.js';
import { skip as skipCore } from './core.js';
import { programs } from './core-follow-edges.js';
import { fromCore, told } from './core-follow.js';
import { run, skip as skipHook } from './hook.js';
import { programOf } from './taint-programs.js';

const COUNT = Number(process.env.C1_COUNT ?? 120);
const SEED = Number(process.env.C1_SEED ?? 1);
const START = 'program ';
const skip = skipCore || skipHook;

const fromJavaScript = (records, asked) => {
  const those = new Set(asked);
  let n = 0;
  return followInJavaScript(records, asked && { wanted: () => those.has(n++) });
};

/** The first thing that is not the same in each program, with its code */
function differences(records, codes, asked) {
  // What a walk finds out about records is kept for the next one, and here neither may know more than the other.
  const [js, rust] = [fromJavaScript, fromCore].map((how) => told(how([...records], asked)));
  const found = [];
  let at = -1;
  let last = -1;
  for (let n = 0; n < Math.max(js.handed.length, rust.handed.length); n++) {
    const [a, b] = [js.handed[n], rust.handed[n]];
    const text = a?.pieces.map((piece) => piece.text).join('') ?? '';
    if (text.startsWith(START)) at = Number(text.slice(START.length));
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    if (at !== last) found.push({ program: at, js: a, rust: b, code: codes[at] });
    last = at;
    if (a?.step !== b?.step || a?.to !== b?.to) break; // From here on they are not beside each other.
  }
  for (const name of ['read', 'calls', 'steps', 'stopped', 'odd'])
    if (JSON.stringify(js[name]) !== JSON.stringify(rust[name])) found.push({ name, js: js[name], rust: rust[name] });
  const withSteps = js.handed.flatMap(({ pieces }) => pieces).filter(({ steps }) => steps?.length).length;
  return { found, handed: js.handed.length, withSteps };
}
/** Many programs in one trace, each in a function of its own */
async function traceOf(codes) {
  const bodies = codes.map((code, n) => `${/\bawait\b/.test(code) ? 'async ' : ''}function p${n}(out) {\n${code}\n}`);
  // The name hangs on a reading, or nobody would hear of it.
  const runs = codes.map(
    (_, n) => `Symbol.for('${START}' + (${n} + 0 * Math.random())); try { await p${n}((t) => Symbol.for('=' + t)); } catch { Symbol.for('#failed'); }`, // prettier-ignore
  );
  const { recording } = await run(`${bodies.join('\n')}\n(async () => {\n${runs.join('\n')}\n})();`, true, undefined, ['--steps']); // prettier-ignore
  assert.deepEqual(recording.problems, []);
  return recording.records;
}
const shown = (found) =>
  found
    .slice(0, 4)
    .map((one) => JSON.stringify({ ...one, code: undefined }).slice(0, 1500) + (one.code ? `\n${one.code}` : ''))
    .join('\n\n');

test('what random programs hand out has the same sources in Rust', { skip, timeout: 240_000 }, async () => {
  const codes = Array.from({ length: COUNT }, (_, n) => programOf(SEED + n, { inputs: 3, size: 12 }));
  let handed = 0;
  for (let n = 0; n < codes.length; n += 40) {
    const some = codes.slice(n, n + 40);
    const all = differences(await traceOf(some), some);
    handed += all.handed;
    assert.equal(all.found.length, 0, `from program ${n} on, ${all.found.length} differ\n${shown(all.found)}`);
  }
  assert.ok(handed > COUNT, `only ${handed} values were handed out`);
});

test('the steps that made a piece are the same in Rust', { skip, timeout: 240_000 }, async () => {
  const codes = Array.from({ length: Math.ceil(COUNT / 4) }, (_, n) => programOf(SEED + n, { inputs: 3, size: 12 }));
  let pieces = 0;
  for (let n = 0; n < codes.length; n += 10) {
    const some = codes.slice(n, n + 10);
    const asked = Array.from({ length: 400 }, (_, k) => k).filter((k) => k % 7);
    const { found, withSteps } = differences(await traceOf(some), some, asked);
    pieces += withSteps;
    assert.equal(found.length, 0, `from program ${n} on, ${found.length} differ\n${shown(found)}`);
  }
  assert.ok(pieces > COUNT, `only ${pieces} pieces have steps`);
});

test(
  'programs for what random ones do not reach have the same sources in Rust',
  { skip, timeout: 240_000 },
  async () => {
    const codes = programs();
    let handed = 0;
    for (let n = 0; n < codes.length; n += 12) {
      const some = codes.slice(n, n + 12);
      const all = differences(await traceOf(some), some);
      handed += all.handed;
      assert.equal(all.found.length, 0, `from program ${n} on, ${all.found.length} differ\n${shown(all.found)}`);
    }
    assert.ok(handed > codes.length * 5, `only ${handed} values were handed out`);
  },
);
