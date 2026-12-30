// A thread of test/limit.test.js that takes memory as fast as it can, until src/limit.js ends it. What is free is what
// `all` megabytes leave when both threads have taken theirs, so nothing else on the computer counts.
import { parentPort, workerData } from 'node:worker_threads';
import { filled, withLimit } from '../src/limit.js';
import { memory } from '../src/platform.js';

const { n, used, all, kept, small } = workerData;
const MEGABYTE = 1 << 20;
const before = memory().used;
const list = [];
const free = () => {
  used[n] = (memory().used - before) / MEGABYTE;
  const left = all - used[0] - used[1];
  used[2] = Math.min(used[2], left);
  return left * MEGABYTE;
};
const eat = () => {
  for (;;) list.push(filled(1000, list));
};
try {
  withLimit(() => `round ${list.length}`, eat, { kept, small, free });
} catch ({ message }) {
  parentPort.postMessage({ message, took: used[n] });
}
