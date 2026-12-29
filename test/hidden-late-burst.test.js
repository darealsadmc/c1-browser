// A page of a hidden site whose record comes 25 ms behind its frame, with two large scripts between them, while
// somebody asks the open browser. The first question falls between the frame and the page, the second one comes later.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { desk } from './desk.js';
import { OpenBrowser } from './open-browser.js';
import { Recording } from './write-recording.js';

const WORD = 'secretInTheVault';
const page = (site, frame = 'F1', path = '0') => ({
  url: `https://${site}/`,
  origin: `https://${site}`,
  frame,
  top: 'F1',
  path,
});

function visit(size, date = Date.now()) {
  const recording = new Recording();
  const add = (kind, fields, process, at) => recording.add(kind, fields, { process, at });
  recording.add('PartBegin', { value: date }, { stream: 0, realm: 0, at: 1 });
  for (const process of [7, 8, 9]) add('StreamBegin', { type: 'page' }, process, 1);
  add('RealmBegin', page('shop.example'), 7, 2);
  add('RealmBegin', page('ads.example', 'F2', '0/1'), 9, 320);
  const code = (script, source, at) =>
    add(
      'ScriptCompiled',
      { script, type: 0, url: `https://ads.example/${script}.js`, source, line: 0, column: 0 },
      9,
      at,
    );
  code(1, `function widget() { return "${WORD}"; }`, 321);
  code(2, `/*${'x'.repeat(size)}*/`, 323);
  code(3, `/*${'y'.repeat(size)}*/`, 325);
  const first = recording.bytes.length;
  add('RealmBegin', page('vault.example'), 8, 300);
  add('StreamBegin', { type: 'page' }, 10, 345);
  return { bytes: recording.bytes, first };
}

for (const [name, size, pause] of [
  ['small scripts', 10, 1100],
  ['large scripts, asked again at once', 5 << 20, 0],
  ['large scripts, asked again after a second', 5 << 20, 1100],
])
  test(`code of a frame in a hidden page is not told: ${name}`, async (t) => {
    const { call, dir } = desk(t, { typed: true, mask: false });
    const profile = path.join(dir, 'data/profile');
    const browser = new OpenBrowser(profile, { started: new Date(Date.now() - 100) });
    fs.writeFileSync(path.join(profile, 'C1 agents.json'), JSON.stringify({ level: 'read', sites: [], hidden: ['vault.example'] })); // prettier-ignore
    const { bytes, first } = visit(size);
    const ask = () => call('find', { recording: 'live', text: WORD });
    browser.write(bytes.subarray(0, first));
    const before = JSON.stringify(await ask());
    await setTimeout(pause);
    browser.write(bytes.subarray(first));
    const after = JSON.stringify(await ask());
    assert.ok(!before.includes('widget()') && !after.includes('widget()'), after.slice(0, 600));
  });

// Its newest record is old, and still there is more to come: the file grows while the question waits.
test('code of a frame in a hidden page is not told while the browser is behind with writing', async (t) => {
  const { call, dir } = desk(t, { typed: true, mask: false });
  const profile = path.join(dir, 'data/profile');
  const browser = new OpenBrowser(profile, { started: new Date(Date.now() - 20_000) });
  const rights = { level: 'read', sites: [], hidden: ['vault.example'] };
  fs.writeFileSync(path.join(profile, 'C1 agents.json'), JSON.stringify(rights));
  const { bytes, first } = visit(10, Date.now() - 10_000);
  browser.write(bytes.subarray(0, first));
  const code = `
    const { workerData: { file, rest }, parentPort } = require('node:worker_threads');
    parentPort.postMessage('ready');
    parentPort.once('message', () => setTimeout(() => require('node:fs').appendFileSync(file, rest), 60));
  `;
  const writer = new Worker(code, { eval: true, workerData: { file: browser.part(), rest: bytes.subarray(first) } });
  await new Promise((ready) => writer.once('message', ready));
  writer.postMessage('write');
  for (let n = 0; n < 2; n++) {
    const said = JSON.stringify(await call('find', { recording: 'live', text: WORD }));
    assert.ok(!said.includes('widget()'), said.slice(0, 600));
  }
  const { size } = fs.statSync(browser.part());
  assert.equal(size, bytes.length, 'the page was written meanwhile');
  await writer.terminate();
});
