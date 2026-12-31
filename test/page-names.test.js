// Names in the C1 page. An import called `navigator` once hid the browser's own, and every Copy button stopped working.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import globals from 'globals';
import { interfaceFiles } from '../scripts/interface.js';
import { parse, walk } from '../src/scopes.js';

const TAKEN = { ...globals.browser, ...globals.worker };

const page = interfaceFiles();
const files = [...page.values()].map(String).filter((f) => /\.m?js$/.test(f));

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

// What a file of the page exports, also what it hands on from others.
function exportsOf(name) {
  const names = [];
  for (const { type, declaration, specifiers = [], exported, source } of parse(fs.readFileSync(page.get(name), 'utf8'))
    .body) {
    if (type === 'ExportAllDeclaration' && !exported) names.push(...exportsOf(source.value.slice(2)));
    if (type !== 'ExportNamedDeclaration') continue;
    names.push(...specifiers.map((s) => s.exported.name));
    const made = declaration?.declarations?.flatMap(({ id }) =>
      id.type === 'ObjectPattern' ? id.properties.map((p) => p.value) : id.type === 'ArrayPattern' ? id.elements : [id],
    );
    if (declaration) names.push(...(made ?? [declaration.id]).map((id) => id?.name));
  }
  return names;
}

// Such a mistake shows nowhere but in the browser, and in a worker not even there.
test('every import of the page is in a file it has', () => {
  const missing = [];
  for (const [name, file] of page) {
    if (!/\.js$/.test(name)) continue;
    for (const { source, specifiers = [] } of parse(fs.readFileSync(file, 'utf8')).body) {
      if (!source) continue;
      const from = source.value.replace(/^\.\//, '');
      const known = page.has(from) && fs.existsSync(page.get(from)) ? exportsOf(from) : [];
      if (!page.has(from)) missing.push(`${name}: ${source.value}`);
      const wanted = specifiers.filter((s) => s.type !== 'ImportNamespaceSpecifier').map((s) => (s.imported ?? s.local).name); // prettier-ignore
      missing.push(...wanted.filter((n) => !known.includes(n)).map((n) => `${name}: ${n} of ${source.value}`));
    }
  }
  assert.deepEqual(missing, []);
});

// Node has these everywhere and a browser nowhere, so on the command line nobody notices that an import is missing.
test('no file of the page uses what only Node has without importing it', () => {
  const missing = [];
  for (const [name, file] of page) {
    if (!/\.js$/.test(name) || name === 'acorn.js') continue;
    const code = fs.readFileSync(file, 'utf8');
    for (const own of ['Buffer', 'process', 'global', 'setImmediate']) {
      if (new RegExp(`^import [^;]*\\b${own}\\b[^;]*;|^export class ${own}\\b`, 'm').test(code)) continue;
      const uses = [...walk(parse(code))].filter((n) => n.type === 'MemberExpression' && n.object.name === own);
      const isMade = new RegExp(`(?:const|let|var|\\(|,|\\{) *${own}\\b(?!\\.)`).test(code);
      if (uses.length && !isMade) missing.push(`${name}: ${own}`);
    }
  }
  assert.deepEqual(missing, []);
});

// A file here goes before one of the same name in src/, for everything the page loads. Two are meant that way.
test('no file of the page hides one of src/', () => {
  const mine = [...page].filter(([, file]) => path.basename(path.dirname(file)) === 'interface').map(([name]) => name);
  const both = mine.filter((name) => fs.existsSync(path.join(import.meta.dirname, '..', 'src', name)));
  assert.deepEqual(both.sort(), ['parser.js', 'platform.js']);
});
