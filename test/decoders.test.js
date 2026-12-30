// The search for functions that only decode texts, on a trace that is longer than what is asked for.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodersOf } from '../src/decoders.js';
import { findDispatch } from '../src/lift.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const DECODER = `const T = ['bnVt', 'dGV4dA', 'b3V0', 'aXRlbQ', 'bGlzdA', 'cm93', 'Y2VsbA', 'a2V5'];
  function d(n) { let s = '', t = T[n]; for (let i = 0; i < t.length; i++) s += String.fromCharCode(t.charCodeAt(i) ^ n); return s; }
  let out = '';`;
const VM = `out += (function (x) {
  const code = [0, 3, 1, 5, 2, 7, 3, 40, 0], stack = [x]; let at = 0, turns = 0;
  while (true) switch (code[at++]) {
    case 0: stack.push(stack.pop() + code[at++]); break;
    case 1: stack.push(stack.pop() * code[at++]); break;
    case 2: stack.push(stack.pop() ^ code[at++]); break;
    case 3: if (++turns === code[at++]) return stack.pop(); at = 0; break;
  }
})(5);`;
// Only calls with constants in the code are left out, as obfuscated scripts have them.
const CALLS = Array.from({ length: 400 }, (_, i) => `out += d(${i % 8});`).join(' ');

test('a search that stops early finds the same decoder', { skip }, async () => {
  // Between the calls something else runs, so the search has seen enough before the end.
  const between = CALLS.replaceAll(';', '; for (let k = 0; k < 40; k++) x += k;');
  const [records] = await traceOf(`let x = 0; ${DECODER} ${between} out + x`);
  const early = decodersOf(records, 20_000);
  const whole = decodersOf(records);
  assert.equal(early.isWhole, false);
  assert.equal(whole.isWhole, true);
  assert.deepEqual([...early.numbers], [...whole.numbers]);
  assert.equal(whole.numbers.size, 1);
  assert.ok(early.calls.size < whole.calls.size);
  assert.equal(decodersOf(records, 20_000), whole, 'who has seen everything is not asked again');
});

test('a VM that begins late, behind a decoder that is most of the script, is found', { skip }, async () => {
  const [records] = await traceOf(`${DECODER} ${CALLS} ${VM} out`);
  const all = findDispatch(records);
  assert.ok(all);
  const [again] = await traceOf(`${DECODER} ${CALLS} ${VM} out`);
  const early = findDispatch(again, { most: 6000 });
  assert.equal(early?.site.replace(/^\w+:\d+/, ''), all.site.replace(/^\w+:\d+/, ''));
  assert.equal(early.opcodes.size, 4);
});

test('a search that reads on finds what one finds that reads everything at once', { skip }, async () => {
  // The name of the operation is given twice, the second time behind everything that is read at first.
  const source = `const OP = { add: 1 }; ${DECODER} for (let k = 0; k < 9; k++) out += OP.add; ${CALLS} ${VM} OP.add = 2; out`;
  const [[some], [all]] = [await traceOf(source), await traceOf(source)];
  const [found, whole] = [decodersOf(some, 3000), decodersOf(all)];
  assert.ok(found.isWhole && whole.numbers.size === 1);
  const said = ({ own, left, ...rest }) => ({
    ...rest,
    places: own.places,
    objects: Array.from({ length: 2000 }, (_, id) => own.objects.get(id)),
  });
  assert.deepEqual(said(found), said(whole));
});

test('a trace that was looked at in part is read on, and what was said about the part stays', { skip }, async () => {
  const between = CALLS.replaceAll(';', '; for (let k = 0; k < 40; k++) x += k;');
  const source = `let x = 0; const OP = { add: 1 }; ${DECODER} x += OP.add; ${between} OP.add = 2; out + x`;
  const [[some], [part], [all]] = [await traceOf(source), await traceOf(source), await traceOf(source)];
  const said = ({ own, numbers, tables, calls, definitions, left }) =>
    structuredClone({
      ...{ numbers, tables, definitions, left, places: own.places },
      calls: [...calls].map(([from, { to, text }]) => [from, to, text]),
      objects: Array.from({ length: 2000 }, (_, id) => own.objects.get(id)),
    });
  const early = decodersOf(some, 20_000);
  const before = said(early);
  const later = said(decodersOf(some, 60_000));
  assert.deepEqual(said(decodersOf(some)), said(decodersOf(all)));
  assert.deepEqual(said(early), before);
  assert.notDeepEqual(before, later);
  // Less than what was read already needs a search of its own.
  decodersOf(part, 60_000);
  assert.deepEqual(said(decodersOf(part, 20_000)), before);
});
