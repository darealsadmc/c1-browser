// A replay stands still at an exact call, goes on call by call, and shows what is in the variables. Nothing here opens
// the C1 page: the tools write the rules into the profile and speak over the pipe. docs/STEPPING.md is the contract.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Cdp } from '../src/cdp.js';
import { readRights } from '../src/channel.js';
import { readRecording } from '../src/recording.js';
import { readRun, replaySwitches } from '../src/replay.js';
import { makeTapes } from '../src/tape.js';
import { clear } from './clear.js';
import { skip, start, until } from './c1-page.js';

const WORKER =
  'for (let i = 0; i < 3; i++) performance.now(); postMessage([...crypto.getRandomValues(new Uint8Array(2))]);';
const PAGE = `<!doctype html><title>quiet</title><script>
class Key { constructor() { this.word = 'tree'; } get size() { document.title = 'ran'; return 1; } }
const ran = () => { document.title = 'ran'; return undefined; };
function look(first) {
  const options = { key: new Key(), list: [1, 'two', { three: 3 }], long: 'x'.repeat(5000), get bad() { return ran(); } };
  const map = new Map([['a', { deep: 7 }], [2, 'b']]), set = new Set([5]);
  const bytes = new Uint8Array([1, 2, 255]);
  const proxy = new Proxy({}, { get: ran, ownKeys: ran, getOwnPropertyDescriptor: ran, getPrototypeOf: ran });
  const kept = Promise.resolve(5), many = Array.from({ length: 1000 }, (_, i) => i);
  let last = 0;
  for (let i = 0; i < 5; i++) last = Date.now();
  navigator.language;
  performance.now();
  return [options, map, set, bytes, proxy, kept, many, last, first];
}
look(Date.now());
const w = new Worker(URL.createObjectURL(new Blob([${JSON.stringify(WORKER)}])));
w.onmessage = () => { document.body.dataset.done = 1; };
</script>`;
const URL_ = `data:text/html,${encodeURIComponent(PAGE)}`;

// What is told to happen after a test happens in that order, and a folder can only go once its browser is gone.
async function inFolder(t, args, url, prepare = () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-travel-'));
  const profile = path.join(dir, 'profile');
  fs.mkdirSync(profile);
  const file = path.join(dir, 'made.c1rec');
  prepare(dir, profile);
  try {
    return { browser: await start(t, { profile, args: [`--c1-record=${file}`, ...args(dir)], url }), file, profile };
  } finally {
    t.after(() => clear(t, dir));
  }
}

async function record(t) {
  const { browser, file } = await inFolder(t, () => [], URL_);
  await until(
    'the worker to answer',
    async () => readRun(file).realms,
    (all) => all.some((r) => r.worker && r.apis.has('Crypto.getRandomValues')),
  );
  await browser.close();
  return readRun(file);
}

// `stop` holds from the first script on.
async function replay(t, { realms, threads }, stop) {
  const switches = (dir) => replaySwitches(path.join(dir, 'tape.c1rec'), true);
  const { browser, file, profile } = await inFolder(t, switches, URL_, (dir, own) => {
    fs.writeFileSync(path.join(dir, 'tape.c1rec'), makeTapes(realms, undefined, threads()));
    fs.writeFileSync(path.join(own, 'C1 rules.json'), JSON.stringify({ stop }));
    fs.writeFileSync(path.join(own, 'C1 agents.json'), JSON.stringify({ level: 'act', sites: [] }));
  });
  const pipe = await until('the pipe', async () => readRights(profile).pipe, Boolean);
  const agent = await Cdp.overPipe(pipe);
  t.after(() => agent.disconnect());
  const all = (kind) => readRecording(fs.readFileSync(file)).records.filter((r) => r.kind === kind);
  const order = (text) => agent.send('C1.order', { order: text });
  let looks = 0;
  return {
    ...browser,
    all,
    order,
    stops: () => all('Pause').filter((r) => r.fields.type === 1),
    // The nth stop, from 1.
    async stop(n) {
      const stops = await until(
        'a stop',
        async () => this.stops(),
        (s) => s.length >= n,
      );
      return stops[n - 1];
    },
    async look(pid, ...way) {
      const id = ++looks;
      await order(`look/${JSON.stringify({ pid, id, path: way })}`);
      const [found] = await until(
        'what is there',
        async () => all('Looked').filter((r) => r.fields.task === id),
        (r) => r.length,
      );
      return JSON.parse(Buffer.from(found.fields.value).toString());
    },
  };
}
const where = (stop) => [
  stop.fields.count,
  `${stop.fields.api}.${stop.fields.name.replace('get ', '')}`,
  stop.fields.offset,
];
const reason = (stop) => stop.fields.reason && JSON.parse(stop.fields.reason);

