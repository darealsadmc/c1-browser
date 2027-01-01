// VMs whose program is a list of lists, `[opcode, a, b]`, and instructions with loops that depend on the memory.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { traceOf } from '../src/step-traces.js';
import { isRecorded, programOf, vmOf } from './analysis.js';
import { skip } from './hook.js';

// sum = 0; for (n = text.length - 1; n >= 0; n--) sum = (sum * 31 + text.charCodeAt(n)) % 65521
const PROGRAM = [
  ['push', 0], ['set', 'sum'], ['get', 'text'], ['field', 'length'], ['push', 1], ['minus'], ['set', 'n'],
  ['get', 'n'], ['push', 0], ['less'], ['jumpIf', 26],
  ['get', 'sum'], ['push', 31], ['times'],
  ['get', 'text'], ['push', 'charCodeAt'], ['get', 'n'], ['call', 1], ['plus'], ['push', 65521], ['rest'], ['set', 'sum'],
  ['get', 'n'], ['push', 1], ['minus'], ['again', 6],
  ['drop'], ['get', 'sum'], ['end'],
]; // prettier-ignore
const NAMES = [...new Set(PROGRAM.map(([name]) => name))];
const program = JSON.stringify(PROGRAM.map(([name, ...rest]) => [NAMES.indexOf(name), ...rest]));
const at = (name) => NAMES.indexOf(name);

const source = (text) => `(function (code, scope) {
  function get(s, name) { while (s) { if (Object.hasOwn(s, name)) return s[name]; s = s.up; } }
  function set(s, name, v) { let c = s; while (c) { if (Object.hasOwn(c, name)) { c[name] = v; return; } c = c.up; } s[name] = v; }
  const p = [];
  let i = 0;
  while (i < code.length) {
    const one = code[i], a = one[1];
    switch (one[0]) {
      case ${at('push')}: p.push(a); break;
      case ${at('get')}: p.push(get(scope, a)); break;
      case ${at('set')}: set(scope, a, p.pop()); break;
      case ${at('field')}: { const o = p.pop(); p.push(o[a]); break; }
      case ${at('minus')}: { const y = p.pop(), x = p.pop(); p.push(x - y); break; }
      case ${at('plus')}: { const y = p.pop(), x = p.pop(); p.push(x + y); break; }
      case ${at('times')}: { const y = p.pop(), x = p.pop(); p.push(x * y); break; }
      case ${at('rest')}: { const y = p.pop(), x = p.pop(); p.push(x % y); break; }
      case ${at('less')}: { const y = p.pop(), x = p.pop(); p.push(x < y); break; }
      case ${at('jumpIf')}: if (p.pop()) { i = a; continue; } break;
      case ${at('again')}: i = a; continue;
      case ${at('drop')}: p.pop(); break;
      case ${at('call')}: {
        let n = a; const z = Array(n);
        while (n > 0) z[--n] = p.pop();
        const name = p.pop(), o = p.pop();
        p.push(o[name].apply(o, z)); break;
      }
      case ${at('end')}: return p.pop();
    }
    i++;
  }
})(${program}, { n: 0, up: { sum: 0, up: { text: ${JSON.stringify(text)} } } })`;

const answer = (text) => {
  let sum = 0;
  for (let n = text.length - 1; n >= 0; n--) sum = (sum * 31 + text.charCodeAt(n)) % 65521;
  return sum;
};

test('a program of lists is read with its operands, scopes and calls', { skip }, async () => {
  const [records] = await traceOf(source('c1 browser'));
  const found = await vmOf(records);
  assert.ok(isRecorded(found), found.reading.why.join('; '));
  const { opcodes, explained, steps, stepsExplained } = found.about.score;
  assert.deepEqual([explained, stepsExplained], [opcodes, steps]);
  const { code, leftOut } = programOf(found);
  assert.doesNotMatch(code, /op\d|o#|Symbol\(|result\d/, 'every operand and object has its value or name');
  assert.match(code, /% 65521/);
  assert.match(code, /charCodeAt/);
  assert.ok(leftOut.every(({ text, pcs }) => text && pcs.length));
  // It looks for the scope of a variable in a loop, so it finds one that is in another scope as well.
  const reading = found.reading;
  assert.equal(reading.state, 'checked', reading.why.join('; '));
  assert.match(code, /hasOwn/);
  // The stack is empty at `drop`, which takes nothing from it.
  assert.ok(found.rows(1).find((r) => r.opcode === String(at('drop'))).explained);
});

test('it gives the right answer for texts that nobody recorded', { skip }, async () => {
  const [records] = await traceOf(source('c1 browser'));
  const found = await vmOf(records);
  const { code, params } = programOf(found);
  const stop = (why) => assert.fail(`stopped: ${why}`);
  assert.equal(params.length, 1, 'only the innermost scope is left, the stack became variables');
  const vm = new Function('stopped', 'unexplained', `return (${code})`)(stop, stop);
  for (const text of ['a', 'another text', 'é…', 'c1 browser']) {
    assert.equal(vm({ n: 0, up: { sum: 0, up: { text } } }), answer(text), text);
  }
  const [text, long] = ['hello', 'abcdefgh'.repeat(40)];
  assert.equal(vm({ n: 0, up: { sum: 0, up: { text: long } } }), answer(long));
  assert.equal(vm({ n: 0, sum: 0, text }), answer(text), 'all in one scope');
  assert.equal(vm({ up: { sum: 0, n: 0, up: { text } } }), answer(text), 'n further out');
  assert.equal(vm({ n: 0, text, up: { sum: 0, up: { text: 'other' } } }), answer(text), 'the inner text');
  assert.throws(() => vm({ n: 0, up: { sum: 0, up: {} } }), /stopped/, 'no text anywhere');
});

// Registers and handlers in one list, and an instruction that swaps two handlers.
const SWAP = `(function (a, b) {
  const m = [a, b, 0, 0], code = [6, 4, 5, 4, 0, 1, 5, 2, 0, 7, 0, 0, 5, 2, 0, 8, 0, 0];
  let i = 0;
  m[4] = () => { const x = code[i++], y = code[i++]; m[x] = m[x] + m[y] * 3; };
  m[5] = () => { const x = code[i++], y = code[i++]; m[x] = m[x] ^ m[y]; };
  m[6] = () => { const x = code[i++], y = code[i++], t = m[x]; m[x] = m[y]; m[y] = t; };
  m[7] = () => { i++; i++; m[3] = 1; };
  m[8] = () => { i++; i++; m[2] = m[0] + m[1]; m[3] = 2; };
  while (m[3] !== 2) m[code[i++]]();
  return m[2];
})(12, 5)`;

test('an instruction that swaps two handlers says so', { skip }, async () => {
  const [records] = await traceOf(SWAP);
  const found = await vmOf(records);
  const [{ does }] = found.rows(1).filter((r) => r.pc === 0);
  assert.match(does, /\[(\w+), (\w+)\] = \[\2, \1\];/);
});
