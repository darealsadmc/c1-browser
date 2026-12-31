// A list whose entries a built-in function moves before they are read. The program begins with the list as the script
// had it, and gives the same as the script for other lists.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { peeled } from '../src/peel.js';
import { skip } from './hook.js';
import { answer, KINDS, read, runs } from './one-instruction.js';

const RECORDED = [[5, 12, 7, 30], 6, 11];
const OTHERS = [
  [[1, 2, 3, 9], 2, 0],
  [[4, 4, 1, 0, 2, 9], 0, 1],
];
const FORMS = {
  'the last behind shift()': 'x.shift(); r[t] = x.at(-1);',
  'the first behind shift()': 'x.shift(); r[t] = x[0];',
  'the first before and behind shift()': 'const n = x[0]; x.shift(); r[t] = n * 100 + x[0];',
  'the first behind unshift()': 'x.unshift(y); r[t] = x[1];',
  'the first behind reverse()': 'x.reverse(); r[t] = x[0];',
  'one behind splice()': 'x.splice(1, 1); r[t] = x[1];',
  'one behind splice() that puts one in': 'x.splice(1, 0, y); r[t] = x[2];',
  'the last behind unshift()': 'x.unshift(y); r[t] = x.at(-1);',
  'two behind unshift()': 'x.unshift(y); r[t] = x.at(-1) + x[2];',
  'the first behind unshift() or pop()': 'if (y < x[1]) x.unshift(x[1]); else x.pop(); r[t] = x[0];',
  'one that is asked for before unshift()': 'if (x[1] > 0) x.unshift(5); r[t] = x.length;',
  'one that is read before unshift() and behind it': 'const n = x[1]; x.unshift(n + y); r[t] = x[1] * 50 + n;',
  'the last behind push() and splice()': 'x.push(y); x.splice(2, 0, 1); r[t] = x.at(-1);',
  'one that filter() looks at between push() and unshift()':
    'x.push(x.length); const q = x.filter((v) => v > x[1]); x.unshift(x[1] + 1); r[t] = q.length;',
  // #553: an entry that was taken off, and another one that lies in its place since
  'one that filter() finds behind pop() and unshift()':
    'x.pop(); x.unshift(1); const q = x.filter((v) => v > 2); x.pop(); r[t] = q.length * y;',
  'the last behind pop(), unshift() and pop()':
    'x.pop(); x.unshift(y); x.pop(); const q = [...x, 1]; r[t] = q[0] * q.length;',
  'the first behind sort()': 'x.sort((a, b) => a - b); r[t] = x[1];',
};
// C1 says itself that it does not know these.
const GAPS = new Set([
  'the first before and behind shift()',
  'one that is read before unshift() and behind it',
  'the first behind sort()',
  'the last behind push() and splice()',
]);
// The list that the program begins with: what of it stands in the lines before the call.
function beginOf({ made, lifted }) {
  const { lines } = peeled(made, lifted.globals);
  const names = [...new Set(lines.join('\n').match(/^const (o\d+) = \[/gm) ?? [])].map((l) => l.split(' ')[1]);
  return JSON.parse(vm.runInNewContext(`${lines.join('\n')}\nJSON.stringify([${names}])`));
}
for (const [name, body] of Object.entries(FORMS))
  for (const [kind, scriptOf] of Object.entries(KINDS))
    test(`a list that moved, ${kind}: ${name}`, { skip, todo: GAPS.has(name) }, async () => {
      const source = scriptOf(body, '');
      const found = await read(source, RECORDED);
      assert.equal(found.state, 'checked');
      const [list] = beginOf(found);
      // An entry that nobody read is not known, and none may be told that was not there.
      assert.ok(list.length <= RECORDED[0].length, JSON.stringify(list));
      for (const [n, v] of list.entries()) if (v !== null) assert.equal(v, RECORDED[0][n], JSON.stringify(list));
      for (const inputs of [RECORDED, ...OTHERS])
        assert.equal(runs(found, inputs, RECORDED), answer(source, inputs), JSON.stringify(inputs));
    });
