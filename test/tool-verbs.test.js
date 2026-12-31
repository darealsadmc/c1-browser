// The tools of C1 in the hands of an agent, against a stand-in for the browser that keeps rules as the real one does.
import assert from 'node:assert/strict';
import test from 'node:test';
import { Control } from '../src/control.js';
import { toolVerbs } from '../src/tool-verbs.js';
import { render } from '../src/untrusted.js';

function begin() {
  const orders = [];
  let rules = '{"watch":[{"on":"send","what":"mine.test","site":""}],"stop":["Screen.width"]}';
  let temporary = true;
  const cdp = {
    onEvent() {},
    async send(method, { order }) {
      assert.equal(method, 'C1.order');
      orders.push(order.split('/')[0]);
      if (order.startsWith('rules/')) rules = order.slice(6);
      if (order === 'keep') temporary = false;
      return { state: JSON.stringify({ rules, temporary }) };
    },
  };
  const prop = (type) => (description) => ({ type, description });
  const verbs = toolVerbs({ str: prop('string'), int: prop('integer') }, async () => new Control(cdp));
  return { orders, call: async (name, input = {}) => render(await verbs[name].run(input), true) };
}

test('rules of an agent join those of the person', async () => {
  const { call } = begin();
  assert.equal((await call('rules')).tell[0].note, 'any site sends to mine.test');
  const { tell } = await call('tell', { on: 'take', what: 'canvas', site: 'shop.example' });
  assert.deepEqual(
    tell.map((r) => r.number),
    [1, 2],
  );
  const { stops } = await call('stop_at', { name: 'Navigator.userAgent', site: 'https://shop.example/x', skip: 2 });
  assert.equal(stops[1].note, 'Navigator.userAgent, on shop.example, after 2 times');
  assert.equal((await call('tell_no_more', { number: 2 })).tell.length, 1);
  await assert.rejects(call('stop_no_more', { number: 9 }), /no number 9/);
  assert.equal((await call('stop_no_more', { number: 2 })).stops.length, 1);
});

test('a page that an agent stopped does not go on by itself, and goes on when asked', async () => {
  const { call, orders } = begin();
  await call('stop_at', { name: 'Navigator.userAgent' });
  const before = orders.filter((o) => o === 'state').length;
  await new Promise((r) => {
    setTimeout(r, 1300);
  });
  assert.ok(orders.filter((o) => o === 'state').length > before, 'the browser hears that somebody is still there');
  await call('continue', { process: 7 });
  assert.equal(orders.at(-1), 'continue');
  assert.equal((await call('keep')).kept, true);
});
