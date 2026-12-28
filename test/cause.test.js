import test from 'node:test';
import assert from 'node:assert/strict';
import { causes } from '../src/cause.js';
const r = (stream, kind, fields = {}) => ({ process: 1, stream, kind, fields });

test('a cookie is traced back through a worker and a timer to a click', () => {
  const click = r(1, 'TaskBegin', { type: 'click' }), timer = r(1, 'TaskSchedule', { edge: 1, type: 'timer' }), t1 = r(1, 'TaskBegin', { edge: 1 }), ask = r(1, 'MessageSend', { edge: 2 });
  const w = r(2, 'TaskBegin', { type: 'message' }), got = r(2, 'MessageReceive', { edge: 2 }), reply = r(2, 'MessageSend', { edge: 3 }), back = r(1, 'TaskBegin', { type: 'message' }), got2 = r(1, 'MessageReceive', { edge: 3 }), cookie = r(1, 'CookieWrite');
  const end = r(1, 'TaskEnd'), noise = r(1, 'TaskSchedule', { edge: 9 });
  const causeOf = causes({ records: [click, noise, timer, end, t1, ask, end, w, got, reply, r(2, 'TaskEnd'), back, got2, cookie, end] });
  assert.deepEqual(causeOf(cookie), [cookie, back, reply, w, ask, t1, timer, click]);
});
test('a missing link is shown as a gap', () => {
  const t = r(1, 'TaskBegin', { edge: 5 }), cookie = r(1, 'CookieWrite'), early = r(1, 'CookieRead'), causeOf = causes({ records: [early, t, cookie, r(1, 'TaskEnd')] });
  assert.match(causeOf(cookie).at(-1).gap, /not recorded/); assert.match(causeOf(early).at(-1).gap, /outside any recorded task/);
});
