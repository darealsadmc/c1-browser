// Programs of test/flow-programs.js for c1-compare, and what the core makes of them.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { programOf as built } from './core.js';
import { OWN, SHARED } from './flow-programs.js';
import { EVALUATED } from './flow-shortened.js';
import { told, toldBlocks } from './told-programs.js';

export const GIVEN = [
  [
    ['var', 'r0'],
    ['num', 24],
  ],
]; // What a place always holds, for src/held-values.js

/** `effects`: statements that are put in order. `same`: formulas that stand for views of the same bytes */
export function lineOf({ entry, functions }, effects, same) {
  const all = [...functions].map(([id, blocks]) => ({
    id,
    entry: id === 'main' ? entry : id,
    blocks: toldBlocks(blocks),
  }));
  const pairs = effects.map(({ to, f }) => [told(to), told(f)]);
  return JSON.stringify({
    functions: all,
    own: OWN,
    shared: SHARED,
    same,
    effects: pairs,
    evaluated: EVALUATED,
    given: GIVEN,
  });
}
/**
 * What the core says of each line, by the step that made the program shorter. `isRepaired`: also without the faults
 * that the core only has to be compared, see core/src/repairs.rs
 */
export function shortenedInCore(lines, { isRepaired } = {}) {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'c1-flow-'));
  try {
    const file = path.join(folder, 'lines');
    writeFileSync(file, lines.join('\n'));
    const env = { ...process.env, ...(isRepaired && { C1_REPAIRED: '1' }) };
    const out = execFileSync(built('c1-compare'), ['flow', file], { encoding: 'utf8', maxBuffer: 1 << 29, env });
    return out.split('\n').slice(0, lines.length).map((line) => JSON.parse(line)); // prettier-ignore
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
