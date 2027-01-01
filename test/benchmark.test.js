// The known answers of the benchmark have to be right themselves. Nothing here runs the analysis.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { instead, scoreProgram, tryProgram } from '../bench/benchmark/analyse.js';
import { CASES, caseNamed, QUICK } from '../bench/benchmark/cases.js';
import { judge, statesFor } from '../bench/benchmark/compare.js';
import { Held } from '../bench/benchmark/inside.js';
import { brokenPrograms, changesSince, wrongWithoutDoubt } from '../bench/benchmark/numbers.js';
import { walk } from '../bench/benchmark/truth.js';
import { firstBreak } from '../bench/benchmark/sizes.js';
import { FORMS, sizedVm } from '../bench/benchmark/size-vm.js';

for (const { name } of CASES) {
  test(`the known answers of ${name} give what the script gives`, () => {
    const { script, answer, given = (args) => args, seen, second, unseen, layers } = caseNamed(name);
    for (const args of [seen, second, ...unseen]) {
      const right = answer(args);
      assert.deepEqual(vm.runInThisContext(`(() => { return eval(${JSON.stringify(script(args))}); })()`), right);
      for (const layer of layers) assert.deepEqual(walk(layer, given(args)).returns, right);
    }
  });
}

test('a list keeps its length when the program read behind its end', () => {
  // As the recording has it: entries 1 and 5 were read of a list of two.
  const [list, cells] = [
    new Held({ o: 7, what: 'Array', about: '2' }),
    new Map(Object.entries({ 7.1: 4, 7.5: undefined })),
  ];
  const made = { code: '(list) => list.length', params: [{ value: list }], initial: { cells }, globals: new Map() };
  const known = { given: (args) => args, seen: [0], answer: () => 2 };
  assert.deepEqual(tryProgram(made, known, [0]), { verdict: 'right' });
});

test('a run that the clock stopped before it computed anything is done again', () => {
  const given = { given: (args) => args, seen: [1], answer: ([n]) => n + 1 };
  const made = (code) => ({ code, params: [{ value: 1 }], initial: { cells: new Map() }, globals: new Map() });
  // The clock is the test's own: `each` says for how long each run computes, and whether it is stopped.
  const machineWith = (each) => {
    let [runs, computed] = [0, 0];
    return {
      computed: () => computed,
      run(script) {
        const { ms, isStopped } = each(runs++);
        computed += ms;
        if (isStopped) throw Object.assign(new Error('timed out'), { code: 'ERR_SCRIPT_EXECUTION_TIMEOUT' });
        return script.runInThisContext();
      },
      runs: () => runs,
    };
  };
  const tried = (each) => {
    const machine = machineWith(each);
    const { verdict } = tryProgram(made('(n) => n + 1'), given, [5], { machine });
    return [verdict, machine.runs()];
  };
  // The computer did something else the first time.
  assert.deepEqual(
    tried((n) => ({ ms: 1, isStopped: n === 0 })),
    ['right', 2],
  );
  // One that never ends is a fault and is not tried five times.
  assert.deepEqual(
    tried(() => ({ ms: 3000, isStopped: true })),
    ['broken', 1],
  );
  assert.deepEqual(
    tried(() => ({ ms: 1, isStopped: true })),
    ['broken', 5],
  );
});

test('an argument is found again when the recording only has the entries that were read', () => {
  const held = [];
  held.length = 4;
  held[1] = 1000;
  const seen = [16, [5, 1000, 2, 77]];
  assert.deepEqual(instead(held, seen, [1, [9, 9]]), [9, 9]);
  held[1] = 1001;
  assert.equal(instead(held, seen, [1, [9, 9]])[1], 1001);
  assert.equal(instead(16, seen, [1, [9, 9]]), 1);

  // Registers that begin with the arguments; the second one is overwritten before anything reads it.
  const registers = [5, , 0, 0]; // eslint-disable-line no-sparse-arrays
  assert.deepEqual(instead(registers, [5, 9], [70, 80]), [70, 80, 0, 0]);
  assert.deepEqual(instead([6, 9, 0, 0], [5, 9], [70, 80]), [6, 9, 0, 0], 'another list');
});

