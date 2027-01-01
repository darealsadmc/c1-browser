// What each address of a program did, in Rust, compared with src/instructions.js. random-lifts.js says what can be set.
import { test } from 'node:test';
import { explain } from '../src/explain.js';
import { Guests } from '../src/guests.js';
import { instructionsOf } from '../src/instructions.js';
import { skip as noCore } from './built-core.js';
import { skip } from './hook.js';
import { compareLifts } from './random-lifts.js';
import { nodesOf } from './told-instructions.js';
import { fresh, liftOf } from './told-lifts.js';

const lineOf = (lifted) => liftOf(fresh(lifted));

test('the instructions of random VMs are the same in Rust', { skip: skip || noCore }, (t) =>
  compareLifts(t, 'instructions', lineOf, (lifted) => {
    const guests = new Guests(lifted, 0);
    const explained = explain(lifted);
    return nodesOf(instructionsOf(lifted, explained, guests.main.runs, guests), explained, guests, lifted);
  }),
);
