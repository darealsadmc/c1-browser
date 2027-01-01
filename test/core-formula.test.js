// The formulas of core/src/formula give and read the same as those of src/formula.js, for random ones of every kind.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { randomFrom } from '../bench/blind/random.js';
import { evaluate, isWhole, num, sizeOf, text, UNKNOWN } from '../src/formula.js';
import { OTHER, Ref } from '../src/shadow.js';
import { programOf, skip } from './built-core.js';

const COUNT = Number(process.env.C1_COUNT ?? 6000);
const SEED = Number(process.env.C1_SEED ?? 20261231);
// prettier-ignore
const NUMBERS = [
  0, -0, 1, 2, 3, 7, -1, -5, 31, 32, 255, 256, 0.5, -1.5, 2.5, 1e21, 1e-7, 99999, 100000, -100000, 0x811c9dc5,
  -2128831035, 2 ** 31, -(2 ** 31), 2 ** 32, 2 ** 53, 2 ** 53 + 2, 2 ** 60 + 2 ** 9, NaN, Infinity, -Infinity,
];
// prettier-ignore
const TEXTS = [
  '', 'a', 'abc', 'length', 'x y', '12', ' 0x1f ', '1e3z', '-7.5px', 'é€😀', '\ud83d', '"\\\n\u0001\u2028', 'NaN',
  'constructor', '0',
];
const TWO = '+ - * / % | ^ & << >> >>> == !== != === < > <= >= imul ** && || in instanceof char cell cell'.split(' ');
const ONE = (
  'neg not ! bool number text i8 u8 i16 u16 i32 u32 clamped f32 f64 typeof isObject spread copy names ' + 'iterator'
).split(' ');
const LEAF = ['op', 'next', 'pc', 'here', 'at', 'result'];
const NAMED = ['var', 'object', 'given', 'global', 'guest'];
const NAMES = ['r1', 'stack', 'array', 'function', 'toString'];
// The sine, the logarithm and their like are not written in the core yet: V8 has its own, whose last digit can differ.
const CALLED = (
  'charAt at charCodeAt codePointAt slice substring substr indexOf concat toString fromCharCode ' +
  'fromCodePoint parseInt parseFloat abs ceil floor trunc round sign sqrt fround clz32 imul max min String ' +
  'assign asIntN push'
).split(' ');

const object = (n) => Object.assign(new Ref(n, ['text', 'function', 'object'][n % 3], 'abc'), { length: 5000 });
const OBJECTS = Array.from({ length: 6 }, (_, n) => object(n));

function maker(next) {
  const of = (list) => list[next(list.length)];
  const value = () =>
    [() => of(NUMBERS), () => of(NUMBERS), () => of(TEXTS), () => of([true, false, null, undefined])][next(4)]();
  const formula = (depth) => {
    const kind = depth ? next(13) : next(3);
    const part = () => formula(depth - 1);
    const parts = (most) => Array.from({ length: next(most + 1) }, part);
    if (kind === 0) return num(value());
    if (kind === 1)
      return of([
        ['to'],
        ['opcode'],
        ['threw'],
        [of(LEAF), next(9) - 4],
        ['fresh', of(['array', 'object', 'instance', 'function', 'other'])],
      ]);
    if (kind === 2) return next(9) ? [of(NAMED), of(NAMES)] : ['num', of(NUMBERS.slice(2, 6)), 'a note'];
    if (kind < 7) return [of(TWO), part(), part()];
    if (kind < 9) return [of(ONE), part()];
    if (kind === 9) return ['call', of(CALLED), next(4) ? part() : null, ...parts(3)];
    if (kind === 10) return ['pick', part(), num(value()), num(value()), num(value()), num(value())];
    if (kind === 11) return ['?', part(), part(), part()];
    return [
      () => ['invoke', part(), part(), ...parts(2)],
      () => ((self) => ['invoke', ['cell', self, part()], self, ...parts(2)])(part()),
      () => [of(['new', 'closure', 'rest']), part(), ...parts(2)],
      () => ['list', ...parts(3)],
      () => ['regexp', num('a+'), num('g')],
      () => ['unheard', ...parts(3)],
      () => ['call', 'delete []', part(), part()],
      () => ['call', 'get []', part(), part()],
      () => ['call', 'set []', part(), part(), part()],
      () => ['cell', part(), num(of(['\0get v', '\0set a b', '\0get 3']))],
      () => ['cell', part(), ['+', num('\0set '), part()]],
    ][next(11)]();
  };
  return { of, value, formula };
}

