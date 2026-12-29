// The help of the command line and the list of options it takes have to agree.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { OPTIONS, VERBS } from '../src/cli-options.js';

const cli = fs.readFileSync(new URL('../src/cli.js', import.meta.url), 'utf8');
const help = /const HELP = `([^]*?)`;/.exec(cli)[1];

test('every option in the help is taken', () => {
  // --arg=--flag hands an option to the browser, so --flag is not one of C1.
  const named = [...help.matchAll(/(?<!=)--([a-z][a-z-]*)/g)].map((m) => m[1]);
  assert.ok(named.length > 20);
  assert.deepEqual([...new Set(named)].filter((name) => !Object.hasOwn(OPTIONS, name)), []); // prettier-ignore
});

for (const verb of ['payload', 'rebuild', 'identity'])
  test(`${verb} is a command that needs a recording`, () => {
    assert.equal(VERBS[verb], 1);
    assert.match(help, new RegExp(`^ {2}${verb} <recording>`, 'm'));
  });
