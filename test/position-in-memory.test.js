// VMs that keep the address of the next instruction in their memory, `code[memory[frame]++]`. Without a jump nothing
// else is ever written there, so it looks like an entry that is decoded where it lies.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { traceOf } from '../src/step-traces.js';
import { programOf, vmOf } from './analysis.js';
import { skip } from './hook.js';

const [MULTIPLY, ADD, LEAVE] = [2, 3, 4];
const PROGRAM = [MULTIPLY, 0, 3, ADD, 0, 1, MULTIPLY, 0, 5, ADD, 0, 2, MULTIPLY, 0, 7, ADD, 0, 4, LEAVE, 0];
const expected = (x) => ((x * 3 + 1) * 5 + 2) * 7 + 4;
const script = (
  x,
  { frame = 0, position = 'memory[this.frame]', next = `${position}++`, memory = '[0, 0, 0, 0, 0, 0, 0, 0]' },
) => `
  class VM {
    constructor(code) { this.code = code; this.memory = ${memory}; this.frame = ${frame}; }
    next() { const { memory } = this; return this.code[${next}]; }
    run(x) {
      const { memory } = this, r = this.frame + 2;
      memory[r] = x;
      while (true) switch (this.next()) {
        case ${MULTIPLY}: { const a = this.next(), by = this.next(); memory[r + a] = Math.imul(memory[r + a], by); break; }
        case ${ADD}: { const a = this.next(), by = this.next(); memory[r + a] = memory[r + a] + by | 0; break; }
        case ${LEAVE}: return memory[r + this.next()];
      }
    }
  }
  new VM([${PROGRAM}]).run(${x});`;
const FORMS = {
  'at the beginning of a frame': {},
  'in a frame that begins later': { frame: 3 },
  'behind the beginning of a frame': { position: 'memory[this.frame + 1]' },
  'counted up before it is read': { next: '++memory[this.frame] - 1' },
  'in a typed array': { memory: 'new Int32Array(8)' },
};
for (const [name, form] of Object.entries(FORMS))
  test(`a position that lies in memory: ${name}`, { skip }, async () => {
    const found = await vmOf((await traceOf(script(5, form)))[0]);
    assert.match(found.reading.state, /^(checked|assumed|fits)$/, JSON.stringify(found.reading));
    assert.equal(found.reading.detail, String(expected(5)));
    assert.match(programOf(found).code, /imul\([^,]+, 3\)[^]*, 5\)[^]*, 7\)/);
  });
