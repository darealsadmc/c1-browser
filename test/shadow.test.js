import assert from 'node:assert/strict';
import { test } from 'node:test';
import { yes } from '../bench/lookalikes.js';
import { generate } from '../bench/vm.js';
import { COPY } from '../src/scope-copies.js';
import { CALC, Ref, Shadow, stepsOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { run, skip } from './hook.js';

const INPUT = [9, 14, 3, 27];
const programs = Object.fromEntries(Object.entries(yes).map(([name, make]) => [name, make(INPUT)]));
for (const dispatch of ['table', 'switch', 'jump'])
  programs[dispatch] = `${generate({ seed: 7, dispatch, worker: false }).script};solve([102,114,49])`;
// What a text given to eval finds outside is looked up by its name, and the hook writes no scope for that.
programs['made by a direct eval'] = `const ops = []; let sum = 0; function load(text) { eval(text); }
  load('ops[2] = function (a) { sum += a; return typeof missing + sum; };'); load('var sum = 5; ops[3] = sum;');
  for (let i = 0; i < 20; i++) ops[2](i); ops[2](ops[3])`;
const steps = async (source, option) => (await run(source, true, null, [option])).recording.records;

for (const [name, source] of Object.entries(programs)) {
  test(`every value V8 had is worked out from the bytecodes: ${name}`, { skip }, async () => {
    const [short, whole] = await Promise.all([steps(source, '--steps'), steps(source, '--steps=all')]);
    const checked = new Shadow(whole).run(stepsOf(whole));
    assert.ok(checked.compared > checked.steps / 4, `only ${checked.compared} of ${checked.steps} were compared`);
    assert.equal(checked.odd, 0);
    const usual = new Shadow(short).run(stepsOf(short));
    assert.equal(usual.steps, checked.steps);
    assert.ok(stepsOf(short).length < stepsOf(whole).length);
  });
}

test('a calculation that is wrong here does not go unnoticed', { skip }, async () => {
  const records = await steps(programs.stack, '--steps=all');
  const right = CALC['+'];
  CALC['+'] = (a, b) => a + b + 1;
  try {
    assert.ok(new Shadow(records).run(stepsOf(records)).odd > 0);
  } finally {
    CALC['+'] = right;
  }
});

test('one place is one node, unless an eye asks for each way to it', { skip }, async () => {
  const records = await steps(
    `const all = [{ a: 1, t: 'x' + 1 }, { a: 2, t: 'y' }]; let s = '';
    for (const n of [0, 1, 0, 1]) { const one = all[n]; s += one.a + one.t; } all[0].a; all[1].a; s;`,
    '--steps',
  );
  const readsOf = (everyRead) => {
    const reads = new Map(); // Place -> the nodes that reading it gave
    const load = (node, object, key) => {
      if (key.v !== 'a' && key.v !== 't') return;
      const place = `${object.v.id}.${key.v}`;
      reads.set(place, (reads.get(place) ?? new Set()).add(node));
    };
    new Shadow(records, { load, everyRead }).run(stepsOf(records));
    return [...reads.values()].map((nodes) => nodes.size);
  };
  assert.deepEqual(readsOf(undefined), [1, 1, 1, 1]);
  assert.ok(readsOf(true).every((count) => count > 1));
});

// Each line has a value that src/shadow.js calculates with: the length of a list, a place in a text, a name.
const LISTS = `class A { #next(n) { return n + 1; } step(n) { return this.#next(n); } }
  const list = [3, 1, 2], a = new A(), text = 'some letters'; let out = 0;
  for (let i = 0; i < 6; i++) {
    list.push(i, i + 1); list.pop(); list.shift(); list.unshift(i); list.splice(1, 1); list[list.length] = i;
    const seen = new Map(); seen.set(i, list); out += seen.get(i).length + a.step(i) + text.charCodeAt(i) + list.at(-1);
    out += new DataView(new Uint8Array([i, 2, 3]).buffer).getUint16(0) + [i, 1].map((n) => n * 2).length;
  }
  out`;
test('a damaged trace is refused with a reason, and never by an error of our own', { skip }, async () => {
  const records = await steps(LISTS, '--steps');
  const whole = Buffer.from(stepsOf(records));
  const reason = /cannot be read$|^A step outside any function$/;
  let refused = 0;
  let seed = 505;
  const die = (n) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    return Math.floor((seed / 2 ** 32) * n);
  };
  for (let round = 0; round < 3000; round++) {
    const [at, from] = [1 + die(whole.length - 1), die(whole.length)];
    const others = Buffer.from(whole);
    for (let n = 0; n < 3; n++) others[die(whole.length)] = die(256);
    const damaged = [others, Buffer.concat([whole.subarray(0, at), whole.subarray(from)])][round % 2];
    // Every second pair passes over functions, whose steps are read by other code.
    const passes = { enter: (f) => void (f.text = f.id % 5 === 2 ? 'known' : undefined), glanced() {} };
    const shadow = new Shadow([...records], round % 4 < 2 ? passes : {});
    try {
      shadow.run(damaged);
    } catch (error) {
      assert.match(error.message, reason, `round ${round}: ${error.stack}`);
      refused++;
    }
  }
  assert.ok(refused > 1000, `${refused} were refused`);
});

// Both have no number in the trace. With the same one, a list would write into the variables of a scope.
test('a list inside of a literal is never the object for a scope that there are copies of', { skip }, async () => {
  const source = `const show = (x) => JSON.stringify(x);
    function reg(v) { let w = v; return { get: () => w, set: (x) => { w = x; } }; }
    let s = 0; const R = [reg(1), reg(2), reg(3), reg(4), reg(5), reg(6)];
    for (let i = 0; i < 4; i++) { s += show([[10, 20, 30, 40, 50], [11, 21, 31, 41, 51], i]).length; R[i].set(i + 7); s += R[i].get(); } s;`;
  const [records] = await traceOf(source);
  const [lists, scopes, surprises] = [[], new Set(), []];
  const isScope = (v) => v?.what === COPY;
  const shadow = new Shadow(records, {
    isNew: () => true,
    isInStep: () => false,
    isCopy: () => true,
    takes: (nodes) => {
      const found = nodes.flatMap(({ v }) => shadow.contentsOf(v));
      lists.push(...found.map(([, value]) => value).filter((value) => value instanceof Ref));
    },
    touch: ({ v }) => isScope(v) && scopes.add(v.id),
    surprise: ({ v }, key) => isScope(v) && surprises.push(key.v),
  });
  shadow.run(stepsOf(records));
  assert.ok(lists.length > 6 && scopes.size > 3, 'the program has both');
  assert.deepEqual(
    lists.filter(({ id }) => scopes.has(id)),
    [],
  );
  assert.deepEqual(surprises, []);
});
