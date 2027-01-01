// What the recorder of our own browser writes about every way a request can end, and what C1 says of it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { launchQuiet, testBuild } from '../src/browser.js';
import { answerOf } from '../src/names.js';
import { Session } from '../src/session.js';
import { harness } from '../src/verbs.js';
import { answeringSites } from './answering-sites.js';
import { desk } from './desk.js';

// Measured with build 51. The network service writes the same -2 for whoever stopped listening: the browser that
// refused the answer to the page, and the page that gave up. So C1 names the error and never why.
const SAID = {
  'GET /401': ['401'],
  'GET /500': ['500'],
  'GET /204': ['204'],
  'GET /to-403': ['302'],
  'GET /403': ['403'],
  'GET /cut': ['200 ERR_CONTENT_LENGTH_MISMATCH'],
  'GET /empty': ['ERR_EMPTY_RESPONSE'],
  'GET /tag': ['200', '304'],
  'GET /kept': ['200', '200'],
  'GET /to-204': ['302 ERR_FAILED'], // The page wanted no redirect
  'GET other/403': ['403 ERR_FAILED'], // Cross-origin, and not allowed for the page
  'OPTIONS other/403?preflight': ['403 ERR_FAILED'],
  'GET other/orb': ['200 ERR_FAILED'],
  'GET other/corp': ['200'], // The page did not get it either, and the recorder does not hear of that
  'GET /slow-403': ['403 ERR_FAILED'], // The page gave up after the code
  'GET /never': ['ERR_FAILED'], // The page gave up before
  'GET closed/refused': ['ERR_CONNECTION_REFUSED'],
  'GET http://nothing.invalid/unknown': ['ERR_NAME_NOT_RESOLVED'],
  'WebSocket other/socket': ['403 ERR_FAILED'],
};

const skip = !fs.existsSync(testBuild()) && 'needs our own browser build';

test('a request keeps the code of its answer and the error after it', { skip, timeout: 90_000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sites = await answeringSites(t);
  const record = path.join(dir, 'a.c1rec');
  const browser = launchQuiet(`${sites.home}/`, { record, args: ['--headless=new'] });
  await sites.done;
  await new Promise((go) => {
    setTimeout(go, 1000); // The last ends are written a moment later
  });
  await browser.close();
  const session = new Session();
  session.feed(new Uint8Array(fs.readFileSync(record)));
  const names = [[sites.home, ''], [sites.other, 'other'], [sites.other.replace('http', 'ws'), 'other'], [sites.closed, 'closed']]; // prettier-ignore
  const nameOf = (url) => names.reduce((text, [from, to]) => text.replace(from, to), url);
  const came = new Map(); // `GET /401` -> [what C1 says each time it was asked]
  for (const item of session.items.filter((i) => i.kind === 'send')) {
    const key = `${item.method} ${nameOf(item.url)}`;
    came.set(key, [...(came.get(key) ?? []), answerOf(item).text]);
  }
  for (const [key, said] of Object.entries(SAID)) assert.deepEqual(came.get(key), said, key);
  // The network service never heard of it, so C1 cannot say that there was one.
  assert.ok(![...came.keys()].some((key) => key.includes('/csp')));

  const { store, save } = desk(t);
  const { call } = harness(store, { typed: true });
  const { requests } = await call('show', { id: save([record]) });
  const row = (path) => requests.find((r) => nameOf(r.url.text) === path);
  const both = ({ status, error }) => [status, error];
  assert.deepEqual(both(row('other/403')), [403, 'net::ERR_FAILED']);
  assert.deepEqual(both(row('other/socket')), [403, 'net::ERR_FAILED']);
  assert.deepEqual(both(row('/401')), [401, null]);
  assert.deepEqual(both(row('closed/refused')), [null, 'net::ERR_CONNECTION_REFUSED']);
});
