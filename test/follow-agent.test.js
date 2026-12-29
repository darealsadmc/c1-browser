// What the page opens when it follows an agent.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pageModule } from './page-files.js';

const { FollowAgent, targetOf } = await pageModule('follow-agent.js');
const step = (id, look) => ({ id, kind: 'agent', look });
const sources = [{ id: 3 }];

test('an event or a place in a script of the live recording can be opened, and nothing else', () => {
  const known = { items: [{ id: 1 }], sources };
  assert.deepEqual(targetOf({ recording: 'live', event: 1 }, known), { event: 1 });
  assert.deepEqual(targetOf({ recording: 'live', script: 3, line: 4 }, known), { script: 3, line: 4, column: 1 });
  assert.deepEqual(targetOf({ recording: 'live', script: 3 }, known), { script: 3 });
  for (const look of [undefined, { recording: 'live', event: 2 }, { recording: 'live', script: 4 }, { recording: 'live', page: 1 }, { recording: 'other', event: 1 }])
    assert.equal(targetOf(look, known), undefined, JSON.stringify(look));
}); // prettier-ignore

test('each step is opened once, the newest first, and only while it is on', () => {
  const follow = new FollowAgent();
  const items = [{ id: 1 }, step(2, { recording: 'live', event: 1 })];
  assert.equal(follow.next({ items, sources }), undefined);
  follow.turn(true);
  assert.deepEqual(follow.next({ items, sources }), { event: 1 });
  assert.equal(follow.next({ items, sources }), undefined);
  // The script is not known yet: it is tried again.
  items.push(step(3, { recording: 'live', script: 5 }));
  assert.equal(follow.next({ items, sources }), undefined);
  assert.deepEqual(follow.next({ items, sources: [...sources, { id: 5 }] }), { script: 5 });
});
