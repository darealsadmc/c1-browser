// Several views of one buffer: what is written through one of them is read through another.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const memoryVm = (x) => `(function (x) {
  const c = [1, 0, 7, 2, 3, 85, 3, 0, 1, 0, 9, 2, 3, 20, 3, 0, 5];
  const buffer = new ArrayBuffer(16), V = new DataView(buffer), B = new Uint8Array(buffer), r = [x];
  let p = 0;
  for (;;) {
    const o = c[p++];
    if (o === 5) return r[0];
    const a = c[p++];
    switch (o) {
      case 1: r[a] = r[a] + c[p++] | 0; break;
      case 2: B[a] ^= c[p++] + r[0]; break;
      case 3: r[a] = r[a] * 3 + V.getUint8(3) | 0; break;
    }
  }
})(${x})`;
const changedVm = (x) => `(function (x) {
  const list = [1, 7, 2, 0, 1, 9, 1, 4, 1, 5, 3, 0];
  const T = new DataView(new ArrayBuffer(list.length)), B = new Uint8Array(T.buffer);
  list.forEach((v, k) => { B[k] = v; });
  let p = 0, k = x;
  for (;;) {
    const o = T.getUint8(p++), a = T.getUint8(p++);
    switch (o) {
      case 1: k = k * 3 + a | 0; break;
      case 2: B[5] = 60 + (x & 1); break;
      case 3: return k;
    }
  }
})(${x})`;

const read = async (script) => {
  const choice = await chooseVm((await traceOf(script))[0], resultOf);
  const { lifted, explained } = choice.chosen ?? choice.others[0];
  return { state: readingOf(choice).state, ...decompile(lifted, explained) };
};
class Stopped extends Error {}
const stopped = (why) => {
  throw new Stopped(why);
};

test('a write through one view stays when another view reads it', { skip }, async () => {
  const { code, params } = await read(memoryVm(6));
  for (const x of [6, 0, -3, 200]) {
    const buffer = new ArrayBuffer(16);
    // The text of the program says which of its parameters is the DataView.
    const given = params.map(({ name, value }) => {
      if (value === 6) return x;
      return code.includes(`${name}.getUint8(`) ? new DataView(buffer) : new Uint8Array(buffer);
    });
    assert.equal(runInNewContext(`(${code})(...given)`, { given }), runInNewContext(memoryVm(x)), `${x}\n${code}`);
  }
});

test('a program that is changed through a second view is not shown as fixed', { skip }, async () => {
  const { state, code, params } = await read(changedVm(6));
  assert.notEqual(state, 'checked');
  const run = (x) => {
    const given = params.map(({ value }) => (value === 6 ? x : new Uint8Array(12)));
    return runInNewContext(`(${code})(...given)`, { given, stopped });
  };
  for (const x of [6, 0, 8]) assert.equal(run(x), runInNewContext(changedVm(x)), code);
  assert.throws(() => run(7), Stopped, code);
});
