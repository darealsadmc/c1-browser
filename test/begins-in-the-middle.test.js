// A walk that begins in the middle of a trace, inside of functions whose call nobody saw. See begin() in src/shadow.js.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Shadow, stepsOf } from '../src/shadow.js';
import { StepCheck } from '../src/step-check.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const REST = `function f(a, ...more) { let n = a; for (const v of more) n += v; return n; }
  let s = 0; for (let i = 0; i < 3; i++) s += f(i, 1, i) + f(i); s;`;
// The scope of the block and that of `catch` are around what the functions use of `at`.
const SCOPES = `function g(x) { let out = 0; { let at = x; const h = () => at;
    for (let i = 0; i < 3; i++) { try { if (i) throw i; at += 1; } catch (e) { out += (() => e + at)(); } at += h(); } }
    return out; } g(2) + g(3);`;

for (const [name, source] of Object.entries({ 'a list of the other arguments': REST, 'scopes in scopes': SCOPES }))
  test(`a walk can begin anywhere: ${name}`, { skip }, async () => {
    const [records] = await traceOf(source);
    const steps = stepsOf(records);
    const check = new StepCheck(records, steps).run().end();
    const levels = new Map(); // Function and bytecode -> the levels at which a walk of the whole found its scope
    const placeOf = (f) => `${f.code.number}:${f.last.offset}`;
    const isNew = () => true;
    const whole = (f, level) => levels.set(placeOf(f), (levels.get(placeOf(f)) ?? new Set()).add(level));
    new Shadow(records, { isNew, findsScope: whole }).run(steps);
    let unknown = 0;
    for (const state of check.statesAt(Array.from({ length: check.stretches }, (_, n) => n))) {
      const findsScope = (f, level) => {
        if (Number.isNaN(level)) unknown++;
        else assert.ok(levels.get(placeOf(f)).has(level), `from ${state.position}: ${level} at ${placeOf(f)}`);
      };
      new Shadow(records, { isNew, findsScope }).begin(state).run(steps, Infinity, state.position);
    }
    if (source === SCOPES) assert.ok(unknown);
  });

const NAMES = `const f = (o, p) => { let s = ''; for (const k in o) { if (o.b) delete o.b; for (const j in p) s += j;
    s += o[k]; } return s; }; f({ a: 1, b: 2, c: 3 }, { x: 1 }) + f({ a: 1, c: 2 }, 'xy');`;
test('a walk can begin inside of a loop over names', { skip }, async () => {
  const [records] = await traceOf(NAMES);
  const steps = stepsOf(records);
  const check = new StepCheck(records, steps).run().end();
  let named = 0;
  for (const state of check.statesAt(Array.from({ length: check.stretches }, (_, n) => n))) {
    const load = (node, object, key) => (named += key.op === 'cell');
    const shadow = new Shadow(records, { isNew: () => true, load }).begin(state).run(steps, Infinity, state.position);
    assert.equal(shadow.next, steps.length);
  }
  assert.ok(named);
});
test(
  'what was deleted in a loop over names counts for that loop, also behind another one inside of it',
  { skip },
  async () => {
    const [records] = await traceOf(NAMES);
    const keys = [];
    const load = (node, object, key) => key.op !== 'const' && keys.push([key.v, key.op]);
    new Shadow(records, { isNew: () => true, load }).run(stepsOf(records));
    // Which name comes behind one that was deleted is not in the trace. The other object lost nothing.
    assert.deepEqual(keys, [['a', 'cell'], ['c', 'given'], ['a', 'cell'], ['c', 'cell']]); // prettier-ignore
  },
);
