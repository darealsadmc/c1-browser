// Lines that take the end off a list, written with pop() and push(): core/src/flow/pops.rs makes the same of random
// ones as src/decompile.js, and what they do to a list that is long enough stays the same.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { randomFrom } from '../bench/blind/random.js';
import { pops, popsOf, pushes, refills } from '../src/decompile.js';
import { num } from '../src/flow.js';
import { programOf as built, skip as noCore } from './core.js';
import { told, toldBlocks, toldStatement } from './told-programs.js';

const COUNT = Number(process.env.C1_COUNT ?? 20_000);
const SEED = Number(process.env.C1_SEED ?? 1);
const v = (name) => ['var', name];
const lengthOf = (list) => ['cell', list, num('length')];
const fromEnd = (list, n) => ['cell', list, n ? ['+', lengthOf(list), num(-n)] : lengthOf(list)];

/** Two or three blocks with such lines, some of them with others between or with a cut that does not fit */
function randomBlocks(seed) {
  const { below: next } = randomFrom(seed);
  const pick = (list) => list[next(list.length)];
  const lists = [v('a'), v('b')];
  const leaf = (list, most) => {
    const n = 1 + next(most + (next(8) ? 0 : 2));
    return pick([fromEnd(list, n), fromEnd(list, n), fromEnd(list, n), v(pick(['x', 'y'])), num(next(9))]);
  };
  const value = (list, most, depth = 2) => {
    const of = () => value(list, most, depth - 1);
    if (!depth || !next(3)) return leaf(list, most);
    const kind = next(12);
    if (kind < 8) return [pick(['+', '^', '-']), of(), of()];
    if (kind === 8) return ['?', of(), of(), of()];
    if (kind === 9) return ['call', 'max', num(undefined), ['+', lengthOf(list), num(-1)], num(0)];
    return ['invoke', v('g'), num(undefined), of(), ...(next(2) ? [of()] : [])];
  };
  const more = () => (next(6) ? {} : pick([{ flag: v('x') }, { isPopped: false }, { kept: true }]));
  let line = 1;
  const at = () => ({ pc: line, pcs: [line++] });
  const KINDS = [
    // Takes some off and puts one back
    (list) => {
      const count = 1 + next(3);
      const put = { to: fromEnd(list, count), f: value(list, count), ...at(), isPopped: true, ...more() };
      const cut = { to: lengthOf(list), f: ['+', lengthOf(list), num(1 - count + (next(9) ? 0 : 1))], ...at() };
      return count === 1 ? [put] : [put, { ...cut, isPopped: !!next(2), ...more() }].slice(0, next(9) ? 2 : 1);
    },
    // Only takes some off
    (list) => [{ to: lengthOf(list), f: ['+', lengthOf(list), num(pick([-1, -2, -3, 1]))], ...at(), isPopped: true }],
    // `x = a[a.length - 1]; a.length = a.length - 1`
    (list) => [
      { to: pick([v('x'), v('y'), ['cell', v('b'), num(0)]]), f: fromEnd(list, next(8) ? 1 : 2), ...at(), ...more() },
      { to: lengthOf(list), f: ['+', lengthOf(list), num(next(8) ? -1 : -2)], ...at(), ...more() },
    ],
    (list) => [{ to: lengthOf(list), f: ['+', lengthOf(list), num(-1)], ...at() }],
    (list) => [{ to: v(pick(['x', 'y'])), f: value(list, 2), ...at() }],
    // From one list to the other, and a place behind the end that a pop() left
    () => [
      { to: fromEnd(v('a'), 0), f: fromEnd(v('b'), 1), ...at(), isPopped: !next(3) },
      { to: lengthOf(v('a')), f: ['+', lengthOf(v('a')), num(1)], ...at() },
      { to: lengthOf(v('b')), f: ['+', lengthOf(v('b')), num(-1)], ...at() },
    ],
    // push()
    (list) => [
      { to: fromEnd(list, 0), f: next(2) ? v('x') : fromEnd(pick(lists), 1), ...at(), ...more() },
      { to: lengthOf(list), f: ['+', lengthOf(list), num(1)], ...at() },
    ],
  ];
  const count = 1 + next(3);
  return Array.from({ length: count }, (_, n) => {
    const body = Array.from({ length: 1 + next(4) }, () => pick(KINDS)(pick(lists))).flat();
    const go = { go: `b${(n + 1) % count}` };
    const asked = pick([lengthOf(pick(lists)), fromEnd(pick(lists), 1), v('x')]);
    return { id: `b${n}`, pc: 0, body, end: next(3) ? go : { test: asked, yes: go, no: { returns: v('x') } } };
  });
}

