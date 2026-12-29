// The conversation beside the page, with a program in the place of Claude Code that writes down how it was started.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { Chat, heard, serveChat } from '../src/chat.js';
import { pointsIn } from '../src/points.js';
import { Store } from '../src/store.js';
import { namesByRight } from '../src/tool-list.js';
import { harness } from '../src/verbs.js';

// Says its arguments, answers each question with it, and never ends an answer to "wait".
const FAKE = `
const fs = require('node:fs'), rl = require('node:readline');
const say = (m) => console.log(JSON.stringify({ session_id: 'one', ...m }));
fs.appendFileSync(__dirname + '/started.txt', JSON.stringify({ args: process.argv.slice(2), cwd: process.cwd(), pid: process.pid }) + '\\n');
say({ type: 'system', subtype: 'init', model: 'a-model', mcp_servers: [{ name: 'c1', status: 'connected' }] });
rl.createInterface({ input: process.stdin }).on('line', (line) => {
  const { content } = JSON.parse(line).message;
  if (content === 'break') { console.error('no login'); process.exit(1); }
  say({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'mcp__c1__why', input: { event: 12 } }] } });
  if (content === 'wait') return;
  say({ type: 'assistant', message: { content: [{ type: 'text', text: 'You said ' + content + ', see [event 12].' }] } });
  say({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.5, duration_ms: 3 });
});`;

function desk(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1 chat-')); // With a space, as many folders of people have
  fs.writeFileSync(path.join(dir, 'fake.cjs'), FAKE);
  const isWindows = process.platform === 'win32';
  const program = path.join(dir, isWindows ? 'fake.cmd' : 'fake');
  const text = isWindows ? `@"${process.execPath}" "%~dp0fake.cjs" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${dir}/fake.cjs" "$@"\n`; // prettier-ignore
  fs.writeFileSync(program, text, { mode: 0o755 });
  const chats = [];
  t.after(async () => {
    for (const chat of chats) chat.close();
    // Windows gives the folder of a program free a moment after its end, and rmSync does not wait for that.
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  });
  const talk = (more) => {
    chats.push(new Chat({ folder: dir, data: dir, tools: TOOLS, tell, program, ...more }));
    return chats.at(-1);
  };
  const started = () => fs.readFileSync(path.join(dir, 'started.txt'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)); // prettier-ignore
  const lines = [];
  const waiting = [];
  const tell = (line) => {
    lines.push(line);
    waiting.splice(0).forEach((go) => go());
  };
  const until = async (is, n = 1) => {
    while (lines.filter((l) => l.is === is).length < n) await new Promise((go) => waiting.push(go));
  };
  return { dir, program, started, lines, tell, until, talk };
}
const TOOLS = { read: ['why', 'more'], write: ['note', 'change'] };
const isRunning = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

test('questions and answers go through one program, which gets the tools of C1 and nothing else', async (t) => {
  const x = desk(t);
  const chat = x.talk();
  chat.ask('hello & "you" %PATH%');
  assert.throws(() => chat.ask('again'), /still answering/);
  await x.until('done');
  assert.deepEqual(x.lines, [
    { is: 'ready', model: 'a-model' },
    { is: 'asks', tool: 'why', about: '"event":12' },
    { is: 'said', pieces: [{ text: 'You said hello & "you" %PATH%, see ' }, { text: '[event 12]', point: { event: 12 } }, { text: '.' }] }, // prettier-ignore
    { is: 'done', cost: 0.5, ms: 3 },
  ]);
  chat.ask('more');
  await x.until('done', 2);
  const [{ args, cwd }, ...others] = x.started();
  assert.equal(others.length, 0, 'the second question goes to the same one');
  assert.deepEqual(fs.readdirSync(cwd), [], 'no CLAUDE.md of anybody');
  assert.equal(args[args.indexOf('--allowedTools') + 1], 'mcp__c1__why,mcp__c1__more', 'nothing that changes anything');
  assert.equal(args[args.indexOf('--disallowedTools') + 1], 'mcp__c1__note,mcp__c1__change');
  assert.ok(['--restricted', '--strict-mcp-config', '--tools='].every((a) => args.includes(a)));
  const { mcpServers } = JSON.parse(fs.readFileSync(args[args.indexOf('--mcp-config') + 1], 'utf8'));
  assert.deepEqual(Object.keys(mcpServers), ['c1']);
  assert.match(fs.readFileSync(args[args.indexOf('--append-system-prompt-file') + 1], 'utf8'), /\[event 12\]/);
});

