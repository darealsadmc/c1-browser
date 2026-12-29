import { test } from 'node:test';
import { comesBack } from './hard-programs.js';
import { skip } from './hook.js';

// The number decides which letters the program is written in, and so how much of it looks like a list of numbers.
for (const seed of [5, 1, 23])
  test(`functions come back out of a VM with a program in a text, ${seed}`, { skip }, () =>
    comesBack({ seed, inText: true }),
  );
