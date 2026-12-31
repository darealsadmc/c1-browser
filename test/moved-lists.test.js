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
  [[9, 8, 7, 6], 5, 3],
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
  'only what was read before shift()': 'const n = x[0]; x.shift(); r[t] = n + y;',
  'one before, between and behind two shift()':
    'const a = x[0]; x.shift(); const b = x[0]; x.shift(); r[t] = a + "," + b + "," + x[0];',
  'one between reverse() and reverse()': 'x.reverse(); const b = x[0]; x.reverse(); r[t] = b + "," + x[0] + "," + x;',
  'what is written in front of reverse()': 'const a = x[1]; x[1] = y; x.reverse(); r[t] = x[0] + "," + x[2] + "," + a;',
  'what is written behind reverse()':
    'const a = x[1]; x.reverse(); x[0] = a; r[t] = x[0] + "," + x[1] + "," + x.join();',
  'the length before and behind shift()': 'const n = x.length; x.shift(); r[t] = n * 10 + x.length;',
  'the first put at the end': 'const a = x[0]; x.shift(); x.push(a); r[t] = x.join();',
  'pop() and push() behind shift()':
    'const a = x[0]; x.shift(); const b = x.pop(); x.push(a); r[t] = b + "," + x.join();',
  'a question about both': 'const a = x[0]; x.shift(); if (x[0] > a) r[t] = "up"; else r[t] = "down";',
  'one that the input picks': 'const a = x[y & 1]; x.reverse(); r[t] = a + "," + x[y & 1];',
  'one before and behind fill()': 'const a = x[0]; x.fill(y); r[t] = a + "," + x[0];',
  'a field before and behind assign()':
    'const o = { k: y }, a = o.k; Object.assign(o, { k: 7 }); r[t] = a + "," + o.k + "," + x[0];',
  'one before and behind sort()': 'const n = x[0]; x.sort((a, b) => b - a); r[t] = n + "," + x[0] + "," + x.join();',
  'the first two behind push() and sort()': 'x.push(y); x.sort((a, b) => a - b); r[t] = x[0] + "," + x[1];',
  'the first behind sort()': 'x.sort((a, b) => a - b); r[t] = x[1];',
  // #560: a formula speaks of what was there when the instruction began, and these were read behind the call
  'an entry from before splice()': 'const n = x[2]; x.splice(2, 1, 5); r[t] = n;',
  'an entry from before and behind splice()': 'const n = x[2]; x.splice(2, 1, y); r[t] = n * 10 + x[2];',
  'one that was written before splice()': 'x[2] = y; x.splice(2, 1, y + 1); r[t] = x[2] * x[1];',
  'the last, written before splice()':
    'x[3] = x[1]; x.splice(2, 1, y); x.push(x.at(-1)); r[t] = x.length * x[2] + x[x.length - 1];',
  'the last, written before sort()': 'x[3] = y; x.sort(); r[t] = x[x.length - 1];',
  'the last, written before reverse()': 'x[3] = y; x.reverse(); r[t] = x[x.length - 4];',
  'one at a place that comes in': 'const k = y & 3; x[3] = y; x.reverse(); r[t] = x[k];',
  'one between two calls': 'x.reverse(); const n = x[0]; x.sort(); r[t] = n * 100 + x[1];',
  'one between two calls and a write':
    'x[0] = y; x.fill(y + 1, 1, 3); const n = x[y & 1]; x[2] = 4; x.reverse(); r[t] = n * 100 + x[1];',
  'a question about what a call moved': 'if (x.reverse()[0] > 9) { x[1] = y; } r[t] = x[1];',
};
// Questions stand in front of all that an instruction does. One about a list that a call moved is asked behind it.
const QUESTIONS = {
  'behind unshift': 'x.unshift(y); if (x[2] === y) r[t] = "a"; else r[t] = "b" + x[2];',
  'behind unshift, and one that ends it': 'x.unshift(y); if (x[2] > y) x.unshift(3); else x.pop(); r[t] = x.join();',
  'behind splice': 'x.splice(1, 1); r[t] = x[1] > y ? x.length : "n";',
  'before splice': 'if (x[0] > y) x.splice(2, 1, 5); r[t] = x.join() + ("b" in { a: 1 });',
  'before splice, and behind it':
    'let n = 0; if (x[0] > y) n = 1; x.splice(0, 1, y + 1); if (x[0] > y) n += 2; r[t] = n + x.join();',
  'behind shift': 'x.shift(); if (x[0] > y) x.push(1); r[t] = x.join();',
  'before and behind shift': 'const a = x[0] > y; x.shift(); const b = x[0] > y; r[t] = a ? (b ? 1 : 2) : b ? 3 : 4;',
  'behind pop': 'const a = x.pop(); if (x[x.length - 1] > a) r[t] = "up"; else r[t] = "down" + x.length;',
  'behind sort': 'x.sort((a, b) => a - b); if (x[0] < y) r[t] = x[0]; else r[t] = "none" + x.join();',
  'before sort': 'const f = x[0]; x.sort((a, b) => a - b); if (f === x[0]) r[t] = "first"; else r[t] = f + "," + x[0];',
  'behind reverse, twice': 'x.reverse(); if (x[0] > y) x.reverse(); if (x[0] > y) r[t] = "x"; else r[t] = x.join();',
  'one question, twice':
    'let n = 0; if (x[0] > y) n++; x.unshift(y + 1); if (x[0] > y) n += 10; if (x[1] > y) n += 100; r[t] = n;',
  'a write behind the read': 'x.unshift(y); if (x[1] > y) x[1] = 0; r[t] = x.join();',
  'a write before the read': 'x.unshift(y); x[2] = 3; if (x[1] > y) x[1] = x[2]; r[t] = x.join();',
  'a write between two reads': 'x.unshift(y); const a = x[1]; x[1] = y; if (a > x[2]) r[t] = a; else r[t] = x.join();',
  'between two calls': 'x.shift(); if (x[0] > y) r[t] = 1; else r[t] = 2; x.shift(); r[t] += x.join();',
  'behind both': 'x.shift(); x.push(y); if (x[1] > y) r[t] = x[1]; else r[t] = x.join();',
  'the length': 'x.shift(); if (x.length > y) r[t] = 1; else r[t] = x.length;',
  'in a loop':
    'let n = 0; while (x.length && n < 3) { const a = x.shift(); if (x[0] > a) n += 10; n++; } r[t] = n + x.join();',
  'another list': 'const o = [y, 1, 2]; o.reverse(); if (o[2] > x[0]) x.shift(); r[t] = o.join() + x.join();',
  fill: 'x.fill(y, 1, 2); if (x[1] === y) r[t] = x[0]; else r[t] = "short";',
  copyWithin: 'x.copyWithin(0, 1); if (x[0] > y) r[t] = x[0]; else r[t] = x.join();',
  assign: 'const o = { k: x[0] }; Object.assign(o, { k: y }); if (o.k > x[1]) r[t] = 1; else r[t] = o.k;',
  'an index that is read behind it': 'x.unshift(1); if (x[x[0]] > y) r[t] = x[x[0]]; else r[t] = "no";',
  'looked at between two calls': 'x.shift(); const b = x.slice(1); x.unshift(y); r[t] = b[0] + x.join();',
  'looked at before reverse()': 'const f = x.join(); x.reverse(); r[t] = f + x.join();',
  'looked at behind shift()': 'x.shift(); if (x.includes(12)) x.shift(); r[t] = x.join();',
};
// Which entry is the last one depends on how long the list was, also behind a write that made it longer (#570).
const ENDS = {
  'at() behind shift() and a write': 'x.shift(); x[3] = x.length; r[t] = x.at(-1) + x.indexOf(5);',
  'length - 1 behind shift() and a write': 'x.shift(); x[3] = y; r[t] = x[x.length - 1] + x[0];',
  'pop() behind shift() and a write': 'x.shift(); x[3] = y; r[t] = x.pop() + "," + x.length;',
  'slice() behind shift() and a write': 'x.shift(); x[3] = y; r[t] = x.slice(-1)[0] + x[0];',
  'lastIndexOf() behind shift() and a write': 'x.shift(); x[3] = y; r[t] = x.lastIndexOf(y) + x.length;',
  'the last two behind shift() and a write': 'x.shift(); x[2] = y; r[t] = x.at(-1) + "," + x.at(-2);',
  'at() behind a write': 'x[4] = y; r[t] = x.at(-1) + "," + x.length;',
  'pop() behind a write': 'x[3] = y; r[t] = x.pop() + "," + x.join();',
  'a write to the last behind splice()': 'x.splice(1, 1); x[2] = y; x[x.length - 1] += 1; r[t] = x.join();',
  'at() behind sort() and a write': 'x.sort(); x[0] = y; r[t] = x[y & 1] + "," + x.at(-1);',
  'an entry behind shift() and push()': 'x.shift(); x.push(y); r[t] = x.at(-1) + x[3];',
  'the length behind shift() and push()': 'x.shift(); x.push(y); if (x.length > 4) r[t] = 1; else r[t] = x.length;',
  'an entry behind unshift() and pop()': 'x.unshift(y); const a = x.pop(); r[t] = a + "," + x[4];',
};
// The list that the program begins with: what of it stands in the lines before the call.
function beginOf({ made, lifted }) {
  const { lines } = peeled(made, lifted.globals);
  const names = [...new Set(lines.join('\n').match(/^const (o\d+) = \[/gm) ?? [])].map((l) => l.split(' ')[1]);
  return JSON.parse(vm.runInNewContext(`${lines.join('\n')}\nJSON.stringify([${names}])`));
}
for (const [name, body] of Object.entries(FORMS))
  for (const [kind, scriptOf] of Object.entries(KINDS))
    test(`a list that moved, ${kind}: ${name}`, { skip }, async () => {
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
const MORE = [
  [[8], 7, 9],
  [[], 3, 1],
  [[-3, 40, 6, 6], 12, 5],
  [[6, 5, 12, 7], 6, 6],
  [[2, 2, 2, 2, 2], 2, 2],
];
for (const [name, body] of Object.entries({ ...QUESTIONS, ...ENDS }))
  for (const [kind, scriptOf] of Object.entries(KINDS))
    test(`a question about a list that moved, ${kind}: ${name}`, { skip }, async () => {
      const source = scriptOf(body, '');
      const found = await read(source, RECORDED);
      const { code } = found.made ?? {};
      assert.ok(code && !code.includes('unexplained('), String(found.why));
      let right = 0;
      for (const inputs of [RECORDED, ...OTHERS, ...MORE])
        try {
          assert.equal(runs(found, inputs, RECORDED), answer(source, inputs), code);
          right++;
        } catch (e) {
          if (inputs === RECORDED || !/never went|never ran/.test(e.message)) throw e;
        }
      if (name in ENDS) assert.ok(right > 3, `${right} right`);
    });
