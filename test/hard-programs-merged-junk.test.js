import { test } from 'node:test';
import { comesBack } from './hard-programs.js';
import { skip } from './hook.js';

test('functions come back out of a VM with merged opcodes and junk code', { skip }, () =>
  comesBack({ seed: 4, merged: true, junk: true }),
);
