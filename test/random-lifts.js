// Compares a part of the core with its JavaScript on the lifts of random VMs, and on what random changes make of them.
// C1_COUNT=<n> takes so many VMs, C1_CHANGES=<n> changes each so often, C1_SEED=<n> takes others, C1_SHOW=<n> prints so
// many that differ, C1_ONLY=<name> takes only the VM of that name, C1_PART=<n>/<m> each m-th VM from the n-th on,
// counted from 0.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chooseVm } from '../src/candidates.js';
import { lift } from '../src/lift.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { programOf as built } from './built-core.js';
import { changed } from './lift-changes.js';
import { Untold } from './told-lifts.js';
import { scripts as all } from './vm-scripts.js';

export { OTHER_FUNCTIONS, stackVm } from './vm-scripts.js';

const COUNT = Number(process.env.C1_COUNT ?? 40);
const CHANGES = Number(process.env.C1_CHANGES ?? 25);
const SEED = Number(process.env.C1_SEED ?? 1);
const ONLY = process.env.C1_ONLY;
const [PART, PARTS] = (process.env.C1_PART ?? '0/1').split('/').map(Number);
/** Whether the `n`th VM belongs to what was asked for */
export const isAsked = (n, name) => (ONLY ? name === ONLY : n % PARTS === PART);
export const scripts = () => all(SEED, COUNT);

/** `withCopy`: the lift has a copy of the whole program, for which the script runs a second time. */
export async function liftedFrom(script, withCopy = false) {
  const [records] = await traceOf(script);
  const { chosen, others } = await chooseVm(records, resultOf);
  const { dispatch } = chosen ?? others[0] ?? {};
  if (withCopy && dispatch?.fetch) return lift((await traceOf(script, dispatch.fetch))[0]);
  if (chosen) return chosen.lifted;
  // Too short to be told from a script that is no VM
  return dispatch ? lift(records, dispatch) : null;
}

/** `below(n)`: a random number below n */
export function randomFrom(seed) {
  let state = seed;
  return (n) => {
    state = (state + 0x6d2b79f5) | 0;
    let x = Math.imul(state ^ (state >>> 15), state | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) % n;
  };
}
/** The lift of a VM, and what random changes make of it: [name, lift] */
export function* liftsOf(seed, vm, lifted) {
  yield [vm, lifted];
  for (let n = 1; n <= CHANGES; n++) {
    yield [`${vm}/${n}`, { ...lifted, ...changed(lifted, randomFrom(seed * 1000 + n)) }];
  }
}

const MOST_LETTERS = 1e8; // Of one question. Larger texts do not fit into a string of V8
/** What c1-compare makes of each of these lines */
export function saysOf(mode, lines) {
  const folder = mkdtempSync(path.join(tmpdir(), `c1-${mode}-`));
  const file = path.join(folder, 'lifts');
  const all = [];
  try {
    for (let from = 0, to = 0; from < lines.length; from = to) {
      let letters = 0;
      do letters += lines[to++].length;
      while (to < lines.length && letters + lines[to].length < MOST_LETTERS);
      writeFileSync(file, lines.slice(from, to).join('\n'));
      const out = execFileSync(built('c1-compare'), [mode, file], { encoding: 'utf8', maxBuffer: 1 << 29 });
      for (const line of out.split('\n')) if (line) all.push(JSON.parse(line));
    }
    return all;
  } finally {
    rmSync(folder, { recursive: true });
  }
}
/**
 * `mode`: that of c1-compare. `lineOf`: the lift as a line for it. `foundIn`: what the JavaScript makes of the lift, as
 * c1-compare writes it. `more`: other scripts, [name, text][]. Each has to have a lift, except those in `without`.
 * `known`: lifts that differ for a reason that is written there. `withCopy`: see liftedFrom().
 */
export async function compareLifts(t, mode, lineOf, foundIn, { more = [], without = [], known = [], withCopy } = {}) {
  const [lines, says] = [[], []];
  let [mine, vms, failed, untold] = [0, 0, 0, 0];
  const others = more.map(([name, script], n) => [SEED + 100_000 + n, name, script]);
  for (const [n, [seed, vm, script]] of [...scripts(), ...others].entries()) {
    if (!isAsked(n, vm)) continue;
    const first = script && (await liftedFrom(script, withCopy));
    // A random one can be too short for a VM. One that was written for this comparison has to be in it.
    if (!first) {
      assert.ok(without.includes(vm) || !others.some(([n]) => n === seed), `${vm} is not lifted`);
      continue;
    }
    vms++;
    for (const [name, lifted] of liftsOf(seed, vm, first)) {
      let line;
      try {
        line = lineOf(lifted);
      } catch (e) {
        if (!(e instanceof Untold)) throw e;
        untold++;
        continue;
      }
      const began = performance.now();
      let found;
      try {
        found = JSON.stringify(foundIn(lifted));
      } catch (e) {
        if (name === vm) throw e;
        failed++; // No walk gives such a lift
        continue;
      }
      mine += performance.now() - began;
      lines.push(line);
      says.push([name, found]);
    }
  }
  const began = performance.now();
  const given = saysOf(mode, lines);
  const rust = performance.now() - began;
  t.diagnostic(
    `${vms} VMs, ${says.length} lifts, ${failed} impossible, ${untold} not told, JavaScript ${Math.round(mine)} ms, Rust with reading ${Math.round(rust)} ms`,
  );
  const differ = says
    .map(([name, line], n) => [name, line, JSON.stringify(given[n])])
    .filter(([name, line, other]) => line !== other && !known.includes(name));
  for (const [name, line, other] of differ.slice(0, Number(process.env.C1_SHOW ?? 0))) {
    const at = [...line].findIndex((c, n) => c !== other[n]);
    t.diagnostic(`${name} JS ${line.slice(Math.max(0, at - 60), at + 900)}`);
    t.diagnostic(`${name} RS ${other.slice(Math.max(0, at - 60), at + 900)}`);
  }
  assert.ok(ONLY || vms > COUNT / PARTS / 2);
  assert.deepEqual(
    differ.map(([name]) => name),
    [],
  );
}
