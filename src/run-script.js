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
const MEGABYTES = 512; // Of memory, for a script that is only run

/** What V8 says when a buffer finds no room. A script can catch it, so it is an error like others there. */
export const isNoRoom = (message) => /buffer allocation failed|could not allocate memory/i.test(message);

/**
 * Removes a folder for a program that just ended. Windows holds its files for a moment longer, and rmSync() does not
 * wait for that whatever it is told. What is still held then stays in the folder for temporary files: an error here
 * would take the place of the one that says what happened.
 */
export const removeFolder = (folder) =>
  fs.promises.rm(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }).catch(() => {});

/** Whether the V8 test program is there. */
export const canRun = () => fs.existsSync(path.join(HOOK(), 'run.exe'));

// The program itself and what holds its limit from outside, engine/v8/limited.cc.
function programs() {
  const [run, limited] = ['run.exe', 'limited.exe'].map((name) => path.join(HOOK(), name));
  if (!canRun()) throw new Error('The V8 test program is not here; scripts/build-v8-hook.js makes it');
  if (!fs.existsSync(limited))
    throw new Error(
      `Nothing limits the memory of the V8 test program, so no script is run: ${limited} is not here. ` +
        `node scripts/build-v8-hook.js "${HOOK()}" limited makes it`,
    );
  return { run, limited };
}
/**
 * How the V8 test program is started for `script`: { file, args, cwd }. It gets no more than `megabytes` of memory,
 * with all that it starts: a script can ask for as much as the computer has.
 */
export function commandFor(script, args = [], megabytes = MEGABYTES) {
  const { run, limited } = programs();
  const snapshot = path.join(HOOK(), 'snapshot_blob.bin');
  return { file: limited, args: [String(megabytes), run, snapshot, script, ...args], cwd: HOOK() };
}
/**
 * Runs it. Gives { stdout, isFull }, and an error has them as well. `isFull`: it asked for more memory than it may
 * have. A script can catch that and go on.
 */
export async function runFile(script, { args, megabytes, ...options } = {}) {
  const { file, args: all, cwd } = commandFor(script, args, megabytes);
  // Its last line. Before it can be what V8 says when it ends.
  const heard = ({ stderr }) => ({ isFull: /^memory \d+ of \d+ MB, more was refused/m.test(stderr) });
  try {
    const made = await promisify(execFile)(file, all, { cwd, ...options });
    return { stdout: made.stdout, ...heard(made) };
  } catch (error) {
    throw Object.assign(error, heard(error));
  }
}

/**
 * `source` ends with a text in one line of plain letters, see src/recorded-result.js.
 * Gives that text, or null if the script failed or did not end. Then `how.why` is 'memory' (it needed more than
 * allowed), 'time' (it took too long) or 'failed'.
 */
export async function resultOf(source, how = {}, { megabytes, patience = PATIENCE, largest = LARGEST } = {}) {
  programs(); // What is missing is no fault of the script
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-run-'));
  try {
    const script = path.join(folder, 'script.js');
    fs.writeFileSync(script, source);
    const { stdout } = await runFile(script, { megabytes, timeout: patience, maxBuffer: largest });
    return JSON.parse(/^result (.*?)\r?$/m.exec(stdout)[1]);
  } catch (error) {
    how.why = error.isFull ? 'memory' : error.killed ? 'time' : 'failed';
    return null;
  } finally {
    await removeFolder(folder);
  }
}