test('a VM of any size gives what its known answers give, however its program is kept', () => {
  for (const form of FORMS) {
    for (const size of [
      { length: 1000, opcodes: 20 },
      { length: 20_000, opcodes: 250 },
    ]) {
      const made = sizedVm({ ...size, steps: 10_000, form });
      const right = vm.runInNewContext(made.script([5, 9]));
      assert.equal(walk(made.layer, [5, 9]).returns, right);
      assert.ok(Math.abs(made.bytes.length / size.length - 1) < 0.05, `${made.bytes.length} bytes`);
      assert.equal(new Set(made.bytes.filter((_, at) => made.layer.instructions.has(at))).size, size.opcodes);
    }
  }
});

test('what broke first is told from where a measurement ended', () => {
  const layer = { dispatcher: 'right', missed: 0, formulas: { wrong: 0 } };
  const good = { stage: 'done', failed: null, layer, program: { right: 3, wrong: 0, unknown: 0 } };
  assert.equal(firstBreak(good), null);
  assert.match(firstBreak({ ...good, isCut: true }), /^trace size/);
  assert.equal(firstBreak({ stage: 'lift', failed: 'memory' }), 'memory: finding and lifting');
  assert.equal(firstBreak({ stage: 'trace', failed: 'Error: The script ran for too long' }), 'time: writing the trace');
  assert.match(firstBreak({ ...good, layer: { ...layer, dispatcher: 'none' } }), /^analysis/);
  assert.match(firstBreak({ ...good, program: { right: 2, wrong: 1, unknown: 0 } }), /^analysis: answers 1 wrong/);
});

// One instruction, r2 = r0 + r1 at 5, and what a listing could say about it.
const layer = {
  instructions: new Map([[5, { number: 1, name: 'add' }]]),
  step(at, r) {
    r[2] = r[0] + r[1];
    return { next: 9 };
  },
};
const said = (does, more = {}) => [
  { explained: true, ways: [{ when: '', calls: [], does, go: '-> 9', ran: true, ...more }] },
];
const verdict = (rows) => judge(layer, 5, rows, statesFor([{ 0: 3, 1: 4 }], 1)).verdict;

test('a formula counts as right only if it holds for registers that were not recorded', () => {
  assert.equal(verdict(said('r2 = r0 + r1;')), 'right');
  assert.equal(verdict(said('r2 = r1 - -r0;')), 'right');
  assert.equal(verdict(said('r2 = 7;')), 'wrong');
  assert.equal(verdict(said('r2 = r0 - r1;')), 'wrong');
  assert.equal(verdict(said('r3 = r0 + r1;')), 'wrong');
  assert.equal(verdict(said('r2 = r0 + r1; r0 = 0;')), 'wrong');
  assert.equal(verdict(said('r2 = r0 + r1;', { go: '-> 10' })), 'wrong');
});

test('what a listing says it does not know is no wrong answer', () => {
  assert.equal(verdict(undefined), 'unknown');
  assert.equal(verdict([{ explained: false, ways: [] }]), 'unknown');
  assert.equal(verdict(said('r2 = r0 + r1;', { ran: false })), 'unknown');
  assert.equal(verdict(said('r2 = r0 + r1;', { when: 'r0 === 3' })), 'partly');
  assert.equal(verdict(said('r2 = r0 + other;')), 'not compared');
});

test('a variable of the interpreter that makes no difference to the registers does not stop the comparison', () => {
  assert.equal(verdict(said('f2.x = (f2.x ^ 5) * 31 & 65535; r2 = r0 + r1;')), 'right');
  assert.equal(verdict(said('f2.x = f2.x ^ 5; r2 = r0 - r1;')), 'wrong');
  assert.equal(verdict(said('r2 = r0 + r1 + f2.x;')), 'not compared');
  assert.equal(verdict(said('r2 = f2.x.Math;')), 'not compared', 'a field of it');
  assert.equal(verdict(said('r2 = f2.x ? r0 + r1 : r0;')), 'not compared');
});

