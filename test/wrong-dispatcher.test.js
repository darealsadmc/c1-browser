// Scripts in which another loop picks code by numbers as well. It is not shown as the program, or the answer says what
// speaks against it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { caseNamed } from '../bench/benchmark/cases.js';
import { unexplainedText } from '../src/against.js';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { VmDesk } from '../src/vm-desk.js';
import { skip } from './hook.js';
import { traceFile } from './vm-loop.js';

// Goes round 20 times by the numbers of a list, so it looks like a VM and is one of its own.
const OTHER = `function other(x) {
  const order = [2, 0, 1, 3, 0, 2, 1, 4];
  let i = 0, n = 0, h = 0;
  while (true) switch (order[i++]) {
    case 0: h += 3; break;
    case 1: h ^= n; break;
    case 2: n++; break;
    case 3: if (n < 60) i = 0; break;
    default: return [h];
  }
}`;
// ((x + 7) * 31 ^ n) for a few n. The number of the next instruction comes out of `read`.
const program = [1, 0, 7, 2, 0, 31, 3, 0, 5, 1, 0, 9, 2, 0, 3, 3, 0, 1, 1, 0, 2, 4, 0, 0];
const vm = (read) => `function vm(x) {
  const T = '${program.map((n) => String(n).padStart(3, '0')).join('')}', C = [${program}], r = [x];
  let p = 0;
  while (true) {
    const op = ${read('p')}, a = ${read('p + 1')}, b = ${read('p + 2')};
    p += 3;
    switch (op) {
      case 1: r[a] = r[a] + b | 0; break;
      case 2: r[a] = Math.imul(r[a], b); break;
      case 3: r[a] = r[a] ^ b; break;
      default: return r[a];
    }
  }
}`;
const PLAIN = vm((at) => `C[${at}]`);
// Nothing follows how a regular expression takes a number out of a text.
const HIDDEN = vm((at) => `Number(T.match(new RegExp('^.{' + (${at}) * 3 + '}(...)'))[1])`);
const script = (code, end) => `${OTHER}\n${code}\n(function (x) { const made = other(x); return ${end}; })(5)`;
const answer = (source) => (0, eval)(source); // Our own code, see above
const deskOf = (file) => {
  const bytes = new Uint8Array(fs.readFileSync(file));
  const parts = [{ number: 1, size: bytes.length }];
  return new VmDesk(async (question) => (question === 'state' ? { parts } : bytes.slice().buffer));
};
const PART = /the script gave something else in the end/;

test('the place that gives what the script gave is taken, not the one that is used most', { skip }, async () => {
  const source = script(PLAIN, 'vm(x)');
  const choice = await chooseVm((await traceOf(source))[0], resultOf);
  const reading = readingOf(choice);
  assert.match(reading.state, /^(checked|fits)$/);
  assert.equal(reading.detail, String(answer(source)));
  assert.doesNotMatch(reading.why.join(), PART);
  assert.ok(
    choice.others.some((one) => one.dispatch.count > choice.chosen.dispatch.count),
    'the other one is used more',
  );
  assert.match(decompile(choice.chosen.lifted, choice.chosen.explained).code, /imul/);
});

for (const [how, end] of Object.entries({
  'its result is not used': 'vm(x)',
  'its result goes into another one': 'vm(x + made[0])',
}))
  test(`a loop that is shown because the VM was not found says that it is not all: ${how}`, { skip }, async () => {
    const reading = readingOf(await chooseVm((await traceOf(script(HIDDEN, end)))[0], resultOf));
    assert.match(reading.why.join(), PART);
  });

test('a VM whose result the script hands on is not accused', { skip }, async () => {
  const ways = ['vm(x)', '(() => vm(x))()', '[vm(x)][0]'];
  for (const end of ways) {
    const reading = readingOf(
      await chooseVm((await traceOf(`${PLAIN}\n(function (x) { return ${end}; })(5)`))[0], resultOf),
    );
    assert.doesNotMatch(reading.why.join(), PART, end);
  }
});

test('a script that gives nothing back does not tell whether the program is all', { skip }, async () => {
  const source = `${PLAIN}\nlet kept; (function (x) { kept = vm(x); })(5);`;
  const reading = readingOf(await chooseVm((await traceOf(source))[0], resultOf));
  assert.match(reading.state, /^(checked|fits)$/);
  assert.match(reading.why.join(), /the script itself gave nothing back/);
});

test('the view of a trace says what speaks against a place, without running anything', { skip }, async (t) => {
  const letters = `(function (x) {
    const t = 'one + two * (three - four) / five + ' + x, out = [];
    let i = 0, spaces = 0, depth = 0;
    while (i < t.length) switch (t.charCodeAt(i++)) {
      case 32: spaces++; break;
      case 40: depth++; break;
      case 41: depth--; break;
      case 43: out.push('add'); break;
      default: out.push(spaces);
    }
    return out.length + depth;
  })(5)`;
  const { reading } = await deskOf(await traceFile(t, letters)).open();
  assert.equal(reading.state, 'wrong');
  assert.match(reading.why[0], /as the letters of a text do/);
  const ours = await deskOf(await traceFile(t, `${PLAIN}\nvm(5)`)).open();
  assert.equal(ours.reading.state, 'open');
});

// #413: the place that is used most explains 71 of 152 steps, another one all of them.
test('the view of a trace opens the place that explains most, and any other when asked', { skip }, async (t) => {
  const { script, seen } = caseNamed('eval/fnv1a');
  const desk = deskOf(await traceFile(t, script(seen)));
  const share = ({ reading }) => reading.why.some((why) => why.startsWith('its formulas explain only'));
  const best = await desk.open();
  assert.ok(best.dispatcher > 1, 'another one is used more');
  assert.equal(best.explained, best.opcodes);
  assert.equal(share(best), false);
  const first = await desk.open({ dispatcher: 1 });
  assert.equal(first.dispatcher, 1);
  assert.equal(share(first), true);
  const places = ({ reading }) => reading.candidates.map(({ from, kind }) => `${kind} ${from}`);
  assert.deepEqual(places(best), places(first), 'the list stays the same');
});

// Of what a script did since a loop began, the last loop always did nearly everything.
test('a small loop behind the VM is not taken for it', { skip }, async (t) => {
  const small = `function mix(x) {
    const does = [(h) => h + 1, (h) => h ^ 5, (h) => (h * 3) & 255], order = [0, 2, 1, 1, 0, 2];
    let h = x;
    for (let i = 0; i < 40; i++) h = does[order[i % 6]](h);
    return h;
  }`;
  const long = PLAIN.replace(
    `[${program}]`,
    `[${program.slice(0, -3)}, ${Array(12).fill(program.slice(0, -3))}, 4, 0, 0]`,
  );
  for (const [name, does] of [
    ['behind', 'const a = vm(5); return a + mix(3);'],
    ['before', 'const a = mix(3); return a + vm(5);'],
  ]) {
    const source = `${long}\n${small}\n(function () { ${does} })()`;
    const choice = await chooseVm((await traceOf(source))[0], resultOf);
    const isVm = ({ explained }) => explained.score.opcodes === 4;
    assert.ok(isVm(choice.chosen), `${name}, the command`);
    const view = await deskOf(await traceFile(t, source)).open();
    assert.equal(view.opcodes, 4, `${name}, the view`);
  }
});

test('formulas that leave steps open are counted', () => {
  assert.equal(unexplainedText({ steps: 100, stepsExplained: 95 }), null);
  assert.match(unexplainedText({ steps: 100, stepsExplained: 40 }), /only 40 of its 100 steps/);
});
