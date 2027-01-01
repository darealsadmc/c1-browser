// What a script read most by number, once from the values alone and once by following every value.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { no, yes } from '../bench/lookalikes.js';
import { wholeQuestion } from '../src/core.js';
import { dispatchInJavaScript, lift, unwatchedIn } from '../src/lift.js';
import { mostRead, mostReadFollowed, mostReadText } from '../src/most-read.js';
import { stepsOf } from '../src/shadow.js';
import { StepCheck } from '../src/step-check.js';
import { traceOf } from '../src/step-traces.js';
import { saidOf, skip as noCore } from './core.js';
import { skip } from './hook.js';

const INPUT = [9, 14, 3, 27];
const LIST = 'const list = Array.from({ length: 40 }, (_, n) => n * 3); let sum = 0;';
const counts = (all) => all.map(({ v, reads, addresses }) => [v.what ?? 'string', reads, addresses]);
const filesOf = (records) => ({ question: wholeQuestion(records), steps: stepsOf(records) });
const sameInRust = (records) => assert.equal(saidOf('most-read', filesOf(records)), mostReadText(records));
const both = (records) => {
  const quick = mostRead(records);
  assert.deepEqual(quick, mostReadFollowed(records));
  if (!noCore) sameInRust(records);
  return counts(quick);
};

// { script, most }: what was read, how often and at how many addresses
const KNOWN = {
  'a list': { script: `${LIST} for (let k = 0; k < 200; k++) sum += list[k % 40]; sum`, most: [['Array', 200, 40]] },
  'a text by a name that is looked up': {
    script: `const names = ['charCodeAt'], text = 'abcdefghijklmnopqrst'; let sum = 0;
      for (let k = 0; k < 300; k++) sum += text[names[k % 1]](k % 20); sum`,
    most: [['string', 300, 20]],
  },
  'pieces of a text, also with a borrowed function': {
    script: `const text = 'abcdefghijklmnopqrst', { slice, charCodeAt } = ''; let out = 0;
      for (let k = 0; k < 100; k++) {
        out += text.slice(k % 20, (k % 20) + 2).length + slice.call(text, k % 20, (k % 20) + 2).length;
        out += charCodeAt.call(text, k % 20) + text.charAt(k % 20).length + text.at().length;
      } out`,
    most: [['string', 500, 20]],
  },
  'a text whose first letter is only read without a number': {
    script: `const text = 'abcdefghijklmnopqrst'; let out = 0;
      for (let k = 0; k < 120; k++) out += text.at().length + text[1 + (k % 12)].length; out`,
    most: [['string', 240, 13]],
  },
  'a list with a getter': {
    script: `${LIST} Object.defineProperty(list, 5, { get() { return sum & 1; } });
      for (let k = 0; k < 200; k++) sum += list[k % 40]; sum`,
    most: [['Array', 195, 39]],
  },
  'taken from the end, after a built-in function changed the length': {
    script: `${LIST} for (let k = 0; k < 6; k++) {
        Array.prototype.push.apply(list, [1, 2, 3]);
        for (let n = list.length; n > 20; n--) sum += list.pop();
        Array.prototype.push.apply(list, Array(20).fill(k)); sum += list.length;
      } sum`,
    most: [['Array', 23 + 5 * 23, 23]],
  },
  'lists that generators hold, several at once': {
    script: `function* each(list) { for (let k = 0; k < 200; k++) yield list[k % 30]; }
      const [a, b] = [1, 2].map((n) => each(Array.from({ length: 30 }, (_, k) => k * n))); let sum = 0;
      for (let k = 0; k < 200; k++) sum += a.next().value - b.next().value; sum`,
    most: [
      ['Array', 200, 30],
      ['Array', 200, 30],
    ],
  },
};
for (const [name, { script, most }] of Object.entries(KNOWN))
  test(`what was read most is known: ${name}`, { skip }, async () => {
    const [records] = await traceOf(script);
    assert.deepEqual(both(records), most);
  });

