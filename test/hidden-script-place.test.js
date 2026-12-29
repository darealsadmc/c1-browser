// `scripts` lists no script of a hidden site as empty code, and the others keep their numbers.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { desk } from './desk.js';
import { HIDDEN, visit } from './hidden-visit.js';

function hide(dir, hidden) {
  const profile = path.join(dir, 'data/profile');
  fs.mkdirSync(profile, { recursive: true });
  fs.writeFileSync(path.join(profile, 'C1 agents.json'), JSON.stringify({ level: 'read', sites: [], hidden }));
}
test('a script of a hidden site is not in the list', async (t) => {
  const { call, file, save, dir } = desk(t, { typed: true });
  const recording = file('a.c1rec', visit());
  const id = save(recording);
  for (const asked of [{ recording }, { id }]) {
    hide(dir, []);
    const whole = await call('scripts', asked);
    hide(dir, [HIDDEN]);
    const rest = await call('scripts', asked);
    const theirs = whole.scripts.filter((s) => JSON.stringify(s).includes(HIDDEN)).map((s) => s.script);
    assert.ok(theirs.length > 0);
    const others = whole.scripts.filter((s) => !theirs.includes(s.script));
    const [listed, wanted] = [rest.scripts, others].map((all) => all.map((s) => [s.script, s.size]));
    assert.deepEqual([listed, rest.left_out], [wanted, theirs.length]);
    assert.equal(rest.total, others.length);
    const { scripts } = await call('overview', asked);
    assert.equal(
      Object.values(scripts).reduce((a, b) => a + b, 0),
      others.length,
    );
  }
});
