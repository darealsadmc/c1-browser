// "Nothing in it looks packed" is said of a whole body, so it has to hold for its names as well as for its values.
import assert from 'node:assert/strict';
import test from 'node:test';
import { stateOf } from '../src/unwrap.js';
import { desk } from './desk.js';
import { pageModule } from './page-files.js';
import { shop } from './shop.js';

const { fieldRows } = await pageModule('packed-fields.js');

const PACKED = Buffer.from(Array.from({ length: 300 }, (_, i) => (i * i * 31 + i * 97 + (i >> 3) * 41) & 255));
const TEXT = PACKED.toString('base64');
const SENT = encodeURIComponent(TEXT);

for (const [name, body] of [
  ['a value in JSON', JSON.stringify({ v: 1, p: TEXT })],
  ['a value in a form', `v=1&p=${SENT}`],
  ['a name in JSON', JSON.stringify({ v: 1, [TEXT]: 1 })],
  ['a name in an object further in', JSON.stringify({ v: { w: { [TEXT]: true } } })],
  ['a name without a value in a form', `v=1&${SENT}=`],
  ['a form that is only a name', `${SENT}=`],
])
  test(`a body with something packed as ${name} is not called readable`, () => {
    assert.notEqual(stateOf(body).state, 'readable');
  });

test('it is said to be the name, and where it is', () => {
  const { why, closed } = stateOf(JSON.stringify({ v: { [TEXT]: 1 } }));
  assert.deepEqual([why.length, why[0].at, why[0].isName], [1, `v.${TEXT}`, true]);
  assert.deepEqual(closed, [`v.${TEXT}`]);
});

test('a name with something readable packed in it is packed, with its layers', () => {
  const name = Buffer.from(JSON.stringify({ language: 'english', width: 1920 })).toString('base64');
  const { state, packed } = stateOf(JSON.stringify({ [name]: 1 }));
  assert.equal(state, 'packed');
  assert.deepEqual(packed, [{ at: name, how: ['base64', 'JSON'], isName: true }]);
});

test('the page has a row of its own for the name', () => {
  const { why, undecided, packed: opened } = stateOf(JSON.stringify({ [TEXT]: 'd41d8cd98f00b204e9800998ecf8427e' }));
  const rows = fieldRows({ why, undecided, opened });
  assert.deepEqual(rows.map(({ at, state }) => [at, state]), [[`name ${TEXT}`, 'unknown'], [TEXT, 'undecided']]); // prettier-ignore
});

test('ordinary names leave a body readable', () => {
  const names = `userAgent webgl_vendor canvas2d isMobile _ga_XYZ12 utm_source csrf_token __cf_chl_tk kfpXq bgRq ctx1
    x-api-key p_sys_time events[0][value] screen.availHeight Arial 1p3a zzz9`.split(/\s+/);
  const body = Object.fromEntries(names.map((name) => [name, 1]));
  assert.equal(stateOf(JSON.stringify(body)).state, 'readable');
  assert.equal(stateOf(new URLSearchParams(body).toString()).state, 'readable');
});

test('a digest as a name is undecided, and many names are judged in a moment', () => {
  const [one] = stateOf(JSON.stringify({ d41d8cd98f00b204e9800998ecf8427e: 1 })).undecided;
  assert.deepEqual([one.is, one.isName], ['digest', true]);
  const many = Object.fromEntries(Array.from({ length: 20000 }, (_, n) => [`field_number_${n}`, n]));
  const began = performance.now();
  assert.equal(stateOf(JSON.stringify(many)).state, 'readable');
  assert.ok(performance.now() - began < 5000);
});

test('follow says that it is the name, and does not say that nothing looks packed', async (t) => {
  const { call, file } = desk(t, { typed: true, mask: false });
  const send = (site, at) =>
    site.request(at(4), 'https://collect.example/named', { method: 'POST', body: JSON.stringify({ v: 1, [TEXT]: 1 }) });
  const recording = file('named.c1rec', shop({ extra: send }));
  const { events } = await call('events', { recording, limit: 500 });
  const { event } = events.find((e) => JSON.stringify(e).includes('/named'));
  const { packed } = await call('follow', { recording, event });
  assert.equal(packed.state, 'unknown');
  assert.match(packed.note, /looks packed: closed/);
  const [closed] = packed.closed.items;
  assert.equal(closed.in_the_name, true);
});
