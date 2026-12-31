// The body of a request belongs to every address it was sent to, and to no other.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Session } from '../src/session.js';
import { Site } from './shop.js';

const NETWORK = { process: 1, thread: 1 };

// What is told about a request with the body `goes on` that was redirected: [method, bytes sent, kept body] of each
// hop.
function told(status, method, { lost = 0 } = {}) {
  const site = new Site();
  const add = (kind, fields) => site.add(kind, { task: 77, ...fields }, NETWORK);
  const body = Buffer.from('goes on');
  add('NetworkRequest', { url: 'https://a.example/first', process: 7, method: 'POST' });
  add('NetworkRequest', { method: 'POST', headers: '' });
  add('NetworkData', { flags: 1, offset: 0, value: body });
  add('NetworkResponse', { result: status, headers: 'location: /second\n' });
  add('NetworkRequest', { url: 'https://a.example/second', process: 7, method });
  add('NetworkRequest', { method, headers: '' });
  add('NetworkResponse', { result: 200, headers: '' });
  add('NetworkEnd', { result: 0, total: 0, count: body.length + lost });
  const session = new Session();
  session.feed(new Uint8Array(site.end()));
  const sends = session.items.filter((i) => i.kind === 'send');
  return sends.map((i) => [i.method, i.sent, session.bodies.get(i.id)?.upload.toString() ?? '', !!i.sentCut]);
}

test('a redirect that keeps the method sends the body to both addresses', () => {
  assert.deepEqual(told(307, 'POST'), [
    ['POST', 7, 'goes on', false],
    ['POST', 7, 'goes on', false],
  ]);
});

test('a redirect that becomes a GET leaves the body with the first address', () => {
  assert.deepEqual(told(302, 'GET'), [
    ['POST', 7, 'goes on', false],
    ['GET', 0, '', false],
  ]);
});

test('a part that was lost is missing at every address that got the body', () => {
  assert.deepEqual(
    told(307, 'POST', { lost: 3 }).map((hop) => hop[3]),
    [true, true],
  );
  assert.deepEqual(
    told(302, 'GET', { lost: 3 }).map((hop) => hop[3]),
    [true, false],
  );
});
