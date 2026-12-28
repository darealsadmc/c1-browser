// Readings followed into WASM modules, on made-up recordings.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { interfaceFiles } from '../scripts/interface.js';
import { desk } from './desk.js';
import { CANARY, outside, unknownFields } from './hostile.js';
import { AGENT, PICTURE, shop, Site } from './shop.js';

const i32 = (value) => ({ kind: 'i32', value });
const reader = (recording, call) => (event) => call('follow', { recording, event });

// A page that reads some things and hands them to a module in the way `use` says.
function given(t, readings, use) {
  const { call, file } = desk(t);
  const site = new Site();
  const at = site.script('https://cdn.example/a.js', 'one line');
  for (const [name, value] of readings) site.read(at(1), 'Page', name, value);
  use(site, at);
  const recording = file('a.c1rec', site.end());
  const all = async () => (await call('ask', { recording, question: 'between', from_ms: 0, to_ms: 9e6 })).events.items;
  const calls = async () => (await all()).filter((e) => /WASM/.test(e.what)).map((e) => e.event);
  return { call, recording, all, calls, follow: reader(recording, call) };
}
const shown = (rows) => rows.items.map((r) => [r.field, r.how, r.sure]);

test('a module was given the canvas, and the answer says how little of it was seen', async (t) => {
  const { call, file } = desk(t);
  const recording = file('shop.c1rec', shop());
  const follow = reader(recording, call);
  const events = (await call('ask', { recording, question: 'between', from_ms: 0, to_ms: 9e6 })).events.items;
  const canvas = events.find((e) => /toDataURL/.test(e.what)).event;
  const hash = events.find((e) => /WASM/.test(e.what)).event;
  const into = (await follow(canvas)).went_into.items.find((i) => i.event === hash);
  assert.deepEqual(
    [into.field, into.how, into.sure, into.recorded, into.calls],
    ['given, memory at argument 1', 'its beginning', false, `256 of ${PICTURE.length} bytes`, 1],
  );
  const held = await follow(hash);
  assert.equal(held.holds.items[0].event, canvas);
  assert.match(held.missing, /only its first 256 bytes/);
});

test('texts in memory: whole, inside a longer one, as UTF-16, as bytes, and inside JSON', async (t) => {
  const picked = Uint8Array.from({ length: 600 }, (_, i) => (i * 37) % 251);
  const { calls, follow } = given(
    t,
    [
      ['get agent', AGENT],
      ['get pixels', Buffer.from(picked)],
    ],
    (site, at) => {
      const pass = (memory, size = memory.length) =>
        site.wasm(at(1), 'take', [i32(1000), i32(size)], { memory: memory.subarray(0, 256) });
      pass(Buffer.from(AGENT));
      pass(Buffer.from(`v=1;${AGENT};end`));
      pass(Buffer.from(AGENT, 'utf16le'));
      pass(Buffer.from(picked));
      pass(Buffer.from(JSON.stringify({ a: { ua: AGENT } })));
    },
  );
  const all = [];
  for (const event of await calls()) all.push(shown((await follow(event)).holds));
  const at = 'given, memory at argument 1';
  assert.deepEqual(all, [
    [[at, 'as it is', true]],
    [[at, 'inside a longer text', true]],
    [[at, 'as it is', true]],
    [[at, 'its beginning', false]],
    [[`${at} a.ua`, 'as it is', true]],
  ]);
});

