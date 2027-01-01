// core/src/taint follows whole traces as src/taint.js does: what is handed to the outside, with the sources of each
// piece, and when each of them was read. `C1_SEED` and `C1_COUNT` choose other random programs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Session } from 'node:inspector/promises';
import { test } from 'node:test';
import { Shadow, stepsOf } from '../src/shadow.js';
import { followInJavaScript } from '../src/taint.js';
import { skip as skipCore } from './built-core.js';
import { forPlaces, programs, withBigInts } from './core-follow-edges.js';
import { fromCore, isSameInBoth, saysMore, told, withoutIterators, withoutLanguage } from './core-follow.js';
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
  const hasLoops = codes.some((code) => /BigInt\([^]*for \(const \w+ of \[/.test(code));
  const answers = [fromJavaScript, fromCore].map((how) => told(how([...records], asked)));
  const [said, rust] = hasLoops ? answers.map(withoutIterators) : answers;
  const js = codes.some((code) => /BigInt\(|NaN|Infinity/.test(code)) ? withoutLanguage(said) : said;
  assert.equal(js.ended, false, 'src/taint.js followed the trace to its end');
  const found = [];
  let at = -1;
  let last = -1;
  let more = 0;
  let only = 0; // Values of which src/taint.js says nothing, because a reading only can have a part in them
  const isMaybe = ({ pieces }) => pieces.every(({ from }) => from.every(([, how]) => how === 'maybe'));
  for (let n = 0; n < js.handed.length || n + only < rust.handed.length; n++) {
    const a = js.handed[n];
    while (rust.handed[n + only]?.step !== a?.step && rust.handed[n + only] && isMaybe(rust.handed[n + only])) {
      only++;
      more++;
    }
    const b = rust.handed[n + only];
    const text = a?.pieces.map((piece) => piece.text).join('') ?? '';
    if (text.startsWith(START)) at = Number(text.slice(START.length));
    if (JSON.stringify(a) === JSON.stringify(b)) continue;
    // An object that was chosen and then written to, and how far a walk got: src/taint.js does not hear of all of it.
    if (a && b && a.step === b.step && a.to === b.to && saysMore(a, b)) {
      more++;
      continue;
    }
    if (at !== last) found.push({ program: at, js: a, rust: b, code: codes[at] });
    last = at;
    if (a?.step !== b?.step || a?.to !== b?.to) break; // From here on they are not beside each other.
  }
  for (const name of ['ended', 'read', 'calls', 'steps', 'stopped', 'odd', 'unhandled', 'unwatched'])
    if (js[name] !== undefined && JSON.stringify(js[name]) !== JSON.stringify(rust[name]))
      found.push({ name, js: js[name], rust: rust[name] });
  const withSteps = js.handed.flatMap(({ pieces }) => pieces).filter(({ steps }) => steps?.length).length;
  return { found, handed: js.handed.length, withSteps, more };
}
/** Many programs in one trace, each in a function of its own */
async function traceOf(codes) {
  const bodies = codes.map((code, n) => `${/\bawait\b/.test(code) ? 'async ' : ''}function p${n}(out) {\n${code}\n}`);
  // The name hangs on a reading, or nobody would hear of it.
  const runs = codes.map(
    (_, n) => `Symbol.for('${START}' + (${n} + 0 * Math.random())); try { await p${n}((t) => Symbol.for('=' + t)); } catch (e) { Symbol.for('#failed ' + e + Math.random()); }`, // prettier-ignore
  );
  const { recording } = await run(`${bodies.join('\n')}\n(async () => {\n${runs.join('\n')}\n})();`, true, undefined, ['--steps']); // prettier-ignore
  assert.deepEqual(recording.problems, []);
  return recording.records;
}
/** Whether the text of src/taint.js ran up to the end of this place, which stands there once */
async function reached(place, work) {
  const file = new URL('../src/taint.js', import.meta.url);
  const source = readFileSync(file, 'utf8');
  const at = source.indexOf(place) + place.length - 1;
  assert.ok(at >= place.length && source.indexOf(place, at) < 0, `src/taint.js has this once: ${place}`);
  const session = new Session();
  session.connect();
  try {
    await session.post('Profiler.enable');
    await session.post('Profiler.startPreciseCoverage', { callCount: true, detailed: true });
    work();
    const { result } = await session.post('Profiler.takePreciseCoverage');
    const ranges = result
      .filter(({ url }) => url === file.href)
      .flatMap(({ functions }) => functions.flatMap((f) => f.ranges))
      .filter(({ startOffset, endOffset }) => startOffset <= at && at < endOffset);
    return ranges.sort((a, b) => a.endOffset - a.startOffset - (b.endOffset - b.startOffset))[0]?.count > 0;
  } finally {
    session.disconnect();
  }
}
/** So many programs in which nothing was repaired only in Rust */
function randomOnes(count) {
  const codes = [];
  for (let n = SEED; codes.length < count; n++) {
    const code = programOf(n, { inputs: 3, size: 12 });
    if (isSameInBoth(code)) codes.push(code);
  }
  return codes;
}
const shown = (found) =>
  found
    .slice(0, 4)
    .map((one) => JSON.stringify({ ...one, code: undefined }).slice(0, 1500) + (one.code ? `\n${one.code}` : ''))
    .join('\n\n');

test('what random programs hand out has the same sources in Rust', { skip, timeout: 240_000 }, async () => {
  const codes = randomOnes(COUNT);
  let handed = 0;
  let more = 0;
  for (let n = 0; n < codes.length; n += 40) {
    const some = codes.slice(n, n + 40);
    const all = differences(await traceOf(some), some);
    handed += all.handed;
    more += all.more;
    assert.equal(all.found.length, 0, `from program ${n} on, ${all.found.length} differ\n${shown(all.found)}`);
  }
  assert.ok(handed > COUNT, `only ${handed} values were handed out`);
  assert.ok(more < handed / 50, `of ${more} values the core says more`);
});

test('the steps that made a piece are the same in Rust', { skip, timeout: 240_000 }, async () => {
  const codes = randomOnes(Math.ceil(COUNT / 4));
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
    const codes = programs().filter(isSameInBoth);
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

test('BigInts have the same sources in Rust', { skip, timeout: 240_000 }, async (t) => {
  const codes = withBigInts(SEED, COUNT / 2);
  let count = 0;
  for (let n = 0; n < codes.length; n += 10) {
    const some = codes.slice(n, n + 10);
    const records = await traceOf(some);
    const shadow = new Shadow([...records], { write: (_, { v }) => (count += typeof v === 'bigint') });
    shadow.run(stepsOf(records));
    if (!count) return t.skip('this V8 test program does not say in a trace what a BigInt is, that of build 53 does');
    const { found } = differences(records, some);
    assert.equal(found.length, 0, `from program ${n} on, ${found.length} differ\n${shown(found)}`);
  }
  assert.ok(count > 100, `only ${count} BigInts were written`);
});

test('each program that was written for a place gets there', { skip, timeout: 240_000 }, async () => {
  const missed = [];
  for (const [place, code] of forPlaces()) {
    const records = await traceOf([code]);
    let said;
    if (!(await reached(place, () => (said = fromJavaScript([...records]))))) missed.push(`${place}\n  ${code}`);
    const texts = said.handed.map(({ pieces }) => pieces.map(({ text }) => text).join(''));
    assert.ok(!texts.some((text) => text.startsWith('#failed')), `did not run to its end: ${code}`);
    // Alone in a trace, a program finds variables and classes as nobody has used them before.
    const { found } = isSameInBoth(code) ? differences(records, [code]) : { found: [] };
    assert.equal(found.length, 0, shown(found));
  }
  assert.equal(missed.length, 0, `${missed.length} do not get there:\n${missed.join('\n')}`);
});
