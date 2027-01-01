// Whoever waits for a long trace sees how far it is and can end it, and what was found until then is there.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { compile } from '../bench/compile.js';
import { decodersOf } from '../src/decoders.js';
import { TooMuch, watched } from '../src/limit.js';
import { removeFolder } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { harness } from '../src/verbs.js';
import { isRecorded, programOf, vmOf } from './analysis.js';
import { desk } from './desk.js';
import { skip as noCore } from './built-core.js';
import { skip } from './hook.js';

// Every round of the program writes one more entry, and at the end it adds them up.
const CODE = `function f(n) { const list = []; for (let i = 0; i < n; i++) list[i] = i * 7 % 13;
  let sum = 0; for (let i = 0; i < n; i++) sum = sum + list[i]; return sum; }`;
const ROUNDS = 1500;
const STAGES = ['reading the trace', 'following the VM', 'following the VM once more', 'checking the program'];
const LANGUAGES = [...(noCore ? [] : ['Rust']), 'JavaScript'];
const { C1_CORE } = process.env;
const traced = async () => (await traceOf(compile(CODE, { seed: 3 }).source([ROUNDS])))[0];

// Hears everything that is told while `work` runs. `stops(now)`: whether to end it there
async function heard(work, stops = () => 0) {
  const told = [];
  let stopped = 0;
  // Asked before each look whether to go on, right after it was told where it is.
  watched({ tell: (one) => told.push(one), often: 0, stops: () => (stopped ||= Number(stops(told.at(-1) ?? {}))) });
  try {
    return { told, found: await work() };
  } finally {
    watched(null);
  }
}

test('how far it is grows with the trace, and every stage has a name', { skip }, async () => {
  const records = await traced();
  const { told, found } = await heard(() => vmOf(records));
  assert.ok(isRecorded(found), found.reading.why.join('; '));
  const stages = [...new Set(told.map((one) => one.stage))];
  assert.deepEqual(stages, STAGES);
  for (const name of STAGES) {
    const parts = told.filter(({ stage, part }) => stage === name && part !== undefined);
    const all = parts.map(({ part }) => part);
    // The VM is followed more than once, so it can begin again.
    assert.ok(Math.min(...all) >= 0 && Math.max(...all) <= 1, name);
    assert.ok(name === STAGES.at(-1) || Math.max(...all) > 0.9, name);
    for (const { at, used, left } of parts) {
      assert.match(at, /^step \d+ of the trace, \d+ % of it$/);
      assert.ok(used > 0 && left > 0);
    }
  }
});

for (const [stage, part] of [
  ['following the VM', 0.6],
  ['following the VM once more', 0.3],
])
  test(`what was found until somebody stopped it is there: ${stage}`, { skip }, async () => {
    const records = await traced();
    const whole = await vmOf(records);
    const is = (now) => now.stage === stage && now.part >= part;
    const { found } = await heard(() => vmOf([...records]), is); // Nothing of these is known yet
    assert.match(found.about.ended, /^Stopped at step \d+ of the trace, \d+ % of it \(it uses \d+ MB/);
    const [length, all] = [found, whole].map((one) => one.about.score.steps);
    assert.ok(length > 100 && length < all * 0.95, `${length} steps`);
    // They are the same as in the whole one.
    for (const n of [0, 50, length >> 1, length - 3]) {
      const [mine, other] = [found, whole].map((one) => one.ask('step', n));
      assert.deepEqual([mine.pc, mine.opcode, mine.does], [other.pc, other.opcode, other.does], `step ${n}`);
    }
    assert.match(programOf(found).code, /\* 7/);
    assert.equal(found.reading.state, 'open');
    assert.match(found.reading.why[0], /^Stopped at step/);
  });

test('one that is stopped before anything was found says so', { skip }, async () => {
  const records = await traced();
  for (const part of [0, 0.5]) {
    const reading = heard(
      () => vmOf([...records]),
      (now) => now.stage === STAGES[0] && now.part >= part,
    );
    await assert.rejects(reading, (e) => e instanceof TooMuch && /^Stopped at step \d+ of the trace/.test(e.message));
  }
});

test('a VM whose answer broke off is opened again for the next question', { skip }, async (t) => {
  const { store, file } = desk(t);
  const { call } = harness(store);
  const asked = { recording: file('a.js', compile(CODE, { seed: 3 }).source([40])), show: 'code' };
  const { code } = await call('vm', asked);
  // Whoever waits throws in the middle of a walk, as a fault of the core would end it.
  const broken = heard(
    () => call('vm', { ...asked, dispatcher: 1 }),
    (now) => {
      if (now.stage === STAGES[1]) throw new Error('broke off');
      return 0;
    },
  );
  await assert.rejects(broken, /broke off/);
  assert.equal((await call('vm', { ...asked, dispatcher: 1 })).code.text, code.text);
  assert.equal((await call('vm', asked)).code.text, code.text);
});

// Whether the core is there decides which of them looks for decoders and for the dispatcher.
function only(t, language) {
  process.env.C1_CORE = language === 'Rust' ? C1_CORE : '';
  t.after(() => (process.env.C1_CORE = C1_CORE));
}
for (const language of LANGUAGES)
  test(`the search for decoders is stopped and says where, in ${language}`, { skip }, async (t) => {
    t.after(() => watched(null));
    only(t, language);
    const records = await traced();
    let now = {};
    watched({ tell: (one) => (now = one), often: 0, stops: () => Number(now.part >= 0.4) });
    assert.throws(
      () => decodersOf(records),
      (e) =>
        e instanceof TooMuch && /^Stopped at step \d+ of the trace, [45]\d % of it \(it uses \d+ MB/.test(e.message),
    );
    assert.equal(now.stage, `functions that decode texts, in ${language}`);
    // Asked again, it begins again: one stop ends one search.
    assert.equal(decodersOf(records).isWhole, true);
  });

test('a script that never ends says that it runs, and can be stopped', { skip }, async (t) => {
  t.after(() => watched(null));
  const told = [];
  watched({ tell: (one) => told.push(one), often: 50, stops: () => Number(told.length > 3) });
  await assert.rejects(traceOf('for (;;);'), /^Error: Stopped while the script ran/);
  assert.match(told[0].stage, /^the script runs/);
});

test('a folder that an ended program still holds is removed all the same', async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-held-'));
  const holds = spawn(process.execPath, ['-e', 'console.log(1); setTimeout(() => {}, 400)'], { cwd: folder });
  await once(holds.stdout, 'data');
  await removeFolder(folder);
  assert.ok(!fs.existsSync(folder));
});
