// A VM that decodes its next instructions just before they run. Where its program begins and where its first frame lies
// was given to the script. That says which program it is, so none of it is asked for when instructions are decoded.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { traceOf } from '../src/step-traces.js';
import { vmOf } from './analysis.js';
import { skip } from './hook.js';

const [MULTIPLY, ADD, LEAVE, DECODE] = [2, 3, 4, 9];
const KEY = 1234;
const BODY = [MULTIPLY, 0, 3, ADD, 0, 1, MULTIPLY, 0, 5, ADD, 0, 2];
/** Each part lies behind the instruction that decodes it. */
const program = (parts) => {
  const code = parts.flatMap((part) => [DECODE, 0, 0, 0, KEY, ...part.map(() => 0)]);
  let at = 0;
  for (const part of parts) {
    const to = at + 5;
    code.splice(at + 1, 3, to, code.length, code.length + part.length);
    let k = KEY ^ to;
    for (const word of part) {
      k = (k + 0x9e3779b9) | 0;
      code.push((word ^ k ^ (k >>> 13)) >>> 0);
    }
    at = to + part.length;
  }
  return code;
};
const script = ({ about, x = 5, frame = '0', position = 'this.position', key = 'this.next()' }) => `{
  class VM {
    constructor(code) { this.code = code; this.memory = [0, 0, 0, 0, 0, 0, 0, 0]; this.frame = 0; }
    next() { return this.code[${position}++]; }
    run(about, x) {
      const { memory, code } = this;
      this.frame = ${frame};
      ${position} = about.start;
      memory[this.frame + 1] = x;
      while (true) {
        const r = this.frame + 1;
        switch (this.next()) {
          case ${MULTIPLY}: { const a = this.next(), by = this.next(); memory[r + a] = Math.imul(memory[r + a], by); break; }
          case ${ADD}: { const a = this.next(), by = this.next(); memory[r + a] = memory[r + a] + by | 0; break; }
          case ${LEAVE}: return memory[r + this.next()];
          case ${DECODE}: {
            const to = this.next(), from = this.next(), until = this.next();
            let k = ${key} ^ to;
            for (let i = from; i < until; i++) {
              k = k + 0x9e3779b9 | 0;
              code[to + (i - from)] = (code[i] ^ k ^ k >>> 13) >>> 0;
            }
            break;
          }
        }
      }
    }
  }
  new VM(${JSON.stringify(program([BODY, [...BODY, LEAVE, 0]]))}).run(${about}, ${x});
}`;
/** How many ways the instruction can go that decodes. Three: one that begins, one round, and the end of the loop */
const waysOf = async (form) => {
  const { formulas } = await vmOf((await traceOf(script(form)))[0]);
  const ways = formulas.find(([opcode]) => opcode === DECODE)[1].flatMap(([, ways]) => ways);
  return ways.length;
};

const GIVEN = {
  'where the program begins': { about: '{ start: 0 }' },
  'where its first frame lies': {
    about: '{ start: 0, frame: 2 }',
    frame: 'about.frame',
    position: 'this.memory[this.frame]',
  },
};
for (const [name, form] of Object.entries(GIVEN))
  test(`instructions that are decoded are not asked for: the script was given ${name}`, { skip }, async () => {
    assert.equal(await waysOf(form), 3);
  });

test('instructions that an input decodes are asked for', { skip }, async () => {
  const ways = await waysOf({ about: '{ start: 0 }', key: '(this.next(), x)', x: KEY });
  assert.equal(ways, 2 * BODY.length + 4); // Each word for itself
});
