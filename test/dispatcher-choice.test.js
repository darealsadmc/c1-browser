// A script that decodes its program first has two loops that look like a dispatcher. The one that is shown has to be
// the program: run on the recorded input, it gives what the script gave.
import assert from 'node:assert/strict';
import test from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { run, skip } from './hook.js';

// ((a * b) + 1) * b, ((... + 2) * b and so on: two numbers in, one number out.
const program = [0, 0, 0, 1, 3];
for (let k = 1; k < 9; k++) program.push(1, k, 2, 0, 1, 3);
program.push(4);
const text = Buffer.from(program).toString('base64').replace(/=+$/, '');

const vm = (guard) => `(function (a, b) {
  var letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  var text = '${text}', code = [], bits = 0, have = 0;
  for (var i = 0; i < text.length; i++) {
    var c = letters.indexOf(text[i]);
    ${guard}
    bits = bits << 6 | c;
    have += 6;
    if (have > 7) { have -= 8; code.push(bits >> have & 255); }
  }
  var stack = [], input = [a, b], at = 0;
  while (true) {
    switch (code[at++]) {
      case 0: stack.push(input[code[at++]]); break;
      case 1: stack.push(code[at++]); break;
      case 2: stack.push(stack.pop() + stack.pop()); break;
      case 3: stack.push(stack.pop() * stack.pop()); break;
      case 4: return stack.pop();
    }
  }
})(987654, 31337)`;

async function shown(guard) {
  const { recording, result } = await run(vm(guard), true, undefined, ['--steps']);
  const { chosen } = await chooseVm(recording.records, resultOf);
  const { code } = decompile(chosen.lifted, chosen.explained);
  const stop = () => assert.fail('stopped on the recorded input');
  return { got: String(new Function('stopped', 'unexplained', `return (${code})()`)(stop, stop)), result };
}

test('the program is shown, not the loop that decodes it', { skip }, async () => {
  const { got, result } = await shown('');
  assert.equal(got, result);
});

test('a decoder that stops at a foreign letter is not taken for the program', { skip }, async () => {
  const { got, result } = await shown('if (c < 0) break;');
  assert.equal(got, result);
});

// ((input * 3) + input) and so on. The same program, called with a number and with values that count as nothing.
const simple = (input) => `(function (input) {
  var code = [0, 1, 3, 3, 1, 4, 2, 0, 2, 1, 2, 3, 0, 2, 1, 9, 2, 4], stack = [], at = 0;
  while (true) {
    switch (code[at++]) {
      case 0: stack.push(input); break;
      case 1: stack.push(code[at++]); break;
      case 2: stack.push(stack.pop() + stack.pop()); break;
      case 3: stack.push(stack.pop() * stack.pop()); break;
      case 4: return stack.pop();
    }
  }
})(${input})`;
for (const input of ['5', '0', 'null', 'false']) {
  test(`a VM that was given ${input} is a VM`, { skip }, async () => {
    const { recording } = await run(simple(input), true, undefined, ['--steps']);
    const reading = readingOf(await chooseVm(recording.records, resultOf));
    assert.equal(reading.state, 'fits', reading.candidates[0]?.dropped);
    assert.match(reading.why.join(), /no other input: the recording does not hold the text of the script/);
  });
}

// Four times (x + 7) * 3 + 5: each handler stands in an object with other things, and the number picks the object.
const boxed = (take) => `(function (input) {
  var code = [1, 7, 2, 1, 3, 3, 1, 5, 2, 0, 4], stack = [input], at = 0, rounds = 4, out;
  var ops = [
    { name: 'again', run: function () { if (--rounds) at = 0; } },
    { name: 'number', run: function () { stack.push(code[at++]); } },
    { name: 'add', run: function () { stack.push(stack.pop() + stack.pop()); } },
    { name: 'multiply', run: function () { stack.push(stack.pop() * stack.pop()); } },
    { name: 'end', run: function () { out = stack.pop(); at = -1; } },
  ];
  while (at >= 0) ${take};
  return out;
})(987654)`;
for (const [how, take] of Object.entries({
  'called on it': 'ops[code[at++]].run()',
  'taken out before': '{ var op = ops[code[at++]], run = op.run; run(); }',
})) {
  test(`a handler in an object is found, ${how}`, { skip }, async () => {
    const { recording } = await run(boxed(take), true, undefined, ['--steps']);
    const reading = readingOf(await chooseVm(recording.records, resultOf));
    assert.equal(reading.state, 'fits', JSON.stringify(reading));
  });
}

test('a list of objects with one method is no VM', { skip }, async () => {
  const source = `(function () {
    class Point { constructor(x) { this.x = x; } add(d) { this.x += d; return this.x; } }
    const all = [3, 1, 4, 1, 5, 9, 2, 6].map((x) => new Point(x)), order = [0, 3, 1, 2, 5, 4, 7, 6];
    let sum = 0;
    for (let k = 0; k < 6; k++) for (const n of order) sum += all[n].add(k);
    return sum;
  })()`;
  const { recording } = await run(source, true, undefined, ['--steps']);
  assert.equal(readingOf(await chooseVm(recording.records, resultOf)).state, 'none');
});

// (input + 2) * 3 + 4, by handlers that each read the next number themselves. The step `| 0` stands behind each
// calculation.
const CHAIN = (input) => `(function (input) {
  const code = [0, 5, 1, 2, 2, 5, 1, 3, 3, 5, 1, 4, 2, 5, 4], stack = [];
  let at = 0;
  const HANDLERS = [
    () => { stack.push(input); return HANDLERS[code[at++]]; },
    () => { stack.push(code[at++]); return HANDLERS[code[at++]]; },
    () => { stack.push(stack.pop() + stack.pop()); return HANDLERS[code[at++]]; },
    () => { stack.push(stack.pop() * stack.pop()); return HANDLERS[code[at++]]; },
    () => null,
    () => { stack.push(stack.pop() | 0); return HANDLERS[code[at++]]; },
  ];
  let handler = HANDLERS[code[at++]];
  while (handler) handler = handler();
  return stack.pop();
})(${input})`;

test('handlers that each pick the next one are one dispatcher', { skip }, async () => {
  const [records] = await traceOf(CHAIN(5));
  const choice = await chooseVm(records, resultOf);
  assert.equal(readingOf(choice).state, 'checked');
  const { dispatch, lifted, explained } = choice.chosen;
  assert.ok(dispatch.places.size > 3);
  assert.equal(lifted.steps.length, 12);
  const { code } = decompile(lifted, explained);
  const program = new Function(`return ${code}`)();
  for (const input of [5, -3, 100]) assert.equal(program(input), (input + 2) * 3 + 4, code);
});
