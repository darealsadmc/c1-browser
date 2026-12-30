// The choice of the dispatcher: a loop beside the real program must not be shown as the program.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from '../bench/compile.js';
import { decoys } from '../bench/decoys.js';
import { no, yes } from '../bench/lookalikes.js';
import { programs } from '../bench/programs.js';
import { chooseVm, judge, readingOf, withTrial } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { findDispatch } from '../src/lift.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { LEAST } from '../src/trial.js';
import { skip } from './hook.js';

const INPUT = [9, 14, 3, 27, 8, 1, 30, 22, 5];
const readingFrom = async (source, runScript = resultOf) => {
  const [records] = await traceOf(source);
  const choice = await chooseVm(records, runScript);
  return { ...choice, reading: readingOf(choice) };
};
const TEXT = ['a text']; // The function wants one. With a number it gives the same for every number.
const vm = (options, input = TEXT) => compile(programs.fnv1a.code, options).source(input);

test(
  'a program that gives the recorded result, and that of the script for other inputs, is checked',
  { skip },
  async () => {
    for (const options of [{}, { inText: true }, { merged: true }]) {
      const { reading } = await readingFrom(vm(options));
      assert.equal(reading.state, 'checked', `${JSON.stringify(options)}: ${reading.why}`);
      assert.ok(reading.trial.same >= LEAST && reading.trial.answers > 20, JSON.stringify(reading.trial));
      assert.match(reading.why.join(), /^run with the recorded input .* other inputs it gives the same as the script/);
    }
  },
);

test('a program that gave one answer for every input is not checked', { skip }, async () => {
  const { reading } = await readingFrom(vm({}, INPUT));
  assert.equal(reading.state, 'fits', JSON.stringify(reading));
  assert.equal(reading.trial.answers, 1);
  assert.match(reading.why.join(), /the script, 1 different answer, .*every one gave the recorded answer/);
});

test('a program that is wrong for another input says so, with that input', { skip }, async () => {
  const [records] = await traceOf(MANY_NUMBERS);
  const one = await judge(records, findDispatch(records), resultOf);
  // Right for 987654, which was recorded, and for no other number
  const wrong = { ...one.made, code: one.made.code.replace('{', "{ if (arguments[0] !== 987654) return 'wrong';") };
  const reading = readingOf({ chosen: await withTrial(records, { ...one, made: wrong }, resultOf), others: [] });
  assert.equal(reading.state, 'differs', JSON.stringify(reading));
  assert.match(reading.why[0], /^for \d+ of \d+ other inputs it gives something else than the script$/);
  assert.match(reading.differs, /^with argument 1 = .* the script gives -?\d+, and the program "wrong"/);
});

// Leaves its result in a list and gives nothing back, so no other input can be compared. `more` runs behind it.
const leaves = (more = '') => `(function (x) {
  const m = [x, 0, 0], c = [1, 1, 3, 2, 1, 0, 3, 0, 1, 1, 900, 3, 4];
  (function () {
    let p = 0, a = 0;
    while (true) switch (c[p++]) {
      case 1: a = c[p++]; m[a] = c[p++]; break;
      case 2: a = c[p++]; m[a] += m[c[p++]]; break;
      case 3: a = c[p++]; m[a] = m[a] * 3 + m[c[p++]]; if (m[c[p++]] < c[p++]) p = c[p]; else p++; break;
      case 4: return;
    }
  })();
  ${more}
  return m[1] * 2;
})(5)`;

test('the reading says whether the result was returned or left in the memory', { skip }, async () => {
  const { reading } = await readingFrom(vm({}));
  assert.equal(reading.compared, 'returned');
  const left = await readingFrom(leaves());
  assert.deepEqual([left.reading.state, left.reading.compared], ['fits', 'left'], JSON.stringify(left.reading));
});

test('a small part of what a script did does not fit, although its result is right', { skip }, async () => {
  const more = 'let h = 7; for (let i = 0; i < 400; i++) h = Math.imul(h ^ i, 31) >>> 3; m[2] = h;';
  const { reading } = await readingFrom(leaves(more));
  assert.equal(reading.state, 'open', JSON.stringify(reading));
  assert.match(reading.why[0], /^9\d% of what the script did from then on happened outside of it$/);
  assert.match(reading.why.join(), /run with the recorded input it gives the recorded result/);
});

