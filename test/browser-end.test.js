// A browser that was asked to close writes the rest of its recording first. How long that is waited for, tried without
// a browser.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { computingTime, cutNote, endsByItself } from '../src/browser-end.js';

const sleep = (ms) =>
  new Promise((ok) => {
    setTimeout(ok, ms);
  });
const LIMITS = { ordinary: 20, quiet: 300, every: 10 };
const never = new Promise(() => {});

function file(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-end-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'x.c1rec');
}

// `timeOf` counts how often it was asked; `time(n)` is its nth answer.
function wait(record, ended, time) {
  const asked = { times: 0 };
  const began = Date.now();
  const timeOf = () => Promise.resolve(time(asked.times++));
  const done = endsByItself({ ended, pid: 1, record }, { ...LIMITS, timeOf });
  return done.then((polite) => ({ polite, took: Date.now() - began, asked: asked.times }));
}

test('an ordinary end is seen at once, and nothing is looked at', async (t) => {
  const { polite, asked } = await wait(file(t), sleep(5), () => 0);
  assert.deepEqual([polite, asked], [true, 0]);
});

test('one in which nothing moves is given up', async (t) => {
  const { polite, took } = await wait(file(t), never, () => 50);
  assert.equal(polite, false);
  assert.ok(took >= LIMITS.quiet, `after ${took} ms`);
});

test('a recording that grows is waited for, much longer than the limit', async (t) => {
  const record = file(t);
  const growing = setInterval(() => fs.appendFileSync(record, 'x'), 30);
  const ended = sleep(1200).finally(() => clearInterval(growing));
  assert.equal((await wait(record, ended, () => 50)).polite, true);
});

test('a folder of parts that grows is waited for as well', async (t) => {
  const folder = path.dirname(file(t));
  let n = 0;
  const growing = setInterval(() => fs.writeFileSync(path.join(folder, `part-${n++}`), 'x'), 30);
  const ended = sleep(1200).finally(() => clearInterval(growing));
  assert.equal((await wait(folder, ended, () => 50)).polite, true);
});

test('so is a process that uses computing time, and one of several that ends', async (t) => {
  assert.equal((await wait(file(t), sleep(1200), (n) => n * 30)).polite, true);
  assert.equal((await wait(file(t), sleep(1200), (n) => 1e6 - n * 30)).polite, true);
});

test('one that only computes and writes nothing is given up in the end, one that writes is not', async (t) => {
  let spent = 0;
  const limits = { ...LIMITS, unwritten: 700, timeOf: async () => (spent += 30) };
  const began = Date.now();
  assert.equal(await endsByItself({ ended: never, pid: 1, record: file(t) }, limits), false);
  assert.ok(Date.now() - began >= 700);
  const record = file(t);
  const growing = setInterval(() => fs.appendFileSync(record, 'x'), 30);
  const ended = sleep(1500).finally(() => clearInterval(growing));
  assert.equal(await endsByItself({ ended, pid: 1, record }, limits), true);
});

test('a process that only wakes up now and then does not count', async (t) => {
  assert.equal((await wait(file(t), never, (n) => n * 0.05)).polite, false);
});

test('nothing is given up on what a slow computer has not answered yet', async (t) => {
  const timeOf = () => sleep(900).then(() => 50);
  const ended = sleep(850);
  assert.equal(await endsByItself({ ended, pid: 1, record: file(t) }, { ...LIMITS, timeOf }), true);
});

test('without computing time the recording alone decides', async (t) => {
  assert.equal((await wait(file(t), never, () => null)).polite, false);
});

const isWindows = process.platform === 'win32';
test('the time of a process and its children is read from Windows', { skip: !isWindows }, async (t) => {
  const busy = `require('node:child_process').spawn(process.execPath, ['-e', 'for (;;) ;'], { stdio: 'ignore' })`;
  const end = `process.stdin.resume().on('end', () => { p.kill(); process.exit(); })`;
  const code = `const p = ${busy}; ${end}`;
  const parent = spawn(process.execPath, ['-e', code], { stdio: ['pipe', 'ignore', 'ignore'] });
  t.after(() => parent.stdin.end());
  await sleep(1000);
  const first = await computingTime(parent.pid);
  await sleep(1500);
  const second = await computingTime(parent.pid);
  assert.ok(second - first > 100, `${first} ms, then ${second} ms`);
});

test('the note names the streams without an end', () => {
  const note = cutNote(['stream 5:1 has no end', 'file ends inside a record', 'stream 4294967295:1 has no end']);
  assert.match(note, /ended by force.*no end for the streams 5:1, 4294967295:1$/);
  assert.match(cutNote([]), /ended by force.*Every stream has its end$/);
});
