// Only the V8 test program of build 53 or later says in a trace what a BigInt is. With an older one a test of them
// would pass without having tried anything.
import { Shadow, stepsOf } from '../src/shadow.js';
import { traceOf } from '../src/step-traces.js';
import { HOME, skip as noHook } from './hook.js';

async function isTold() {
  const [records] = await traceOf('((a) => { const b = a * 3n; return b; })(BigInt(7))');
  let told = false;
  new Shadow(records, { put: (_, __, { v }) => (told ||= v === 21n) }).run(stepsOf(records));
  return told;
}
export const skip =
  noHook || (!(await isTold()) && `${HOME} is older than build 53 and does not trace BigInts: name another in C1_HOOK`);
