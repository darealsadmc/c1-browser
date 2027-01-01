// The meaning of opcodes in Rust, compared with src/explain.js. random-lifts.js says what can be set.
import { test } from 'node:test';
import { explain } from '../src/explain.js';
import { skip as noCore } from './built-core.js';
import { skip } from './hook.js';
import { compareLifts } from './random-lifts.js';
import { explainedOf, fresh, liftOf } from './told-lifts.js';

test('the opcodes of random VMs mean the same in Rust', { skip: skip || noCore }, (t) =>
  compareLifts(
    t,
    'explain',
    (lifted) => liftOf(fresh(lifted)),
    (lifted) => explainedOf(lifted, explain(lifted)),
  ),
);
