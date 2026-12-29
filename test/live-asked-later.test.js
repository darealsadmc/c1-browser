// An open browser with a frame of a hidden site: after every piece of its recording an agent asks everything that can
// tell a request. The network's record comes first, the page's record later or never.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { desk } from './desk.js';
import { OpenBrowser } from './open-browser.js';
import { Recording } from './write-recording.js';

const NETWORK = { process: 4294967295, stream: 1, realm: 0 };
const live = { recording: 'live' };
const MOST_EVENTS = 14; // More than the visit has
const QUESTIONS = [
  ['news', {}],
  ['start', {}],
  ['overview', live],
  ['scripts', live],
  ['events', { ...live, limit: 500 }],
  ['find', { ...live, text: 'hiddenone' }],
];
for (let event = 1; event <= MOST_EVENTS; event++)
  for (const verb of ['request', 'body', 'why', 'follow']) QUESTIONS.push([verb, { ...live, event }]);

/** What the answers held of the requests, by step of the visit. `isHidden`: whether the site of the frame is. */
async function visit(t, isHidden) {
  const { call, dir } = desk(t, { typed: true, mask: false });
  const profile = path.join(dir, 'data/profile');
  const browser = new OpenBrowser(profile);
  const rules = { level: 'read', sites: [], hidden: isHidden ? ['vault.example'] : [] };
  fs.writeFileSync(path.join(profile, 'C1 agents.json'), JSON.stringify(rules));
  const all = new Recording();
  const words = [];
  let [written, at, task] = [0, 5, 0];
  const page = (site, process, frame, place) => {
    const fields = { url: `https://${site}/`, origin: `https://${site}`, frame, top: 'F1', path: place };
    all.add('RealmBegin', fields, { process, at: (at += 5) });
  };
  const network = (kind, fields) => all.add(kind, { task, ...fields }, { ...NETWORK, at: ++at });
  const send = (word, { next, isOpen } = {}) => {
    task++;
    const url = `https://cdn.example/${word}`;
    network('NetworkRequest', { request: `R.${task}`, process: 8, url, method: 'POST' });
    if (next) network('NetworkRequest', { url: `https://cdn.example/${next}`, method: 'GET' });
    if (!isOpen) {
      const value = Buffer.from(`${word} body`);
      network('NetworkResponse', { result: 200, headers: `content-type: text/plain\nx-a: ${word}\n` });
      network('NetworkData', { offset: 0, value });
      network('NetworkEnd', { result: 0, total: value.length, count: value.length });
    }
    return { name: `R.${task}`, url };
  };
  const asked = (request, process, frame) =>
    all.add('RequestStart', { ...request, frame, stack: [] }, { process, at: ++at });
  const ask = async (step) => {
    browser.write(all.bytes.subarray(written));
    written = all.bytes.length;
    for (const [verb, given] of QUESTIONS) {
      // An event that is not there or is left out is refused. The refusal is an answer too.
      let said = await call(verb, given).then(JSON.stringify, (error) => error.message);
      if (verb === 'find') said = said.replaceAll(`"${given.text}"`, '');
      for (const [word] of said.matchAll(/(hidden|shown)(one|two|next|open|never)/g)) words.push({ step, verb, word });
    }
  };

  for (const process of [7, 8]) all.add('StreamBegin', { type: 'page' }, { process, at: 1 });
  page('shop.example', 7, 'F1', '0');
  page('vault.example', 8, 'F2', '0/0');
  asked(send('shownone'), 7, 'F1');
  await ask('a request of the shown page');
  const one = send('hiddenone');
  await ask('only the network knows it');
  const two = send('hiddentwo', { next: 'hiddennext' });
  const open = send('hiddenopen', { isOpen: true });
  await ask('sent on, and without an answer');
  for (const request of [one, two, open]) asked(request, 8, 'F2');
  await ask('its page is known');
  send('hiddennever');
  await ask('its page is never known');
  return words;
}

const isOfHidden = ({ word }) => word.startsWith('hidden');

test('no answer about an open browser tells a request of a hidden frame, at any time', async (t) => {
  const words = await visit(t, true);
  assert.deepEqual(words.filter(isOfHidden), []);
  assert.ok(words.length, 'the request of the shown page is told');
});

test('the same questions tell it when nothing is hidden', async (t) => {
  const told = (await visit(t, false)).filter(isOfHidden);
  const verbs = new Set(told.map(({ verb }) => verb));
  for (const verb of ['events', 'find', 'request', 'body', 'why', 'follow']) assert.ok(verbs.has(verb), verb);
  assert.equal(new Set(told.map(({ step }) => step)).size, 4);
});
