// A stack machine with a height of its own, whose handlers take two entries off and put one on, and code that never
// ran and holds instructions with loops.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { programOf, wholeVmOf } from './analysis.js';
import { skip } from './hook.js';

// 1 a constant, 2 an argument, 3 adds, 4 multiplies, 5 jumps if there is more than 5, 6 adds as many numbers of the
// program as it says, 7 goes round without reading any, 8 calls with as many entries as it says, 9 gives back
const VM = `(function (...a) {
  const C = [CODE], S = [];
  let p = 0, t = 0;
  for (;;)
    switch (C[p++]) {
      case 1: S[t++] = C[p++]; break;
      case 2: S[t++] = a[C[p++]]; break;
      case 3: { const b = S[--t], c = S[--t]; S[t++] = c + b; break; }
      case 4: { const b = S[--t], c = S[--t]; S[t++] = c * b; break; }
      case 5: { const to = C[p++]; if (S[--t] > 5) p = to; break; }
      case 6: { let n = C[p++], s = 0; while (n--) s += C[p++]; S[t++] = s; break; }
      case 7: { let s = 0; for (let i = C[p++]; i > 0; i--) s += i; S[t++] = s; break; }
      case 8: { const g = []; for (let n = C[p++]; n > 0; n--) g.push(S[--t]); S[t++] = Math.max(...g); break; }
      case 9: return S[--t];
    }
})`;
// Both ways of the jump, and each instruction once
const FIRST = [1, 9, 5, 4, 1, 2, 5, 8, 6, 2, 8, 9, 7, 3, 1, 4, 4, 1, 40, 8, 2, 3];
const scriptWith = (over, behind) =>
  VM.replace('CODE', [...FIRST, 2, 0, 5, FIRST.length + 4 + over.length, ...over, ...behind]);

// What the code says after a run with 6 and 11, which jumps over `over`
async function codeOf(source) {
  const script = `${source}(6, 11)`;
  const { code, listing } = programOf(await wholeVmOf(script));
  return { code, unseen: listing.filter((row) => row.count === 0).length };
}

test('a branch that never ran is right with loops in it', { skip }, async () => {
  const source = scriptWith([2, 1, 6, 3, 1, 2, 3, 7, 5, 4, 3, 2, 1, 1, 9, 8, 3, 3, 9], [2, 1, 3, 9]);
  const { code, unseen } = await codeOf(source);
  assert.doesNotMatch(code, /stopped|unexplained/, code);
  assert.ok(unseen >= 6);
  const [machine, made] = [source, code].map((text) => new Function(`return ${text}`)());
  const inputs = [[6, 11], [7, 2], [3, 5], [0, -8], [5, 100], [-4, 0.5]]; // prettier-ignore
  // Machines that always give the same would prove nothing.
  assert.equal(new Set(inputs.map((input) => machine(...input))).size, inputs.length);
  for (const input of inputs) assert.equal(made(...input), machine(...input), `${input}\n${code}`);
});

test('the height of a stack does not stay in the code where two ways join with other heights', { skip }, async () => {
  const over = [1, 8, 2, 1, 5, FIRST.length + 4 + 7, 9];
  const { code } = await codeOf(scriptWith(over, [1, 3, 3, 9]));
  assert.doesNotMatch(code, /\[\w+ [-+] \d+/, code);
});
