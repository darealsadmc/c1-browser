// The request for a page is written by one process and the page itself by another, so the page can stand first in the
// recording. The request is the page's all the same.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Session } from '../src/session.js';
import { HOME } from './shop.js';
import { Recording } from './write-recording.js';

const NETWORK = { process: 4294967295, stream: 1, realm: 0 };
const page = (at, url = HOME) => ['RealmBegin', { url, frame: 'F', top: 'F' }, { at }];
const asks = (at, url = HOME, task = 1) => ['NetworkRequest', { task, url, method: 'GET' }, { ...NETWORK, at }];

function requestsOf(...records) {
  const recording = new Recording();
  for (const record of records) recording.add(...record);
  const session = new Session();
  session.feed(recording.bytes);
  session.end();
  return session.items.filter((i) => i.kind === 'send').map((i) => [i.url, i.page, i.own]);
}
const theirs = (url = HOME) => [url, 'F', undefined];

test('the request for a page is of that page, whichever record comes first', () => {
  assert.deepEqual(requestsOf(asks(10), page(20)), [theirs()]);
  assert.deepEqual(requestsOf(page(20), asks(10)), [theirs()]);
});

test('also one that was sent on, wherever the page stands between', () => {
  const [old, sentOn] = [asks(10, 'https://shop.example/old'), asks(12)];
  const all = [theirs('https://shop.example/old'), theirs()];
  assert.deepEqual(requestsOf(old, sentOn, page(20)), all);
  assert.deepEqual(requestsOf(old, page(20), sentOn), all);
  assert.deepEqual(requestsOf(page(20), old, sentOn), all);
});

test('what the browser asks for later or for something else stays its own', () => {
  const own = (url = HOME) => [url, undefined, true];
  assert.deepEqual(requestsOf(page(20), asks(30)), [own()]);
  assert.deepEqual(requestsOf(page(20), asks(10, 'https://update.example/')), [own('https://update.example/')]);
  assert.deepEqual(requestsOf(page(20), asks(10), asks(11, HOME, 2)), [theirs(), own()]);
});
