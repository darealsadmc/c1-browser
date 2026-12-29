// The mark that tells a model which text a page wrote must not be hidden because a page stored something like it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { desk } from './desk.js';
import { shop } from './shop.js';

const stores = (value) =>
  shop({
    extra: (site, at) => site.read(at(1), 'Storage', 'getItem', value, { args: [{ value: 'k', kind: 'string' }] }),
  });

for (const value of ['untrusted_script-77', 'untrusted_network_1']) {
  test(`marks stay when a page stored ${value}`, { todo: 'Page words never mixed with ours' }, async (t) => {
    const { call, file } = desk(t, { typed: true, mask: true });
    const recording = file('a.c1rec', stores(value));
    const plain = await desk(t, { typed: true, mask: false }).call('events', { recording, limit: 100 });
    const marks = (answer) => JSON.stringify(answer).match(/"source":"untrusted_\w+"/g)?.length;
    assert.ok(marks(plain) > 0);
    assert.equal(marks(await call('events', { recording, limit: 100 })), marks(plain));
  });
}
