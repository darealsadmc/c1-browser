// The meaning of opcodes in Rust, compared with src/explain.js on the VMs of random instructions, and on what random
// changes make of them. C1_COUNT=<n> takes so many VMs, C1_CHANGES=<n> changes each so often, C1_SEED=<n> takes others,
// C1_SHOW=<n> prints so many that differ.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { answer, KINDS } from './one-instruction.js';
import { statementsOf } from '../bench/mixed/index.js';
import { chooseVm } from '../src/candidates.js';
import { explain } from '../src/explain.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { programOf as built, skip as noCore } from './core.js';
import { skip } from './hook.js';
import { changed } from './lift-changes.js';
import { explainedOf, fresh, liftOf, Untold } from './told-lifts.js';

const COUNT = Number(process.env.C1_COUNT ?? 40);
const CHANGES = Number(process.env.C1_CHANGES ?? 25);
const SEED = Number(process.env.C1_SEED ?? 1);
const INPUTS = [[5, 12, 7, 30], 6, 11];

async function liftedFrom(seed) {
  const { lines, end } = statementsOf(seed);
  const source = KINDS[Object.keys(KINDS)[seed % 2]]([...lines, end].join(' '), '');
  try {
    answer(source, INPUTS);
  } catch {
    return null; // Such as a name that is used before it is made
  }
  const [records] = await traceOf(`${source}(${INPUTS.map((v) => JSON.stringify(v))})`);
  return (await chooseVm(records, resultOf)).chosen?.lifted ?? null;
}

function randomFrom(seed) {
  let state = seed;
  return (n) => {
    state = (state + 0x6d2b79f5) | 0;
    let x = Math.imul(state ^ (state >>> 15), state | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) % n;
  };
}
/** The lift of a VM, and what random changes make of it: [name, lift] */
function* liftsOf(seed, lifted) {
  yield [`${seed}`, lifted];
  for (let n = 1; n <= CHANGES; n++) yield [`${seed}/${n}`, changed(lifted, randomFrom(seed * 1000 + n))];
}

test('the opcodes of random VMs mean the same in Rust', { skip: skip || noCore }, async (t) => {
  const [lines, says] = [[], []];
  let [mine, vms, failed] = [0, 0, 0];
  for (let seed = SEED; seed < SEED + COUNT; seed++) {
    const first = await liftedFrom(seed);
    if (!first) continue;
    vms++;
    for (const [name, lifted] of liftsOf(seed, first)) {
      let line;
      try {
        line = liftOf(fresh(lifted));
      } catch (e) {
        if (!(e instanceof Untold)) throw e;
        continue;
      }
      const began = performance.now();
      let explained;
      try {
        explained = explain(lifted);
      } catch (e) {
        if (name === `${seed}`) throw e;
        failed++; // No walk gives such a lift
        continue;
      }
      mine += performance.now() - began;
      lines.push(line);
      says.push([name, JSON.stringify(explainedOf(lifted, explained))]);
    }
  }
  const folder = mkdtempSync(path.join(tmpdir(), 'c1-explain-'));
  try {
    const file = path.join(folder, 'lifts');
    writeFileSync(file, lines.join('\n'));
    const began = performance.now();
    const out = execFileSync(built('c1-compare'), ['explain', file], { encoding: 'utf8', maxBuffer: 1 << 29 });
    const rust = performance.now() - began;
    t.diagnostic(
      `${vms} VMs, ${says.length} lifts, ${failed} impossible, JavaScript ${Math.round(mine)} ms, Rust with reading ${Math.round(rust)} ms`,
    );
    const given = out.split('\n');
    const differ = says.filter(([, line], n) => line !== JSON.stringify(JSON.parse(given[n])));
    for (const [name, line] of differ.slice(0, Number(process.env.C1_SHOW ?? 0))) {
      const other = JSON.stringify(JSON.parse(given[says.findIndex(([n]) => n === name)]));
      const at = [...line].findIndex((c, n) => c !== other[n]);
      t.diagnostic(`${name} JS ${line.slice(Math.max(0, at - 60), at + 900)}`);
      t.diagnostic(`${name} RS ${other.slice(Math.max(0, at - 60), at + 900)}`);
    }
    assert.ok(vms > COUNT / 2);
    assert.deepEqual(
      differ.map(([name]) => name),
      [],
    );
  } finally {
    rmSync(folder, { recursive: true });
  }
});
