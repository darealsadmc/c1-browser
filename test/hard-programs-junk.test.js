import { test } from 'node:test';
import { comesBack } from './hard-programs.js';
import { skip } from './hook.js';

test('functions come back out of a VM with junk code', { skip }, () => comesBack({ seed: 3, junk: true }));
