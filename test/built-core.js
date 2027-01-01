// Where the core that was built for the tests lies, and why tests without one are left out
import { existsSync } from 'node:fs';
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
