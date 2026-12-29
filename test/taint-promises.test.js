// A value keeps its source through promises: await, then, all and async functions. Small scripts in the real V8 with
// the hook, which runs the jobs that wait when the script has ended.
import assert from 'node:assert/strict';
import test from 'node:test';
import { follow } from '../src/taint.js';
import { run, skip } from './hook.js';

const said = async (source) => {
  const { recording } = await run(source, true, undefined, ['--steps']);
  const { handed, odd } = follow(recording.records);
  assert.equal(odd, 0, 'every value was understood');
  const lines = handed.map(({ pieces }) => [
    pieces.map((p) => p.text).join('').split(':')[0], // prettier-ignore
    [...new Set(pieces.flatMap((p) => [...p.from].map(([name, how]) => `${name} ${how}`)))].sort().join(', '),
  ]);
  return Object.fromEntries(lines);
};
const NOW = 'Date.now value';
const DICE = 'Math.random value';
const START = `const out = (name, value) => { Symbol.for(name + ':' + value); };\n`;

const CASES = {
  'await of a promise, a value and an async function': [
    `const f = async (x) => { const y = await x; return y + 'z'; };
    (async () => { out('p', await Promise.resolve('a' + Date.now())); out('v', await Math.random()); out('f', await f(Date.now())); })();`,
    { p: NOW, v: DICE, f: NOW },
  ],
  'then, one after the other, and a callback that gives a promise': [
    `Promise.resolve('a' + Date.now()).then((v) => v + 1).then((v) => Promise.resolve(v + Math.random())).then((v) => out('t', v));
    Promise.resolve(Date.now()).then(null, () => 1).catch(() => 2).finally(() => 3).then((v) => out('c', v));`,
    { t: `${NOW}, ${DICE}`, c: NOW },
  ],
  'new Promise, settled at once and later': [
    `let later; const p = new Promise((ok) => { later = ok; }), q = new Promise((ok) => ok(Math.random()));
    p.then((v) => out('p', v)); q.then((v) => out('q', v)); later(Date.now()); later(1);`,
    { p: NOW, q: DICE },
  ],
  'all keeps its entries apart': [
    `(async () => { const list = await Promise.all([Promise.resolve(Date.now()), Math.random(), 7]);
    out('a', list[0]); out('b', list[1]); out('all', list.join()); const [x, y] = list; out('y', y); })();`,
    { a: NOW, b: DICE, y: DICE, all: `${NOW}, ${DICE}` },
  ],
  'objects and bytes come out as they went in': [
    `(async () => { const b = new Uint8Array(4); b[1] = Math.random() * 200;
    const o = await Promise.resolve({ b, t: Date.now(), k: 'k' }); out('t', o.t); out('k', o.k + 1); out('b', o.b[1]); out('z', o.b[0]); })();`,
    { t: NOW, b: DICE },
  ],
  'race can be any of them': [
    `Promise.race([Promise.resolve(Date.now()), Promise.resolve(Math.random())]).then((v) => out('r', v));`,
    { r: 'Date.now maybe, Math.random maybe' },
  ],
  'the same callback for several promises': [
    `const show = (v) => out(String(v).length > 13 ? 'dice' : 'time', v);
    Promise.resolve(Date.now()).then(show); Promise.resolve(Math.random() + 'xxxxxxxxxxxxx').then(show);`,
    { time: NOW, dice: DICE },
  ],
};
for (const [name, [code, want]] of Object.entries(CASES))
  test(name, { skip }, async () => {
    assert.deepEqual(await said(START + code), want);
  });

test('several runs of one async function that wait at the same time', { skip }, async () => {
  const found = await said(`${START}
const f = async (name, x) => { const y = await x; out(name, y); };
f('t', Date.now()); f('m', Math.random()); f('c', 5);`);
  assert.deepEqual([found.t, found.m], [NOW, DICE]);
  assert.equal(found.c, undefined);
});