/**
 * What the lines do to two lists, and what `g` was called with. A `flag` says whether a line threw, and none does. An
 * entry behind the end makes no list longer here: the line after it does.
 */
function after(body) {
  const listOf = (from) => ({ ...from, length: from.length });
  const long = Array.from({ length: 30 }, (_, n) => 100 + n); // Enough of them for all that is taken off
  const state = { a: listOf([...long, 11, 12, 13, 14, 15]), b: listOf([...long, 1, 2, 3, 4]), x: 40, y: 50 };
  const calls = [];
  const pop = (list) => {
    const last = list[list.length - 1];
    list.length--;
    return last;
  };
  const given = (f) => f.slice(3).map(of);
  const of = (f) => {
    const [op, x, y, z] = f;
    if (op === 'num') return x;
    if (op === 'var') return state[x];
    if (op === 'cell') return of(x)[of(y)];
    if (op === '?') return of(x) ? of(y) : of(z);
    if (op === 'call' && x === 'pop') return pop(of(y));
    if (op === 'call' && x === 'max') return Math.max(...given(f));
    if (op === 'invoke') return calls.push(given(f)) * 7;
    const [a, b] = [of(x), of(y)];
    return op === '+' ? a + b : op === '-' ? a - b : a ^ b;
  };
  for (const { to, f, push } of body) {
    if (push) {
      const [list, value] = [of(push), of(f)];
      list[list.length++] = value;
    } else if (to[0] === 'unused') of(f);
    else if (to[0] === 'var') state[to[1]] = of(f);
    else {
      const value = of(f); // `list[list.length] = list.pop()` becomes a push()
      of(to[1])[of(to[2])] = value;
    }
  }
  const entries = (list) => Array.from(list, (x) => x);
  return JSON.stringify([entries(state.a), entries(state.b), state.x, state.y, calls]);
}
const isHelper = (s) => s.to[0] === 'var' && /^t\d/.test(s.to[1]);

function fromJavaScript(blocks) {
  let helpers = 0;
  const kept = [];
  const helper = () => ['var', `t${++helpers}`];
  const refilled = blocks.map((b) => ({ ...b, body: refills(b.body, helper, (list) => kept.push(told(list))) }));
  const isSafe = popsOf(refilled);
  return { refilled, kept, popped: refilled.map((b) => ({ ...b, body: pops(pushes(b.body), isSafe) })) };
}

test('taking the end off a list stays the same with pop() and push()', () => {
  let [rewritten, helped] = [0, 0];
  for (let seed = SEED; seed < SEED + COUNT; seed++) {
    const blocks = randomBlocks(seed);
    const { refilled, popped } = fromJavaScript(blocks);
    for (const [n, { body }] of blocks.entries()) {
      const was = after(body);
      const show = () => `=${seed}\n${JSON.stringify(body)}\n${JSON.stringify(refilled[n].body)}\n${JSON.stringify(popped[n].body)}`; // prettier-ignore
      assert.equal(after(refilled[n].body), was, show());
      assert.equal(after(popped[n].body), was, show());
      if (refilled[n].body.length !== body.length) rewritten++;
      if (refilled[n].body.some(isHelper)) helped++;
    }
  }
  assert.ok(rewritten > COUNT / 5 && helped > COUNT / 50, `only ${rewritten} rewritten, ${helped} with a variable`);
});

test('pop() and push() are found at the same places in Rust', { skip: noCore }, () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'c1-pops-'));
  try {
    const all = Array.from({ length: COUNT }, (_, n) => randomBlocks(SEED + n));
    const file = path.join(folder, 'lines');
    const line = (blocks) => JSON.stringify({ functions: [{ id: 'main', entry: 'b0', blocks: toldBlocks(blocks) }] });
    writeFileSync(file, all.map(line).join('\n'));
    const out = execFileSync(built('c1-compare'), ['pops', file], { encoding: 'utf8', maxBuffer: 1 << 29 }).split('\n');
    const bodies = (blocks) => blocks.map(({ body }) => body.map(toldStatement));
    for (const [n, blocks] of all.entries()) {
      const { refilled, kept, popped } = fromJavaScript(blocks);
      const says = { refilled: bodies(refilled), kept, popped: bodies(popped) };
      assert.equal(JSON.stringify(JSON.parse(out[n])), JSON.stringify(says), `=${SEED + n} ${line(blocks)}`);
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
