// Every interface of this Chromium is used in a page, a frame and a worker, and has to be in the recording. The names
// come from the browser, so whatever a new version brings makes this fail until it is recorded or has a reason in
// interfaces/known.js. C1_BROWSER names another build.
import assert from 'node:assert/strict';
import test from 'node:test';
import { MISSING, UNREACHED } from './interfaces/known.js';
import { PLACES, recorded, stateOf, walkIn } from './interfaces/run.js';

const isIn = (list) => {
  const patterns = Object.keys(list).map((pattern) => new RegExp(`^(?:${pattern})$`));
  return (name) => patterns.some((p) => p.test(name));
};
const hasReason = isIn(MISSING);
const mayBeUnreached = isIn(UNREACHED);

for (const place of PLACES)
  test(`everything that a ${place} can use is in the recording`, { timeout: 58000 }, async (t) => {
    const { uses, unreached, records } = await walkIn(t, place);
    const found = recorded(records);
    const rows = uses.map(([use, outcome]) => ({ use, outcome, state: stateOf(found, use) }));
    const named = (list) => list.map(({ use }) => use);
    const missing = rows.filter(({ state }) => state === 'missing');
    const told = rows.filter(({ state }) => state === 'told');
    t.diagnostic(`${rows.length} uses, ${told.length} with line and answer, ${missing.length} missing`);
    assert.ok(rows.length > (place === 'worker' ? 1500 : 6000), `only ${rows.length} uses`);
    assert.deepEqual(
      unreached.filter((name) => !mayBeUnreached(name)),
      [],
      'no object of these: give one in seeds.js or a reason in known.js',
    );
    assert.deepEqual(
      named(missing).filter((use) => !hasReason(use)),
      [],
      'used, and not in the recording',
    );
    const only = rows.filter(({ state }) => state === 'counted' || state === 'line');
    assert.deepEqual(named(only), [], 'in the recording without a line or an answer');
    // Up to build 52 only the 1st, 2nd, 4th... call of an API that is not watched is written, so one that works after
    // some that failed is lost. And nobody asks V8 for the stack while an error is on its way.
    await t.test(
      'a call that works after others that failed has its line',
      { todo: '#371, comes with build 53' },
      () => {
        assert.deepEqual(named(rows.filter(({ outcome, state }) => outcome === 'ok' && state === 'threw')), []);
      },
    );
    await t.test('a call that throws has its line', { todo: '#367, comes with build 53' }, () => {
      assert.equal(rows.filter(({ outcome, state }) => outcome !== 'ok' && state === 'threw').length, 0);
    });
    // These two were asked for a name that is not there, which tells nothing.
    const isListed = ({ use }) => /by name$|^chrome /.test(use) && !/^(DOMStringMap|HTMLDocument) /.test(use);
    await t.test('a list read by index has its line', { todo: '#22, comes with build 53' }, () => {
      assert.deepEqual(named(missing.filter(isListed)), []);
    });
  });
