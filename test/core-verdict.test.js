// Whether a place is the dispatcher of a VM in Rust, compared with src/against.js, src/is-vm.js and
// src/ordinary-picks.js. random-lifts.js says what can be set.
import { test } from 'node:test';
import { no, yes } from '../bench/lookalikes.js';
import { elsewhereText, signsOf } from '../src/against.js';
import { isVm } from '../src/is-vm.js';
import { tieOf } from '../src/ordinary-picks.js';
import { skip as noCore } from './core.js';
import { skip } from './hook.js';
import { compareLifts } from './random-lifts.js';
import { fresh, liftOf } from './told-lifts.js';

// The same place with another input: here the lift without its last third
const otherOf = (lifted) => {
  const steps = lifted.steps.slice(0, Math.floor((lifted.steps.length * 2) / 3));
  const runs = lifted.runs.map((run) => (steps.includes(run.parent?.step) ? run : { ...run, parent: null }));
  return { ...lifted, steps, runs };
};
const aboutOf = ({ cut, total, dispatch }) => ({ cut, total, picker: dispatch.code, count: dispatch.count });
const told = (s) => [
  ...[s.verdict, s.why, s.same, s.back, s.hasOperands, s.isText, s.isLoose],
  ...[s.isOneByOne, s.programs],
];

const INPUT = [9, 14, 3, 27, 8, 1, 30, 22, 5];
const more = Object.entries({ ...yes, ...no }).map(([name, source]) => [name, source(INPUT)]);

test('what is a VM, a list or a parser is the same in Rust', { skip: skip || noCore }, (t) =>
  compareLifts(
    t,
    'verdict',
    (lifted) => liftOf(fresh(lifted), { ...aboutOf(lifted), other: JSON.parse(liftOf(fresh(otherOf(lifted)))) }),
    (lifted) => {
      const { signs, work, share, missing, kind } = signsOf(lifted, lifted.dispatch);
      const compared = told(isVm(lifted, otherOf(lifted)));
      return [tieOf(lifted), compared, told(signs), work, share, missing, kind, elsewhereText(work)];
    },
    // Nothing in it picks code by a number.
    { more, without: ['sort'] },
  ),
);
