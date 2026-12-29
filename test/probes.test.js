// The probe map: what a page asks the browser, where, and what became of the answers.
import assert from 'node:assert/strict';
import test from 'node:test';
import { desk } from './desk.js';
import { CANARY, outside, unknownFields } from './hostile.js';
import { AGENT, shop } from './shop.js';

test('each API stands with its answers, its lines and what the answers went into', async (t) => {
  const { call, file } = desk(t);
  const extra = (site, at) => {
    site.read(at(5), 'Navigator', 'get webdriver', false);
    site.read(at(2), 'Screen', 'get width', 1920);
  };
  const recording = file('shop.c1rec', shop({ extra }));
  const map = await call('probe_map', { recording });
  const told = (api) => map.items.find((p) => p.api === api);
  assert.deepEqual(told('Navigator.userAgent').data.values, [JSON.stringify(AGENT)]);
  const [way] = told('Navigator.userAgent').into;
  assert.deepEqual([way.goes, way.to.name, way.sure], ['sent to', 'collect.example', true]);
  assert.deepEqual(way.fields, [{ sure: true, how: 'as it is', in: { field: 'body d (base64).ua' } }]);
  // A picture went out as a digest, and into a module.
  const picture = told('HTMLCanvasElement.toDataURL').into;
  assert.deepEqual(picture.map((w) => [w.goes, w.fields[0].how]).slice(0, 1), [['sent to', 'as MD5']]);
  assert.ok(picture.some((w) => w.goes === 'given to'));
  assert.deepEqual([told('Screen.width').lines.length, told('Screen.width').functions], [2, 2]);
  assert.equal(told('Navigator.webdriver').into, undefined);
  assert.ok(!map.items.some((p) => p.api.startsWith('JSON')), 'packing asks nothing');
  assert.match(map.askers[0].who, /^(look|draw) /);

  const nowhere = await call('probe_map', { recording, went: 'nowhere' });
  assert.deepEqual(nowhere.items.map((p) => p.api), ['Navigator.webdriver']); // prettier-ignore
  const one = await call('probe_map', { recording, api: 'canvas' });
  assert.deepEqual([one.total, one.went_out], [1, 1]);
  await assert.rejects(call('probe_map', { recording, try: 1 }), /saved by watch/);
});

test('for a model everything a page wrote is marked', async (t) => {
  const { call, file } = desk(t, { typed: true, mask: true });
  const map = await call('probe_map', { recording: file('shop.c1rec', shop({ words: CANARY })) });
  assert.deepEqual(outside(map).filter((s) => s.includes(CANARY)), []); // prettier-ignore
  assert.deepEqual(unknownFields(map), []);
});
