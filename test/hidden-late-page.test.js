// A page of a hidden site with a frame of a shown one. They run in two processes, and the browser reads what these
// wrote one after the other, so the record of the page can stand behind that of its frame. The times are right.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { desk } from './desk.js';
import { Recording } from './write-recording.js';

const WORD = 'secretInTheVault';
const CODE = `function widget() { return "${WORD}"; }`;

function visit({ before, isLate }) {
  const recording = new Recording();
  const add = (kind, fields, process, at) => recording.add(kind, fields, { process, at });
  const page = (process, url, origin, at) =>
    add('RealmBegin', { url, origin, frame: 'F1', top: 'F1', path: '0' }, process, at);
  for (const process of [7, 8, 9]) add('StreamBegin', { type: 'page' }, process, 1);
  page(7, before, before === 'about:blank' ? 'null' : 'https://shop.example', 2);
  const vault = () => page(8, 'https://vault.example/', 'https://vault.example', 1000);
  if (!isLate) vault();
  const url = 'https://ads.example/w.js';
  const frame = { url: 'https://ads.example/w', origin: 'https://ads.example', frame: 'F2', top: 'F1', path: '0/1' };
  add('RealmBegin', frame, 9, 1020);
  add('ScriptCompiled', { script: 1, type: 0, url, source: CODE, line: 0, column: 0 }, 9, 1021);
  const read = { api: 'Navigator', name: 'get language', value: 'de', valueKind: 'string', count: 1, total: 1 };
  add('ApiCall', { ...read, stack: [{ script: 1, line: 1, column: 1 }] }, 9, 1022);
  if (isLate) vault();
  return recording.bytes;
}
async function told(t, how) {
  const { call, file, dir } = desk(t, { typed: true, mask: false });
  const recording = file('visit.c1rec', visit(how));
  const profile = path.join(dir, 'data/profile');
  fs.mkdirSync(profile, { recursive: true });
  const rights = { level: 'read', sites: [], hidden: ['vault.example'] };
  fs.writeFileSync(path.join(profile, 'C1 agents.json'), JSON.stringify(rights));
  const found = await call('find', { recording, text: WORD });
  const { scripts } = await call('scripts', { recording });
  return { find: JSON.stringify(found).includes(WORD), address: JSON.stringify(scripts).includes('ads.example') };
}

for (const before of ['about:blank', 'https://shop.example/']) {
  test(`after ${before}, with the records in order`, async (t) => {
    assert.deepEqual(await told(t, { before, isLate: false }), { find: false, address: false });
  });
  test(`after ${before}, with the page behind its frame`, async (t) => {
    assert.deepEqual(await told(t, { before, isLate: true }), { find: false, address: false });
  });
}
