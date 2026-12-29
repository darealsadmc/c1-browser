// The comparison of two versions of a VM: what carries a name over, and that a wrong one is counted as wrong.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { carriedByFormula, PAIRS, renamed, scoreNames, shapeOf } from '../bench/benchmark/versions.js';

const way = (f, more) => ({ proven: true, conditions: [], effects: [{ target: ['var', 'x'], f }], calls: [], next: ['pc', 2], ends: null, ...more }); // prettier-ignore
const opcode = (...ways) => ({ blocks: new Map([['start', ways]]) });
const explained = (opcodes) => ({ opcodes: new Map(Object.entries(opcodes)) });

test('two formulas are the same under other names, and not with another calculation, constant or variable', () => {
  const add = (a, b, by = 1) => opcode(way(['+', ['var', a], ['cell', ['object', b], ['num', by]]]));
  assert.equal(shapeOf(add('p', 'o1')), shapeOf(add('q', 'o7')));
  assert.notEqual(shapeOf(add('p', 'o1')), shapeOf(add('p', 'o1', 2)));
  assert.notEqual(shapeOf(add('p', 'o1')), shapeOf(add('x', 'o1')));
  assert.notEqual(shapeOf(opcode(way(['num', '1']))), shapeOf(opcode(way(['num', 1]))));
  assert.equal(shapeOf(opcode(way(['num', 1], { proven: false }))), undefined);
});

test('what is there twice is not carried, and constants may differ when nothing else fits', () => {
  const [one, two] = [opcode(way(['num', 1])), opcode(way(['op', 1]))];
  assert.deepEqual([...carriedByFormula(explained({ 1: one, 2: two }), explained({ 8: two, 9: one }))], [['8', '2'], ['9', '1']]); // prettier-ignore
  assert.deepEqual([...carriedByFormula(explained({ 1: two, 2: two }), explained({ 8: two }))], []);
  assert.deepEqual([...carriedByFormula(explained({ 1: one }), explained({ 8: opcode(way(['num', 5])) }))], [['8', '1']]); // prettier-ignore
});

test('a name at the wrong opcode is wrong, and one that is missing is not known', () => {
  const layer = (...names) => ({ instructions: new Map(names.map((name, number) => [number, { number, name }])) });
  const a = { layer: layer('ADD', 'MOVE', 'JUMP'), explained: explained({ 0: null, 1: null, 2: null }) };
  const b = {
    layer: layer('MOVE', 'ADD', 'JUMP', 'NEW'),
    explained: explained({ 0: null, 1: null, 2: null, 3: null }),
  };
  const pairs = new Map([['0', '1'], ['1', '1'], ['3', '0']]); // prettier-ignore
  assert.deepEqual(scoreNames(pairs, a, b), { all: 3, right: 1, wrong: 2, unknown: 1 });
});

test('the second version does the same under other names', () => {
  for (const [name, load] of PAIRS) {
    if (/^(virtualizer|blind)/.test(name)) continue; // Their versions are samples and not made here.
    const [a, b] = load().versions.map(({ source }) => source);
    assert.notEqual(a, b, name);
    const run = (source) => vm.runInNewContext(source);
    assert.deepEqual(JSON.stringify(run(b)), JSON.stringify(run(a)), name);
  }
  assert.doesNotMatch(renamed('var abc = 1; function def(ghi) { return ghi + abc; } def(2)'), /abc|def|ghi/);
});
