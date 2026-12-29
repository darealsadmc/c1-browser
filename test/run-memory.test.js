// A script in the V8 test program may not take all memory of the computer. The programs here ask for a little more than
// a small limit, so nothing is at stake when the limit does not hold.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { canRun, runV8 } from '../src/run-script.js';

const HOW = { megabytes: 300, timeout: 60_000 };

function scriptOf(t, source) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-'));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const file = path.join(folder, 'script.js');
  fs.writeFileSync(file, source);
  return file;
}
// A program from before build 53 does not know the option and says nothing of it.
async function limited(t) {
  if (canRun() && /^memory limit 300\r?$/m.test(await runV8([scriptOf(t, '1')], HOW))) return true;
  t.skip('needs the V8 test program of build 53');
  return false;
}

test('a script that takes more memory than it may is ended, and that is said', async (t) => {
  if (!(await limited(t))) return;
  // 400 MB of different texts, which have to stay
  const source = `const all = []; for (let i = 0; i < 400; i++) all.push(new Array(131072).fill(i + 0.5)); all.length`;
  await assert.rejects(runV8([scriptOf(t, source)], HOW), (e) => e.isFull && /memory limit reached/.test(e.stdout));
});

test('a buffer above the limit is refused, and the script goes on', async (t) => {
  if (!(await limited(t))) return;
  const source = `let said; try { new Uint8Array(400 << 20).fill(1); said = 'got it'; } catch (e) { said = e.name; } JSON.stringify(said)`;
  assert.match(await runV8([scriptOf(t, source)], HOW), /^result "RangeError"/m);
});

test('a script that stays below it notices nothing', async (t) => {
  if (!(await limited(t))) return;
  const source = `JSON.stringify(new Uint8Array(50 << 20).fill(1).length)`;
  assert.match(await runV8([scriptOf(t, `${source}`)], HOW), /^result 52428800|^result "52428800"/m);
});
