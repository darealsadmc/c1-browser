// The search for the place that picks the next instruction, in Rust and in JavaScript: both find the same, or the core
// says why not.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { namesOf } from '../src/by-name.js';
import { dispatchFrom, pickerFoundBy } from '../src/core.js';
import { decodersOf } from '../src/decoders.js';
import { dispatchInJavaScript, findDispatch, unwatchedIn } from '../src/lift.js';
import { pageOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { build } from '../bench/blind/index.js';
import { skip as noCore } from './core.js';
import { INSIDE } from './frame-forms.js';
import { skip as noHook } from './hook.js';
import { KINDS } from './one-instruction.js';

const skip = noCore || noHook;
const sorted = (all) => [...all].sort();
const placeOf = ({ memories: m, ...d }) => ({
  ...Object.fromEntries(['site', 'kind', 'code', 'count', 'path', 'isKept'].map((name) => [name, d[name]])),
  fetch: { ...d.fetch },
  places: [...d.places],
  opcodes: d.opcodes.size,
  heads: [...d.heads],
  passed: [...d.passed],
  memories: m && [sorted(m.lists), sorted(m.notes)],
});
// What the next walk through the same records begins with belongs to the answer.
const shown = (dispatch, records, unwatched) => ({
  chosen: dispatch && placeOf(dispatch),
  others: dispatch?.others.map(placeOf),
  plain: dispatch?.plain,
  unwatched: sorted(unwatched),
  page: [pageOf(records).page?.id, sorted(pageOf(records).names)],
  names: [[...namesOf(records).places].sort(([a], [b]) => a - b), sorted(namesOf(records).names)],
});
function same([mine, theirs], how = {}) {
  const found = dispatchFrom(mine, decodersOf(mine, how.most), how);
  assert.equal(pickerFoundBy(mine), 'Rust');
  decodersOf(theirs, how.most);
  const other = dispatchInJavaScript(theirs, how);
  assert.deepEqual(shown(found.dispatch, mine, found.unwatched), shown(other, theirs, unwatchedIn(theirs)));
  return other;
}
const twice = async (source) => (await Promise.all([traceOf(source), traceOf(source)])).map(([records]) => records);

// r0 = (r0 + 7) * 31, eight times
const PROGRAM = [1, 0, 2, 7, 3, 2, 31, 4, 5, 0, 6, 0, 7];
const BODIES = {
  1: 'S.push(R[next()])',
  2: 'S.push(next())',
  3: 'S.push(S.pop() + S.pop() | 0)',
  4: 'S.push(Math.imul(S.pop(), S.pop()))',
  5: 'R[next()] = S.pop()',
  6: 'const to = next(); if (--n) p = to',
  7: 'out = R[0]',
};
const KEY = 'const key = (i) => (Math.imul(i ^ 91, 73244475) >>> 7) & 255;';
const HIDDEN = PROGRAM.map((n, i) => n ^ ((Math.imul(i ^ 91, 73244475) >>> 7) & 255));
const all = (write) => Object.entries(BODIES).map(([op, body]) => write(op, body));
const machine = (loop, setup = '', read = 'C[i]', program = PROGRAM) => `(function (x) {
  const C = ${JSON.stringify(program)}, S = [], R = [x]; let p = 0, n = 8, k = 0, out; ${setup}
  const at = (i) => ${read}, next = () => at(p++);
  ${loop}
  return out;
})(5)`;
const handlers = (key = (op) => op) =>
  `const H = { ${all((op, body) => `${key(op)}: () => { ${body} }`).join(', ')} };`;
const TABLE = 'while (out === undefined) H[next()]();';
const REMEMBERS = 'D[i] ??= C[i] ^ key(i)';
const FORMS = {
  'a switch': machine(
    `for (; out === undefined;) switch (next()) { ${all((op, body) => `case ${op}: { ${body}; break; }`).join(' ')} }`,
  ),
  'a chain of comparisons': machine(
    `while (out === undefined) { const op = next(); ${all((op, body) => `if (op === ${op}) { ${body} }`).join(' else ')} }`,
  ),
  'a table of functions': machine(TABLE, handlers()),
  'names that are put together': machine(
    "while (out === undefined) H['m' + next()]();",
    handlers((op) => `m${op}`),
  ),
  'handlers in objects': machine(
    'while (out === undefined) { const one = H[next()]; one.run(); }',
    `const H = { ${all((op, body) => `${op}: { run() { ${body} } }`).join(', ')} };`,
  ),
  'a Map': machine(
    'while (out === undefined) M.get(next())();',
    `const M = new Map([${all((op, body) => `[${op}, () => { ${body} }]`).join(', ')}]);`,
  ),
  'texts that become code': machine(
    'while (out === undefined) eval(B[next()]);',
    `const B = ${JSON.stringify(BODIES)};`,
  ),
  'handlers that pick the next one': machine(
    'let go = H[next()]; while (go) go = go();',
    `const H = { ${all((op, body) => `${op}: () => { ${body}; return out === undefined ? H[next()] : null; }`).join(', ')} };`,
  ),
  'a program that is remembered': machine(TABLE, `const D = {}; ${KEY} ${handlers()}`, REMEMBERS, HIDDEN),
  'a program that is decoded where it lies': machine(
    TABLE,
    `const seen = []; ${KEY} ${handlers()}`,
    '(seen[i] || ((C[i] ^= key(i)), (seen[i] = 1)), C[i])',
    HIDDEN,
  ),
  'a Map that remembers': machine(
    TABLE,
    `const D = new Map(); ${KEY} ${handlers()}`,
    '(D.has(i) || D.set(i, C[i] ^ key(i)), D.get(i))',
    HIDDEN,
  ),
  'a program in a text': machine(TABLE, handlers(), 'C.charCodeAt(i)', String.fromCharCode(...PROGRAM)),
  'no program': 'let sum = 0; for (let i = 0; i < 40; i++) sum += i % 3 ? i : -i; sum',
};
for (const [name, source] of Object.entries(FORMS))
  test(`the core finds the place that JavaScript finds: ${name}`, { skip }, async () => {
    const records = await twice(source);
    const found = same(records);
    assert.equal(!!found, name !== 'no program');
    if (name.includes('remember')) assert.ok(found.memories, 'the list that remembers was not found');
    for (const which of [2, 9]) same(records, { which });
    if (!found) return;
    // The bytecode that a person names, and one beside it
    const { start, offset } = found.fetch;
    assert.ok(same(records, { fetch: { start, offset } }));
    assert.equal(same(records, { fetch: { start, offset: offset + 1 } }), null);
    for (const most of [60, 900]) same(await twice(source), { most });
  });

test('the core finds the place that JavaScript finds in VMs inside of others', { skip }, async () => {
  for (const seed of [1, 2]) {
    const { code, inputs } = build('checksum', { seed, nested: false });
    same(await twice(`${code}(${inputs[0].map((v) => JSON.stringify(v)).join()})`));
  }
  const plain = (kind) => `${KINDS[kind]('r[t] = x + y;', '')}([5, 12], 6, 11)`;
  for (const kind of Object.keys(KINDS)) same(await twice(plain(kind)));
  for (const source of Object.values(INSIDE)) same(await twice(`${source}\nf(7);`));
});

test('without the core JavaScript answers, and the reason is told', { skip }, async (t) => {
  const { C1_CORE } = process.env;
  t.after(() => (process.env.C1_CORE = C1_CORE));
  const [mine, theirs] = await twice(FORMS['a switch']);
  const found = findDispatch(mine);
  assert.equal(pickerFoundBy(mine), 'Rust');
  process.env.C1_CORE = 'nowhere';
  assert.deepEqual(placeOf(findDispatch(theirs)), placeOf(found));
  assert.equal(pickerFoundBy(theirs), 'JavaScript, because there is no c1-core.wasm');
});