test('without a place to run it, the program is called open', { skip }, async () => {
  const { reading, chosen } = await readingFrom(vm({}), null);
  assert.ok(chosen);
  assert.equal(reading.state, 'open');
  assert.match(reading.why.join(' '), /not run here/);
});

test('a program with steps that were not cut out does not fit the recording', { skip }, async () => {
  const [records] = await traceOf(vm({}));
  const { chosen } = await chooseVm(records, resultOf);
  assert.equal(chosen.dispatch.count, chosen.lifted.steps.length);
  // As if the place had picked one time more than the program has instructions.
  const one = await judge(records, { ...chosen.dispatch, count: chosen.dispatch.count + 1 }, resultOf, chosen);
  assert.equal(one.tried.verdict, 'same');
  const reading = readingOf({ chosen: { ...one, number: 1 }, others: [] });
  assert.equal(reading.state, 'wrong');
  assert.match(reading.why.join(), /1 of its \d+ steps could not be told apart/);
});

test('small VMs are read, and code that looks like one is not', { skip }, async () => {
  for (const [name, source] of Object.entries(yes))
    assert.equal((await readingFrom(source(INPUT))).reading.state, 'checked', name);
  // `asset` runs through a list that is built into the script, and its program does give the result.
  for (const [name, source] of Object.entries(no).filter(([n]) => n !== 'asset')) {
    const { reading } = await readingFrom(source(INPUT));
    assert.equal(reading.state, 'none', `${name}: ${JSON.stringify(reading)}`);
  }
});

// Every instruction has four numbers, so most numbers do the same as another. The program has no loop.
const MANY_NUMBERS = `(function (input) {
  var code = [0, 1, 3, 11, 4, 5, 9, 1, 7, 8, 13, 6, 2, 12, 10, 14, 15, 2, 6, 5, 3, 19], a = input, at = 0;
  while (true) {
    var op = code[at++];
    switch (op & 3) {
      case 0: a = ((a * 31) | 0) + code[at++]; break;
      case 1: a ^= a >>> 7; break;
      case 2: a = (a + code[at++]) | 0; break;
      case 3: if (op > 16) return a; a = ~a; break;
    }
  }
})(987654)`;
test('a VM with several numbers for one instruction is still a VM', { skip }, async () => {
  const { reading } = await readingFrom(MANY_NUMBERS);
  assert.equal(reading.state, 'checked', JSON.stringify(reading));
});

for (const [name, source] of Object.entries(decoys)) {
  test(`a loop beside the program is not taken for it: ${name}`, { skip }, async () => {
    const { reading } = await readingFrom(source(INPUT));
    assert.equal(reading.state, 'none', JSON.stringify(reading));
    assert.ok(reading.candidates.every((c) => c.dropped));
  });
  test(`a VM is still found beside such a loop: ${name}`, { skip }, async () => {
    const both = `${source(INPUT)};\n${vm({})}`;
    const { reading, chosen } = await readingFrom(both);
    assert.equal(reading.state, 'checked', JSON.stringify(reading));
    assert.equal(chosen.lifted.runs[0].gave, (await readingFrom(vm({}))).chosen.lifted.runs[0].gave);
  });
}

// Readers of a list whose result depends on nothing else. The first gets the list as its argument, the second goes
// through it from its end.
const READERS = {
  'a UTF-8 decoder': `(function (bytes) {
    let out = '', i = 0;
    while (i < bytes.length) {
      const c = bytes[i++];
      if (c < 128) out += String.fromCharCode(c);
      else if (c < 224) out += String.fromCharCode(((c & 31) << 6) | (bytes[i++] & 63));
      else out += String.fromCharCode(((c & 15) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63));
    }
    return out;
  })([97, 98, 195, 188, 99, 228, 189, 160, 100, 195, 159, 101, 97, 98])`,
  'a reader of Roman numerals': `(function (text) {
    let sum = 0, last = 0;
    for (let i = text.length - 1; i >= 0; i--) {
      let v;
      switch (text.charCodeAt(i)) {
        case 73: v = 1; break;
        case 86: v = 5; break;
        case 88: v = 10; break;
        case 76: v = 50; break;
        default: v = 100;
      }
      sum += v < last ? -v : v;
      last = v;
    }
    return sum;
  })('XLIVXCIXLXVIII')`,
};
for (const [name, source] of Object.entries(READERS)) {
  test(`${name} is not a VM`, { skip }, async () => {
    const { reading } = await readingFrom(source);
    assert.equal(reading.state, 'none', JSON.stringify(reading));
    assert.match(reading.candidates[0].dropped, /only unpacks/);
  });
}

