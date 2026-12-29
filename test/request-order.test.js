// Requests are lined up apart from the calls of a page. A reading that moved behind the request it could have been in
// is a difference all the same, and so is the same call from another line.
import assert from 'node:assert/strict';
import test from 'node:test';
import { desk } from './desk.js';
import { Site } from './shop.js';

const CODE = 'function look(){return 1}\nfunction ask(){look()}\nfunction b(){look()}';
const read =
  (name, line = 1, more) =>
  (site, at) =>
    site.read(at(line), 'Storage', 'getItem', `of ${name}`, { args: [{ value: name, kind: 'string' }], ...more });
const send =
  (path = 'in', fields = {}) =>
  (site, at) =>
    site.request(at(1), `https://a.example/${path}`, { method: 'POST', body: 'a=1', ...fields });
const clock = (site, at) => site.read(at(1), 'Performance', 'now', 5);

async function diffOf(t, one, other, more = {}) {
  const { call, file } = desk(t);
  const [recording, against] = [one, other].map((acts, n) => {
    const site = new Site();
    const at = site.script('https://cdn.example/a.js', CODE);
    for (const act of acts) act(site, at);
    return file(`${n}.c1rec`, site.end());
  });
  return call('trace_diff', { recording, against, ...more });
}
const orderIn = ({ items }) => items.map((i) => i.differs?.find((d) => d.part === 'order')?.values).filter(Boolean);
const told = (order) => order.map(({ a, b }) => [a, b]);

test('a reading that moved behind the request is a difference, with both places', async (t) => {
  const diff = await diffOf(t, [read('id'), send()], [send(), read('id')]);
  assert.equal(diff.total, 1);
  assert.deepEqual(told(orderIn(diff)), [['after Storage.getItem', 'before Storage.getItem']]);
  const network = diff.threads.find((l) => /network/.test(JSON.stringify(l.thread)));
  assert.deepEqual([network.same, network.changed], [0, 1]);
});

test('two runs in the same order have none', async (t) => {
  const run = [read('a'), send('1'), read('b'), read('b'), send('2'), read('c')];
  assert.equal((await diffOf(t, run, run)).total, 0);
});

test('only the request that changed places is told, among many', async (t) => {
  const before = [read('a'), send('1'), read('b', 2), send('2'), read('c', 3), send('3')];
  const after = [read('a'), send('1'), read('b', 2), read('c', 3), send('2'), send('3')];
  const { total, items } = await diffOf(t, before, after);
  assert.equal(total, 1);
  assert.match(JSON.stringify(items[0]), /a\.example\/2/);
});

test('a request in the middle of a loop is told by the number of calls before it', async (t) => {
  const again = read('a');
  const diff = await diffOf(t, [again, again, send(), again], [again, send(), again, again]);
  assert.deepEqual(told(orderIn(diff)), [['after 2 of 3 calls of Storage.getItem', 'after 1 of 3 calls of Storage.getItem']]); // prettier-ignore
});

test('a clock that moved is no difference', async (t) => {
  assert.equal((await diffOf(t, [clock, send()], [send(), clock])).total, 0);
});

test('the place stands beside what else is another one', async (t) => {
  const { total, items } = await diffOf(t, [read('id'), send()], [send('in', { status: 404 }), read('id')]);
  assert.equal(total, 1);
  assert.deepEqual(items[0].differs.map((d) => d.part), ['status', 'order']); // prettier-ignore
});

// Timers and answers do not come in the same order twice, so by themselves they are only counted.
const inTask = (task, act) => (site, at) => {
  const { add } = site;
  site.add = (kind, fields, where) => {
    const isAct = kind === 'ApiCall' || kind === 'RequestStart';
    return add.call(site, kind, isAct ? { ...fields, cause: task } : fields, where);
  };
  act(site, at);
  delete site.add;
};
const cause = (task) => (site) => site.add('Cause', { task, type: 2, name: 'click', cause: 0, stack: [] });
test('a request that changed places with a call of another task is left out, and that is said', async (t) => {
  const run = (...acts) => [cause(1), cause(2), ...acts];
  const [mine, other] = [inTask(1, read('id')), inTask(2, read('id'))];
  const request = inTask(1, send());
  const timers = await diffOf(t, run(other, request), run(request, other));
  assert.deepEqual([timers.total, timers.left_out], [0, 1]);
  assert.match(timers.left_out_are, /changed places with calls of other tasks/);
  assert.equal((await diffOf(t, run(other, request), run(request, other), { all: true })).total, 1);
  assert.equal((await diffOf(t, run(mine, request), run(request, mine))).total, 1);
});

test('of a loop only the calls that changed places say whether it was the same task', async (t) => {
  const run = (...acts) => [cause(1), cause(2), ...acts];
  const [mine, other] = [inTask(1, read('id')), inTask(2, read('id'))];
  const request = inTask(1, send());
  const timers = await diffOf(t, run(mine, other, request), run(mine, request, other));
  assert.deepEqual([timers.total, timers.left_out], [0, 1]);
  assert.equal((await diffOf(t, run(other, mine, request), run(other, request, mine))).total, 1);
  // The task made one call before the request and one after it in both runs.
  const turns = await diffOf(t, run(mine, other, request, mine), run(mine, request, mine, other));
  assert.deepEqual([turns.total, turns.left_out], [0, 1]);
});

test('the same call from another line is counted beside the differences', async (t) => {
  const diff = await diffOf(t, [read('id', 1)], [read('id', 2)]);
  assert.deepEqual([diff.total, diff.same_through_other_callers?.total], [0, 1]);
  assert.equal((await diffOf(t, [read('id', 2)], [read('id', 2)])).same_through_other_callers, undefined);
});
