// A loader that gives its VM another place in the source each time it runs. The copy of the program that a second
// recording would bring is missing then, but the first recording has everything that ran.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { behindEval } from '../bench/eval-vm.js';
import { programs } from '../bench/programs.js';
import { vmOpener } from '../src/vm-recording.js';
import { programOf } from './analysis.js';
import { skip } from './hook.js';

test('a VM that stands at another place in the next run is shown from the first', { skip }, async () => {
  const { code, seen, unseen } = programs.fnv1a;
  const { source, expected } = behindEval(code, { seed: 15 });
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-moving-'));
  const file = path.join(folder, 'loader.js');
  try {
    fs.writeFileSync(file, source(seen));
    const vm = await vmOpener(null)(file);
    assert.equal(vm.reading.state, 'fits');
    assert.match(vm.reading.why.join(), /no other input: the interpreter was made out of a text by the script/);
    assert.ok(vm.about.score.steps > 50);
    assert.match(vm.notes.join(), /stood at another place/);
    const made = programOf(vm);
    const program = new Function(`return (${made.code})`)();
    const text = made.params.findIndex(({ value }) => value === seen[0]);
    for (const other of unseen) {
      const given = made.params.map(({ value }, n) => (n === text ? other[0] : value));
      assert.equal(program(...given), expected(other), made.code);
    }
  } finally {
    fs.rmSync(folder, { recursive: true });
  }
});
