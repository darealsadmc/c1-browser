import test from 'node:test';
import assert from 'node:assert/strict';
import { EngineItems, groupOf, parseCookie, show } from '../src/engine.js';

test('a cookie string is read the way a browser reads it', () => {
  assert.deepEqual(parseCookie(' sid = a=b ; Path=/x; Domain=.t.example; Secure'), { name: 'sid', size: 3, domain: '.t.example', path: '/x', removes: false });
  assert.equal(parseCookie('noname').name, ''); assert.equal(parseCookie('noname').size, 6);
  assert.ok(parseCookie('a=; max-age=0').removes); assert.ok(parseCookie('a=; expires=Thu, 01 Jan 1970 00:00:00 GMT').removes);
  assert.ok(!parseCookie('a=1; max-age=60; expires=Thu, 01 Jan 1970 00:00:00 GMT').removes, 'max-age wins over expires');
  assert.ok(!parseCookie('a=1; expires=nonsense').removes);
});

test('API reads land in the right group and are shown as short text', () => {
  const groups = { 'Navigator.userAgent': 'Browser and device', 'Navigator.connection': 'Network address', 'Window.localStorage': 'Storage', 'Window.innerWidth': 'Screen and window', 'Document.cookie': 'Storage', 'Document.hidden': 'Page state', 'HTMLCanvasElement.toDataURL': 'Canvas', 'OfflineAudioContext': 'Audio', 'PointerEvent.pressure': 'Movement and input', 'Performance.now': 'Timing', 'StorageManager.estimate': 'Storage', 'HTMLElement.offsetWidth': 'Element sizes' };
  for (const [api, group] of Object.entries(groups)) assert.equal(groupOf(api), group, api);
  assert.equal(show(1, 'boolean'), 'true'); assert.equal(show('x'), '"x"'); assert.equal(show(Buffer.alloc(0), 'object Foo'), 'object Foo'); assert.equal(show(Buffer.from([1, 255]), 'object Uint8Array'), 'object Uint8Array 01ff');
  assert.match(show('y'.repeat(500)), /\(500 characters\)$/);
});

test('one record that makes no sense is reported and the others still come through', () => {
  const at = { process: 7, stream: 1, realm: 1, time: 5e6 };
  const good = n => ({ ...at, sequence: n, kind: 'RequestStart', fields: { name: `7.${n}`, url: 'https://a.example/', stack: [] } });
  const items = new EngineItems(undefined, { problems: [], feed: () => [good(1), { ...at, sequence: 2, kind: 'ApiCall', fields: null }, good(3)] });
  assert.deepEqual(items.feed(Buffer.alloc(0)).map(i => i.request), ['7.1', '7.3']);
  assert.equal(items.problems.length, 1); assert.match(items.problems[0], /^ApiCall 7:1:2 was not understood: /);
});
