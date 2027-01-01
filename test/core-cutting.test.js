// What the lift remembers from one step of a VM to the next, and which function it takes for the interpreter, for
// random programs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomFrom } from '../src/chosen-inputs.js';
import { answersOf, skip } from './built-core.js';
import { sameAsStored } from './stored.js';

const COUNT = 300;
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
test('what is remembered between two steps, and which function is the interpreter', { skip }, () => {
  const all = some(COUNT, (n) => programOf(1 + n));
  // The loops are a set, and nothing asks for their order.
  const sorted = (told, lines) =>
    told.map((one, i) => (lines[i][0] === 'around' ? one.split(' ').sort().join(' ') : one));
  const answers = answersOf('cutting', all).map((told, n) => sorted(told, all[n]));
  const kinds = new Set(all.flatMap((lines, n) => lines.flatMap(([what], i) => (/^(among|around)$/.test(what) ? [`${what} ${answers[n][i].slice(0, 4)}`] : [])))); // prettier-ignore
  assert.ok(kinds.size > 12, [...kinds].join()); // Both questions have many different answers.
  sameAsStored('cutting', all, answers);
});
