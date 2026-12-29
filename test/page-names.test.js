// Names in the C1 page. An import called `navigator` once hid the browser's own, and every Copy button stopped working.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import globals from 'globals';
import { interfaceFiles } from '../scripts/interface.js';
import { parse } from '../src/scopes.js';

const TAKEN = { ...globals.browser, ...globals.worker };

const files = [...interfaceFiles().values()].map(String).filter((f) => f.endsWith('.js'));

test('every file of the page can be read, also with what it imports', () => {
  assert.ok(files.length > 20);
  for (const file of files) assert.doesNotThrow(() => parse(fs.readFileSync(file, 'utf8')), path.basename(file));
});

test('nothing the page exports or imports hides something of the browser', () => {
  const hidden = files.flatMap((file) => {
    const code = fs.readFileSync(file, 'utf8');
    const exported = [...code.matchAll(/^export (?:async )?(?:const|let|function\*?|class) (\w+)/gm)].map((m) => m[1]);
    const imported = [...code.matchAll(/^import \{([^}]*)\}/gm)].flatMap((m) => m[1].split(','));
    const names = [...exported, ...imported.map((n) => n.split(' as ').at(-1).trim())];
    return names.filter((n) => Object.hasOwn(TAKEN, n)).map((n) => `${path.basename(file)}: ${n}`);
  });
  assert.deepEqual(hidden, []);
});