test('what was read most is the same with and without following the values', { skip }, async () => {
  const scripts = [...Object.values(yes), ...Object.values(no)].map((make) => make(INPUT));
  for (const script of scripts) both((await traceOf(script))[0]);
});

test('a trace that ends inside of a read does not count it', { skip }, async () => {
  const [records] = await traceOf(KNOWN['a list'].script);
  const steps = stepsOf(records);
  // The end can only be between two entries, where the hook ends a trace.
  const check = new StepCheck(records, steps, {}, { generates: false });
  const ends = [];
  while (check.p < steps.length) {
    check.run(check.p + 1);
    ends.push(check.p);
  }
  let waited = 0;
  for (const end of ends.slice(-400)) {
    const part = records.filter((r) => r.kind !== 'Steps');
    part.push({ kind: 'Steps', fields: { value: steps.subarray(0, end) } });
    both(part);
    waited += new StepCheck(part).run().waiting.length > 0;
  }
  assert.ok(waited > 20, `${waited}`);
});

// mostReadFollowed() counts these too.
const BY_ITSELF = `const list = Array.from({ length: 30 }, (_, n) => (x) => x + n); let sum = 0;
  for (let k = 0; k < 9; k++) sum += list.map((f) => f(k)).length + list.at(k)(k);
  for (let k = 0; k < 120; k++) sum += list[k % 10](k); sum`;
test(
  'a list that functions of the language read counts only what the script read',
  { skip: skip || noCore },
  async () => {
    const [records] = await traceOf(BY_ITSELF);
    assert.deepEqual(counts(mostRead(records)), [['Array', 120, 10]]);
    sameInRust(records);
  },
);

// The same trace as if nobody had watched the functions with these names: V8 writes down what they give all the same.
function notWatching(records, names) {
  const codes = records.filter((r) => r.kind === 'FunctionCode' && names.includes(r.fields.name));
  const numbers = new Set(codes.map((r) => r.fields.object));
  const steps = stepsOf(records);
  const kept = [];
  let [inside, isNew] = [null, false];
  const enter = (frame) => {
    isNew = !inside && numbers.has(frame.program.code.number);
    if (isNew) inside = frame;
  };
  const leave = (frame) => frame === inside && (inside = null);
  const check = new StepCheck(records, steps, { enter, leave }, { generates: false });
  while (check.p < steps.length) {
    const [from, wasInside] = [check.p, !!inside];
    isNew = false;
    check.run(from + 1);
    if (!wasInside && !isNew) kept.push(steps.subarray(from, check.p));
  }
  const rest = records.filter((r) => r.kind !== 'Steps' && !codes.includes(r));
  return [...rest, { kind: 'Steps', fields: { value: Buffer.concat(kept) } }];
}
const SEVERAL = `const one = (x) => x, two = (x) => x + 1, three = (x) => x + 2; let sum = 0;
  for (let k = 0; k < 9; k++) { sum += two(k) + three(k); if (k > 6) sum += one(k); }`;
for (const [name, script] of Object.entries({ 'no VM': SEVERAL, 'a VM': `${SEVERAL} ${Object.values(yes)[0](INPUT)}` }))
  test(`functions that nobody watched are the same in Rust: ${name}`, { skip: skip || noCore }, async () => {
    const records = notWatching((await traceOf(script))[0], ['one', 'two', 'three']);
    const dispatch = dispatchInJavaScript(records);
    assert.equal(!!dispatch, name === 'a VM');
    if (dispatch) lift(records, { dispatch });
    const all = [...unwatchedIn(records)];
    // In the order in which they ran first, and not as they stand in the script
    const counts = all.map(([, count]) => count);
    assert.deepEqual(counts, [9, 9, 2]);
    assert.deepEqual(saidOf('unwatched', filesOf(records)), all);
  });
