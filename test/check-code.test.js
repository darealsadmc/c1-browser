// Code that an agent proposes: it runs apart from everything, is judged on every recorded payload of its sort, and only
// what passed is kept.
import assert from 'node:assert/strict';
import test from 'node:test';
import { scriptChanges } from '../src/code-update.js';
import { withSteps } from '../src/count-steps.js';
import { canLock, lockedRun } from '../src/locked-run.js';
import { desk } from './desk.js';
import { shop, Site } from './shop.js';

const skip = canLock() ? false : 'needs Node 25 or newer';

test('a step is a call of a function or a round of a loop, and the code does the same as before', () => {
  const run = (code) => {
    let steps = 0;
    const value = new Function('$step', `${withSteps(code, '$step()')}\nreturn out`)(() => {
      steps++;
    });
    return [value, steps];
  };
  assert.deepEqual(run('let out = 0; for (const x of [1, 2, 3]) out += x;'), [6, 3]);
  assert.deepEqual(run('let out = 0; for (let a = 0; a < 2; a++) for (let b = 0; b < 2; b++) out++;'), [4, 6]);
  assert.deepEqual(run('let out = 0; do out++; while (out < 5);'), [5, 5]);
  assert.deepEqual(run('let n = 3; while (n--); const out = n;'), [-1, 3]);
  assert.deepEqual(run('const f = a => b => (a + b); const out = f(1)(2);'), [3, 2]);
  assert.deepEqual(run('const f = (a = () => 1) => /* => */ ({ a: a() }); const out = f();'), [{ a: 1 }, 2]);
  assert.deepEqual(run('const out = [1, 2].map(x => (x, [x])).flat();'), [[1, 2], 2]);
  assert.deepEqual(run('function f() { "use strict"; return this; } const out = f();'), [undefined, 1]);
  assert.deepEqual(run('class A { get x() { return 1 } } const out = new A().x;'), [1, 1]);
  assert.deepEqual(run('let out = 0; a: for (;;) { for (;;) { out++; break a; } }'), [1, 2]);
  assert.throws(() => withSteps('import fs from "node:fs"', ''), /cannot import/);
  assert.throws(() => withSteps('const f = () => import("node:fs")', ''), /cannot import/);
});

const answersTo = async (code, inputs = ['abc'], options = {}) => {
  const cases = inputs.map((input, id) => ({ id, input: JSON.stringify(input) }));
  return lockedRun(code, cases, options);
};
const first = async (code, ...more) => (await answersTo(code, ...more)).results.get(0).first;

test('the code reaches nothing outside and nothing that differs from run to run', { skip }, async () => {
  const tried = await first(`const decode = () => {
    const ways = {
      process: () => process, require: () => require, fetch: () => fetch, timer: () => setTimeout,
      outer: () => atob.constructor('return process')(),
      frames: () => {
        Error.prepareStackTrace = (_, sites) => sites.map((s) => typeof s.getThis()?.process).join();
        const { stack } = new Error();
        delete Error.prepareStackTrace;
        if (/object/.test(stack)) return stack;
        throw new Error('nothing');
      },
      memory: () => SharedArrayBuffer, wasm: () => WebAssembly,
      clock: () => Date.now(), now: () => new Date(), hidden: () => new (new Date(1).constructor)(),
      chance: () => Math.random(),
    };
    return Object.keys(ways).filter((name) => { try { ways[name](); return true; } catch { return false; } });
  }`);
  assert.equal(tried.value, '[]');
  const date = await first('const decode = () => [new Date(5).toISOString(), new Date(1) instanceof Date]');
  assert.deepEqual(JSON.parse(date.value), ['1970-01-01T00:00:00.005Z', true]);
  assert.match((await first('async function decode() { return 1 }')).why, /a promise/);
  assert.match((await first('const decode = () => ({ a: NaN })')).why, /NaN at "a"/);
});

test('code that never ends is ended, by steps, by silence and by memory', { skip }, async () => {
  const endless = 'const decode = () => { try { for (;;); } catch {} return 1; }';
  assert.deepEqual(await first(endless, ['a'], { steps: 1000 }), { steps: 1001, isOver: true });
  const slow = 'const decode = (x) => x === "b" ? 2 : /^(a+)+$/.test("a".repeat(40) + "b")';
  const { results } = await answersTo(slow, ['a', 'b'], { silence: 1500 });
  assert.match(results.get(0).first.stopped, /no answer within 1\.5 seconds/);
  assert.equal(results.get(1).first.value, '2', 'the others are still looked at');
  const hungry = 'const decode = () => { const all = []; for (;;) all.push(new Array(1e6).fill(1.5)); }';
  assert.match((await first(hungry)).stopped, /memory/);
});

const RIGHT = `const decode = (text) => JSON.parse(atob(text));
const encode = (value) => btoa(JSON.stringify(value));`;
const place = (x) => ({ recording: x.file('named.c1rec', shop()), field: 'd' });

