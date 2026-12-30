// The names that no script made: whether C1 knows all that the language has.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { isHere } from '../bench/language/build.js';
import { hostOf } from '../bench/language/host.js';
import { isAlwaysThere, isStandard } from '../src/standard.js';
import { vmOpener } from '../src/vm-recording.js';

test('every name of a page that has nothing but the language is a standard one', () => {
  const names = [...vm.runInNewContext('Object.getOwnPropertyNames(globalThis)')];
  assert.ok(names.length > 60, `${names.length} names`);
  const apart = ['globalThis', 'eval']; // The page itself, and what makes code
  assert.deepEqual(
    names.filter((name) => !isStandard(name) && !isAlwaysThere(name) && !apart.includes(name)),
    [],
  );
});

test('what a page can be without is not taken for always there', () => {
  assert.ok(!isAlwaysThere('SharedArrayBuffer') && !isAlwaysThere('Temporal'));
});

test('a VM that uses Temporal has it by its name in the code, not as an input', { skip: !isHere }, async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-standard-'));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const operation = { code: 'Temporal.PlainDate.from(x).day * 2', inputs: [['2024-02-29'], ['2023-11-05']] };
  const [file, second] = [0, 1].map((which) => path.join(folder, `${which}.js`));
  [file, second].forEach((name, which) => fs.writeFileSync(name, hostOf([operation], which).script));
  const [one, other] = [await vmOpener(null)(file), await vmOpener(null)(second)];
  const { code, params } = one.code(1, other.records);
  assert.match(code, /[^.\w]Temporal\.PlainDate\.from\(/);
  assert.equal(params.length, 2, code);
});
