// The command line as a whole: every command is known to the help and does something, and what it asks a tool exists.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { askedBy, ASKING } from '../src/cli-ask.js';
import { DOING, doneBy } from '../src/cli-do.js';
import { HELP } from '../src/cli-help.js';
import { OPTIONS, VERBS } from '../src/cli-options.js';
import { desk } from './desk.js';
import { shop } from './shop.js';

const CLI = path.join(import.meta.dirname, '../src/cli.js');
const EVERY_OPTION = Object.fromEntries(
  Object.entries(OPTIONS).map(([name, { type, multiple }]) => [name, type === 'boolean' || (multiple ? ['1'] : '1')]),
);
// Words that some commands need in a certain form
const WORDS = { ask: ['live', 'between', '1', '2ms'], blame: ['https://a.example/'], try: ['1:2'], watch: ['https://a.example/'] }; // prettier-ignore

test('every command does one thing, and the help explains it', () => {
  assert.deepEqual([...ASKING, ...DOING].sort(), Object.keys(VERBS).sort());
  for (const command of Object.keys(VERBS)) {
    assert.match(HELP, new RegExp(`\\b${command}\\b`), command);
    assert.ok(doneBy(command, {}) ?? askedBy(command, WORDS[command] ?? ['live', '1', '2', '3', '4'], {}), command);
  }
  const named = new Set([...HELP.matchAll(/(?<![\w-])--([a-z][a-z-]*)/g)].map((m) => m[1]));
  assert.deepEqual([...named].filter((name) => !Object.hasOwn(OPTIONS, name) && name !== 'flag'), []); // prettier-ignore
});

test('what a command asks is known to the tool, with every option', async (t) => {
  const { verbs } = desk(t);
  for (const command of ASKING) {
    for (const from of ['live', '7']) {
      const { name, input } = askedBy(command, WORDS[command] ?? [from, '1'], { ...EVERY_OPTION, out: undefined });
      assert.ok(verbs[name], `${command} asks ${name}`);
      const given = Object.keys(input).filter((key) => input[key] !== undefined);
      assert.deepEqual(given.filter((key) => !Object.hasOwn(verbs[name].props, key)), [], command); // prettier-ignore
    }
  }
});

test('a bundle goes out and in, and an error ends with 1', (t) => {
  const x = desk(t);
  const c1 = (...args) => {
    const { stdout, stderr, status } = spawnSync(process.execPath, [CLI, ...args, '--data', x.store.dir], { encoding: 'utf8' }); // prettier-ignore
    return { status, stderr, result: () => JSON.parse(stdout).result };
  };
  const { file } = c1('bundle', x.file('visit.c1rec', shop())).result();
  assert.match(file, /\.c1bundle$/);
  assert.equal(c1('import', file).result().recording, '1');
  const wrong = c1('check-program', '1');
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /^error: No program came with this recording/);
});