test('an answer can be stopped, and the conversation goes on', async (t) => {
  const x = desk(t);
  const chat = x.talk({ right: 'act' });
  chat.ask('wait');
  await x.until('asks');
  const [{ pid }] = x.started();
  chat.stop();
  assert.equal(x.lines.at(-1).is, 'stopped');
  for (let i = 0; isRunning(pid) && i < 100; i++) await new Promise((go) => setTimeout(go, 50));
  assert.equal(isRunning(pid), false);
  chat.ask('go on');
  await x.until('done');
  const { args } = x.started()[1];
  assert.equal(args[args.indexOf('--resume') + 1], 'one');
  assert.match(args[args.indexOf('--allowedTools') + 1], /mcp__c1__note,mcp__c1__change$/);
  assert.ok(!args.includes('--disallowedTools'));
});

test('when the program ends, the person reads why', async (t) => {
  const x = desk(t);
  x.talk().ask('break');
  await x.until('failed');
  assert.deepEqual(x.lines.at(-1), { is: 'failed', why: 'no login' });
  const none = desk(t);
  new Chat({ folder: none.dir, data: none.dir, tools: TOOLS, tell: none.tell, program: 'c1-no-such-program' }).ask(
    'hi',
  );
  await none.until('failed');
  assert.match(none.lines[0].why, /c1-no-such-program/);
});

test('lines go in and out, and a line that is none is refused', async (t) => {
  const x = desk(t);
  const [input, output] = [new PassThrough(), new PassThrough()];
  output.on('data', (text) => text.toString().trim().split('\n').forEach((l) => x.tell(JSON.parse(l)))); // prettier-ignore
  const over = serveChat({ folder: x.dir, data: x.dir, tools: TOOLS, program: x.program }, { input, output });
  input.write('{ no\n{"ask":""}\n{"stop":true}\n{"ask":"one"}\n');
  await x.until('done');
  assert.deepEqual(x.lines.map((l) => l.is), ['refused', 'refused', 'ready', 'asks', 'said', 'done']); // prettier-ignore
  input.end();
  await over;
});

test('what went wrong and what was not allowed is told', () => {
  const init = { type: 'system', subtype: 'init', model: 'm' };
  assert.equal(heard({ ...init, mcp_servers: [{ name: 'c1', status: 'failed' }] })[0].is, 'failed');
  assert.equal(heard({ ...init, mcp_servers: [] })[0].is, 'failed');
  const failed = { type: 'result', is_error: true, subtype: 'success', result: 'Please run /login' };
  assert.deepEqual(heard(failed), [{ is: 'failed', why: 'Please run /login', cost: undefined }]);
  const denied = { type: 'result', subtype: 'success', permission_denials: [{ tool_name: 'mcp__c1__note' }, { tool_name: 'mcp__c1__note' }] }; // prettier-ignore
  assert.deepEqual(heard(denied)[0].refused, ['note']);
  assert.deepEqual(heard({ type: 'something new' }), []);
});

test('only what C1 knows becomes a place to open', () => {
  const said =
    'See [event 12] and [script 3:10:5], [request 7], [step 400]; not [event x], [link](http://x) or [event 1:2:3].';
  const pieces = pointsIn(said);
  assert.equal(pieces.map((p) => p.text).join(''), said);
  const points = pieces.flatMap((p) => p.point ?? []);
  assert.deepEqual(points, [{ event: 12 }, { script: 3, line: 10, column: 5 }, { event: 7 }, { step: 400 }]);
  assert.deepEqual(pointsIn(''), []);
});

test('tools that change something are never among those that read', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-chat-'));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const { read, write } = namesByRight(harness(store, { typed: true }).verbs);
  assert.ok(['why', 'events', 'more'].every((n) => read.includes(n)));
  assert.ok(['note', 'go', 'click', 'type', 'change'].every((n) => write.includes(n)));
  assert.ok(!read.some((n) => write.includes(n)));
});