test('a right decoder passes on all recordings, is kept, and is checked again', { skip }, async (t) => {
  const x = desk(t, { typed: true });
  for (const width of [800, 900]) x.save([x.file(`w${width}.c1rec`, shop({ width }))]);
  const named = place(x);
  const answer = await x.call('check_code', { ...named, code: RIGHT, keep: 'opens d', by: 'ann' });
  assert.deepEqual([answer.result, answer.passed, answer.total, answer.recordings], ['pass', 3, 3, 3]);
  assert.equal(answer.checks.find((c) => c.check === 'there_and_back').failed, 0);
  assert.equal(answer.rests_on.length, 2, 'there and back, and the page had the text before');
  assert.ok(answer.texts_seen_before.found >= 1);
  assert.equal(answer.saved, 1);

  const { items } = await x.call('codes');
  assert.deepEqual([items[0].name.text, items[0].by.text, items[0].checks[0].passed], ['opens d', 'ann', 3]);
  assert.match(JSON.stringify(await x.call('codes', { id: 1 })), /JSON\.parse\(atob/);

  // A later version of the site that packs in another way.
  const later = new Site();
  const at = later.script('https://cdn.example/collect.js', 'function report(){}');
  const body = JSON.stringify({
    d: Buffer.from(JSON.stringify({ w: 1 }))
      .toString('base64url')
      .split('')
      .reverse()
      .join(''),
  });
  later.request(at(1), 'https://collect.example/in', { method: 'POST', body });
  x.save([x.file('later.c1rec', later.end())]);
  assert.equal((await x.call('codes')).items[0].not_checked_yet, 1);
  const again = await x.call('check_code', { kept: 1 });
  assert.deepEqual([again.result, again.passed, again.total], ['fail', 2, 3]);
  assert.equal(again.smallest.recording, '3');
  assert.deepEqual(again.since_last_check, { passed: 0, total: 1 });
  assert.deepEqual([again.broke_in.recording, again.was_right_in.recording], ['3', '2']);
  assert.deepEqual([again.scripts[0].change, again.forms.right.data.begins.slice(0, 4)], ['code', 'eyJ1']);
  assert.match(again.next, /a: "2", b: "3"/);
  assert.equal((await x.call('codes', { id: 1 })).checks.length, 2);
});

test('wrong code is not kept, and the answer has the smallest payload that shows it', { skip }, async (t) => {
  const x = desk(t, { typed: true });
  x.save([x.file('long.c1rec', shop({ words: 'far more words than the other one has' }))]);
  const named = place(x);
  const check = (code, more) => x.call('check_code', { ...named, code, ...more });
  const said = (answer) => [answer.result, answer.smallest?.check];

  const spaced = RIGHT.replace('stringify(value)', 'stringify(value, null, 1)');
  const answer = await check(spaced, { keep: 'spaced', by: 'ann' });
  assert.deepEqual(said(answer), ['fail', 'there_and_back']);
  assert.equal(answer.smallest.recording.text, named.recording, 'the shorter one of the two');
  assert.equal(answer.smallest.parts_at, 1);
  assert.match(answer.note, /Not kept/);
  assert.equal((await x.call('codes')).total, 0);

  assert.deepEqual(said(await check('const decode = (x) => x; const encode = (x) => x;')), ['fail', 'opens_it']);
  const remembers = 'let last; const decode = (x) => { last = x; return 1; }; const encode = () => last;';
  assert.deepEqual(said(await check(remembers)), ['fail', 'there_and_back'], 'encode starts in a new world');
  assert.deepEqual(said(await check('let n = 0; const decode = () => ++n;')), ['fail', 'same_each_time']);
  const picky = `const decode = (x) => { if (x.includes('X')) throw new Error('at ' + x.indexOf('X')); return 1; };`;
  const { smallest } = await check(`${picky} const encode = () => { throw new Error('seen ' + x); };`);
  assert.deepEqual([smallest.check, smallest.shortest.data.text, smallest.shortest.size], ['runs', 'X', 1]);
  const own = `${RIGHT} const check = (v) => v.w > 5000 || 'too narrow';`;
  const narrow = await check(own);
  assert.deepEqual(said(narrow), ['fail', 'own_check']);
  assert.equal(narrow.smallest.data.text ?? narrow.smallest.data.error, 'too narrow');
  assert.deepEqual(said(await check('const decode = (x) => x.length;')), ['undecided', undefined]);
  await assert.rejects(async () => {
    const { error } = await check('const decode = 5;');
    throw new Error(error);
  }, /no function decode/);
});

test('the scripts behind a request are paired by text, address and shape', () => {
  // A store with two sessions: the scripts that sent the request, as [address, text].
  const pair = (before, after) => {
    const scripts = [before, after].map((list, n) =>
      list.map(([url, text], k) => ({ id: 10 * n + k + 1, url, hash: text })),
    );
    const all = (sql, a) => {
      if (/FROM scripts/.test(sql)) return scripts.flat().filter((s) => s.id === a);
      return [{ data: JSON.stringify({ stack: scripts[a - 1].map((s) => ({ script: s.id })) }) }];
    };
    const store = { all, get: (hash) => Buffer.from(hash) };
    const changes = scriptChanges(store, { recording: '1', request: 1 }, { recording: '2', request: 2 });
    return changes.map(({ was, now, change }) => [change, was?.id, now?.id]);
  };
  const [send, pack] = [['https://a.test/send.js', 'send(x)'], ['https://a.test/pack.1f.js', 'var a=b+1']]; // prettier-ignore
  assert.deepEqual(pair([send, pack], [['https://b.test/moved.js', 'send(x)'], pack]), [['same', 1, 11], ['same', 2, 12]]); // prettier-ignore
  assert.deepEqual(pair([pack], [['https://a.test/pack.2e.js', 'var c=d+7']]), [['text', 1, 11]]);
  assert.deepEqual(pair([send], [['https://a.test/send.js?v=2', 'send(x,y)']]), [['code', 1, 11]]);
  assert.deepEqual(pair([pack], [send]), [['new', undefined, 11], ['gone', 1, undefined]]); // prettier-ignore
});
