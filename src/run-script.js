// Runs a script in the V8 test program, which has no browser around it and no files, and gives the text of its result.
// For scripts that were made out of a page's own code: they must not run inside of C1 itself.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const HOOK = () => process.env.C1_HOOK ?? 'C:/src/c1/hook-test-engine';
const PATIENCE = 120_000; // Milliseconds, only for what never ends: a program that is checked counts its rounds
const LARGEST = 1 << 24; // Characters it may print
const MEGABYTES = 512; // Of memory, for the test program. One that does not know the option ignores it
/** The code with which the test program ends when it needed more. */
export const NO_MEMORY = 77;

/** What V8 says when a buffer finds no room. A script can catch it, so it is an error like others there. */
export const isNoRoom = (message) => /buffer allocation failed|could not allocate memory/i.test(message);

/** Whether the V8 test program is there. */
export const canRun = () => fs.existsSync(path.join(HOOK(), 'run.exe'));

/**
 * `source` ends with a text in one line of plain letters, see src/recorded-result.js.
 * Gives that text, or null if the script failed or did not end. `how` is filled with what is known about the run:
 *   isLimited  the test program said that it holds the limit for its memory
 *   why        only without a text: 'memory' (it needed more than allowed), 'time' (it took too long) or 'failed'
 */
export async function resultOf(source, how = {}) {
  const heard = ({ stdout = '' }) => {
    how.isLimited = /^memory limit \d+\r?\n/.test(stdout);
    return stdout;
  };
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-run-'));
  try {
    const script = path.join(folder, 'script.js');
    fs.writeFileSync(script, source);
    const args = [path.join(HOOK(), 'snapshot_blob.bin'), script, `--memory=${MEGABYTES}`];
    const options = { cwd: HOOK(), timeout: PATIENCE, maxBuffer: LARGEST };
    const stdout = heard(await promisify(execFile)(path.join(HOOK(), 'run.exe'), args, options));
    return JSON.parse(/^result (.*?)\r?$/m.exec(stdout)[1]);
  } catch (error) {
    heard(error);
    how.why = error.code === NO_MEMORY ? 'memory' : error.killed ? 'time' : 'failed';
    return null;
  } finally {
    fs.rmSync(folder, { recursive: true });
  }
}
