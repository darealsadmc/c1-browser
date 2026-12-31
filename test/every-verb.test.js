// Whoever adds a verb says in every-verb.js how it is reached. Without that no test looks for secrets in its answers.
// This one only reads lists: it starts no other program and is done in a second.
import assert from 'node:assert/strict';
import test from 'node:test';
import { FROM_FILES, WITH_BROWSER } from './every-verb.js';
import { Store } from '../src/store.js';
import { harness } from '../src/verbs.js';

const KNOWN = { ...FROM_FILES, ...WITH_BROWSER };
const RULE = 'say in test/every-verb.js how it is reached';

const namesOf = (t, options) => {
  const store = Store.temporary();
  t.after(() => store.remove());
  const { verbs } = harness(store, options);
  for (const name of Object.keys(verbs))
    assert.equal(verbs[name].run, undefined, `${name} can only be run through call()`);
  return Object.keys(verbs);
};

for (const [who, options] of Object.entries({ person: {}, model: { typed: true, mask: true } }))
  test(`every verb of a ${who} has arguments`, (t) => {
    const names = namesOf(t, options);
    assert.ok(names.length > 50, 'these are all verbs');
    assert.deepEqual(names.filter((name) => !Object.hasOwn(KNOWN, name)), [], RULE); // prettier-ignore
  });

test('no arguments are left from a verb that is gone', (t) => {
  const names = namesOf(t, {});
  assert.deepEqual(Object.keys(KNOWN).filter((name) => !names.includes(name)), []); // prettier-ignore
});
