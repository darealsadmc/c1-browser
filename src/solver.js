// Asks the solver Z3 (MIT, npm package z3-solver) whether something can be true at all.
//
// It is 41 MB, so it is loaded only when somebody asks for a proof, in a process of its own that may read the folder of
// the solver and nothing else: no network, no other files, no further processes. That process is ended when the time is
// up. The two files that run are compared with the ones that were read and tried when this was written.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const VERSION = '5.5.0';
const DIGESTS = {
  'z3-built.js': 'e80399eaa0b0c83259b07c36fd49151ab543f0847fe6d668ccdec90cc1112b6e',
  'z3-built.wasm': 'b3c9cf615f5e20101572fcd865e6e25f10a2b1194966a32a7d2231789d7ba1b0',
};
const LOADING = 15; // Seconds that starting may take on a busy computer
const LONGEST = 1_000_000; // Characters of an answer

let known;
/** The folder of the solver, or an error that says what to do. C1_Z3 names another place. */
export function solverFolder() {
  if (known) return known;
  let folder = process.env.C1_Z3;
  if (!folder) {
    try {
      folder = path.dirname(createRequire(import.meta.url).resolve('z3-solver/package.json'));
    } catch {
      throw new Error(`The solver is not installed. npm install z3-solver@${VERSION} adds it (41 MB)`);
    }
  }
  folder = fs.realpathSync(folder);
  for (const [name, digest] of Object.entries(DIGESTS)) {
    const bytes = fs.readFileSync(path.join(folder, 'build', name));
    if (createHash('sha256').update(bytes).digest('hex') !== digest)
      throw new Error(`The solver in this place is not z3-solver ${VERSION}: ${name} is another file`);
  }
  known = folder;
  return folder;
}
export function hasSolver() {
  try {
    return !!solverFolder();
  } catch {
    return false;
  }
}

/** Its answer as text, or null when the time was up. `seconds` count from when it was started and loaded. */
export function ask(question, { seconds = 10 } = {}) {
  const folder = solverFolder();
  const script = fs.realpathSync(fileURLToPath(new URL('./solver-process.cjs', import.meta.url)));
  const rights = ['--permission', `--allow-fs-read=${folder}`, `--allow-fs-read=${script}`, '--allow-worker'];
  return new Promise((ok, fail) => {
    const child = spawn(process.execPath, ['--no-warnings', ...rights, script, folder], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env: {},
    });
    let isLate = false;
    const [out, wrong] = [[], []];
    let size = 0;
    child.stdout.on('data', (piece) => {
      size += piece.length;
      if (size > LONGEST) child.kill();
      else out.push(piece);
    });
    child.stderr.on('data', (piece) => wrong.length < 20 && wrong.push(piece));
    child.stdin.on('error', () => {}); // It ended before it had read everything, which `close` tells
    const timer = setTimeout(() => {
      isLate = true;
      child.kill();
    }, (seconds + LOADING) * 1000); // prettier-ignore
    child.on('error', fail);
    child.on('close', (code) => {
      clearTimeout(timer);
      if (isLate) ok(null);
      else if (code === 0) ok(Buffer.concat(out).toString());
      else fail(new Error(`The solver ended with ${code}: ${Buffer.concat(wrong).toString().slice(0, 300)}`));
    });
    child.stdin.end(`(set-option :timeout ${Math.round(seconds * 1000)})\n${question}\n`);
  });
}

/**
 * { state: 'no' | 'yes' | 'open', values }: whether the assertions of `question` can be true together. `values` are
 * those of `names`, as BigInt or true and false, when they can.
 */
export async function canBe(question, names, options) {
  const values = names.length ? `(get-value (${names.join(' ')}))` : '';
  const answer = await ask(`${question}\n(check-sat)\n${values}`, options);
  const [first] = (answer ?? '').trim().split('\n');
  if (first === 'unsat') return { state: 'no' };
  if (first === 'sat') return { state: 'yes', values: read(answer) };
  if (answer === null || first === 'unknown' || first === 'timeout') return { state: 'open' };
  throw new Error(`The solver did not understand its question: ${first.slice(0, 200)}`);
}
function read(answer) {
  const found = new Map();
  for (const [, name, bits] of answer.matchAll(/\((x\d+) (#x[\da-f]+|#b[01]+|true|false)\)/g))
    found.set(name, /^#/.test(bits) ? BigInt(`0${bits.slice(1)}`) : bits === 'true');
  return found;
}
