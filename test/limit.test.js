// Whatever a page does, following it ends: with an answer, or with words that say where it stopped.
import assert from 'node:assert/strict';
import test from 'node:test';
import { cutOut } from '../src/extract.js';
import { filled, spend, TooMuch, withLimit } from '../src/limit.js';
import { collect, memory } from '../src/platform.js';
import { findSent } from '../src/payload.js';
import { doubts, follow, threadsOf } from '../src/taint.js';
import { sentBy } from '../src/vm-sent.js';
import { run, skip } from './hook.js';

const traced = async (source) => (await run(source, true, undefined, ['--steps'])).recording.records;
const grows = (rounds) => `let s = '' + Date.now(); const kept = [];
  for (let i = 0; i < ${rounds}; i++) { s += String.fromCharCode(97 + (i & 15)); kept.push(s); }
  Symbol.for(s);`;
const WORDS =
  /^Too much to follow, stopped at step \d+ of the trace: it needs more than \d+ MB\. Everything before that is answered/;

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
  assert.throws(
    () => withLimit(() => 'there', forever, { seconds: 0.05 }),
    /stopped at there: it takes more than 0.05 seconds of computing/,
  );
  spend(1e9); // Nobody asked for an end here
});

test('what was found before the end is answered, and what came later is said to be missing', { skip }, async () => {
  const records = await traced(`Symbol.for('first=' + Date.now()); ${grows(12000)}`);
  const options = { limits: { megabytes: 10 } };
  const all = follow(records, undefined, options);
  assert.match(all.ended, WORDS);
  assert.deepEqual([all.handed.length, [...all.handed[0].pieces[1].from.keys()]], [1, ['Date.now']]);
  assert.deepEqual(doubts(records, [{ thread: threadsOf(records)[0], ...all }])[0], all.ended);
  const first = (v) => typeof v === 'string' && v.startsWith('first=');
  const found = findSent(records, first, options);
  assert.equal(found.handed.pieces.length, 2);
  assert.match(found.ended, WORDS);
  // The way out of a VM, here with none that ran.
  const noVm = { states: { stepAt: () => -1 }, lifted: { runs: [] } };
  collect(); // What is garbage before would count as room
  const sent = sentBy(noVm, records, { megabytes: 20 });
  assert.match(sent.ended, WORDS);
  assert.deepEqual(sent.handed.map((h) => h.pieces[1].from[0].name), ['Date.now']); // prettier-ignore
  const missed = findSent(records, (v) => v.length > 10000, options);
  assert.equal(missed.handed, undefined);
  assert.match(missed.ended, WORDS);
  const code = cutOut(records, first, options);
  assert.match(code.ended, WORDS);
  assert.deepEqual(code.inputs.map((i) => i.name), ['Date.now']); // prettier-ignore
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

// crypto.getRandomValues() gives back the buffer it filled. This program has none, so another function has its name.
test('a buffer that is in what made its own bytes is followed once', { skip }, async () => {
  const records = await traced(`const raw = new Uint8Array(16); raw.getRandomValues = raw.fill;
    const same = raw.getRandomValues(raw);
    Symbol.for(Array.from(same, (b) => b.toString(16).padStart(2, '0')).join('') + Date.now());`);
  const { handed, ended } = follow(records, undefined, { limits: { megabytes: 200 } });
  assert.equal(ended, undefined);
  assert.equal(handed.length, 1);
  assert.ok(handed[0].pieces.some((p) => p.from.has('Date.now')));
});
