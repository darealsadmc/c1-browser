// Who wrote a value last. The judges are walks that know nothing of the links (test/link-judge.js), and scripts whose
// right answer was set by hand (test/link-traps.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import { functionVms } from '../bench/function-vms.js';
import { yes } from '../bench/lookalikes.js';
import { CALLER, Links, MAYBE, NOBODY, READ, WRITE } from '../src/links.js';
import { run, skip } from './hook.js';
import { answerTo, heldAgainstShadow } from './link-judge.js';
import { TRAPS } from './link-traps.js';

const recordsOf = async (source) => (await run(source, true, null, ['--steps'])).recording.records;

const programs = {
  stack: yes.stack([9, 14, 3, 27]),
  packed: yes.packed([9, 14, 3, 27]),
  registers: functionVms.registers.source(functionVms.registers.seen),
  closures: functionVms.closures.source(functionVms.closures.seen),
  mixed: `
    const list = [];
    const table = { a: 1 };
    let sum = 0;
    function put(object, key, v) { object[key] = v; }
    function get(object, key) { return object[key]; }
    for (let i = 0; i < 40; i++) {
      put(list, i % 7, i * 3);
      put(table, 'k' + (i % 5), get(list, i % 7) ^ i);
      if (i % 9 === 0) list.push(i);
      if (i % 11 === 0) list.reverse();
      if (i % 13 === 5) sum += list.pop() + list.length;
      if (i === 30) list.length = 2;
      sum = (sum + get(table, 'k' + (i % 3)) + (get(list, i % 6) ?? 0)) | 0;
    }
    sum;`,
};

for (const [name, source] of Object.entries(programs))
  for (const compares of [true, false])
    test(
      `the last writer is the one that other walks find: ${name}, ${compares ? 'values compared' : 'rules alone'}`,
      { skip },
      async () => {
        const found = heldAgainstShadow(await recordsOf(source), { compares });
        assert.deepEqual(found.different, []);
        assert.ok(found.certain > 30, `${found.certain} reads compared`);
      },
    );

// Each trap is one script in which something else than a plain write changes what is read.
test('no trap makes the links name a wrong writer', { skip }, async () => {
  const wrong = [];
  for (const [name, trap] of Object.entries(TRAPS)) {
    const answer = await answerTo(trap);
    if (answer !== 'right' && (trap.sure || answer !== 'uncertain')) wrong.push(`${name}: ${answer}`);
  }
  assert.deepEqual(wrong, []);
});

test('the pieces and the loop of the index give the same links', { skip }, async () => {
  const records = await recordsOf(programs.mixed);
  const [pieces, loop] = [true, false].map((generates) => new Links(records, undefined, { generates }).run().columns);
  assert.deepEqual(pieces, loop);
});

test('a read behind a built-in function that can change the object says so', { skip }, async () => {
  const records = await recordsOf(programs.mixed);
  const links = new Links(records).run();
  const kinds = Map.groupBy(links.columns.kind, (kind) => kind);
  assert.ok(kinds.get(MAYBE).length > 0 && kinds.get(READ).length > kinds.get(MAYBE).length);
});

// `make` is a statement, and the function reads `key` of `it` once behind it.
const kindBehind = async (make, key) => {
  const links = new Links(await recordsOf(`(() => { ${make}; return it.${key}; })()`)).run();
  const kinds = [];
  for (let n = 0; n < links.events; n++) {
    const { place, kind } = links.event(n);
    if (kind !== WRITE && links.placeOf(place).key === key) kinds.push(kind);
  }
  return kinds.at(-1);
};

test(
  'a pattern that was tested can have another lastIndex, and what Number and create were given stays',
  { skip },
  async () => {
    assert.equal(await kindBehind(`const it = /x/g; it.lastIndex = 0; it.test('axb')`, 'lastIndex'), MAYBE);
    assert.equal(await kindBehind(`const it = { a: 1 }; it.a = 2; Number(it)`, 'a'), READ);
    assert.equal(await kindBehind(`const it = { a: 1 }; it.a = 2; Object.create(it)`, 'a'), READ);
  },
);

test('registers come from a stretch of the same function, or from its caller', { skip }, async () => {
  const records = await recordsOf(programs.mixed);
  const links = new Links(records).run();
  const { check } = links;
  let rounds = 0;
  for (let n = 0; n < check.stretches; n++) {
    const { code } = check.ways[check.way[n]];
    for (const [register, writer] of links.inputsOf(n)) {
      if (writer === CALLER) assert.match(register, /^(a\d+|<this>)$/);
      if (writer === CALLER || writer === NOBODY) continue;
      assert.ok(writer < n);
      assert.equal(check.ways[check.way[writer]].code, code);
      rounds++;
    }
  }
  assert.ok(rounds > 40);
});
