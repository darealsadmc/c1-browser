// The fields that C1 names itself in an answer of deobfuscate, and the words of the script, which are marked.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { deobfuscateVerbs } from '../src/deobfuscate-verbs.js';
import { render } from '../src/untrusted.js';

test('only the code is marked as words of the page', async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-fields-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const file = path.join(folder, 'one.js');
  const code = 'var a = 1 + 2;\nif (false) { a = 5; }\nconsole.log(a);\n';
  fs.writeFileSync(file, code);
  const plain = () => ({});
  const verbs = deobfuscateVerbs(null, {
    str: plain,
    int: plain,
    flag: plain,
    hidden: () => [],
    alone: (job) => job(),
  });
  const answer = await verbs.deobfuscate.run({ script: file, limit: 1 });
  const seen = render(answer, true);
  assert.equal(seen.characters_before, code.length);
  assert.equal(typeof seen.characters, 'number');
  assert.equal(seen.items, undefined, JSON.stringify(seen.items));
  if (seen.decoders_by) assert.equal(typeof seen.decoders_by, 'string');
  assert.equal(seen.code.source, 'untrusted_script');
  assert.ok(seen.done.every((line) => typeof line === 'string'));
  assert.deepEqual(Object.keys(seen), Object.keys(answer));
});
