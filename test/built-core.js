// The core that was built for the tests: where it lies, why tests without one are left out, and what its program for
// comparisons says
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILT } from '../src/platform.js';

const built = process.env.C1_CORE ?? fileURLToPath(new URL('../core/target', import.meta.url));
/** Where a program of the core lies */
export const programOf = (name) => join(built, 'release', process.platform === 'win32' ? `${name}.exe` : name);
export const core = programOf('c1-core');
process.env.C1_CORE = built; // Where src/platform.js looks for it in a test
export const skip =
  !(existsSync(core) && existsSync(join(built, BUILT))) &&
  'core/ is not built, C1_CORE is its target folder if that lies elsewhere: cargo build --release, and the same with -p c1-core-wasm --target wasm32-unknown-unknown'; // prettier-ignore

/** What c1-compare answers to each of these lines, as text. `more`: what its environment holds besides */
export function saysOf(what, lines, more = {}) {
  const folder = mkdtempSync(join(tmpdir(), 'c1-compare-'));
  try {
    const file = join(folder, 'lines');
    writeFileSync(file, lines.map((line) => JSON.stringify(line)).join('\n'));
    const env = { ...process.env, ...more };
    const out = execFileSync(programOf('c1-compare'), [what, file], { encoding: 'utf8', maxBuffer: 1 << 29, env });
    return out.trimEnd().split('\n');
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** The same where every answer is JSON */
export const answersOf = (...asked) => saysOf(...asked).map((line) => JSON.parse(line));

/** What c1-compare says when it gets files with these contents */
export function saidOf(what, contents) {
  const folder = mkdtempSync(join(tmpdir(), 'c1-said-'));
  try {
    const files = Object.entries(contents).map(([name, bytes]) => {
      const file = join(folder, name);
      writeFileSync(file, bytes);
      return [name, file];
    });
    return answersOf(what, [Object.fromEntries(files)])[0];
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
