// The browser reads what its page processes wrote one after the other, so what one did can come after something later
// of another, by up to some 70 ms in real recordings. `news` has to tell it with the next question all the same.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { desk } from './desk.js';
import { OpenBrowser } from './open-browser.js';
import { Recording } from './write-recording.js';

const [ONE, OTHER, NETWORK] = [7, 8, 4294967295];

// Two sites in two processes. `behind`: how long before the last thing already read the new things happened.
async function told(t, behind, isNamed) {
  const { call, dir } = desk(t, { typed: true, mask: false });
  const browser = new OpenBrowser(path.join(dir, 'data/profile'));
  const recording = new Recording();
  let written = 0;
  const flush = () => {
    browser.write(recording.bytes.subarray(written));
    written = recording.bytes.length;
  };
  const add = (kind, fields, process, at) => recording.add(kind, fields, { process, at });
  const page = (process, site, frame, at) =>
    add('RealmBegin', { url: `https://${site}/`, origin: `https://${site}`, frame, top: frame, path: '0' }, process, at);
  const script = (process, url, at) =>
    add('ScriptCompiled', { script: 1, type: 0, url, source: 'f()', line: 0, column: 0 }, process, at);
  recording.add('PartBegin', { value: Date.now() - 5000 }, { stream: 0, realm: 0, at: 1 });
  for (const process of [ONE, OTHER]) add('StreamBegin', { type: 'page' }, process, 2);
  page(ONE, 'shop.example', 'F1', 3);
  add('NetworkRequest', { task: 1, request: 'R.1', process: ONE, url: 'https://shop.example/slow', method: 'GET' }, NETWORK, 10);
  add('NetworkResponse', { task: 1, result: 200, headers: '' }, NETWORK, 20);
  script(ONE, 'https://shop.example/a.js', 1000);
  flush();
  const { until } = await call('news');
  const at = 1000 - behind;
  page(OTHER, 'ads.example', 'F2', at);
  script(OTHER, 'https://ads.example/late.js', at + 1);
  add('NetworkEnd', { task: 1, result: 0, total: 0, count: 0 }, NETWORK, at + 2);
  flush();
  const { pages, code, ended_later: ended } = await call('news', isNamed ? { since: until } : {});
  return { pages: pages?.total ?? 0, code: code?.total ?? 0, ended: ended?.total ?? 0 };
} // prettier-ignore

const ALL = { pages: 1, code: 1, ended: 1 };
test('what happened after the last question is told', async (t) => {
  assert.deepEqual(await told(t, -100), ALL);
});
test('what is read later but happened a little before is told too', async (t) => {
  assert.deepEqual(await told(t, 30), ALL);
});
test('also to somebody who says where the last answer ended', async (t) => {
  assert.deepEqual(await told(t, 30, true), ALL);
});
