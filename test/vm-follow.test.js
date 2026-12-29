// Where a value of a VM came from and what became of it, on programs whose answer is known.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browserVms, page } from '../bench/browser-vms.js';
import { compile } from '../bench/compile.js';
import { functionVms } from '../bench/function-vms.js';
import { explain } from '../src/explain.js';
import { lift } from '../src/lift.js';
import { harness } from '../src/verbs.js';
import { sentBy } from '../src/vm-sent.js';
import { VmView } from '../src/vm-view.js';
import { desk } from './desk.js';
import { run, skip } from './hook.js';

const viewOf = async (source, options) => {
  const { recording, result } = await run(source, true, null, ['--steps']);
  const lifted = lift(recording.records, options);
  return { view: new VmView(lifted, explain(lifted)), records: recording.records, result };
};
const stepWhere = (view, test_) => {
  for (let n = view.meta.steps - 1; n >= 0; n--) if (view.does(n).some((line) => test_.test(line))) return n;
  return -1;
};
const names = (ends, kind) =>
  [...new Set(ends.filter((e) => e.kind === kind && e.how === 'value').map((e) => e.name))].sort();

test('a hash that is sent leads back to every reading in it, and to nothing else', { skip }, async () => {
  const source = page + compile(browserVms.protection.code, { seed: 4 }).source([7]);
  const { view } = await viewOf(source);
  const read = stepWhere(view, /= navigator|"userAgent"\]/);
  const [{ name }] = view.wrote(Math.max(read, 1));
  const { uses } = view.uses(name, Math.max(read, 1) + 1);
  const sent = uses.filter((u) => u.isOutside);
  assert.deepEqual(sent.map((u) => u.name), ['navigator.sendBeacon(argument 2)']); // prettier-ignore
  const { ends, isCut } = view.origin('argument2', sent[0].step);
  assert.equal(isCut, false);
  assert.deepEqual(names(ends, 'reading'), [
    'navigator.hardwareConcurrency',
    'navigator.languages.join()',
    'navigator.platform',
    'navigator.userAgent',
    'navigator.webdriver',
    'performance.now()',
    'screen.colorDepth',
    'screen.height',
    'screen.width',
  ]);
  assert.deepEqual(ends.filter((e) => e.kind === 'input').map((e) => e.value), ['7']); // prettier-ignore
  assert.equal(names(ends, 'unknown').length + names(ends, 'outside').length, 0);
});

test('a value of one reading alone has no other in it', { skip }, async () => {
  const code = `function f(n) { const a = navigator.userAgent.length; const b = screen.width * 2; const c = b + n; return [a, c].join(); }`;
  const { view } = await viewOf(page + compile(code, { seed: 4 }).source([5]));
  const at = stepWhere(view, /\+ registers/);
  const [{ name, value }] = view.wrote(at);
  assert.equal(value, '3845');
  const { ends } = view.origin(name, at + 1);
  assert.deepEqual(names(ends, 'reading'), ['screen.width']);
  assert.deepEqual(ends.filter((e) => e.kind === 'constant' && e.how === 'value').map((e) => e.value), ['2']); // prettier-ignore
  // Forward: the width goes into two calculations and the result, the user agent does not.
  const read = view.origin(name, at + 1).ends.find((e) => e.kind === 'reading').step;
  const { uses } = view.uses(view.wrote(read)[0].name, read + 1);
  assert.ok(uses.some((u) => u.kind === 'made' && u.step === at));
  assert.ok(uses.some((u) => u.kind === 'returned'));
  assert.equal(uses.some((u) => u.formula.includes('userAgent')), false); // prettier-ignore
});

test('steps behind those with formulas are followed too, and uses says it is not complete', { skip }, async () => {
  const code = 'function f(n) { let a = 1; for (let i = 0; i < n; i++) { a = Math.imul(a, 31) + i; } return a; }';
  const { view } = await viewOf(compile(code, { seed: 4 }).source([20]), { formulas: 30 });
  assert.equal(view.meta.with_formulas, 30);
  const { ends, made } = view.origin('registers[2]', view.meta.steps - 1);
  // a = 1, then five instructions in each round, and for i one at first and two in each round but the last.
  assert.equal(made.length, 1 + 20 * 5 + 1 + 19 * 2);
  assert.ok(ends.every((e) => e.kind === 'constant'));
  assert.equal(view.uses('registers[2]', 4).isCut, true);
});

test('a value is followed into functions of the program and out again', { skip }, async () => {
  const { view, result } = await viewOf(functionVms.closures.source([84, 36]));
  assert.equal(result, '12012');
  const last = view.meta.steps - 1;
  const { ends } = view.origin(view.wrote(last - 1)[0].name, last);
  const inputs = ends.filter((e) => e.kind === 'input').map((e) => e.value);
  assert.deepEqual(inputs.sort(), ['36', '84']);
  assert.ok(ends.some((e) => e.kind === 'constant' && e.value === '1000'));
  assert.equal(view.near(0, last).some((row) => row.depth > 1), true); // prettier-ignore
});

test('what is sent names the step of the VM, and the steps that read what is in it', { skip }, async (t) => {
  // Symbol.for() stands for a way out, as in test/taint.test.js. The VM sends one part, the page around it the other.
  const code = `function f(n) { const t = Date.now(); const s = 'a' + t; Symbol.for(s); return t % 1000 + n; }`;
  const around = `const got = ${compile(code, { seed: 4 }).source([5]).replace(/^([\s\S]*)\n(vm\()/, '(() => { $1\nreturn $2').replace(/;?\s*$/, '')} })(); Symbol.for('b=' + got + '&c=' + Math.random());`; // prettier-ignore
  const { view, records } = await viewOf(around);
  const { handed, ended } = sentBy(view, records);
  const [inside, outside, ...rest] = handed;
  assert.deepEqual([rest, ended], [[], undefined]);
  const clock = stepWhere(view, /^result0 = registers.*\(\)$/);
  assert.match(view.does(inside.step)[0], /^result0 = /);
  assert.deepEqual(inside.pieces.map((p) => p.from), [[], [{ name: 'Date.now', how: 'value', steps: [clock] }]]); // prettier-ignore
  // Nothing in the VM sent the other one, but the first part of it was read there.
  assert.equal(outside.step, null);
  const steps = outside.pieces.map((p) => p.from.map((f) => [f.name, f.steps]));
  assert.deepEqual(steps, [[], [['Date.now', [clock]]], [], [['Math.random', []]]]);

  const { store, file } = desk(t);
  const recording = file('p.js', page + compile(browserVms.protection.code, { seed: 4 }).source([7]));
  const { call } = harness(store);
  const vm = (show, more) => call('vm', { recording, show, ...more });
  const { steps: all } = await vm('values');
  const uses = await vm('uses', { slot: 'registers[5]', step: all - 60, limit: 5 });
  assert.ok(uses.total > 0);
  const origin = await vm('origin', { slot: 'registers[33]', step: all - 5, limit: 3 });
  assert.equal(origin.data.lines.length, 3);
  assert.equal(origin.more, 'after: 3');
  assert.ok(origin.made_of.readings.includes('screen.width = 1920  @17'));
  await assert.rejects(vm('origin', { step: 3 }), /Give slot/);
  assert.equal((await vm('sent')).total, 0); // This page is made of plain objects, not of the browser's
});
