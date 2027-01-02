// The program of the service that is compared with the JavaScript it takes the place of.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const end = process.platform === 'win32' ? '.exe' : '';
const built = process.env.C1_SERVICE
  ? path.dirname(process.env.C1_SERVICE)
  : path.join(import.meta.dirname, '..', 'service', 'target', 'release');
export const program = path.join(built, `service-compare${end}`);
export const skip = !fs.existsSync(program) && 'service/ is not built, or C1_SERVICE does not name its program';
/** The lines it writes. */
export const compared = (...words) =>
  execFileSync(program, words.map(String), { encoding: 'utf8', maxBuffer: 1 << 30 })
    .split('\n')
    .slice(0, -1);
