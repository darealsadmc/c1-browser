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
  'what a promise failed with': [
    `const no = (v) => new Promise((ok, no) => no(v)), fails = async (v) => { throw v; }, late = async (v) => { await null; throw v; };
    const all = { r: () => Promise.reject('a' + Date.now()), n: () => no('a' + Date.now()), f: () => fails('a' + Date.now()),
      l: () => late('a' + Date.now()), a: () => Promise.all([1, Promise.reject('a' + Date.now())]), k: () => Promise.reject('k'),
      o: () => Promise.reject({ t: Date.now() }) };
    (async () => { for (const [name, run] of Object.entries(all)) try { await run(); } catch (e) { out(name, e.t ?? e); } })();
    Promise.reject(Math.random()).catch((e) => out('c', e)); Promise.reject(Math.random()).then(null, (e) => out('t', e));`,
    { r: NOW, n: NOW, f: NOW, l: NOW, a: NOW, o: NOW, c: DICE, t: DICE },
  ],
  'the functions of Promise are no reading': [
    `const p = new Promise((ok) => ok(Math.random()));
    (async () => { for await (const x of [Promise.resolve('a' + Date.now())]) out('i', x); })();
    (async () => { try { for await (const x of [Promise.reject('a' + Date.now())]) x; } catch (e) { out('f', e); } })();
    (async () => { const [a] = await Promise.allSettled([p, 'k']); out('s', a.value); })();
    (async () => { const [a, b] = await Promise.allSettled([Promise.reject(5), 'k']); out('k', a.reason + b.value + b.status); })();
    (async () => out('t', await Promise.try(() => Date.now())))();
    (async () => out('p', await Promise.resolve(p)))();`,
    { i: NOW, f: NOW, s: 'Math.random maybe', t: NOW, p: DICE },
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

// Both wait for 5, so nothing says which of the two goes on. Each answer has to name both.
const EITHER = 'Date.now maybe, Math.random maybe';
const SAME = `const five = (x) => (x > 0 ? 5 : 5) + (x - x), t = five(Date.now()), m = five(Math.random());\n`;
const BOTH = {
  'two runs of an async function': `let n = 0; const f = async (x) => { const y = await x; out('tm'[n++], y); }; f(t); f(m);`,
  'and what they wait for next': `let n = 0;
    const f = async (x) => { const y = await x; const z = await (y + 1); out('tm'[n++], z); }; f(t); f(m);`,
  'what they give': `const f = async (x) => { const y = await x; return y + 1; }; const p = f(t), q = f(m);
    p.then((v) => out('t', v)); q.then((v) => out('m', v));`,
  'variables of a run': `let n = 0; const f = async (get) => { const own = get[0](); await 5; out('tm'[n++], own); };
    const get = [() => Date.now()]; f(get); get[0] = Math.random; f(get);`,
  'a callback given to two promises': `const show = (n) => (v) => 0; let n = 0; const f = (v) => out('tm'[n++], v);
    Promise.resolve(t).then(f); Promise.resolve(m).then(f);`,
  'what the callback gave': `const f = (v) => v + 1; const p = Promise.resolve(t).then(f), q = Promise.resolve(m).then(f);
    p.then((v) => out('t', v)); q.then((v) => out('m', v));`,
};
for (const [name, code] of Object.entries(BOTH))
  test(`the same value twice: ${name}`, { skip }, async () => {
    assert.deepEqual(await said(START + SAME + code), { t: EITHER, m: EITHER });
  });

test('the same value and the same source is sure', { skip }, async () => {
  const code = `const f = async (name, x) => { out(name, await x); }; f('a', t); f('b', t);`;
  assert.deepEqual(await said(START + SAME + code), { a: NOW, b: NOW });
});

test('other arguments tell two runs apart', { skip }, async () => {
  const code = `const f = async (name, x) => { out(name, await x); }; f('t', t); f('m', m);`;
  assert.deepEqual(await said(START + SAME + code), { t: NOW, m: DICE });
});

test('a promise whose value nobody knows can be the one as well', { skip }, async () => {
  const code = `let n = 0, later; const f = async (box) => { const y = await box[0]; out('ab'[n++], y); };
    const other = Reflect.construct(Promise, [(ok) => { later = ok; }]), box = [t];
    f(box); box[0] = other; f(box); later(m);`;
  const both = 'Date.now maybe, construct maybe';
  const { a, b } = await said(START + SAME + code); // later(5) is in it too
  assert.deepEqual([a, b], [both, both]);
});

test('a variable that can be that of either run, in a calculation', { skip }, async () => {
  const code = `let n = 0; const f = async (get) => { const own = get[0](); await 5; out('tm'[n++], own * 3 + '!'); };
    const get = [() => Date.now()]; f(get); get[0] = Math.random; f(get);`;
  assert.deepEqual(await said(START + code), { t: EITHER, m: EITHER });
});