// Both lists are run from the end, the second without an operand or a jump.
const BACKWARDS = {
  'with operands and a jump': `(function (input) {
    var code = [9, 5, 11, 4, 3, 3, 2, 1, 1], at = code.length - 1, a = input, n = 0;
    while (true) switch (code[at--]) {
      case 1: a += 1; break;
      case 2: a += 0; break;
      case 3: a += a === null ? 0 : a >> 1; break;
      case 4: at--; if (++n < 3) at = code.length - 1; break;
      case 5: a ^= 77; break;
      case 9: return a;
    }
  })(5)`,
  'straight, with an input': `(function (input) {
    var code = [9, 2, 1, 3, 1, 2, 3, 1], at = code.length - 1, a = input;
    while (true) switch (code[at--]) {
      case 1: a += 2; break;
      case 2: a *= 3; break;
      case 3: a ^= 77; break;
      case 9: return a;
    }
  })(5)`,
};
for (const [name, source] of Object.entries(BACKWARDS)) {
  test(`a VM that runs its list from the end is still a VM: ${name}`, { skip }, async () => {
    const { reading } = await readingFrom(source);
    assert.equal(reading.state, 'checked', JSON.stringify(reading));
  });
}

test('a VM whose list began with entries nobody recorded is open, and not refused as wrong', { skip }, async () => {
  const joined = (input, list = "'1 2'.split(' ')") => `(function (x) {
    const c = [1, 0, 3, 2, 2, 0, 0, 6, 3, 5, 3], r = [x], q = ${list};
    let p = 0, d = 0;
    while (true) switch (c[p++]) {
      case 1: q.push(r[c[p++]], c[p++]); break;
      case 2: d = c[p++]; r[c[p++]] += d; if (r[0] < 20) p = c[p]; else p++; break;
      case 6: d = c[p++]; r[d] = q.join('-'); break;
      case 5: return r[c[p++]];
    }
  })(${input})`;
  const { reading, chosen } = await readingFrom(joined(13));
  assert.equal(reading.state, 'open', JSON.stringify(reading));
  assert.match(reading.why.join(), /reads an entry of a list that is not in the recording/);
  assert.match(reading.detail, /^o\d+\[0\]/);
  // The formulas are right: with the two entries it gives the same.
  const { code } = decompile(chosen.lifted, chosen.explained);
  const made = new Function('stopped', `return ${code}`)(assert.fail);
  assert.equal(made([1, 2], 13), (0, eval)(joined(13)));
  // What the text of the script says is known.
  assert.equal((await readingFrom(joined(13, '[1, 2]'))).reading.state, 'checked');
});

test('a VM that goes on until its list ends is read if something came into its registers', { skip }, async () => {
  const until = (x) => `(function (x) {
    const c = [4, 1, 7, 6, 0, 1, 4, 1, 3, 6, 0, 1, 9, 0, 5, 6, 1, 0, 9, 1, 8, 6, 0, 1, 4, 1, 2, 6, 1, 0, 3, 0], r = [x, 0];
    let p = 0;
    while (p < c.length) switch (c[p++]) {
      case 4: r[c[p++]] = c[p++]; break;
      case 6: r[c[p++]] ^= r[c[p++]] * 5; break;
      case 9: r[c[p++]] += c[p++]; break;
      case 3: p++; break;
    }
    return r.join();
  })(${x})`;
  const { reading, chosen } = await readingFrom(until(12));
  assert.equal(reading.state, 'checked', JSON.stringify(reading));
  assert.ok(chosen);
});
