// A long command says on stderr how far it is. The first Ctrl+C ends the reading and what was found is answered.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { Progress } from '../src/cli-progress.js';
import { skip } from './hook.js';

const CLI = path.join(import.meta.dirname, '../src/cli.js');
const TOLD = {
  stage: 'following the VM once more',
  at: 'step 7 of the trace, 1 % of it',
  used: 300 << 20,
  left: 5000 * 2 ** 20,
};

test('a line is written over in a terminal, and only then', (t) => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const lines = (isTTY) => {
    let text = '';
    const progress = new Progress({ isTTY, write: (more) => (text += more) });
    for (const time of [1000, 3000, 3300, 14000]) {
      now += time - (now % 100000);
      progress.show(TOLD);
    }
    progress.end();
    now = 0;
    return text;
  };
  const line = (seconds) =>
    `${seconds} s  following the VM once more: step 7 of the trace, 1 % of it, 300 MB used, 5000 MB free`;
  assert.equal(lines(true), `${line(3)}\r\x1b[K${line(3)}\r\x1b[K${line(14)}\r\x1b[K`);
  assert.equal(lines(false), `${line(14)}\n`);
});

test('Ctrl+C ends the reading, and the part that was read is answered', { skip, timeout: 120000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-progress-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = (name, text) => {
    fs.writeFileSync(path.join(dir, name), text);
    return path.join(dir, name);
  };
  // As many rounds as take some seconds, each with four instructions of a VM.
  const script = file(
    'long.js',
    `(function (n) { const code = [0, 1, 7, 2, 3]; let at = 0, sum = 0, k = 0;
      while (true) switch (code[at++]) {
        case 0: sum = sum + k | 0; break;
        case 1: sum = sum ^ code[at++]; break;
        case 2: k++; break;
        case 3: if (k === n) return sum; at = 0; break;
      } })(60000)`,
  );
  // Presses the keys when the dispatcher is known. Windows can only end another program, not send it a signal.
  const press = file(
    'press.js',
    `import { isMainThread, Worker } from 'node:worker_threads';
    if (isMainThread) {
      const { on } = Worker.prototype;
      let isPressed = false;
      Worker.prototype.on = function (name, heard) {
        if (name !== 'message') return on.call(this, name, heard);
        return on.call(this, name, (told) => {
          if (!isPressed && told.stage === 'following the VM once more' && told.part > 0.1) process.emit('SIGINT', (isPressed = true));
          heard(told);
        });
      };
    }`,
  );
  const typed = [
    '--import',
    pathToFileURL(press).href,
    CLI,
    'vm',
    script,
    'summary',
    '--plain',
    '--data',
    path.join(dir, 'data'),
  ];
  const { stdout, stderr } = await promisify(execFile)(process.execPath, typed);
  assert.match(stderr, /^Stopping\. What was found until now is answered\./m);
  const { reading, steps, opcodes } = JSON.parse(stdout);
  assert.equal(reading.state, 'open');
  assert.match(reading.why, /Stopped at step \d+ of the trace/);
  assert.ok(steps > 1000 && steps < 200000, `${steps} instructions`);
  assert.equal(opcodes, 4);
});
