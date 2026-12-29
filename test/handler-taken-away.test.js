// `window.onmousemove = null` takes a handler away. It must not be told as a listener that was added.
import assert from 'node:assert/strict';
import test from 'node:test';
import { listening, TOOK_AWAY } from '../src/listeners.js';
import { opOf, targetOf } from '../src/names.js';
import { stopNames } from '../src/rules.js';
import { desk } from './desk.js';
import { Site } from './shop.js';

const HANDLER = { value: 'function f(){}', kind: 'function' };
const NOTHING = { value: null, kind: 'null' };

async function toldOf(t, name, ...args) {
  const { call, file } = desk(t);
  const site = new Site();
  const line = site.script('https://cdn.example/a.js', 'function look(){}');
  site.read(line(1), name === 'addEventListener' ? 'EventTarget' : 'Window', name, undefined, {
    kind: 'undefined',
    args,
  });
  const recording = file('a.c1rec', site.end());
  const { pages } = await call('sensors', { recording });
  const { events } = await call('events', { recording });
  return { listens: pages.flatMap((p) => p.sensors.flatMap((s) => s.listens.map((l) => l.for))), did: events[0].what };
}

test('a handler that is set is a listener', async (t) => {
  const { listens, did } = await toldOf(t, 'set onmousemove', HANDLER);
  assert.deepEqual(listens, ['mousemove']);
  assert.match(did, /^added a listener for mousemove/);
});
for (const [what, ...call] of [
  ['a handler that is set to null', 'set onmousemove', NOTHING],
  ['addEventListener without a function', 'addEventListener', { value: 'mousemove', kind: 'string' }, NOTHING],
]) {
  test(`${what} is no listener`, async (t) => {
    const { listens, did } = await toldOf(t, ...call);
    assert.deepEqual(listens, []);
    assert.doesNotMatch(did, /^added a listener/);
  });
}

test('it is told as taken away, and a call without a function as the call it is', async (t) => {
  assert.match((await toldOf(t, 'set onmousemove', NOTHING)).did, /^took away the handler for mousemove/);
  const { did } = await toldOf(t, 'addEventListener', { value: 'mousemove', kind: 'string' }, NOTHING);
  assert.match(did, /^called EventTarget\.addEventListener/);
});

test('a handler that was there before stays a sensor, and overview and why name both', async (t) => {
  const { call, file } = desk(t, { typed: true });
  const site = new Site();
  const line = site.script('https://cdn.example/a.js', 'function look(){}\nfunction leave(){}');
  site.read(line(1), 'Window', 'set onmousemove', undefined, { kind: 'undefined', args: [HANDLER] });
  site.read(line(2), 'Window', 'set onmousemove', undefined, { kind: 'undefined', args: [NOTHING] });
  const recording = file('both.c1rec', site.end());
  const { pages } = await call('sensors', { recording });
  const [mouse] = pages[0].sensors;
  assert.deepEqual(
    [pages[0].sensors.length, mouse.sensor, mouse.listens.length, mouse.reads.length],
    [1, 'mouse', 1, 0],
  );
  const { events } = await call('events', { recording });
  const gone = events.find((e) => e.did === 'took away the');
  assert.equal(gone.api, 'handler');
  const { because } = await call('why', { recording, event: gone.event });
  assert.equal(because[0].what, 'a script took away the handler');
  const { takes } = (await call('overview', { recording })).pages[0];
  assert.ok(takes['Movement and input'] && !JSON.stringify(takes['Movement and input']).includes('handler for'));
});

test('the page shows it with a word and a name of its own, and offers no stop for it', () => {
  const item = { kind: 'take', how: TOOK_AWAY, name: 'handler for mousemove' };
  assert.deepEqual([opOf(item), targetOf(item)], ['unset', 'onmousemove']);
  assert.deepEqual(stopNames(item), []);
});

test('an object can listen, and what an older recording does not say counts as a listener', () => {
  const type = { value: 'click', kind: 'string' };
  const told = (name, ...args) => listening({ name, arguments: args })?.how;
  assert.equal(told('addEventListener', type, { kind: 'object Object' }), 'added a');
  assert.equal(told('addEventListener', type), 'added a');
  assert.equal(told('set onclick'), 'added a');
  assert.equal(told('set onclick', { value: 0, kind: 'number' }), TOOK_AWAY);
  assert.equal(told('get onclick'), undefined);
});
