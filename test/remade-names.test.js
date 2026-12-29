// A VM that makes a handler anew each time, with a counted name. When the name gets one digit more, from a99 to a100,
// everything behind it in the source of the handler moves by one letter. It is the same handler all the same.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { behindEval } from '../bench/eval-vm.js';
import { vmOpener } from '../src/vm-recording.js';
import { skip } from './hook.js';

const CODE = `function f(s) { let h = 7; for (let i = 0; i < s.length; i++) {
  h ^= s.charCodeAt(i); h += (h << 1) + (h << 2); } return h >>> 0; }`;
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-remade-'));
test.after(() => fs.rmSync(folder, { recursive: true }));

for (const [name, text, todo] of [
  ['up to a99', 'abcdefghij'],
  ['up to a100 and further', 'abcdefghijk', 'Handlers made while running'],
])
  test(`handlers that are made anew are read: names ${name}`, { skip, todo, timeout: 60000 }, async () => {
    const { source, expected } = behindEval(CODE, { seed: 9 });
    const file = path.join(folder, `${text}.js`);
    fs.writeFileSync(file, source([text]));
    const vm = await vmOpener(null)(file);
    const { code } = vm.code(1);
    assert.equal(vm.reading.state, 'checked', code);
    assert.equal(new Function(`return (${code})`)()(text), expected([text]));
  });
