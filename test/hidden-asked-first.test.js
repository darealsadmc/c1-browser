// A frame of a hidden site in a shown page sends a request to a shown host. The record of the network can stand before
// that of the page, which alone says who asked. Until then nobody knows whose the request is.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { desk } from './desk.js';
import { OpenBrowser } from './open-browser.js';
import { Recording } from './write-recording.js';

const WORD = 'secretInTheVault';
const NET = { process: 4294967295, stream: 1, realm: 0 };

// Milliseconds of the recorder: the frame asks at 250, and its page reads something before and after that.
function visit({ isNetworkFirst, isNeverSaid }) {
  const recording = new Recording();
  recording.add('PartBegin', { value: Date.now() }, { stream: 0, realm: 0, at: 1 });
  for (const process of [7, 8]) recording.add('StreamBegin', { type: 'page' }, { process, at: 1 });
  const page = (site, frame, own, process) =>
    recording.add(
      'RealmBegin',
      { url: `https://${site}/`, origin: `https://${site}`, frame, top: 'F1', path: own },
      { process, at: process },
    );
  page('shop.example', 'F1', '0', 7);
  page('vault.example', 'F2', '0/1', 8);
  const url = `https://cdn.example/${WORD}`;
  const read = (at) =>
    recording.add(
      'ApiCall',
      { api: 'Navigator', name: 'get language', value: 'de', valueKind: 'string', count: 1, total: 1, stack: [] },
      { process: 7, at },
    );
  const network = () =>
    recording.add('NetworkRequest', { task: 1, request: 'R.1', process: 8, url, method: 'POST' }, { ...NET, at: 251 });
  const asked = () =>
    recording.add('RequestStart', { name: 'R.1', url, frame: 'F2', stack: [] }, { process: 8, at: 250 });
  if (!isNetworkFirst && !isNeverSaid) asked();
  network();
  read(270); // The first piece ends before this one, the second one before 530.
  if (isNetworkFirst) asked();
  read(505);
  read(530);
  const early = recording.bytes.length;
  read(800);
  return { bytes: recording.bytes, early };
}

for (const [name, how] of [
  ['page first', {}],
  ['network first', { isNetworkFirst: true }],
  ['only the network says it', { isNeverSaid: true }],
])
  test(`a request of a hidden frame is not told, ${name}`, async (t) => {
    const { call, dir } = desk(t, { typed: true, mask: false });
    const profile = path.join(dir, 'data/profile');
    const browser = new OpenBrowser(profile, { started: new Date(Date.now() - 100) });
    fs.writeFileSync(path.join(profile, 'C1 agents.json'), JSON.stringify({ level: 'read', sites: [], hidden: ['vault.example'] })); // prettier-ignore
    const { bytes, early } = visit(how);
    const answers = [];
    for (const piece of [bytes.subarray(0, early), bytes.subarray(early)]) {
      browser.write(piece);
      for (const [verb, input] of [
        ['events', { limit: 50 }],
        ['find', { text: WORD }],
      ])
        answers.push(`${verb}: ${JSON.stringify(await call(verb, { recording: 'live', ...input }))}`);
    }
    const told = answers.filter((a) => a.replace(`"text":"${WORD}"`, '').includes(`cdn.example/${WORD}`));
    assert.deepEqual(told.map((a) => a.slice(0, 700)), []); // prettier-ignore
  });