test('numbers: an address that happens to fit is never sure, and what came out is told apart', async (t) => {
  const { calls, follow } = given(
    t,
    [
      ['get width', 1048576000],
      ['get time', 1801555200123.5],
      ['get small', 8],
    ],
    (site, at) => {
      const time = { kind: 'f64', value: 1801555200123.5 };
      site.wasm(at(1), 'give', [i32(1048576000), time, i32(8)]);
      site.wasm(at(1), 'now', [i32(1048576000)], { api: 'env', results: [time] });
      site.wasm(at(1), 'counted', [], { stack: undefined });
    },
  );
  const [give, now, counted] = await calls();
  assert.deepEqual(shown((await follow(give)).holds), [
    ['given, argument 1', 'as it is', false],
    ['given, argument 2', 'as it is', true],
  ]);
  assert.deepEqual(shown((await follow(now)).holds), [
    ['handed out, argument 1', 'as it is', false],
    ['given, result 1', 'as it is', true],
  ]);
  const nothing = await follow(counted);
  assert.equal(nothing.holds.total, 0);
  assert.match(nothing.missing, /only counted/);
});

test('memory that only looks alike is not a match', async (t) => {
  const zeros = 'data:,'.padEnd(900, '0');
  const { calls, follow } = given(
    t,
    [
      ['get a', PICTURE],
      ['get b', '0'.repeat(900)],
      ['get c', zeros],
    ],
    (site, at) => {
      const pass = (memory, size) => site.wasm(at(1), 'take', [i32(1000), i32(size)], { memory: Buffer.from(memory) });
      pass(`${PICTURE.slice(0, 100)}!${PICTURE.slice(100, 200)}`, 900);
      pass('0'.repeat(256), 900);
      pass(PICTURE.slice(0, 100), 100); // All there was, so it is not the picture
    },
  );
  for (const event of await calls()) assert.deepEqual(shown((await follow(event)).holds), []);
});

test('a module that is called often takes one row, so requests keep their place', async (t) => {
  const { all, follow } = given(t, [['get agent', AGENT]], (site, at) => {
    for (let n = 0; n < 300; n++) {
      site.wasm(at(1), 'take', [i32(1000 + 8 * n), i32(AGENT.length)], { memory: Buffer.from(AGENT) });
    }
    site.request(at(1), 'https://collect.example/in', { method: 'POST', body: AGENT });
  });
  const reading = (await all()).find((e) => /agent/.test(e.what)).event;
  const { went_into: into } = await follow(reading);
  assert.equal(into.total, 2);
  assert.equal(into.items[0].calls, 300);
  assert.match(into.items[1].what, /^POST/);
});

test('the sidebar gives the same answer with its own files', async (t) => {
  const { dir, file } = desk(t);
  file('package.json', '{"type":"module"}');
  for (const [name, from] of interfaceFiles()) file(name, fs.readFileSync(from));
  const { Session } = await import(pathToFileURL(path.join(dir, 'session.js')));
  const bytes = new Uint8Array(shop());
  const session = new Session();
  session.feed(bytes);
  session.end();
  const hash = session.items.find((i) => i.kind === 'wasm');
  const { holds } = await session.flows(hash.id);
  assert.deepEqual(
    holds.map((h) => [h.name, h.how, h.recorded]),
    [['HTMLCanvasElement.toDataURL', 'its beginning', `256 of ${PICTURE.length} bytes`]],
  );
});

test('words of the page stay inside their marks', async (t) => {
  const { call, file } = desk(t, { typed: true });
  const site = new Site();
  const at = site.script('https://cdn.example/a.js', CANARY);
  const read = site.read(at(1), 'Page', 'get words', CANARY);
  assert.notEqual(read, null);
  const memory = Buffer.from(JSON.stringify({ [CANARY]: CANARY }));
  site.wasm(at(1), CANARY, [i32(1000), i32(memory.length)], { memory });
  const recording = file('a.c1rec', site.end());
  const events = await call('ask', { recording, question: 'between', from_ms: 0, to_ms: 9e6 });
  for (const { event } of events.events.items) {
    const answer = await call('follow', { recording, event });
    assert.ok(JSON.stringify(answer).includes(CANARY));
    assert.deepEqual(
      outside(answer).filter((s) => s.includes(CANARY)),
      [],
    );
    assert.deepEqual(unknownFields(answer), []);
  }
});