test('the quick check has every case it names, with numbers to hold it against, and does not judge time', () => {
  const kept = JSON.parse(fs.readFileSync(new URL('../bench/benchmark/kept.json', import.meta.url), 'utf8'));
  for (const name of QUICK) {
    const { part } = CASES.find((one) => one.name === name);
    assert.equal(kept[`${part} ${name} failed`], 0, name);
    assert.ok(kept[`${part} ${name} answers right`] > 0, name);
  }
  const before = { 'own a failed': 0, 'own a answers right': 4, 'own a seconds': 2 };
  const slow = { ...before, 'own a seconds': 60 };
  assert.deepEqual(changesSince(before, slow, { isTimed: false }), { lines: [], worse: false });
  assert.equal(changesSince(before, slow).worse, true);
  const broken = { 'own a failed': 1, 'own a answers right': 0 };
  assert.deepEqual(changesSince(before, broken).lines, [
    'WORSE    own a failed: 0 -> 1',
    'WORSE    own a answers right: 4 -> 0',
  ]);
});

test('a program that fails is told from one that gives a wrong answer or stops', () => {
  const same = (values) => values;
  const about = { given: same, seen: [4], answer: ([n]) => n + 1 };
  const score = (code) => {
    const { examples, ...counts } = scoreProgram({ code, params: [], initial: new Map() }, about, [[4]]);
    return counts;
  };
  const none = { right: 0, wrong: 0, broken: 0, unknown: 0 };
  assert.deepEqual(score('function vm() { return 5; }'), { ...none, right: 1 });
  assert.deepEqual(score('function vm() { return 6; }'), { ...none, wrong: 1 });
  assert.deepEqual(score('function vm() { return r3; }'), { ...none, broken: 1 });
  assert.deepEqual(score('function vm() { return null.x; }'), { ...none, broken: 1 });
  assert.deepEqual(score("function vm() { stopped('never ran'); }"), { ...none, unknown: 1 });
  assert.deepEqual(score('function vm() { return'), { ...none, unknown: 1 });

  const now = { 'own a answers broken': 2, 'own a fresh on broken': 1, 'own a answers wrong': 4 };
  assert.deepEqual(brokenPrograms({}, now), { total: 3, cases: [{ name: 'own a', count: 3, known: 0, ran: true }] });
});

test('wrong answers are counted over all cases, and new ones are told from known ones', () => {
  const before = {
    'own a answers wrong': 0,
    'blind b answers wrong': 4,
    'blind b fresh on wrong': 7,
    'blind c answers wrong': 1,
  };
  const now = { 'own a layer1 formulas wrong': 2, 'own a answers right': 3, 'blind c answers wrong': 0 };
  assert.deepEqual(wrongWithoutDoubt(before, now), {
    total: 13,
    cases: [
      { name: 'own a', count: 2, known: 0, ran: true },
      { name: 'blind b', count: 11, known: 11, ran: false },
    ],
  });
});

test('code that gets much longer is named, also in the quick check, but it is no fault', () => {
  const kept = { 'own a failed': 0, 'own a lines': 40 };
  const isQuick = { isTimed: false };
  assert.deepEqual(changesSince(kept, { ...kept, 'own a lines': 55 }, isQuick).lines, []);
  assert.deepEqual(changesSince(kept, { ...kept, 'own a lines': 3271 }, isQuick), {
    lines: ['changed  own a lines: 40 -> 3271'],
    worse: false,
  });
});

test('a change between two runs is named, and time only when it is large', () => {
  const before = { 'own a failed': 0, 'own a layer1 formulas right': 9, 'own a seconds': 2, 'own gone failed': 0 };
  const now = { 'own a failed': 0, 'own a layer1 formulas right': 8, 'own a seconds': 2.9 };
  assert.deepEqual(changesSince(before, now), { lines: ['WORSE    own a layer1 formulas right: 9 -> 8'], worse: true });
  assert.deepEqual(changesSince(now, { ...now, 'own a layer1 formulas right': 9 }), {
    lines: ['better   own a layer1 formulas right: 8 -> 9'],
    worse: false,
  });
});
