// Answers of the core that were right when they were stored. Most are from the days when the same analysis existed in
// JavaScript and both gave them. They say that something changed and not that it is wrong: whoever means the change
// stores the new ones with C1_STORE=1 and says in the commit why they are right.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const LENGTH = 10; // Letters of a digest: 40 bits, and each is only compared with the one of its own question
const [SHOWN, MOST] = [3, 1500]; // Answers, and letters of each
const textOf = (value) => (typeof value === 'string' ? value : JSON.stringify(value));
const cut = (value) => textOf(value).slice(0, MOST);
const digestOf = (value) => createHash('sha256').update(textOf(value)).digest('hex').slice(0, LENGTH);

/**
 * Compares the answers with those in test/answers/<name>.json. Of each question and each answer a digest is there, so
 * a changed question is told from a changed answer. `questions` are always the same ones: with another seed there is
 * nothing to compare with.
 */
export function sameAsStored(name, questions, answers) {
  assert.equal(answers.length, questions.length, 'every question has an answer');
  const now = questions.map((question, n) => `${digestOf(question)} ${digestOf(answers[n])}`);
  const file = path.join(import.meta.dirname, 'answers', `${name}.json`);
  if (process.env.C1_STORE) {
    fs.writeFileSync(file, `${JSON.stringify(now, null, 1)}\n`);
    return;
  }
  const then = JSON.parse(fs.readFileSync(file, 'utf8'));
  const [asked, known] = [now, then].map((all) => all.map((line) => line.split(' ')[0]));
  assert.deepEqual(asked, known, `the questions are others than those in ${file}`);
  const others = now.flatMap((line, n) => (line === then[n] ? [] : [n]));
  const shown = others.slice(0, SHOWN).map((n) => `${n}: ${cut(questions[n])}\n   now ${cut(answers[n])}`);
  assert.equal(others.length, 0, `${others.length} of ${now.length} answers are not as stored\n${shown.join('\n')}`);
}
