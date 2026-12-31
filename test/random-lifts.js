// Compares a part of the core with its JavaScript on the lifts of random VMs, and on what random changes make of them.
// C1_COUNT=<n> takes so many VMs, C1_CHANGES=<n> changes each so often, C1_SEED=<n> takes others, C1_SHOW=<n> prints so
// many that differ.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { answer, KINDS } from './one-instruction.js';
import { statementsOf } from '../bench/mixed/index.js';
import { chooseVm } from '../src/candidates.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { programOf as built } from './core.js';
import { changed } from './lift-changes.js';
import { Untold } from './told-lifts.js';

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
  for (let n = 1; n <= CHANGES; n++) {
    yield [`${seed}/${n}`, { ...lifted, ...changed(lifted, randomFrom(seed * 1000 + n)) }];
  }
}

/**
 * `mode`: that of c1-compare. `lineOf`: the lift as a line for it. `foundIn`: what the JavaScript makes of the lift, as
 * c1-compare writes it.
 */
export async function compareLifts(t, mode, lineOf, foundIn) {
  const [lines, says] = [[], []];
  let [mine, vms, failed] = [0, 0, 0];
  for (let seed = SEED; seed < SEED + COUNT; seed++) {
    const first = await liftedFrom(seed);
    if (!first) continue;
    vms++;
    for (const [name, lifted] of liftsOf(seed, first)) {
      let line;
      try {
        line = lineOf(lifted);
      } catch (e) {
        if (!(e instanceof Untold)) throw e;
        continue;
      }
      const began = performance.now();
      let found;
      try {
        found = JSON.stringify(foundIn(lifted));
      } catch (e) {
        if (name === `${seed}`) throw e;
        failed++; // No walk gives such a lift
        continue;
      }
      mine += performance.now() - began;
      lines.push(line);
      says.push([name, found]);
    }
  }
  const folder = mkdtempSync(path.join(tmpdir(), `c1-${mode}-`));
  try {
    const file = path.join(folder, 'lifts');
    writeFileSync(file, lines.join('\n'));
    const began = performance.now();
    const out = execFileSync(built('c1-compare'), [mode, file], { encoding: 'utf8', maxBuffer: 1 << 29 });
    const rust = performance.now() - began;
    t.diagnostic(
      `${vms} VMs, ${says.length} lifts, ${failed} impossible, JavaScript ${Math.round(mine)} ms, Rust with reading ${Math.round(rust)} ms`,
    );
    const given = out.split('\n');
    const differ = says
      .map(([name, line], n) => [name, line, JSON.stringify(JSON.parse(given[n]))])
      .filter(([, line, other]) => line !== other);
    for (const [name, line, other] of differ.slice(0, Number(process.env.C1_SHOW ?? 0))) {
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
}
