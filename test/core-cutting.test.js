// What the lift in Rust remembers from one step of a VM to the next, and which function it takes for the interpreter,
// is the same as in src/lift.js. `C1_SEED` and `C1_COUNT` choose other random programs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomFrom } from '../src/chosen-inputs.js';
import { EachStep, Handlers, interpreterAmong, withLoopAround } from '../src/lift.js';
import { Ref } from '../src/shadow.js';
import { answersOf, skip } from './core.js';

const [SEED, COUNT] = [Number(process.env.C1_SEED ?? 1), Number(process.env.C1_COUNT ?? 300)];
const [PLACES, FUNCTIONS] = [12, 9];
const some = (n, make) => Array.from({ length: n }, (_, i) => make(i));

function programOf(seed) {
  const next = randomFrom(seed);
  const below = (n) => next() % n;
  const [lines, ranges] = [[], [2 + below(3), 1 + below(4)]];
  let step = 0;
  // Most steps write the same places, or nothing would be written in every step.
  const usual = some(2, () => below(PLACES));
  const steps = () => {
    for (let n = below(30); n > 0; n--) {
      step++;
      for (const place of usual) if (below(40)) lines.push(['step', place, step]);
      if (below(3)) lines.push(['step', below(PLACES), step]);
    }
  };
  const site = () => [below(ranges[0]), below(4) * 5];
  const heads = (n) => [...new Map(some(below(n), site).map((one) => [text(one), one])).values()]; // Each once
  const loops = () => some(5, () => some(below(3), (n) => [n * 5 + below(2) * 5, 10 + below(20)]));
  const frames = () => some(below(6), () => [below(ranges[0]), below(6) ? below(30) : null]);
  const run = () => [below(8) ? below(ranges[1]) : null, below(12) ? heads(5) : null];
  const happens = [
    steps,
    () => lines.push(['begins']),
    ...some(3, () => () => lines.push(['round', below(3), some(below(4), () => below(PLACES))])),
    () => lines.push(['add', below(FUNCTIONS)]),
    () => lines.push(['found', below(FUNCTIONS), below(4), below(3)]),
    () => lines.push(['wrote', below(4), below(3), below(3) > 0]),
    ...some(4, () => () => lines.push(['among', frames(), heads(4), loops(), below(2) > 0])),
    ...some(4, () => () => {
      lines.push(['around', heads(3), some(below(4), () => heads(4)), some(below(5), run)]);
    }),
  ];
  for (let n = 0; n < 5 + below(40); n++) happens[below(happens.length)]();
  return lines;
}

const text = ([code, offset]) => `${code}:${offset}`;
const functionOf = (id) => new Ref(id, 'function', '');
// The function in `among` has a loop for each of its pairs, also two with the same beginning.
const codeOf = (number, loops) => ({
  number,
  at: new Map(loops.map(([head, offset], n) => [n, { offset, name: 'JumpLoop', operands: [0, head] }])),
});
function fromJavaScript(lines) {
  const [each, handlers] = [new EachStep(), new Handlers()];
  const HAPPENS = {
    step: (place, n) => each.wrote(place, n),
    begins: () => each.begins(),
    round: (head, written) => each.goesRound(head, written),
    add: (id) => handlers.add(functionOf(id)),
    found: (id, object, key) =>
      handlers.found({ op: 'cell', cell: `${object}.${key}`, v: functionOf(id), args: [{ v: functionOf(object) }] }),
    wrote: (object, key, isCode) =>
      handlers.wrote(`${object}.${key}`, isCode ? functionOf(0) : 1, { v: functionOf(object) }),
  };
  const digits = (n, is) => some(n, (i) => Number(is(i))).join('');
  return lines.map(([what, ...given]) => {
    if (what === 'among') {
      const [frames, heads, loops, isInner] = given;
      const codes = loops.map((all, number) => codeOf(number, all));
      const frame = ([code, offset]) => ({ code: codes[code], last: offset === null ? null : { offset } });
      const running = frames.map(frame);
      return `${interpreterAmong(running, new Set(heads.map(text)), isInner)}`;
    }
    if (what === 'around') {
      const [heads, passed, runs] = given;
      const dispatch = {
        heads: new Set(heads.map(text)),
        passed: new Map(passed.map((all, n) => [n, all.map(text)])),
      };
      const told = runs.map(([caller, goesOn]) => ({ caller: caller ?? undefined, goesOn: goesOn?.map(text) ?? null }));
      const found = withLoopAround(dispatch, told);
      return found ? [...found.heads].join(' ') : 'none';
    }
    HAPPENS[what](...given);
    return [
      digits(PLACES, (n) => each.has(n) === true),
      digits(PLACES, (n) => each.wasWritten(n)),
      digits(PLACES, (n) => each.changesInLoops(n)),
      digits(FUNCTIONS, (n) => handlers.wasPicked(functionOf(n))),
      digits(FUNCTIONS * 4, (n) => handlers.has(functionOf(Math.floor(n / FUNCTIONS)), functionOf(n % FUNCTIONS))),
    ].join(' ');
  });
}
test('the core remembers the same between two steps, and finds the same interpreter', { skip }, () => {
  const all = some(COUNT, (n) => programOf(SEED + n));
  const kinds = new Set();
  for (const [n, answers] of answersOf('cutting', all).entries()) {
    const expected = fromJavaScript(all[n]);
    // The loops are a set, and nothing asks for their order.
    const sorted = (told) => told.map((one, i) => (all[n][i][0] === 'around' ? one.split(' ').sort().join(' ') : one));
    assert.deepEqual(sorted(answers), sorted(expected), `${SEED + n}`);
    all[n].forEach(([what], i) => /^(among|around)$/.test(what) && kinds.add(`${what} ${expected[i].slice(0, 4)}`));
  }
  assert.ok(kinds.size > 12, [...kinds].join()); // Both questions have many different answers.
});
