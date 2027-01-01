// An agent asks for a long trace: it hears how far it is, can end it, and gets what was read when it asks again.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { compile } from '../bench/compile.js';
import { eachLine } from '../src/message-lines.js';
import { Front, serveThroughFront, STOPS } from '../src/mcp-front.js';
import { skip } from './hook.js';

const asked = (id, name, args = {}, meta) => {
  const params = { name, arguments: args, ...(meta && { _meta: meta }) };
  return JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params });
};
const told = (m) => JSON.parse(m.result.content[0].text).result;
const answer = (id) => `${JSON.stringify({ jsonrpc: '2.0', id, result: { is: id } })}\n`;
const FAR = {
  stage: 'following the VM once more',
  at: 'step 7 of the trace, 40 % of it',
  part: 0.4,
  used: 5 << 20,
  left: 9 << 20,
};

// A front without a thread behind it.
function front(patience = 0) {
  const [sent, worked, orders] = [[], [], []];
  const it = new Front({
    send: (text) => sent.push(JSON.parse(text)),
    work: (m) => worked.push(m.line ? JSON.parse(m.line).id : m),
    order: (m) => orders.push(m),
    patience,
  });
  return { it, sent, worked, orders };
}
const passes = () => new Promise((ok) => setTimeout(ok, 5));

test('a call that takes long is answered with how far it is, and its own answer is not sent later', async () => {
  const { it, sent, orders } = front();
  it.take(asked(1, 'vm', { recording: 'a' }));
  await passes();
  it.hear({ id: 1, ...FAR });
  assert.deepEqual(orders, [{ late: 1 }]);
  const { reading, part_of_this_stage: part, used_mb: used, free_mb: left, note } = told(sent[0]);
  assert.deepEqual([reading, part, used, left], [`${FAR.stage}: ${FAR.at}`, 0.4, 5, 9]);
  assert.match(note, /Ask vm the same again to wait for the answer\. stop_reading/);
  it.hear({ id: 1, ...FAR });
  it.give(answer(1));
  assert.equal(sent.length, 1, 'one answer for one call');
});

test('what comes meanwhile waits, and is not begun later when it was told so', async () => {
  const { it, sent, worked } = front(40);
  it.take(asked('a', 'vm'));
  it.hear({ id: 'a', ...FAR });
  it.take(asked('b', 'click', { ref: 1 }));
  await new Promise((ok) => setTimeout(ok, 60));
  it.take(asked('c', 'overview'));
  it.take(JSON.stringify({ jsonrpc: '2.0', id: 'd', method: 'ping' }));
  assert.deepEqual(sent.splice(0), [{ jsonrpc: '2.0', id: 'd', result: {} }], 'whoever asks whether it lives hears so');
  it.hear({ id: 'a', ...FAR });
  assert.deepEqual(sent.map((m) => m.id), ['a', 'b']); // prettier-ignore
  assert.match(told(sent[1]).unfinished, /^not begun: vm is still at work/);
  it.give(answer('a'));
  assert.deepEqual(worked, ['a', 'c'], 'a click that was given up is never done');
  it.give(answer('c'));
  assert.equal(sent.at(-1).id, 'c');
});

test('the order to stop is taken while the other thread computes, and a call that was given up gets no answer', () => {
  const { it, sent, worked, orders } = front(1e6);
  it.take(asked(1, STOPS));
  assert.deepEqual(worked, [1], 'nothing is being read, so the tool itself answers');
  it.give(answer(1));
  it.take(asked(2, 'more', { tool: 'taint', input: { id: 4 } }));
  it.hear({ id: 2, ...FAR });
  it.take(asked(3, 'more', { tool: STOPS }));
  assert.deepEqual(orders.splice(0), [{ stop: 2 }]);
  assert.equal(told(sent.at(-1)).stopped, 'taint');
  it.give(answer(2));
  assert.equal(sent.at(-1).id, 2);
  sent.length = 0;
  it.take(asked(4, 'vm'));
  it.hear({ id: 4, ...FAR });
  it.take(asked(5, 'vm'));
  for (const requestId of [5, 4]) it.take(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId } })); // prettier-ignore
  it.give(answer(4));
  assert.deepEqual([orders, sent, worked.slice(-1)], [[{ gone: 4 }], [], [4]]);
});

test('a client that asked for it hears of progress, which only grows', () => {
  const { it, sent } = front(1e6);
  it.take(asked(1, 'vm', {}, { progressToken: 't' }));
  it.hear({ id: 1, ...FAR });
  it.hear({ id: 1, ...FAR, stage: 'formulas' });
  const all = sent.map((m) => m.params);
  assert.ok(all.every((p) => p.progressToken === 't') && all[1].progress > all[0].progress);
  assert.match(all[1].message, /^formulas: step 7/);
});

test('every call hears it when the thread is lost', () => {
  const { it, sent } = front(1e6);
  it.take(asked(1, 'vm'));
  it.take(asked(2, 'overview'));
  it.lost('no memory');
  assert.deepEqual(sent.map((m) => [m.id, m.error.message]), [[1, 'no memory'], [2, 'no memory']]); // prettier-ignore
});

const CODE = `function f(n) { const list = []; for (let i = 0; i < n; i++) list[i] = i * 7 % 13;
  let sum = 0; for (let i = 0; i < n; i++) sum = sum + list[i]; return sum; }`;

test(
  'the real server: too late, stopped, the part, and the whole after that',
  { skip, timeout: 300_000 },
  async (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-front-'));
    const script = path.join(dir, 'long.js');
    fs.writeFileSync(script, compile(CODE, { seed: 3 }).source([6000]));
    const [input, output] = [new PassThrough(), new PassThrough()];
    const worker = serveThroughFront(['mcp', '--data', dir], { input, output, patience: 1500 });
    const over = new Promise((ok) => worker.on('exit', ok));
    t.after(async () => {
      input.end();
      await over;
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    });
    const waiting = new Map();
    eachLine(output, (line) => {
      const m = JSON.parse(line);
      waiting.get(m.id)?.(m);
    });
    let id = 0;
    const ask = (name, args) =>
      new Promise((ok) => {
        waiting.set(++id, ok);
        input.write(`${asked(id, name, args)}\n`);
      });
    // As an agent does it: the same question until there is an answer.
    const answered = async () => {
      for (let n = 0; n < 200; n++) {
        const result = told(await ask('vm', { recording: script }));
        if (!result.unfinished) return result;
        assert.match(result.reading, /^[a-z]/);
      }
      throw new Error('It never ended');
    };
    let far;
    do far = told(await ask('vm', { recording: script }));
    while (!/^following the VM once more/.test(far.reading));
    assert.equal(told(await ask('more', { tool: STOPS })).stopped, 'vm');
    const part = await answered();
    assert.match(JSON.stringify(part), /Stopped at step \d+ of the trace/);
    assert.match(JSON.stringify(await answered()), /Stopped at step/, 'the same part, not read again');
    assert.match(told(await ask('more', { tool: STOPS, input: { again: true } })).note, /reads the whole trace/);
    assert.doesNotMatch(JSON.stringify(await answered()), /Stopped at step/);
  },
);
