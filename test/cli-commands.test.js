// The command line as a whole: every command is known to the help and does something, and what it asks a tool exists.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { askedBy, ASKING } from '../src/cli-ask.js';
import { DOING, doneBy } from '../src/cli-do.js';
import { HELP, helpOf } from '../src/cli-help.js';
import { OPTIONS, VERBS } from '../src/cli-options.js';
import { wordsOf } from '../src/cli-words.js';
import { desk } from './desk.js';
import { shop } from './shop.js';

const CLI = path.join(import.meta.dirname, '../src/cli.js');
const EVERY_OPTION = Object.fromEntries(
  Object.entries(OPTIONS).map(([name, { type, multiple }]) => [name, type === 'boolean' || (multiple ? ['1'] : '1')]),
);
// Words that some commands need in a certain form
const WORDS = { ask: ['live', 'between', '1', '2ms'], blame: ['https://a.example/'], try: ['1:2'], 'check-readable': ['1:2'], watch: ['https://a.example/'], why: ['live', '1'] }; // prettier-ignore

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
    for (const [from, files] of [['live'], ['7'], ['7', { out: undefined, map: undefined }]]) {
      const { name, input } = askedBy(command, WORDS[command] ?? [from, '1'], { ...EVERY_OPTION, ...files });
      assert.ok(verbs[name], `${command} asks ${name}`);
      const given = Object.keys(input).filter((key) => input[key] !== undefined);
      assert.deepEqual(given.filter((key) => !Object.hasOwn(verbs[name].props, key)), [], command); // prettier-ignore
    }
  }
});

test('an event of a saved visit has one number, and a second is refused', () => {
  assert.deepEqual(askedBy('why', ['12'], {}).input, { event: 12 });
  assert.throws(() => askedBy('why', ['3', '12'], {}), /one number: why 12/);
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

test('help is there for everything and for one command', () => {
  for (const words of [[], ['--help'], ['-h']]) assert.deepEqual(wordsOf(words), { print: HELP });
  assert.match(wordsOf(['--help', 'find']).print, /^ {2}find <recording> <text>.*\n {20,}every place that touched/);
  assert.equal(wordsOf(['--help', 'find']).print.split('\n').length, 2);
  assert.match(wordsOf(['disconnect', '-h']).print, /disconnect takes it away again/);
  for (const command of Object.keys(VERBS)) assert.match(helpOf(command), new RegExp(`\\b${command}\\b`), command);
  assert.deepEqual(wordsOf(['note', 'shop', '--', '--help']).rest, ['shop', '--help'], 'behind -- it is a text');
});

test('a wrong word is one line with the nearest name', () => {
  const errors = {
    '--bogus': 'error: there is no option --bogus, see c1 --help',
    'find live a --exakt': 'error: there is no option --exakt, did you mean --exact?',
    'find live a -x': 'error: there is no option -x, see c1 --help',
    'find live a --limit': 'error: --limit needs a value, such as --limit=…',
    'find live a --exact=1': 'error: --exact takes no value',
    'fnd live a': 'error: there is no command fnd, did you mean find?',
    'constructor x': 'error: there is no command constructor, see c1 --help',
  };
  for (const [line, error] of Object.entries(errors)) assert.deepEqual(wordsOf(line.split(' ')), { error }, line);
  assert.match(wordsOf(['find', 'live']).error, /^error: find needs more words\n {2}find <recording> <text>/);
});

test('the program prints them and ends with 1 only for an error', () => {
  const c1 = (...args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
  const [help, wrong] = [c1('find', '--help'), c1('find', '--bogus')];
  assert.deepEqual([help.status, help.stderr], [0, '']);
  assert.match(help.stdout, /^ {2}find /);
  assert.deepEqual([wrong.status, wrong.stdout, wrong.stderr.trim().split('\n').length], [1, '', 1]);
});
