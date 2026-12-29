// The decoded program of a VM as something to give away with a recording, and the check that the VM really runs it: the
// script is traced again where the bundle was opened, decoded there, and compared word by word.
import { listingRows } from './vm-listing.js';

const MOST_RUNS = 100;
const MOST_ROWS = 1_000_000;
const DIGEST = /^[\da-f]{64}$/;
const SHOWN = 10;

/** { script, start, runs: [[[address, opcode, operands, what it does], …], …] } of an opened VM and its interpreter. */
export function programOf(vm, { script, start }) {
  const rowsOf = (_, n) => listingRows(vm, n + 1).map((r) => [r.id, r.opcode, r.operands, r.does]);
  return { script, start, runs: vm.lifted.runs.slice(0, MOST_RUNS).map(rowsOf) };
}

/** Whether this came out of programOf. Somebody else made the file, so nothing in it is believed. */
export function isProgram(x) {
  const isRow = (row) => Array.isArray(row) && row.length === 4 && row.every((v) => typeof v === 'string');
  if (!DIGEST.test(x?.script) || !Number.isInteger(x.start) || !Array.isArray(x.runs)) return false;
  if (!x.runs.length || x.runs.length > MOST_RUNS || !x.runs.every(Array.isArray)) return false;
  return x.runs.reduce((n, rows) => n + rows.length, 0) <= MOST_ROWS && x.runs.every((rows) => rows.every(isRow));
}

export const lengthOf = ({ runs }) => runs.reduce((n, rows) => n + rows.length, 0);

/**
 * Compares two programs run by run. What an instruction does is our explanation and can get better, so only the
 * address, the opcode and the operands have to be the same.
 *   { same, instructions, runs: [number kept, number now], differs: [{ run, address, kept, now }], total }
 */
export function comparePrograms(kept, now) {
  const differs = [];
  let instructions = 0;
  for (let run = 0; run < Math.max(kept.runs.length, now.runs.length); run++) {
    const wordsOf = (rows = []) => new Map(rows.map(([id, opcode, operands]) => [id, `${opcode} ${operands}`.trim()]));
    const [a, b] = [wordsOf(kept.runs[run]), wordsOf(now.runs[run])];
    for (const address of new Set([...a.keys(), ...b.keys()])) {
      if (a.get(address) === b.get(address)) instructions++;
      else differs.push({ run: run + 1, address, kept: a.get(address), now: b.get(address) });
    }
  }
  return {
    same: !differs.length && instructions > 0,
    instructions,
    runs: [kept.runs.length, now.runs.length],
    total: differs.length,
    differs: differs.slice(0, SHOWN),
  };
}
