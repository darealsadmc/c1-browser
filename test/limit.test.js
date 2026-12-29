// Whatever a page does, following it ends: with an answer, or with words that say where it stopped.
import assert from 'node:assert/strict';
import test from 'node:test';
import { cutOut } from '../src/extract.js';
import { filled, spend, TooMuch, withLimit } from '../src/limit.js';
import { findSent } from '../src/payload.js';
import { memory } from '../src/platform.js';
import { follow } from '../src/taint.js';
import { run, skip } from './hook.js';

const traced = async (source) => (await run(source, true, undefined, ['--steps'])).recording.records;
const grows = (rounds) => `let s = '' + Date.now(); const kept = [];
  for (let i = 0; i < ${rounds}; i++) { s += String.fromCharCode(97 + (i & 15)); kept.push(s); }
  Symbol.for(s);`;
const WORDS = /^Too much to follow, stopped at step \d+ of the trace: it needs more than \d+ MB/;

test('the counter looks at the memory and says where it stopped', () => {
  const kept = [];
  const eat = () => {
    for (;;) kept.push(filled(1000, {}));
  };
  const before = memory().used;
  assert.throws(() => withLimit(() => 'round 7', eat, { megabytes: 30 }), {
    name: 'TooMuch',
    message: /stopped at round 7: it needs more than 30 MB/,
  });
  assert.ok(memory().used - before < 60 << 20);
  // A single list that would not fit is not even begun.
  assert.throws(() => withLimit(() => 'here', () => filled(1 << 28, 0), { megabytes: 30 }), TooMuch); // prettier-ignore
  const forever = () => {
    for (;;) spend();
  };
  assert.throws(() => withLimit(() => 'there', forever, { seconds: 0.05 }), /stopped at there: it takes too long/);
  spend(1e9); // Nobody asked for an end here
});

test('following, the way of a payload and its code end at the limit', { skip }, async () => {
  const records = await traced(grows(12000));
  const limits = { megabytes: 10 };
  for (const [name, work] of Object.entries({
    follow: () => follow(records, undefined, { limits }),
    payload: () => findSent(records, () => true, { limits }),
    extract: () => cutOut(records, () => true, { limits }),
  }))
    assert.throws(work, { name: 'TooMuch', message: WORDS }, name);
  assert.equal(follow(records).handed.length, 1, 'without so small a limit it is followed');
});

test('a text that grew ten thousand times does not fill the stack', { skip }, async () => {
  const [{ pieces }] = follow(await traced(grows(10000))).handed;
  assert.deepEqual(pieces.map((p) => [p.text.length, ...p.from.keys()]), [[13, 'Date.now'], [10000]]); // prettier-ignore
});

test('letters keep their sources in a long row that grows at both ends', { skip }, async () => {
  // Every seventh letter is a digit of the time, every eleventh one of a dice; the others are constant.
  const [{ pieces }] = follow(
    await traced(`const t = String(Date.now()), d = String(Math.random()).slice(2, 9); let s = '|';
      for (let i = 0; i < 1234; i++) {
        const c = i % 7 === 0 ? t[i % 10] : i % 11 === 0 ? d[i % 5] : '-';
        if (i % 3) s = s + c; else s = c + s;
      }
      Symbol.for(s);`),
  ).handed;
  const want = ['.'];
  for (let i = 0; i < 1234; i++) {
    const from = i % 7 === 0 ? 'Date.now' : i % 11 === 0 ? 'Math.random' : '.';
    if (i % 3) want.push(from);
    else want.unshift(from);
  }
  const got = pieces.flatMap((p) => Array(p.text.length).fill([...p.from.keys()].join() || '.'));
  assert.deepEqual(got, want);
});
