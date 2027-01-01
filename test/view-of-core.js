// What C1 shows of a VM, asked of the core: each step, what changed between two, the history of a value, what it was
// made of and what became of it. The questions come from what the core says itself: values of every list and variable
// that was known at a few steps.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { programOf } from './built-core.js';
import { wholeQuestion } from '../src/core.js';
import { stepsOf } from '../src/shadow.js';

const STEPS = 8; // That are asked about in each VM
const SLOTS = 8; // And values at each of these
const SPREAD = 200; // Steps of V8 of which it is asked which instruction they belong to
const FIRST_BOX = 1e9; // What only the formulas have is numbered from there on
const isBox = (slot) => /^#(\d+)/.exec(slot)?.[1] >= FIRST_BOX;

// How many nodes the formulas have is in the numbers of such objects, and says nothing about the view. In numbers such
// as `1234567890` of a program nothing may change, so only what stands behind a sign of an object does.
const withoutBoxes = (json) => json.replace(/(#|"object":)[1-9]\d{9}(?!\d)/g, '$1box');
const spreadOver = (length, parts) => Array.from({ length: parts }, (_, n) => Math.floor((n * length) / parts));

function questionsFor({ meta, steps, at }) {
  const asked = [['meta'], ['near', 0, 40], ['near', Math.max(0, meta.steps - 20), meta.steps + 5]];
  const spread = spreadOver(steps.at(-1).v8_step * 1.05, SPREAD);
  asked.push(['going on', spread], ['ran in', spread], ['ran in', [...spread, ...spread].reverse()], ['ran in', []]);
  for (const [k, n] of at.entries()) {
    const { values } = steps[k];
    const objects = values.flatMap(({ object }) => (object && object < FIRST_BOX ? [object] : []));
    asked.push(['address', n], ['step', n], ['step', n, objects.slice(0, 2), 1, 3]);
    asked.push(['changes', n, 'last'], ['changes', n, 'here'], ['changes', n, at[(k + 3) % at.length]]);
    const slots = values.flatMap(({ slot, name, cells }) =>
      cells ? cells.map(({ key }, j) => (j % 2 ? `${name}[${key}]` : `${slot}.${key}`)) : [slot],
    );
    const known = slots.filter((slot) => !isBox(slot));
    const some = known.filter((_, j) => (j + k) % Math.max(1, Math.floor(known.length / SLOTS)) === 0);
    for (const slot of some.slice(0, SLOTS)) asked.push(['value', slot, n], ['origin', slot, n], ['uses', slot, n]);
    asked.push(['origin', 'argument1', n], ['value', values.at(-1)?.slot ?? '#1', n], ['value', 'no such value', n]);
  }
  return asked;
}
/**
 * { asked, answers, meta } of the VM in a trace, or null if there is none. `choicesOf(meta)`: [[slot, role]], what a
 * person says that something is. `formulas`: only so many steps get some
 */
export function viewOf(records, { choicesOf = () => [], ...how } = {}) {
  const folder = mkdtempSync(path.join(tmpdir(), 'c1-views-'));
  try {
    const [question, steps, lines] = ['question', 'steps', 'lines'].map((name) => path.join(folder, name));
    writeFileSync(question, wholeQuestion(records, how));
    writeFileSync(steps, stepsOf(records));
    const ask = (asked, choices) => {
      writeFileSync(lines, JSON.stringify({ question, steps, asked, choices }));
      const options = { encoding: 'utf8', maxBuffer: 1 << 29, stdio: ['ignore', 'pipe', 'pipe'] };
      return execFileSync(programOf('c1-compare'), ['view', lines], options).trimEnd().split('\n');
    };
    const plain = JSON.parse(ask([['meta']], [])[0]);
    if (!plain?.steps) return null;
    const choices = choicesOf(plain);
    const at = [...new Set([...spreadOver(plain.steps, STEPS), plain.steps - 1])];
    const [meta, ...said] = ask([['meta'], ...at.map((n) => ['step', n])], choices).map((line) => JSON.parse(line));
    const asked = questionsFor({ meta, steps: said, at });
    return { asked, answers: ask(asked, choices).map(withoutBoxes), meta };
  } finally {
    rmSync(folder, { recursive: true });
  }
}
