import { test } from 'node:test';
import { comesBack } from './hard-programs.js';
import { skip } from './hook.js';

test('functions come back out of a VM with plain opcodes', { skip }, () => comesBack({ seed: 1 }));
