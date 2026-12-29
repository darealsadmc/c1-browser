// The answer of the verb identity, as an agent gets it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { identityVerbs } from '../src/identity-verbs.js';
import { opener } from '../src/opened.js';
import { render } from '../src/untrusted.js';
import { computer } from './computer.js';
import { desk } from './desk.js';
import { unknownFields } from './hostile.js';

function asked(t, [other, headers], input = {}) {
  const { store, file } = desk(t);
  const kind = (type) => (description) => ({ type, description });
  const { identity } = identityVerbs({ str: kind('string'), int: kind('integer'), open: opener(store) });
  const answer = identity.run({ recording: file('a.c1rec', computer(other, headers)), ...input });
  const shown = render(answer, true);
  assert.deepEqual(unknownFields(shown), []);
  return shown;
}

test('both sides of a contradiction are told with their events, and what the page chose is marked', (t) => {
  const { contradictions, compared, values } = asked(t, [{ 'Navigator.platform': 'MacIntel' }]);
  assert.deepEqual(contradictions.map((c) => [c.topic, c.sure]), [['system', true]]); // prettier-ignore
  const [{ sides }] = contradictions;
  const mac = sides.flatMap((s) => s.answers.items).find((a) => a.api === 'Navigator.platform');
  assert.ok(mac.event > 0);
  assert.equal(mac.asked_in, 'page');
  assert.equal(mac.data.source.startsWith('untrusted'), true);
  assert.ok(sides.some((s) => s.answers.items.some((a) => a.asked_in === 'request header')));
  assert.ok(compared.some((c) => c.topic === 'system' && c.places >= 5));
  assert.ok(values.total > 10);
});

test('one topic, a limit, and a page that is not there', (t) => {
  const one = asked(t, [], { topic: 'time zone' });
  assert.deepEqual([one.contradictions, one.values.total], [[], 1]);
  const few = asked(t, [], { limit: 2 });
  assert.ok(few.values.items.length === 2 && few.values.total > 2);
  assert.throws(() => asked(t, [], { page: 9 }), /has no page 9/);
});
