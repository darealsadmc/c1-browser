// What core/src/formula says about keys and addresses is what src/always.js and src/counted-from.js say, for random
// questions of the kind that junk code asks. C1_COUNT=<n> asks so many, C1_SEED=<n> others.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { randomFrom } from '../bench/blind/random.js';
import { alwaysSays, areSame, askPlace } from '../src/always.js';
import { keptAddress, timesOf } from '../src/counted-from.js';
import { num, text } from '../src/formula.js';
import { programOf, skip } from './core.js';
import { told } from './told-programs.js';

const COUNT = Number(process.env.C1_COUNT ?? 1500);
const SEED = Number(process.env.C1_SEED ?? 7);

function maker(next) {
  const of = (list) => list[next(list.length)];
  const VARIABLES = [
    ['var', 'x'],
    ['var', 'y'],
    ['cell', ['var', 'x'], num(1)],
  ];
  const NUMBERS = [0, 1, 2, 3, 4, 5, 7, 8, 16, 0.5, -1, -0, 65536, NaN];
  // Something about a value below a mask, such as `(m * m + m) % 2`
  const about = (masked, depth) => {
    if (!depth) return next(3) ? masked : num(of(NUMBERS));
    const part = () => about(masked, depth - 1);
    return next(8)
      ? [of(['+', '*', '-', '%', '^', '|', '&', '>>>']), part(), part()]
      : [of(['neg', 'not', '!']), part()];
  };
  const question = () => {
    const mask = num(of([1, 3, 6, 7, 15, 254, 255, 1023, 2.5, -1, 70000]));
    const inner = next(3) ? of(VARIABLES) : ['*', of(VARIABLES), ['+', ['var', 'y'], num(3)]];
    const masked = next(2) ? ['&', inner, mask] : ['&', mask, inner];
    const side = next(12) ? about(masked, 1 + next(3)) : of([['op', 1], ['here', 0], ['var', 'y'], ['pc', 2]]); // prettier-ignore
    const other = next(3) ? num(of([0, 1, 2, 3, 255, 256, -1])) : about(masked, 1);
    const f = [of(['===', '!==', '==', '<', '>=', '>']), side, other];
    return next(6) ? f : ['!', f];
  };
  const key = () => {
    let f = of([...VARIABLES, ['pc', 3], ['pc', 0], num(of([...NUMBERS, '7', '04', 'a', undefined]))]);
    for (let left = next(5); left; left--) {
      const by = next(9) ? num(of(NUMBERS)) : num(of(['1', '12', 'b']));
      const kind = next(3) ? '+' : of(['-', '*', '<<', '/', '|', 'number', 'text']);
      f = kind === 'number' || kind === 'text' ? [kind, f] : next(5) ? [kind, f, by] : [kind, by, f];
    }
    return f;
  };
  // Two keys are mostly near each other.
  const keys = () => {
    const a = key();
    const near = [a, ['+', a, num(of([0, 1, 2]))], a[0] === '+' ? [a[0], a[1], num(of([1, 2, 3, 12]))] : key()];
    return [a, next(3) ? of(near) : key()];
  };
  return () => {
    const [a, b] = keys();
    return { f: question(), a, b };
  };
}

test('keys and addresses are the same in Rust', { skip }, (t) => {
  const all = Array.from({ length: COUNT }, maker(randomFrom(SEED).below));
  const says = all.map(({ f, a, b }) => {
    const from = timesOf(a);
    return [alwaysSays(f), areSame(a, b), from.by, from.more, keptAddress(a), text(from.f), text(askPlace(a, b))]
      .map(String)
      .join(' ');
  });
  const folder = mkdtempSync(path.join(os.tmpdir(), 'c1-keys-'));
  try {
    const file = path.join(folder, 'keys');
    writeFileSync(
      file,
      all.map((one) => JSON.stringify({ f: told(one.f), a: told(one.a), b: told(one.b) })).join('\n'),
    );
    const given = execFileSync(programOf('c1-compare'), ['keys', file], { encoding: 'utf8', maxBuffer: 1 << 28 });
    const lines = given.trimEnd().split('\n');
    const differ = says.flatMap((line, n) => (line === lines[n] ? [] : [[JSON.stringify(all[n]), line, lines[n]]]));
    assert.deepEqual(differ.slice(0, 5), []);
  } finally {
    rmSync(folder, { recursive: true });
  }
  const answers = Map.groupBy(says, (line) => line.split(' ', 2).join(' '));
  t.diagnostic([...answers].map(([answer, { length }]) => `${answer}: ${length}`).join(', '));
  for (const answer of ['true', 'false', 'null'])
    for (const k of [0, 1])
      assert.ok(
        says.some((line) => line.split(' ')[k] === answer),
        `${answer} at ${k}`,
      );
});
