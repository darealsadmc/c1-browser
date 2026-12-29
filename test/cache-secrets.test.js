// What a page puts into the Cache API is the person's, like what it keeps in localStorage, so agents do not see it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { desk } from './desk.js';
import { shop } from './shop.js';

const [BEFORE, AFTER, NESTED] = ['cch7Lk2Qw9Zx4Vb', 'cch8Rt5Yp1Nm6Hd', 'cch3Gf0Js8Wq2Uc'];
const text = (value) => ({ value, kind: 'string' });
const said = (list) => JSON.stringify(list);

function visit(isStored) {
  return shop({
    extra(site, at) {
      const make = (value) => site.read(at(1), 'Response', 'Response', '', { kind: 'object', args: [text(value)] });
      make(BEFORE);
      if (isStored) site.read(at(1), 'Cache', 'put', '', { kind: 'object', args: [text('/id')] });
      make(AFTER);
      make(said({ theme: 'dark', session: NESTED }));
      const body = said({ note: [BEFORE, AFTER, NESTED] });
      site.request(at(1), 'https://shop.example/cached', { method: 'POST', body });
    },
  });
}
async function shownIn(t, isStored) {
  const { call, file } = desk(t, { typed: true, mask: true });
  const recording = file('visit.c1rec', visit(isStored));
  const { events } = await call('events', { recording, limit: 500 });
  const { event } = events.find((e) => said(e).includes('/cached'));
  const answers = [
    events,
    await call('request', { recording, event }),
    await call('body', { recording, event, part: 'sent' }),
  ];
  return [BEFORE, AFTER, NESTED].filter((secret) => said(answers).includes(secret));
}

test('what a page puts into a cache is hidden everywhere, also what it made before', async (t) => {
  assert.deepEqual(await shownIn(t, true), []);
});
test('a response that no cache is there for is no secret', async (t) => {
  assert.deepEqual(await shownIn(t, false), [BEFORE, AFTER, NESTED]);
});
