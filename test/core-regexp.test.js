// The regular expressions of core/src/regexp.rs find the same as those of V8, for random ones, or say what they lack.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { randomFrom } from '../bench/blind/random.js';
import { programOf, skip } from './built-core.js';

const COUNT = Number(process.env.C1_COUNT ?? 20_000);
const SEED = Number(process.env.C1_SEED ?? 505);
// prettier-ignore
const LETTERS = ['a', 'b', 'c', 'A', 'B', '1', '2', ' ', '_', '-', '\n', 'é', 'É', 'ſ', 'K', '😀', '\ud83d', 'ß'];
// prettier-ignore
const ATOMS = [
  '.', '\\d', '\\D', '\\w', '\\W', '\\s', '\\S', '[ab]', '[^a]', '[a-c1]', '[^\\d\\n]', '[\\w-]', '[A-Z]', '[]', '[^]',
  '\\x61', '\\u0062', '\\n', '\\-', '\\/', '[\\b]', '\\cJ', '\\0', '\\1', '\\2', '\\k<n>', '{', ']', '\\8', '[é-ü]',
  '\\u{61}', '[😀a]', '\\u{1f600}', '\\ud83d\\ude00',
];
const ZERO = ['^', '$', '\\b', '\\B'];
const TIMES = ['*', '+', '?', '*?', '+?', '??', '{2}', '{1,}', '{0,2}', '{1,2}?', '{0}'];
const FLAGS = ['', '', 'g', 'y', 'i', 'm', 's', 'u', 'gi', 'im', 'su', 'iu'];

function pattern(next, depth) {
  const of = (list) => list[next(list.length)];
  const atom = () => {
    const kind = next(depth ? 14 : 8);
    if (kind < 5) return of(LETTERS);
    if (kind < 8) return of(ATOMS);
    const inner = pattern(next, depth - 1);
    return `${of(['(', '(', '(', '(?:', '(?:', '(?=', '(?!', '(?<=', '(?<!', '(?<n>'])}${inner})`;
  };
  const row = () =>
    Array.from({ length: next(4) }, () => (next(6) ? `${atom()}${next(3) ? '' : of(TIMES)}` : of(ZERO))).join('');
  return Array.from({ length: next(4) ? 1 : 2 }, row).join('|');
}
function made(source, flags) {
  try {
    return new RegExp(source, `${flags}d`);
  } catch {
    return null; // No pattern of the language
  }
}

test('the core finds what V8 finds', { skip }, (t) => {
  const next = randomFrom(SEED).below;
  const questions = [];
  while (questions.length < COUNT) {
    const [source, flags] = [pattern(next, 3), FLAGS[next(FLAGS.length)]];
    const text = Array.from({ length: next(9) }, () => LETTERS[next(LETTERS.length)]).join('');
    if (made(source, flags)) questions.push([source, flags, text, /[gy]/.test(flags) ? next(text.length + 1) : 0]);
  }
  const folder = mkdtempSync(path.join(os.tmpdir(), 'c1-regexp-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const file = path.join(folder, 'searches');
  writeFileSync(file, questions.map((one) => JSON.stringify(one)).join('\n'));
  const said = execFileSync(programOf('c1-compare'), ['regexp', file], { maxBuffer: 1 << 28 });
  const answers = said.toString().trim().split('\n').map((line) => JSON.parse(line)); // prettier-ignore
  assert.equal(answers.length, questions.length);
  const refused = new Map();
  answers.forEach((answer, n) => {
    const [source, flags, text, from] = questions[n];
    if (typeof answer === 'string') {
      refused.set(answer, (refused.get(answer) ?? 0) + 1);
      return;
    }
    const regexp = made(source, flags);
    regexp.lastIndex = from;
    const found = regexp.exec(text)?.indices;
    assert.deepEqual(answer, found ? Array.from(found, (place) => place ?? null) : null, JSON.stringify(questions[n]));
  });
  t.diagnostic(`refused: ${JSON.stringify(Object.fromEntries(refused))}`);
  const count = [...refused.values()].reduce((sum, n) => sum + n, 0);
  assert.ok(count < COUNT / 5, `${count} of ${COUNT} were refused`);
});
