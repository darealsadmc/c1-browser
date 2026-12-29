// Two runs of a page lined up: what differs, and where it began.
import assert from 'node:assert/strict';
import test from 'node:test';
import { align } from '../src/alignment.js';
import { desk } from './desk.js';
import { CANARY, outside, unknownFields } from './hostile.js';
import { HOME, shop, Site } from './shop.js';

test('two lists are lined up as well as they can be, whatever is in them', () => {
  const longest = (a, b) => {
    const best = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
    for (let i = 1; i <= a.length; i++) {
      for (let j = 1; j <= b.length; j++) {
        const both = a[i - 1] === b[j - 1] ? best[i - 1][j - 1] + 1 : 0;
        best[i][j] = Math.max(both, best[i - 1][j], best[i][j - 1]);
      }
    }
    return best[a.length][b.length];
  };
  let seed = 7;
  const next = (n) => (seed = (seed * 48271) % 2147483647) % n;
  let short = 0;
  for (let round = 0; round < 1000; round++) {
    const [a, b] = [0, 1].map(() => Array.from({ length: next(14) }, () => 'abc'[next(3)]));
    const pairs = align(a, b);
    pairs.forEach(([i, j], n) => {
      assert.equal(a[i], b[j]);
      assert.ok(!n || (pairs[n - 1][0] < i && pairs[n - 1][1] < j));
    });
    short += longest(a, b) - pairs.length;
  }
  assert.ok(short < 50, `${short} pairs fewer than possible in 1000 lists`);
  const many = Array.from({ length: 50_000 }, (_, n) => `call ${n % 700}`);
  assert.equal(align(many, many.toSpliced(20_000, 300)).length, 49_700);
});

const extra = (site, at) => {
  site.read(at(5), 'Navigator', 'get webdriver', true);
  site.read(at(5), 'Performance', 'now', Math.random() * 1000, { group: 'Timing' });
};

test('the first call that gave something else and the first that only one run made', async (t) => {
  const { call, file } = desk(t);
  const recording = file('a.c1rec', shop());
  const against = file('b.c1rec', shop({ width: 800, extra }));
  const diff = await call('trace_diff', { recording, against });
  assert.match(diff.first_value.what, /Screen\.width/);
  assert.deepEqual(diff.first_value.differs, [{ part: 'value', values: { a: '1920', b: '800' } }]);
  assert.match(diff.first_path.what, /Navigator\.webdriver/);
  assert.equal(diff.first_path.is, 'added');
  const said = diff.items.map((r) => [r.is, r.what.replace(/ ->.*/s, '').slice(0, 40)]);
  assert.deepEqual(said.filter(([is]) => is !== 'changed').length, 1, 'the clock is left out');
  const all = await call('trace_diff', { recording, against, all: true });
  assert.equal(all.total, diff.total + 1);
  assert.deepEqual([diff.left_out, all.left_out], [1, undefined], 'what is left out is said');
  const only = await call('trace_diff', { recording, against, only: 'added', limit: 1 });
  assert.equal(only.total, 1);
  const same = await call('trace_diff', { recording, against: file('c.c1rec', shop()) });
  assert.deepEqual([same.total, same.first_value, same.first_path], [0, undefined, undefined]);
});

test('without another recording the visit before is taken', async (t) => {
  const { call, file } = desk(t);
  const site = new Site();
  const at = site.script('https://cdn.example/a.js', 'function look(){return screen.width}');
  site.read(at(1), 'Screen', 'get width', 1920);
  await assert.rejects(call('trace_diff', { recording: file('one.c1rec', site.written) }), /no visit before/);
  site.wait(500);
  site.add('RealmBegin', { url: HOME, frame: 'FRAME1', top: 'FRAME1' });
  site.read(at(1), 'Screen', 'get width', 1280);
  const recording = file('two.c1rec', site.end());
  const diff = await call('trace_diff', { recording });
  assert.deepEqual([diff.a.visit, diff.b.visit], [1, 2]);
  assert.deepEqual(diff.items.map((r) => r.differs[0].values), [{ a: '1920', b: '1280' }]); // prettier-ignore
  await assert.rejects(call('trace_diff', { recording, visit: 2 }), /same visit/);
  await assert.rejects(call('trace_diff', { recording, visit: 7 }), /has 2 visits/);
});

test('for a model everything a page wrote is marked', async (t) => {
  const { call, file } = desk(t, { typed: true, mask: true });
  const recording = file('a.c1rec', shop({ words: CANARY }));
  const diff = await call('trace_diff', { recording, against: file('b.c1rec', shop({ words: `${CANARY}2`, extra })) });
  assert.deepEqual(outside(diff).filter((s) => s.includes(CANARY)), []); // prettier-ignore
  assert.deepEqual(unknownFields(diff), []);
  assert.ok(JSON.stringify(diff).includes(CANARY));
});

// Equal calls in a row are one event with a number.
test('a loop that ran more often in one run is a difference', async (t) => {
  const { call, file } = desk(t);
  const reads = (times) => {
    const site = new Site();
    const at = site.script('https://cdn.example/a.js', 'function look(){return screen.width}');
    for (let n = 0; n < times; n++) site.read(at(1), 'Screen', 'get width', 1920);
    return site.end();
  };
  const diff = await call('trace_diff', {
    recording: file('five.c1rec', reads(5)),
    against: file('three.c1rec', reads(3)),
  });
  assert.equal(diff.total, 1);
});

test('the same loop with its answers in other numbers is a difference', async (t) => {
  const { call, file } = desk(t);
  const reads = (values) => {
    const site = new Site();
    const at = site.script('https://cdn.example/a.js', 'function look(){return screen.width}');
    for (const value of values) site.read(at(1), 'Screen', 'get width', value);
    return site.end();
  };
  const ask = async (a, b) =>
    call('trace_diff', { recording: file('a.c1rec', reads(a)), against: file('b.c1rec', reads(b)) });
  assert.equal((await ask([1, 2, 1], [1, 2, 1])).total, 0);
  const { items } = await ask([1, 2, 1, 1], [1, 2, 2, 2]);
  assert.deepEqual(
    items[0].differs.map((d) => [d.part, d.values.a, d.values.b]),
    [['calls of each value', '1 3, 2 1', '1 1, 2 3']],
  );
});
