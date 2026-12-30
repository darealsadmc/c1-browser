// Runs a script in the real V8 with the C++ hook. Needs `node scripts/build-v8-hook.js` first, which needs a Brave build.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readRecording } from '../src/recording.js';

process.env.C1_MEGABYTES ??= '1500'; // A fault in a test may not take the memory of the whole computer, see src/limit.js
export const HOME = process.env.C1_HOOK ?? 'C:/src/c1/hook-test-engine', skip = fs.existsSync(path.join(HOME, 'run.exe')) ? false : 'hook not built';
export async function run(source, traced, change, more = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-hook-')), js = path.join(dir, 's.js'), out = path.join(dir, 'o.c1rec');
  try {
    fs.writeFileSync(js, source);
    const { stdout } = await promisify(execFile)(path.join(HOME, 'run.exe'), [path.join(HOME, 'snapshot_blob.bin'), js, ...(traced ? [`--trace=${out}`] : []), ...(change ? [`--change=${Object.entries(change).map(([n, v]) => `${n}=${v}`)}`] : []), ...more], { cwd: HOME });
    return { stdout, result: /^result (.*?)\r?$/m.exec(stdout)?.[1], recording: traced && readRecording(fs.readFileSync(out)) };
  } finally { fs.rmSync(dir, { recursive: true }); }
}
