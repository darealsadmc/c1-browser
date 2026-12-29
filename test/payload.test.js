// A payload that a VM made, back to the readings and to the instructions, with the answer known in advance.
import assert from 'node:assert/strict';
import test from 'node:test';
import { compile } from '../bench/compile.js';
import { explain } from '../src/explain.js';
import { findDispatch, lift } from '../src/lift.js';
import { fieldsFrom, findSent, instructionsIn } from '../src/payload.js';
import { follow } from '../src/taint.js';
import { placesOfFields } from '../src/text-fields.js';
import { run, skip } from './hook.js';

test('fields of a text and where they are', () => {
  const shown = (text) => placesOfFields(text).map((f) => [f.name, text.slice(f.from, f.to)]);
  assert.deepEqual(shown('{"a": 1, "b":{"c":["x\\"y",true, null]},"e":{},"f":-1.5e3}'), [
    ['a', '1'],
    ['b.c.0', 'x\\"y'],
    ['b.c.1', 'true'],
    ['b.c.2', 'null'],
    ['f', '-1.5e3'],
  ]);
  assert.deepEqual(shown('a=1&b=&c=x%20y'), [
    ['a', '1'],
    ['b', ''],
    ['c', 'x%20y'],
  ]);
  assert.deepEqual(shown('/in?res=19x10&d=%5B1'), [
    ['res', '19x10'],
    ['d', '%5B1'],
  ]);
  for (const odd of ['', '{"a":1}x', '{"a"}', 'plain words', '[1,']) assert.deepEqual(shown(odd), [['', odd]]);
});

// The test program has no browser: Symbol.for() is the way out, the clock and the dice are the readings.
const PROGRAM = `function f(salt) {
  const s = 'k' + Date.now();
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  const body = '{"v":3,"fp":"' + (h >>> 0) + '","dice":' + (Math.random() * 1000 ^ salt) + '}';
  Symbol.for(body);
  return h; }`;

test('each field has its readings and only the instructions that made it', { skip }, async () => {
  for (const options of [{ seed: 3 }, { seed: 8, merged: true }]) {
    const { recording } = await run(compile(PROGRAM, options).source([23]), true, undefined, ['--steps']);
    const { records } = recording;
    const all = findSent(records, () => false).others;
    assert.deepEqual(all, [{ to: 'Symbol.for', times: 1 }]);
    const body = follow(records)
      .handed[0].pieces.map((p) => p.text)
      .join('');
    const { handed, odd } = findSent(records, (text) => text === body);
    assert.equal(odd, 0);
    const fields = fieldsFrom(handed);
    assert.deepEqual(
      fields.map((f) => [f.name, [...f.from.keys()]]),
      [
        ['v', []],
        ['fp', ['Date.now']],
        ['dice', ['Math.random']],
      ],
    );
    assert.deepEqual(
      fields.map((f) => f.text),
      Object.values(JSON.parse(body)).map(String),
    );

    const lifted = lift(records, { dispatch: findDispatch(records) });
    const kinds = new Map(lifted.steps.map((s) => [s.pc, s.kind]));
    const [none, hash, dice] = fields.map((f) => instructionsIn(lifted, f.steps).get(1) ?? new Map());
    assert.equal(none.size, 0);
    assert.ok(hash.size > dice.size && dice.size >= 3, `${hash.size} and ${dice.size}`);
    assert.ok(Math.max(...hash.values()) >= 14, 'the loop runs once for each character');
    assert.equal(Math.max(...dice.values()), 1, 'nothing of the loop is in the other field');
    const both = [...hash.keys()].filter((pc) => dice.has(pc));
    assert.equal(both.length, 1, 'only the instruction that puts the two together is in both');
    assert.ok([...hash.keys(), ...dice.keys()].every((pc) => kinds.has(pc)));
    assert.ok(explain(lifted).score.explained > 0);
  }
});

test(
  'each reading is told with the function that asked, also when it is kept and when it is asked twice',
  { skip },
  async () => {
    const source = `const out = (x) => Symbol.for(x);
    function first() { return Infinity; }
    function second() { return Infinity; }
    const a = first();
    const b = second();
    function send() { out('{"a":"' + a + '","b":"' + b + '"}'); }
    send();`;
    const { handed } = findSent(
      (await run(source, true, undefined, ['--steps'])).recording.records,
      (t) => t[0] === '{',
    );
    assert.deepEqual(
      fieldsFrom(handed).map((f) => [f.name, f.reads.map((r) => `${r.name} by ${r.by.name}`)]),
      [
        ['a', ['global.Infinity by first']],
        ['b', ['global.Infinity by second']],
      ],
    );
  },
);
