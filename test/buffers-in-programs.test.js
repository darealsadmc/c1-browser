// A program whose lists show the same bytes, as a script that runs by itself: one buffer, and its lists on it. That
// script gives what the recorded one gives, and the core calls it neither wrong nor different.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { runInNewContext } from 'node:vm';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { vmOf } from './analysis.js';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';
import { KINDS } from './one-instruction.js';

const skip = noHook || noCore;
const TWO = 'const words = new Uint32Array(2), bytes = new Uint8Array(words.buffer);';
const WRITES = 'words[0] = y * 259; r[t] = bytes[1];';
// What the script does before its VM, one instruction of that, and what the script has to say. \n in `own` would move
// the places that the trace names, so each is one line.
const CASES = {
  'nothing in it': [TWO, WRITES, /Uint32Array\(b1\)/],
  'bytes that were there before': [
    `${TWO} words[0] = 0x04030201; words[1] = 7; bytes[6] = 9;`,
    "r[t] = bytes[2] + ',' + words[1]; words[0] = y * 259; r[t] += ',' + bytes[1] + ',' + bytes[6];",
    /new ArrayBuffer\(8\)/,
  ],
  'a byte that is read first when it was written through the other list': [
    `${TWO} words[0] = 77;`,
    "const old = words[0]; words[0] = y * 259; r[t] = old + ',' + bytes[1] + ',' + bytes[0];",
    /new ArrayBuffer\(8\)/,
  ],
  'lists that begin in the middle, one with a length': [
    'const all = new ArrayBuffer(12), words = new Uint32Array(all, 4, 1), bytes = new Uint8Array(all, 2);',
    "words[0] = y * 70000; bytes[0] = x; r[t] = bytes[2] + ',' + bytes[4] + ',' + bytes[0] + ',' + bytes.length;",
    /new ArrayBuffer\(12\)[^]*Uint32Array\(b1, 4, 1\)[^]*Uint8Array\(b1, 2\)/,
  ],
  'a part of a list': [
    'const all = new Uint16Array([5, 6, 7, 8]), part = all.subarray(1), bytes = new Uint8Array(all.buffer);',
    "part[1] = y * 300; r[t] = all[2] + ',' + bytes[5] + ',' + part.length + ',' + all.length;",
    /Uint16Array\(b1, 2, 3\)/,
  ],
  'a DataView in both orders of bytes': [
    'const view = new DataView(new ArrayBuffer(8), 2), bytes = new Uint8Array(view.buffer);',
    "view.setUint16(1, y * 259, true); r[t] = bytes[3] + ',' + view.getUint16(1, false);",
    /new DataView\(b1, 2\)/,
  ],
  'nothing but a DataView': [
    'const view = new DataView(new ArrayBuffer(8));',
    'view.setFloat32(4, y / 3); r[t] = view.getUint8(5);',
    /new DataView\(b1\)/,
  ],
  'numbers with a point and with a sign': [
    'const reals = new Float64Array(1), low = new Int8Array(reals.buffer); reals[0] = -2.5;',
    "const old = low[7]; reals[0] = y / 7; r[t] = old + ',' + low[3] + ',' + low[6];",
    /new Float64Array\(b1\)[^]*new Int8Array\(b1\)|new Int8Array\(b1\)[^]*new Float64Array\(b1\)/,
  ],
  'the buffer itself': [
    TWO,
    'words[1] = y * 259; bytes[0] = 1; r[t] = new Uint8Array(words.buffer)[5];',
    /new ArrayBuffer\(8\)/,
  ],
};
const shown = (v) => inspect(v, { depth: 5 });
async function read(source) {
  const [records] = await traceOf(source);
  const found = await vmOf(records, { which: 1, runScript: resultOf });
  const text = found.script(1).source;
  const { state, why } = found.reading;
  return { text, state, why: `${state}: ${why.join('; ')}\n${text}` };
}
for (const [name, [own, body, says]] of Object.entries(CASES))
  for (const kind of Object.keys(KINDS))
    test(`a program with ${name}, ${kind}`, { skip }, async () => {
      const source = `${KINDS[kind](body, own)}([5, 12, 7, 30], 6, 11)`;
      const { text, state, why } = await read(source);
      assert.equal(shown(runInNewContext(text)), shown(runInNewContext(source)), why);
      assert.match(text, says);
      assert.match(state, /^(checked|fits)$/, why);
    });

