// Whatever a page does, following it ends: with an answer, or with words that say where it stopped.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Worker } from 'node:worker_threads';
import { cutOut } from '../src/extract.js';
import { filled, isFuller, outside, spend, TooMuch, withLimit } from '../src/limit.js';
import { sentBy } from '../src/open-vm.js';
import { collect, memory } from '../src/platform.js';
import { findSent } from '../src/payload.js';
import { doubts, follow, threadsOf } from '../src/taint.js';
import { run, skip } from './hook.js';

const traced = async (source) => (await run(source, true, undefined, ['--steps'])).recording.records;
const grows = (rounds) => `let s = '' + Date.now(); const kept = [];
  for (let i = 0; i < ${rounds}; i++) { s += String.fromCharCode(97 + (i & 15)); kept.push(s); }
  Symbol.for(s);`;
const WORDS =
  /^Too much to follow, stopped at step \d+ of the trace, \d+ % of it: it needs more than \d+ MB \(it uses \d+ MB, \d+ of \d+ MB are free\)\. Everything before that is answered/;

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
    /stopped at there: it takes more than 0.05 seconds of computing \(it uses \d+ MB/,
  );
  spend(1e9); // Nobody asked for an end here
});

test('work that can keep less hears in time that the memory fills, and garbage does not count', () => {
  const kept = [];
  const megabytes = 60;
  collect();
  const before = memory().used;
  const round = (list) => list.push(filled(2000, 1).map((_, n) => ({ n })));
  const until = withLimit(
    () => 'here',
    () => {
      for (let n = 0; n < 3000; n++) {
        round([]);
        assert.equal(isFuller(0.5), false, 'nothing of it is needed any more');
      }
      while (!isFuller(0.5)) round(kept);
      return memory().used - before;
    },
    { megabytes },
  );
  assert.ok(until > (megabytes * 0.45) << 20 && until < (megabytes * 0.8) << 20, `${until} bytes were in use`);
  assert.equal(isFuller(0.5), false, 'without a limit there is no end');
});

// The same free memory is seen by all, and each takes it as fast as it can.
test('two at once leave free what has to stay free', { timeout: 60000 }, async () => {
  const [all, kept, small] = [420, 150, 40]; // Megabytes
  const used = new Float64Array(new SharedArrayBuffer(3 * 8)); // Of each, and the least that was ever free
  used[2] = all;
  const both = [0, 1].map((n) => {
    const worker = new Worker(new URL('./fills-memory.js', import.meta.url), {
      workerData: { n, used, all, kept, small },
    });
    return new Promise((ok, no) => worker.on('message', ok).on('error', no));
  });
  const said = await Promise.all(both);
  for (const { message, took } of said) {
    assert.match(message, /^Too much to follow, stopped at round \d+: 150 MB of this computer's memory stay free \(it/);
    assert.ok(took > small, `${took} MB`);
  }
  assert.ok(used[2] > kept - 40, `${used[2]} MB were left`);
  assert.ok(said[0].took + said[1].took > 150, 'they used what there was');
});

test('a long trace is no reason to stop, and little is given even when nothing is free', () => {
  const list = [];
  const some = () => {
    for (let n = 0; n < 1e6; n++) spend();
    for (let n = 0; n < 1000; n++) list.push(filled(100, n));
    return 'done';
  };
  assert.equal(
    withLimit(() => 'here', some, { free: () => 0 }),
    'done',
  );
  assert.throws(() => withLimit(() => 'here', some, { spent: 5e5 }), /stopped at here: it makes more than 0.5 million/);
});

test('what is done with values that took all the room has some of its own', () => {
  const megabytes = (n) => n * 2 ** 20;
  const work = (most) => () =>
    outside((goesOn) => {
      assert.equal(goesOn('the trace', megabytes(300)), false);
      for (let n = 300; n <= most; n += 50) assert.ok(goesOn.behind('what comes after it', megabytes(n)));
    });
  const ended = withLimit(() => 'here', work(550), { megabytes: 100 });
  assert.match(ended, /^Too much to follow, stopped at the trace: it needs more than/);
  assert.throws(() => withLimit(() => 'here', work(600), { megabytes: 100 }), (e) => e instanceof TooMuch && /stopped at what comes after it: it needs more than 256 MB of its own/.test(e.message)); // prettier-ignore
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
  const noVm = { goingOn: (all) => all.map(() => null), addressOf: () => null };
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

test('the bound of a page follows from the memory of the computer, and time is none', async (t) => {
  t.after(() => delete navigator.deviceMemory);
  const boundWith = async (gigabytes) => {
    Object.defineProperty(navigator, 'deviceMemory', { value: gigabytes, configurable: true });
    return (await import(`../interface/platform.js?memory=${gigabytes}`)).BOUND;
  };
  assert.deepEqual(await boundWith(8), { megabytes: 1200, spent: 30e6 });
  assert.deepEqual(await boundWith(4), { megabytes: 600, spent: 15e6 });
  assert.equal((await boundWith(32)).spent, (await boundWith(64)).spent, 'V8 gives one page no more than 4 GB');
  assert.equal((await boundWith(undefined)).spent, 30e6);
});
