// Runs a script in the V8 test program, which has no browser around it and no files, and gives the text of its result.
// For scripts that were made out of a page's own code: they must not run inside of C1 itself.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { NO_MEMORY } from './recorded-result.js';

const HOOK = () => process.env.C1_HOOK ?? 'C:/src/c1/hook-test-engine';
const PATIENCE = 120_000; // Milliseconds, only for what never ends: a program that is checked counts its rounds
const LARGEST = 1 << 24; // Characters it may print
const MEMORY = 2048; // Megabytes a script may take. One that asks for more could stop the whole computer
const FULL = 77; // How the program ends then, see engine/v8/run.cc

/** Whether the V8 test program is there. */
export const canRun = () => fs.existsSync(path.join(HOOK(), 'run.exe'));

/**
 * Starts the V8 test program with `args` and gives what it prints. It may take `megabytes`; a program from before
 * build 53 knows no such limit. `isFull` on the error says that this was not enough.
 */
export async function runV8(args, { megabytes = MEMORY, ...how }) {
  const all = [path.join(HOOK(), 'snapshot_blob.bin'), ...args, `--memory=${megabytes}`];
  try {
    return (await promisify(execFile)(path.join(HOOK(), 'run.exe'), all, { cwd: HOOK(), ...how })).stdout;
  } catch (e) {
    throw Object.assign(e, { isFull: e.code === FULL });
  }
}

/**
 * `source` ends with a text in one line of plain letters, see src/recorded-result.js.
 * Gives that text, NO_MEMORY, or null if the script failed or did not end.
 */
export async function resultOf(source) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-run-'));
  try {
    const script = path.join(folder, 'script.js');
    fs.writeFileSync(script, source);
    const said = await runV8([script], { timeout: PATIENCE, maxBuffer: LARGEST });
    return JSON.parse(/^result (.*?)\r?$/m.exec(said)[1]);
  } catch (e) {
    return e.isFull ? NO_MEMORY : null;
  } finally {
    fs.rmSync(folder, { recursive: true });
  }
}
