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

/** Whether the V8 test program is there. */
export const canRun = () => fs.existsSync(path.join(HOOK(), 'run.exe'));

/**
 * `source` ends with a text in one line of plain letters, see src/recorded-result.js.
 * Gives that text, or null if the script failed or did not end.
 */
export async function resultOf(source) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-run-'));
  try {
    const script = path.join(folder, 'script.js');
    fs.writeFileSync(script, source);
    const args = [path.join(HOOK(), 'snapshot_blob.bin'), script];
    const how = { cwd: HOOK(), timeout: PATIENCE, maxBuffer: LARGEST };
    const { stdout } = await promisify(execFile)(path.join(HOOK(), 'run.exe'), args, how);
    return JSON.parse(/^result (.*?)\r?$/m.exec(stdout)[1]);
  } catch {
    return null;
  } finally {
    fs.rmSync(folder, { recursive: true });
  }
}
