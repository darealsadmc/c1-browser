// The question for the core is written into bytes that grow. Whatever comes next can be what they grow for.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Writer } from '../src/core.js';

const FULL = 1 << 16; // Where they grow for the first time
const WRITES = {
  float: [(to) => to.float(2.5), (view, at) => view.getFloat64(at, true) === 2.5],
  number: [(to) => to.number(7), (view, at) => view.getUint32(at, true) === 7],
  text: [(to) => to.text('ab'), (view, at) => view.getUint32(at, true) === 2 && view.getUint16(at + 6, true) === 98],
  constant: [(to) => to.constant(0.5), (view, at) => view.getFloat64(at + 1, true) === 0.5],
  bytes: [(to) => to.bytes(new Uint8Array([9])), (view, at) => view.getUint8(at + 4) === 9],
};

for (const [name, [write, isThere]] of Object.entries(WRITES))
  test(`${name} at each place around the end of the bytes`, () => {
    for (let before = FULL - 20; before <= FULL; before++) {
      const to = new Writer();
      to.bytes(new Uint8Array(before - 4));
      write(to);
      const all = to.all();
      assert.ok(isThere(new DataView(all.buffer, all.byteOffset, all.length), before), `behind ${before} bytes`);
    }
  });
