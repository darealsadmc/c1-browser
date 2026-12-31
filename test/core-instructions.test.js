// What each address of a program did, in Rust, compared with src/instructions.js. random-lifts.js says what can be set.
import { test } from 'node:test';
import { explain } from '../src/explain.js';
import { Guests } from '../src/guests.js';
import { instructionsOf } from '../src/instructions.js';
import { skip as noCore } from './core.js';
import { skip } from './hook.js';
import { compareLifts } from './random-lifts.js';
import { guestsOf, nodesOf } from './told-instructions.js';
import { fresh, liftOf } from './told-lifts.js';

function lineOf(lifted) {
  const guests = new Guests(lifted, 0);
  const { runs } = guests.main;
  const pcs = lifted.steps.map((step) => step.pc);
  return liftOf(fresh(lifted), { asks: runs.map((r) => r.index), guests: guestsOf(guests, runs[0], pcs) });
}

test('the instructions of random VMs are the same in Rust', { skip: skip || noCore }, (t) =>
  compareLifts(t, 'instructions', lineOf, (lifted) => {
    const guests = new Guests(lifted, 0);
    const explained = explain(lifted);
    return nodesOf(instructionsOf(lifted, explained, guests.main.runs, guests), explained, lifted.steps);
  }),
);
