// An interpreter that runs itself for each function of its program and gives each run a new memory, in which something
// holds itself. No code can write such a memory down in one piece.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';
import { readInCore } from './read-in-core.js';

const skip = noHook || noCore;

// 1: a number of the program, 2: runs the function at an address, 3: the end, 4: what was given, 5: times a number.
const CODE = [4, 0, 2, 13, 5, 3, 2, 13, 4, 1, 2, 13, 3, 4, 0, 5, 7, 1, 2, 5, 3, 4, 0, 5, 2, 3];
// `r`: where the registers are, `q`: another way to them
const vmOf = (make, r, q = r) => `(function (list) {
  const code = [${CODE}];
  function run(pc, given) {
    const M = ${make};
    for (;;) switch (code[pc++]) {
      case 1: ${r}.b = code[pc++]; break;
      case 2: ${r}.a = run(code[pc++], [${r}.a, ${r}.b]); break;
      case 3: return ${q}.a + ${q}.b;
      case 4: ${q}.a = M.given[code[pc++]]; break;
      case 5: ${r}.a = ${r}.a * code[pc++] + ${r}.b; break;
    }
  }
  return run(0, list);
})`;
const made = (text) => `(() => { ${text} })()`;
const MEMORIES = {
  'the memory itself': [made('const m = { given, a: 0, b: 0 }; m.me = m; return m;'), 'M.me'],
  'its registers': [made('const r = { a: 0, b: 0 }; r.me = r; return { given, r };'), 'M.r.me'],
  'two that hold each other': [made('const r = { a: 0, b: 0 }, s = { r }; r.s = s; return { given, r };'), 'M.r.s.r'],
  'two with a name': [made('const r = { a: 0, b: 0 }, s = { r }; r.s = s; return { given, r, s };'), 'M.s.r.s.r'],
  'something in it': [made('const m = { given, a: 0, b: 0, box: {} }; m.box.up = m; return m;'), 'M.box.up'],
  'a list': [made('const r = [{ a: 0, b: 0 }]; r[1] = r; return { given, r };'), 'M.r[1][0]'],
  'a list in it': [made('const m = { given, a: 0, b: 0, all: [] }; m.all.push(m); return m;'), 'M.all[0]'],
  'three in a circle': [
    made('const r = { a: 0, b: 0 }, s = {}, t = { s }; r.t = t; s.r = r; return { given, r };'),
    'M.r.t.s.r',
  ],
  'two variables': ['{ given }, r = { a: 0, b: 0 }, s = { r }; r.s = s', 'r', 's.r'],
  'three variables': ['{ given }, r = { a: 0, b: 0 }, s = { r }, t = { s }; r.t = t', 't.s.r', 's.r.t.s.r'],
  'in some of the runs': [
    made('const m = { given, a: 0, b: 0 }; m.me = m; return m;'),
    'M',
    '(given[0] % 2 ? M.me : M)',
  ],
  'nothing holds itself': ['{ given, r: { a: 0, b: 0 } }', 'M.r'],
};
const RECORDED = [[5, 11]];
const SECOND = [[7, 4]];
const OTHERS = [[[9, 2]], [[-3, 0]], [[1, 70]], [['4', 6]]];
for (const [name, how] of Object.entries(MEMORIES))
  test(`the memory of each run holds itself: ${name}`, { skip }, async () => {
    const { state, why, code, tried } = await readInCore(vmOf(...how), RECORDED, SECOND);
    assert.match(state, /^(checked|assumed)$/, String(why));
    for (const inputs of [RECORDED, ...OTHERS]) assert.equal(tried(inputs), 'right', code);
  });
