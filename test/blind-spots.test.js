// What a recording cannot tell, and that an answer without a result names it: absence proves nothing where the
// recording is blind.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { blindSpots, couldHide } from '../src/blind-spots.js';
import { cutOf } from '../src/cut-values.js';
import { show } from '../src/engine.js';
import { desk } from './desk.js';
import { AGENT, shop, Site } from './shop.js';

// A page whose calls were counted (atob), told only at first (now) and cut (toDataURL).
function busy() {
  const site = new Site();
  const script = site.script('https://shop.example/a.js', 'atob(x); performance.now(); c.toDataURL()');
  const at = (line) => [{ script, line, column: 1, fn: 'go' }];
  site.read(at(1), 'Navigator', 'get userAgent', AGENT);
  site.add('ApiCall', { api: 'Window', name: 'atob', total: 64 });
  site.read(at(2), 'Performance', 'now', 1.5, { total: 1 });
  site.add('ApiCall', { api: 'Performance', name: 'now', total: 4096 });
  const kind = 'string, first part of 90000 characters';
  site.read(at(3), 'HTMLCanvasElement', 'toDataURL', 'data:image/png;base64,'.padEnd(1024, 'A'), { kind });
  return site.end();
}
const of = (rows, what) => rows.find((r) => r.what === what);

test('a kind says how long a cut value was', () => {
  assert.deepEqual(cutOf('object Uint8Array, first part of 9000 bytes'), { size: 9000, unit: 'bytes' });
  assert.deepEqual([cutOf('string'), cutOf(undefined)], [undefined, undefined]);
});

test('a value is shown with its real length, and says when the recording has only its beginning', () => {
  const kept = 'a'.repeat(1024);
  assert.match(
    show(kept, 'string, first part of 90000 characters'),
    /^"a{200}\.\.\." \(first 1024 of 90000 characters\)$/,
  );
  assert.match(show(kept, 'json, first part of 90000 characters'), /^a{200}\.\.\. \(first 1024 of 90000 characters\)$/);
  assert.match(show(kept, 'string'), /^"a{200}\.\.\." \(1024 characters\)$/);
  assert.equal(show('abc', 'string'), '"abc"');
});

test('the list names what was only counted, told in part and cut', async (t) => {
  const { call, file } = desk(t);
  const answer = await call('blind_spots', { recording: file('busy.c1rec', busy()) });
  const rows = answer.cannot_tell;
  const counted = of(rows, 'counted');
  assert.deepEqual([counted.n, counted.apis], [64, [{ api: 'Window.atob', calls: 64 }]]);
  assert.deepEqual(of(rows, 'limited').apis, [{ api: 'Performance.now', calls: 4096, told: 1 }]);
  assert.deepEqual(of(rows, 'cut').apis, [{ api: 'HTMLCanvasElement.toDataURL', values: 1, longest: 90000 }]);
});

test('a search without a result names what could hide it, and one with a result does not', async (t) => {
  const { call, file } = desk(t);
  const recording = file('busy.c1rec', busy());
  const none = await call('find', { recording, text: 'nothing-has-this-text' });
  assert.deepEqual(none.could_hide.filter((r) => r.what !== 'lost').map((r) => r.what), ['counted', 'limited', 'cut']); // prettier-ignore
  assert.equal((await call('find', { recording, text: AGENT })).could_hide, undefined);
  const code = await call('find', { recording, text: 'nothing-has-this-text', kind: 'cookies' });
  assert.ok(
    code.could_hide.every((r) => r.what === 'lost'),
    'counted calls hide no cookie',
  );
});

test('events and ask say that a page did call what they have no event of', async (t) => {
  const { call, file, save } = desk(t);
  const source = file('busy.c1rec', busy());
  for (const where of [{ recording: source }, { id: save(source) }]) {
    const none = await call('events', { ...where, kind: 'take', text: 'atob' });
    assert.equal(none.total, 0);
    assert.deepEqual(of(none.could_hide, 'counted').apis[0], { api: 'Window.atob', calls: 64 });
    assert.equal((await call('events', { ...where, text: 'userAgent' })).could_hide, undefined);
  }
  const readers = await call('ask', { recording: source, question: 'readers', text: 'atob' });
  assert.deepEqual(readers.only_counted, [{ api: 'Window.atob', calls: 64, told: 0 }]);
  const now = await call('ask', { recording: source, question: 'readers', text: 'performance.now' });
  assert.deepEqual([now.functions.total, now.only_counted[0].calls], [1, 4096]);
  const first = await call('ask', { recording: source, question: 'first', text: 'nothing-has-this-text' });
  assert.ok(of(first.could_hide, 'cut'));
});

test('the exact value and the overview say it too', async (t) => {
  const { call, file, save } = desk(t);
  const recording = file('busy.c1rec', busy());
  const [{ event }] = (await call('events', { recording, text: 'toDataURL' })).events;
  const cut = 'The recording has only the first 1024 of 90000 characters';
  assert.equal((await call('value', { recording, event })).cut, cut);
  const id = save(recording);
  const [saved] = (await call('events', { id, text: 'toDataURL' })).events;
  assert.equal((await call('value', { event: saved.event })).cut, cut);
  const spots = (await call('overview', { recording })).cannot_tell;
  assert.equal(of(spots, 'counted').n, 64);
  assert.ok(spots.every((s) => !s.apis));
});

test('for one page only its own calls count, and a quiet recording has nothing to say', () => {
  const session = { items: [], totals: [{ name: 'Window.atob', n: 2, page: 'a' }], raws: new Map(), scripts: [] };
  assert.equal(blindSpots(session, { page: 'a' })[0].n, 2);
  assert.deepEqual(blindSpots(session, { page: 'b' }), []);
  assert.deepEqual(couldHide({ ...session, totals: [] }), []);
  assert.ok(shop().length, 'the shop of the other tests stays as it is');
});

test('a module is counted only where its page may be seen', async (t) => {
  const { dir, call, file } = desk(t, { typed: true }); // As an agent asks
  const { C1_PROFILE: before = '' } = process.env;
  process.env.C1_PROFILE = path.join(dir, 'profile');
  t.after(() => {
    process.env.C1_PROFILE = before;
  });
  const allow = (hidden) =>
    file('profile/C1 agents.json', JSON.stringify({ level: 'read', redact: false, sites: [], hidden }));
  const withModule = (flags) => {
    const site = new Site('https://shop.example/', { flags });
    site.add('ScriptCompiled', { script: 5, type: 2, url: 'https://shop.example/a.wasm', source: 'x' });
    return site.end();
  };
  const counted = async (recording) => {
    const { cannot_tell: cannot = [] } = await call('overview', { recording });
    const { could_hide: could = [] } = await call('events', { recording, kind: 'wasm' });
    return [cannot, could].map((rows) => of(rows, 'wasm')?.n);
  };
  const open = file('open.c1rec', withModule());
  const inPrivate = file('private.c1rec', withModule(2)); // Flag 2: the process of a private window
  allow([]);
  assert.deepEqual(await counted(open), [1, 1]);
  assert.deepEqual(await counted(inPrivate), [undefined, undefined]);
  allow(['other.example']);
  assert.deepEqual(await counted(open), [1, 1]);
  allow(['shop.example']);
  assert.deepEqual(await counted(open), [undefined, undefined]);
});
