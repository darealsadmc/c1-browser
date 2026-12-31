// core/src/flow/frames takes the frames of calls out of random programs in the same way as src/call-frames.js: the same
// statements, the same variables with the same names, and the same that it takes for granted.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { programOf as built, skip } from './core.js';
import { writtenAs } from './flow-shortened.js';
import { BEGAN, opened, programOf } from './frame-programs.js';
import { told, toldBlocks } from './told-programs.js';

const COUNT = Number(process.env.C1_COUNT ?? 2500);
const SEED = Number(process.env.C1_SEED ?? 1);

// Every question says which instruction asks it, as in src/decompile.js.
const asked = (b) => (b.end.test ? { ...b, end: { ...b.end, pcs: [b.pc] } } : b);
const withAddresses = ({ bodies, ...rest }) => ({
  ...rest,
  bodies: new Map([...bodies].map(([id, blocks]) => [id, blocks.map(asked)])),
});
// A return is counted as made of its block.
const lineOf = ({ entry, bodies }) =>
  JSON.stringify({
    functions: [...bodies].map(([id, blocks]) => ({
      id,
      entry: id === 'main' ? entry : id,
      blocks: toldBlocks(blocks.map((b) => (b.end.back ? { ...b, end: { ...b.end, pcs: [b.pc] } } : b))),
    })),
    start: BEGAN,
  });
const placeOf = ({ name, list, k }) => name ?? [Number(list.slice(1)), told(['num', k])];
const saidBy = (found) =>
  found && {
    bodies: [...found.bodies.values()].map(toldBlocks),
    takes: [...found.bodies.keys()].map((id) => [id, (found.takes.get(id) ?? []).map(told)]),
    own: [...found.own].map((f) => JSON.parse(f)),
    begins: [...found.begins].map(([name, f]) => [name, told(f)]),
    taken: found.taken,
    addresses: found.addresses.map(placeOf),
  };

test('the frames of random programs are opened in the same way in Rust', { skip }, (t) => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'c1-frames-'));
  try {
    const all = Array.from({ length: COUNT }, (_, n) => {
      const program = withAddresses(programOf(SEED * 100_000 + n));
      const line = lineOf(program);
      return { seed: SEED * 100_000 + n, line, program, says: saidBy(opened(program)) ?? null };
    });
    const file = path.join(folder, 'lines');
    writeFileSync(file, all.map(({ line }) => line).join('\n'));
    const out = execFileSync(built('c1-compare'), ['frames', file], { encoding: 'utf8', maxBuffer: 1 << 29 }).split(
      '\n',
    );
    const wrong = [];
    for (const [n, { seed, says, program }] of all.entries()) {
      const mine = JSON.parse(out[n]);
      if (JSON.stringify(mine) === JSON.stringify(says)) continue;
      const what = says && mine ? Object.keys(says).find((name) => JSON.stringify(mine[name]) !== JSON.stringify(says[name])) : 'opened'; // prettier-ignore
      const [a, b] = [says, mine].map((one) => JSON.stringify(says && mine ? one[what] : !!one));
      wrong.push({ size: a.length, text: `=${seed} ${what}\n${writtenAs({ functions: program.bodies })}\nJavaScript ${a}\nRust       ${b}` }); // prettier-ignore
    }
    t.diagnostic(`${all.filter(({ says }) => says).length} of ${all.length} opened`);
    wrong.sort((a, b) => a.size - b.size);
    const shown = wrong.slice(0, Number(process.env.C1_SHOW ?? 2)).map((one) => one.text);
    assert.equal(wrong.length, 0, `${wrong.length} of ${all.length} differ\n${shown.join('\n\n')}`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