test(
  'a replay stops at an exact call, goes on call by call and can be looked into',
  { skip, timeout: 90000 },
  async (t) => {
    const recorded = await record(t);
    const tape = recorded.realms.findIndex((r) => !r.worker && r.apis.has('Date.now')) + 1;
    assert.ok(tape > 0);
    // The first Date.now is the argument of look(), so call 3 is the third one of its loop.
    const browser = await replay(t, recorded, [{ name: 'Date.now', tape, call: 3 }]);
    const first = await browser.stop(1);
    assert.deepEqual(where(first), [tape, 'Date.now', 3]);
    assert.deepEqual(reason(first), { tape, api: 'Date.now', call: 2 });
    const pid = first.process;

    await t.test('looking opens variables without running code of the page', async () => {
      const options = await browser.look(pid, 0, 'options');
      assert.equal(options.kind, 'object');
      const listed = Object.fromEntries(options.properties.map(([name, text, opens]) => [name, [text, opens]]));
      assert.deepEqual(listed.key, ['Key', true]);
      assert.deepEqual(listed.list, ['Array(3)', true]);
      assert.deepEqual(listed.bad, ['getter', false]);
      assert.equal(listed.long[1], true);
      assert.deepEqual((await browser.look(pid, 0, 'options', 'key', 'word')).text, 'tree');
      assert.equal((await browser.look(pid, 0, 'options', 'long')).text.length, 5000);
      assert.equal((await browser.look(pid, 0, 'options', 'list', '2', 'three')).text, '3');
      assert.equal((await browser.look(pid, 0, 'options', 'bad')).kind, 'missing');
      assert.equal((await browser.look(pid, 0, 'nothing')).kind, 'missing');
      const type = await browser.look(pid, 0, 'options', 'key', '[prototype]');
      assert.deepEqual(
        type.properties.find(([name]) => name === 'size'),
        ['size', 'getter', false],
      );

      const map = await browser.look(pid, 0, 'map');
      assert.deepEqual([map.kind, map.text], ['map', 'Map(2)']);
      assert.deepEqual(map.properties.slice(0, 2), [
        ['size', '2', false],
        ['entries', 'Array(2)', true],
      ]);
      assert.equal((await browser.look(pid, 0, 'map', 'entries', '0', 'value', 'deep')).text, '7');
      assert.equal((await browser.look(pid, 0, 'set', 'entries', '0')).text, '5');
      const bytes = await browser.look(pid, 0, 'bytes');
      assert.deepEqual([bytes.text, bytes.hex], ['Uint8Array(3)', '0102ff']);
      assert.deepEqual(await browser.look(pid, 0, 'proxy'), { kind: 'proxy', text: 'Proxy', properties: [], more: 0 });
      assert.equal((await browser.look(pid, 0, 'kept', 'result')).text, '5');
      const many = await browser.look(pid, 0, 'many');
      assert.deepEqual([many.more, many.properties.length >= 200], [800, true]);
    });

    await t.test('the next call of any API is one step away', async () => {
      const expected = [
        ['Date.now', 4],
        ['Date.now', 5],
        ['Navigator.language', 0],
        ['Performance.now', 0],
      ];
      for (const [i, [api, call]] of expected.entries()) {
        await browser.order(`next/${pid}`);
        const stop = await browser.stop(i + 2);
        assert.deepEqual(where(stop), [tape, api, call]);
      }
      assert.deepEqual(reason(browser.stops().at(-1)), { tape, api: 'Navigator.get language', call: 0 });
    });

    await t.test('going on ends it, and the calls are numbered in every recording', async () => {
      await browser.order(`continue/${pid}`);
      await until(
        'the worker to ask',
        async () => browser.all('ApiCall'),
        (all) => all.some((r) => r.fields.name === 'getRandomValues'),
      );
      assert.equal(browser.stops().length, 5);
      const clock = browser.all('ApiCall').filter((r) => r.fields.name === 'now' && r.fields.api === 'Date');
      assert.equal(clock[0].fields.call, 0);
      for (const wrong of ['look/{}', 'look/{"pid":1,"id":1,"path":["x"]}', 'next/x', 'replay/1:1:1', 'connect/on'])
        await assert.rejects(browser.order(wrong), undefined, wrong);
    });
  },
);