const DATA = `${TWO} const view = new DataView(words.buffer);`;
// The VM gives back the list `words`. What lies there in the end has to go by bytes, or right code is called wrong.
for (const [name, own, body] of [
  ['through another one', TWO, 'words[0] = y * 259; bytes[1] = 7; words[1] = y * 3; r[t] = 1;'],
  [
    'through another one after it was read',
    `${TWO} words[0] = 0x04030201;`,
    'const old = words[0] + words[1]; bytes[1] = 7; r[t] = old;',
  ],
  ['through a DataView', DATA, 'words[0] = y; words[1] = 5; view.setUint8(1, 7); r[t] = 1;'],
])
  test(`a list whose bytes were changed ${name} is given back`, { skip }, async () => {
    const vm = KINDS.switch(body, own).replace('return r[c[p++]]', 'return words');
    const { text, state, why } = await read(`${vm}([5, 12, 7, 30], 6, 11)`);
    assert.equal(shown(runInNewContext(text)), shown(runInNewContext(`${vm}([5, 12, 7, 30], 6, 11)`)), why);
    assert.match(state, /^(checked|fits|open)$/, why);
  });
test('how long a buffer is that nobody saw is said, and not made up', { skip }, async () => {
  const own = 'const bytes = new Uint8Array([1, 2, 3, 4]), words = new Uint16Array(bytes.buffer);';
  const { text, state, why } = await read(
    `${KINDS.switch('words[0] = y * 259; r[t] = bytes.join();', own)}([5], 6, 11)`,
  );
  assert.match(text, /new ArrayBuffer\(\d+\); \/\/ Or longer: nobody saw how long it is/);
  assert.doesNotMatch(state, /^(checked|wrong|differs)$/, why);
});
test('a list alone has no buffer', { skip }, async () => {
  const own = 'const bytes = new Uint8Array(8);';
  const { text, why } = await read(`${KINDS.switch('bytes[3] = y; r[t] = bytes[3] + bytes[4];', own)}([5], 6, 11)`);
  assert.doesNotMatch(text, /ArrayBuffer/, why);
});
// For another input these bytes are still 0 when they are read.
for (const [name, own, body] of [
  ['another list wrote', TWO, 'r[t] = n++ ? bytes[1] : 0; words[y & 1] = 5000;'],
  ['another list wrote in the same instruction', TWO, 'words[y & 1] = 5000; r[t] = bytes[1];'],
  ['a DataView wrote', DATA, 'r[t] = n++ ? bytes[1] : 0; view.setUint8(1 + (y & 1), 19);'],
])
  test(`a byte that ${name} before it was read was not there from the beginning`, { skip }, async () => {
    const { text, state, why } = await read(`${KINDS.switch(body, `${own} let n = 0;`)}([5], 6, 11)`);
    assert.doesNotMatch(text, /\[1\] = 19;/);
    assert.match(state, /^(checked|fits)$/, why);
  });
test('a byte that was read in front of the first write was there from the beginning', { skip }, async () => {
  const body = "words[1] = y; const old = bytes[2]; words[0] = y * 259; r[t] = old + ',' + bytes[1];";
  const source = `${KINDS.switch(body, `${TWO} words[0] = 0x04030201;`)}([5], 6, 11)`;
  const { text, why } = await read(source);
  assert.equal(shown(runInNewContext(text)), shown(runInNewContext(source)), why);
  assert.match(text, /\[2\] = 3;/);
});
test('what a DataView only read is still what was there from the beginning', { skip }, async () => {
  const own = `${DATA} words[0] = 0x04030201; let n = 0;`;
  const { text } = await read(`${KINDS.switch('r[t] = n++ ? bytes[2] : view.getUint8(0);', own)}([5], 6, 11)`);
  assert.match(text, /\[2\] = 3;/);
});
test('what two lists show is written once', { skip }, async () => {
  const body = "const old = words[0] + ',' + bytes[1]; words[0] = y * 259; r[t] = old + ',' + bytes[1];";
  const { text } = await read(`${KINDS.switch(body, `${TWO} words[0] = 0x04030201;`)}([5], 6, 11)`);
  assert.equal(text.match(/^o\d+s\[\d+\] = \d+;$/gm)?.length, 1, text);
});
test('a typed array made of a list does not show that list', { skip }, async () => {
  const own = 'const list = [1, 2, 3, 4], bytes = new Uint8Array(list);';
  const source = `${KINDS.switch("list[1] = y; r[t] = bytes[1] + ',' + list[1];", own)}([5], 6, 11)`;
  const { text, state, why } = await read(source);
  assert.equal(shown(runInNewContext(text)), shown(runInNewContext(source)), why);
  assert.doesNotMatch(text, /ArrayBuffer/);
  assert.match(state, /^(checked|fits)$/, why);
});
