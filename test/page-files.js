// The modules of the C1 page as the browser loads them: interface/ and what it needs of src/ in one folder.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { copyInterface } from '../scripts/interface.js';

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-modules-'));
copyInterface(folder);
process.once('exit', () => fs.rmSync(folder, { recursive: true, force: true }));

export const pageModule = (name) => import(pathToFileURL(path.join(folder, 'c1-interface', name)));