test('a worker stops alone, and nobody has to look at it for it to stay so', { skip, timeout: 90000 }, async (t) => {
  const recorded = await record(t);
  const tape = recorded.realms.findIndex((r) => r.worker) + 1;
  const browser = await replay(t, recorded, [{ name: 'Performance.now', tape, call: 1 }]);
  const first = await browser.stop(1);
  assert.deepEqual(where(first), [tape, 'Performance.now', 1]);
  assert.deepEqual(reason(first), { tape, api: 'Performance.now', call: 0 });
  // Longer than the browser waits for a C1 page outside a replay.
  await new Promise((ok) => {
    setTimeout(ok, 8000);
  });
  assert.equal(browser.all('Pause').length, 1);
  assert.equal((await browser.look(first.process, 0, 'i')).text, '1');
  await browser.order(`next/${first.process}`);
  assert.deepEqual(where(await browser.stop(2)), [tape, 'Performance.now', 2]);
  await browser.order(`next/${first.process}`);
  assert.deepEqual(where(await browser.stop(3)), [tape, 'Crypto.getRandomValues', 0]);
  await browser.order(`continue/${first.process}`);
  await until(
    'the end',
    async () => browser.all('Pause'),
    (all) => all.length === 6,
  );
});

test('a person steps from the C1 page of the browser that replays', { skip, timeout: 90000 }, async (t) => {
  const recorded = await record(t);
  const tape = recorded.realms.findIndex((r) => !r.worker && r.apis.has('Date.now')) + 1;
  const browser = await replay(t, recorded, [{ name: 'Date.now', tape, call: 3 }]);
  const { process: pid } = await browser.stop(1);
  const c1 = await browser.open('chrome://c1/');
  const order = (text) =>
    c1(`new Promise((ok) => {
      const r = new XMLHttpRequest();
      r.open('GET', 'chrome://c1/' + ${JSON.stringify(text)});
      r.onloadend = () => ok(r.responseText);
      r.send();
    })`);
  await order(`look/${encodeURIComponent(JSON.stringify({ pid, id: 9, path: [0, 'options', 'key', 'word'] }))}`);
  const [found] = await until(
    'what is there',
    async () => browser.all('Looked'),
    (all) => all.length,
  );
  assert.equal(JSON.parse(Buffer.from(found.fields.value).toString()).text, 'tree');
  await order(`next/${pid}`);
  assert.deepEqual(where(await browser.stop(2)), [tape, 'Date.now', 4]);
  await order(`continue/${pid}`);
  await until(
    'the worker to ask',
    async () => browser.all('ApiCall'),
    (all) => all.some((r) => r.fields.name === 'getRandomValues'),
  );
  assert.equal(browser.stops().length, 2);
});
