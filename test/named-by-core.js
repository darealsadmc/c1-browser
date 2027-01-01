// The known algorithms that core/src/flow names in programs that a test wrote itself, in the form of src/algorithms.js
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { numbersOf } from '../src/algorithm-runs.js';
import { programOf as built } from './built-core.js';

const str = JSON.stringify;

/** A formula as src/bin/c1-compare.rs reads it. A place that was a key has only the name of what JSON cannot write. */
function told(v) {
  if (Array.isArray(v) && v[0] === 'num' && v.length > 3) return ['num', v[3] === 'undefined' ? { u: 0 } : { n: v[3] }];
  if (Array.isArray(v)) return v.map(told);
  if (v === undefined) return { u: 0 };
  if (typeof v === 'bigint') return { b: String(v) };
  return v !== null && typeof v === 'object' ? { x: 0 } : v;
}
const toldEnd = ({ test, yes, no, go, returns }) =>
  test ? { test: told(test), yes: toldEnd(yes), no: toldEnd(no) } : { go, ...(returns && { returns: told(returns) }) };
const toldStatement = ({ to, f, pc, wild, fn, flag }) => ({
  to: told(to),
  f: told(f),
  pc,
  ...(wild && { wild }),
  ...(fn !== undefined && { fn }),
  ...(flag && { flag: told(flag) }),
});
const toldBlock = ({ id, pc, body, end }) => ({ id: String(id), pc, body: body.map(toldStatement), end: toldEnd(end) });
const toldStep = ({ pc, stretches }) => [pc, ...stretches[0].effects.map(({ v, target }) => [v, target])];
/** What src/algorithms.js takes, with the steps of a recording, as src/bin/c1-compare.rs reads it */
function lineOf({ functions, initial }) {
  return str({
    functions: functions.map(({ name, blocks, steps, given }) => ({
      id: String(name),
      entry: blocks[0]?.id ?? '',
      blocks: blocks.map(toldBlock),
      ...(steps && { steps: steps.map(toldStep) }),
      given: [...(given ?? [])].map(([place, v]) => [told(JSON.parse(place)), v]),
    })),
    cells: [...initial.cells].map(([place, v]) => {
      const [, id, key] = /^(\d+)\.(\d+)$/.exec(place) ?? [];
      return id === undefined ? [null, null, told(v)] : [Number(id), Number(key), told(v)];
    }),
  });
}
/** The steps from which numbersOf() makes the numbers of a run again */
const stepsOf = ({ values, lines }) => [
  { pc: -1, stretches: [{ effects: [...values].map((v) => ({ v, target: false })) }] },
  ...[...lines].flatMap(([pc, times]) =>
    times.map((list) => ({ pc, stretches: [{ effects: list.map((v) => ({ v: v | 0, target: true })) }] })),
  ),
];
/** The same program with the steps of its runs, which the core reads */
export const withSteps = ({ functions, ...program }) => ({
  ...program,
  functions: functions.map((f) => {
    if (!f.run) return f;
    const steps = stepsOf(f.run);
    return { ...f, steps, numbers: () => numbersOf(steps) };
  }),
});

/** What the core says of each program, as it wrote it */
export function saidOf(programs) {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'c1-algorithms-'));
  try {
    const file = path.join(folder, 'lines');
    writeFileSync(file, programs.map(lineOf).join('\n'));
    const out = execFileSync(built('c1-compare'), ['algorithms', file], { encoding: 'utf8', maxBuffer: 1 << 29 });
    const said = out.trimEnd().split('\n').map((line) => JSON.parse(line)); // prettier-ignore
    if (said.length !== programs.length) throw new Error(`${said.length} answers for ${programs.length} programs`);
    return said;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
/** What the core says of each program, in the form of algorithmsIn() */
export const namedByCore = (programs) =>
  saidOf(programs.map(withSteps)).map((found) =>
    found.map(([[name, sure], signs, missing, changed, compared, notCompared, pc, within, object]) => ({
      name,
      sure,
      found: signs,
      missing,
      changed: changed.map(([entry, [expected, is]]) => ({ ...(entry !== null && { entry }), expected, is })),
      ...(compared.length && { compared: compared[0] }),
      notCompared,
      ...(pc !== null && { pc }),
      ...(within !== null && { in: within }),
      ...(object !== null && { object }),
    })),
  );
