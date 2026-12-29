// `probe_map` with `try` runs a whole session again, so it asks first whether something in it is hidden from agents.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { desk } from './desk.js';
import { Site } from './shop.js';

const HIDDEN = 'vault.example';
// A picture of the hidden site that came without a byte. Its script or a body would be refused further down.
function visit() {
  const site = new Site();
  const at = site.script('https://shop.example/a.js', 'function look(){return 1}');
  site.read(at(1), 'Navigator', 'get language', 'en-GB');
  return site.request(at(1), `https://${HIDDEN}/pixel?user=7`).end();
}

test('another answer is not tried for a session that holds a hidden site', async (t) => {
  const { call, dir, file, save } = desk(t, { typed: true, mask: true });
  const profile = path.join(dir, 'data/profile');
  fs.mkdirSync(profile, { recursive: true });
  const hide = (...hidden) =>
    fs.writeFileSync(
      path.join(profile, 'C1 agents.json'),
      JSON.stringify({ level: 'read', sites: [], hidden, redact: true }),
    );
  const recording = String(save(file('visit.c1rec', visit())));

  hide(HIDDEN);
  await assert.rejects(call('probe_map', { recording, try: 1 }), /hidden from agents, so it cannot be replayed/);
  const { items } = await call('probe_map', { recording });
  assert.ok(items.length);
  assert.ok(!JSON.stringify(items).includes(HIDDEN));
});
