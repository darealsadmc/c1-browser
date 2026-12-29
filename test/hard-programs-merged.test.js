import { test } from 'node:test';
import { comesBack } from './hard-programs.js';
import { skip } from './hook.js';

test('functions come back out of a VM with merged opcodes', { skip }, () => comesBack({ seed: 2, merged: true }));
