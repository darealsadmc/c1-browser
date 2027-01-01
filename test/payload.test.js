// A payload that a VM made, back to the readings and to the instructions, with the answer known in advance.
import assert from 'node:assert/strict';
import test from 'node:test';
import { compile } from '../bench/compile.js';
import { explain } from '../src/explain.js';
import { extract } from '../src/extract.js';
import { findDispatch, lift } from '../src/lift.js';
import { fieldsFrom, findSent, instructionsIn } from '../src/payload.js';
import { rebuild } from '../src/rebuild.js';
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
    const { records } = (await run(source, true, undefined, ['--steps'])).recording;
    // No variable of the test program is a reading of the browser. Infinity stands in for one and gets its name.
    for (const { kind, fields } of records)
      if (kind === 'FunctionCode') fields.value = fields.value.replaceAll('"Infinity"', '"innerWidth"');
    const { handed } = findSent(records, (t) => t[0] === '{');
    assert.deepEqual(
      fieldsFrom(handed).map((f) => [f.name, f.reads.map((r) => `${r.name} by ${r.by.name}`)]),
      [
        ['a', ['global.innerWidth by first']],
        ['b', ['global.innerWidth by second']],
      ],
    );
  },
);

// The test program has one function that is called as a way out is: the one behind `x.__proto__ = `.
test('a request that is written in the script is found, without any reading', { skip }, async () => {
  const source = `const out = { go: Object.getOwnPropertyDescriptor(Object.prototype, '__proto__').set };
    '/list?q=1'.indexOf('q=1');
    out.go('/e?q=1');
    out.go('/made?t=' + Date.now());
    const kind = Math.random() < 2 ? String(Math.random()).slice(0, 1) : '';
    out.go('0');
    out.go(kind);`;
  const { records } = (await run(source, true, undefined, ['--steps'])).recording;
  const sent = (text) => (t) => t === text;
  const { handed } = findSent(records, sent('/e?q=1'));
  assert.deepEqual([handed.to, fieldsFrom(handed).map((f) => [f.name, f.text, f.from.size])], ['set __proto__', [['q', '1', 0]]]); // prettier-ignore
  const { code, inputs, isRight } = extract(records, sent('/e?q=1'));
  assert.ok(isRight && !inputs.length && code.includes('/e?q=1'), code);
  assert.equal(rebuild(records, sent('/e?q=1')).fields[0].state, 'constant');
  for (const only of ['/list?q=1', 'q=1']) {
    const missed = findSent(records, sent(only));
    assert.equal(missed.handed, undefined, `${only} never left the script`);
    assert.equal(extract(records, sent(only)), null);
  }
  const made = findSent(records, sent('0')).handed;
  assert.deepEqual([...made.pieces[0].from.keys()], ['Math.random'], 'the one with a reading says more');
  assert.equal(extract(records, sent('0')).inputs.length, 1);
});
