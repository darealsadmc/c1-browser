// What the runs of a VM left behind, and how that is compared with a program, in Rust and in src/recorded-result.js.
// random-lifts.js says what can be set.
import { test } from 'node:test';
import { HELPERS, memoryAfter, recorded } from '../src/recorded-result.js';
import { Ref } from '../src/shadow.js';
import { skip as noCore } from './built-core.js';
import { skip } from './hook.js';
import { compareLifts } from './random-lifts.js';
import { RESULTS } from './result-programs.js';
import { fresh, liftOf, valueOf } from './told-lifts.js';

const byNumber = ([a], [b]) => a - b;
const leftBy = (lifted, names) =>
  lifted.runs.map((run) => {
    const { cells, seen, gone, changed, since } = memoryAfter(lifted, run);
    const found = recorded(lifted, run, names);
    return [
      [...cells].map(([place, v]) => [place, valueOf(v, true), seen.has(place), gone.has(place)]),
      [...changed].sort((a, b) => a - b),
      [...since].map(([id, later]) => [id, later.size]).sort(byNumber),
      found && [found.checks, found.more, found.gaps, found.text, found.compared],
    ];
  });
// Every other object of the browser has a name in the program.
// An object of a kind that only the browser has, in the place of some of the results
const withOther = (lifted) => {
  const other = ({ id }) => new Ref(9_000_000 + id, 'other', lifted.steps.length % 2 ? 'HTMLDivElement' : '');
  const runs = lifted.runs.map((run) =>
    (run.gave?.id + lifted.steps.length) % 3 === 0 ? { ...run, gave: other(run.gave) } : run,
  );
  return { ...lifted, runs };
};
const namesOf = ({ globals }) => new Map([...globals.keys()].filter((_, n) => n % 2).map((id, n) => [id, `o${n + 1}`]));

test('what a run left and gave is told the same in Rust', { skip: skip || noCore }, (t) =>
  compareLifts(
    t,
    'left',
    (lifted) => liftOf(fresh(withOther(lifted)), { called: [...namesOf(lifted)] }, { hasBig: true }),
    (lifted) => [HELPERS, ...leftBy(withOther(lifted), namesOf(lifted))],
    { more: Object.entries(RESULTS) },
  ),
);
