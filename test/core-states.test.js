// Two stores of the lift, asked every question after random recordings: the states of a VM, and what variables hold
// before a run.
import { test } from 'node:test';
import { randomFrom } from '../src/chosen-inputs.js';
import { answersOf, skip } from './built-core.js';
import { sameAsStored } from './stored.js';

const COUNT = 300;
// Values as c1-compare reads them
const VALUES = [0, 1, 2, 7, 1.5, 'a', 'ab', '', true, false, null, { n: '-0' }, { n: 'NaN' }, { u: 0 }, { x: 0 }];
for (const n of [1, 3, 4]) VALUES.push({ o: n });
const ANY = [...VALUES, 'lost'];

/** What the lift tells of a run, in a random order. `isLong`: with lists of more than a thousand entries */
function recordingOf(seed) {
  const next = randomFrom(seed);
  const below = (n) => next() % n;
  const any = (all) => all[below(all.length)];
  const spot = () => (below(3) ? [1 + below(3), below(5)] : [below(2), 1 + below(2), below(3)]);
  const by = () => [below(3), ...(below(4) ? [below(3)] : [])];
  const [lines, runs] = [[], 1 + below(3)];
  let [steps, at] = [0, 0];
  const begin = () => {
    at += below(3);
    lines.push(['begin', any([0, 1, 2, 3, 4, { n: '-0' }, 'text']), below(4), below(runs), at]);
    steps++;
  };
  begin();
  const step = () => (below(3) ? steps - 1 : below(steps));
  const happens = [
    begin,
    begin,
    begin,
    () => lines.push(['kind', below(steps), below(4)]),
    ...Array(4).fill(() => lines.push(['read', spot(), below(runs), any(VALUES)])),
    ...Array(4).fill(() => lines.push(['write', spot(), below(runs), any(ANY), step()])),
    () =>
      lines.push([
        'shorten',
        1 + below(3),
        below(4),
        below(5),
        below(runs),
        step(),
        ...by().concat(0).slice(0, 2),
        [below(5)],
      ]),
    () => lines.push(['change', [1 + below(3), below(5)], any(ANY), steps - 1 - (steps > 1 ? below(2) : 0), ...by()]),
    () => below(3) || lines.push(['lose', 1 + below(3), steps - 1, ...by()]),
    () => below(6) || lines.push(['shorten', 1 + below(3), below(3), below(2) ? 1002 : 1000, 0, steps - 1, 0, 1, []]),
  ];
  for (let n = 0; n < 20 + below(60); n++) any(happens)();
  return lines;
}
/** Two places of functions of the language are told apart up to 252 of them. */
function manyCalls() {
  const lines = [['begin', 1, 0, 0, 0]];
  for (let n = 0; n < 300; n++) lines.push(['change', [1, n % 5], n, 0, n, n % 7]);
  return [...lines, ['begin', 2, 0, 0, 1]];
}

test('the states of a VM', { skip }, () => {
  const recordings = Array.from({ length: COUNT }, (_, n) => recordingOf(1 + n));
  sameAsStored('states', recordings, answersOf('states', recordings));
});
test('so many functions of the language that some are not told apart', { skip }, () => {
  sameAsStored('many-calls', [manyCalls()], answersOf('states', [manyCalls()]));
});

// ---- What variables hold before a run
/** What functions outside of any run do, with calls inside of each other and objects that only a later run uses */
function beforeRuns(seed) {
  const next = randomFrom(seed);
  const below = (n) => next() % n;
  const [lines, open] = [[], []];
  let [calls, nodes, run] = [0, 0, 0];
  const enter = () => {
    open.push([++calls, 1 + below(3)]);
    lines.push(['enter', ...open.at(-1)]);
  };
  const happens = [
    enter,
    () => open.length && lines.push(['leave', ...open.splice(below(4) ? -1 : below(open.length), 1)[0]]),
    ...Array(3).fill(() => open.length && lines.push(['put', ...open.at(-1), below(3), ++nodes])),
    () => lines.push(['put', 100 + below(3), 1 + below(4), below(3), ++nodes]),
    () => lines.push(['set', below(8), below(40), ++nodes]),
    () => lines.push(['delete', below(8), below(40)]),
    () => lines.push(['uses', below(8), run + below(3)]),
    ...Array(3).fill(() => lines.push(['write', below(8), below(3), ++nodes, run])),
    () => lines.push(['begin', (run += below(2))]),
  ];
  for (let n = 0; n < 20 + below(200); n++) happens[below(happens.length)]();
  return lines;
}
test('what variables hold before a run', { skip }, () => {
  const all = Array.from({ length: COUNT }, (_, n) => beforeRuns(1 + n));
  sameAsStored('before', all, answersOf('before', all));
});