/** What JSON cannot hold, as src/bin/c1-compare/main.rs reads it */
function told(v) {
  if (Array.isArray(v)) return v[0] === 'num' && v.length > 3 ? ['num', told(v[1])] : v.map(told);
  if (v === OTHER) return { x: 0 };
  if (v === undefined) return { u: 0 };
  if (v instanceof Ref) return { o: v.id };
  return typeof v === 'number' && (!Number.isFinite(v) || Object.is(v, -0)) ? { n: shown(v) } : v;
}
function shown(v) {
  if (v === UNKNOWN) return 'unknown';
  if (v === OTHER) return 'Other';
  if (v instanceof Ref) return `object ${v.id}`;
  if (Object.is(v, -0)) return '-0';
  return typeof v === 'string' ? JSON.stringify(v) : String(v);
}

function cases() {
  const next = randomFrom(SEED).below;
  const { of, value, formula } = maker(next);
  return Array.from({ length: COUNT }, () => {
    const f = formula(1 + next(5));
    const values = Array.from({ length: 5 }, () => (next(4) ? value() : next(9) ? of(OBJECTS) : OTHER));
    const chosen = (name) => {
      let sum = 7;
      for (let n = 0; n < String(name).length; n++) sum = (sum * 31 + String(name).charCodeAt(n)) % 9973;
      const at = sum % (values.length + 1);
      return at < values.length ? values[at] : UNKNOWN;
    };
    const known = next(3) ? [] : [[f, value()]];
    const moment = {
      pc: next(50),
      opcode: next(9),
      ...(next(3) && { next: next(50) }),
      ...(next(3) && { here: next(50) }),
    };
    const at = {
      ...moment,
      program: OBJECTS[2],
      read: (_, key) => chosen(key),
      variable: chosen,
      object: chosen,
      results: values,
      known: new Map(known.map(([one, v]) => [JSON.stringify(one), v])),
      threw: true,
    };
    const line = JSON.stringify({
      f: told(f),
      values: values.map(told),
      known: known.map(told),
      ...moment,
      threw: true,
    });
    return { f, line, says: [shown(evaluate(f, at)), text(f), sizeOf(f), isWhole(f)] };
  });
}

test('random formulas give the same and read the same in Rust', { skip }, () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'c1-formula-'));
  try {
    const file = path.join(folder, 'lines');
    const all = cases();
    writeFileSync(file, all.map(({ line }) => line).join('\n'));
    const lines = execFileSync(programOf('c1-compare'), ['formulas', file], {
      encoding: 'utf8',
      maxBuffer: 1 << 28,
    }).split('\n');
    const wrong = [];
    all.forEach(({ f, says }, n) => {
      const [gives, reads, about] = lines.slice(n * 3, n * 3 + 3);
      const [size, whole] = about.split(' ');
      const mine = [gives, reads, Number(size), whole === 'true'];
      if (JSON.stringify(mine) !== JSON.stringify(says)) wrong.push({ f: JSON.stringify(told(f)), says, mine });
    });
    wrong.sort((a, b) => a.f.length - b.f.length);
    assert.deepEqual(wrong.slice(0, 12), [], `${wrong.length} of ${all.length} differ`);
    const known = all.filter(({ says }) => says[0] !== 'unknown').length;
    assert.ok(known > COUNT / 5, `only ${known} can be worked out, so little was compared`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
