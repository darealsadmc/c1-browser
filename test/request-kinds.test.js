// The kinds of requests: what an answer holds, and which buttons stand above the list.
import assert from 'node:assert/strict';
import test from 'node:test';
import { choicesOf, contentOf, SHOW } from '../interface/request-kinds.js';

const answer = (type, more = {}) =>
  contentOf({ url: 'https://a.test/x', headers: type ? [['Content-Type', type]] : [], ...more });
const wanted = (dest) => ({ sentHeaders: [['Sec-Fetch-Dest', dest]] });

test('the content type gives the kind', () => {
  const kinds = {
    'application/javascript; charset=utf-8': 'script',
    'Text/JavaScript': 'script',
    'application/wasm': 'WASM',
    'text/css': 'style',
    'image/svg+xml': 'image',
    'font/woff2': 'font',
    'application/font-woff': 'font',
    'video/mp4': 'media',
    'application/vnd.apple.mpegurl': 'media',
    'application/dash+xml': 'media',
    'text/html': 'page',
    'application/xhtml+xml': 'page',
    'application/problem+json': 'JSON',
    'application/xml': 'text',
    'text/csv': 'text',
    'application/x-protobuf': 'data',
  };
  for (const [type, kind] of Object.entries(kinds)) assert.equal(answer(type), kind, type);
});

test('a content type that fits any file gives way to what the browser wanted', () => {
  assert.equal(answer('application/octet-stream', wanted('script')), 'script');
  assert.equal(answer('text/plain', wanted('worker')), 'script');
  assert.equal(answer('application/octet-stream', wanted('font')), 'font');
  assert.equal(answer('application/octet-stream', { ...wanted('empty'), url: 'https://a.test/vm.WASM?v=2' }), 'WASM');
  assert.equal(answer('application/octet-stream', wanted('empty')), 'data');
  assert.equal(answer('text/plain', wanted('empty')), 'text');
  for (const type of ['*/*', 'unknown/unknown']) {
    assert.equal(answer(type, wanted('image')), 'image');
    assert.equal(answer(type, wanted('document')), 'page');
    assert.equal(answer(type, wanted('empty')), 'data');
  }
  assert.equal(answer('text/html', wanted('script')), 'page', 'an error page in place of a script is a page');
});

test('without a content type', () => {
  assert.equal(answer('', wanted('image')), 'image');
  assert.equal(answer('', { type: 'Stylesheet' }), 'style');
  assert.equal(answer('', { type: 'Ping' }), 'Ping');
  assert.equal(answer('', { method: 'WebSocket', url: 'wss://a.test/' }), 'socket');
  assert.equal(contentOf({ url: 'not a url' }), undefined);
});

test('JS and WASM have a button each, and every request is in exactly one kind', () => {
  const words = ['script', 'script', 'WASM', 'JSON', 'data', undefined, 'Ping', 'socket'];
  const requests = words.map((holds, id) => ({ id, holds }));
  const counts = Object.fromEntries(choicesOf(requests, 'all').map(([key, , n]) => [key, n]));
  assert.deepEqual(counts, { all: 8, js: 2, wasm: 1, json: 1, socket: 1, other: 3, script: 0, sent: 0, bad: 0 });
  const kinds = Object.keys(SHOW).filter((key) => !['all', 'script', 'sent', 'bad'].includes(key));
  for (const i of requests) assert.equal(kinds.filter((key) => SHOW[key][1](i)).length, 1, i.holds);
});

test('a chosen kind keeps its button when the last request of it is gone', () => {
  assert.ok(choicesOf([], 'font').some(([key]) => key === 'font'));
  assert.ok(!choicesOf([], 'all').some(([key]) => key === 'font'));
});
