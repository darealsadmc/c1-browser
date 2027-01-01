// What places always hold, and questions whose answer is a method that the language always has: the core does the same
// with random programs as src/decompile.js and src/known-methods.js.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { randomFrom } from '../bench/blind/random.js';
import { settle, usedOtherwise } from '../src/decompile.js';
import { num, Places } from '../src/flow.js';
import { withoutKnownMethods } from '../src/known-methods.js';
import { LANGUAGE } from '../src/standard.js';
import { Ref } from '../src/shadow.js';
import { programOf as built, skip } from './core.js';
import { told, toldBlocks } from './told-programs.js';

const COUNT = Number(process.env.C1_COUNT ?? 20_000);
const SEED = Number(process.env.C1_SEED ?? 1);
const str = JSON.stringify;
const v = (name) => ['var', name];
const at = (list, key) => ['cell', list, typeof key === 'object' ? key : num(key)];
const NAMES = ['imul', 'max', 'isArray', 'charCodeAt', 'toString', 'prepareStackTrace', 'caller', 'other', 'cwd', 0];
const HOLDERS = [['global', 'Math'], ['global', 'Array'], ['global', 'Error'], ['global', 'process'], num('text')];

/** Two functions of a few blocks, and what is known of the places in them */
function randomProgram(seed) {
  const { below: next } = randomFrom(seed);
  const pick = (list) => list[next(list.length)];
  const some = (make, most) => Array.from({ length: next(most + 1) }, make);
  const place = () => {
    const kind = next(5);
    if (kind < 2) return v(pick(['a', 'b', 'x', 'y']));
    if (kind === 2) return at(v(pick(['a', 'b'])), pick([0, 1, 'length', v('x')]));
    return kind === 3
      ? at(at(v('a'), next(2)), pick([0, 'by', v('y')]))
      : next(3)
        ? at(['object', 'given'], next(2))
        : ['object', 'given'];
  };
  const method = () => at(next(3) ? pick(HOLDERS) : place(), pick(NAMES));
  const formula = (depth = 2) => {
    const kind = next(depth ? 11 : 4);
    if (kind < 3) return place();
    if (kind === 3) return num(pick([0, 1, 2, 'text']));
    if (kind === 4) return method();
    if (kind === 5) return pick(HOLDERS);
    if (kind === 6) return ['call', pick(['sort', 'max']), place(), formula(depth - 1)];
    if (kind === 7) return ['?', formula(depth - 1), formula(depth - 1), formula(depth - 1)];
    if (kind === 8) return ['delete', place(), num(next(2))];
    return [pick(['+', '^', '<', '&&']), formula(depth - 1), formula(depth - 1)];
  };
  let pc = 0;
  const statement = () => ({
    to: next(6) ? place() : ['unused'],
    f: next(3) ? formula() : method(),
    pc: ++pc,
    pcs: [pc],
    ...(!next(12) && { flag: v(pick(['x', 'f'])) }),
    ...(!next(16) && { fn: 'other' }),
    ...(!next(60) && { wild: true }),
  });
  const asked = () => (next(3) ? method() : next(4) ? place() : formula());
  const end = (depth) => {
    if (depth && next(4)) return { test: asked(), yes: end(depth - 1), no: end(depth - 1), pcs: [++pc] };
    return next(3) ? { go: String(next(3)), pcs: [] } : { returns: formula(), pcs: [++pc] };
  };
  // `x = Math; f = x.imul; if (f)`, with something between that can change either of them
  const looksForIt = () => {
    const [x, f] = [pick([v('x'), at(v('a'), 0)]), pick([v('f'), at(v('a'), 1)])];
    const wrote = (to, value) => ({ to, f: value, pc: ++pc, pcs: [pc] });
    const between = () => {
      const s = next(2) ? wrote(['unused'], num(1)) : statement();
      return [s, { ...s, flag: pick([x, f]) }, { ...s, fn: 'other' }, { ...s, wild: !next(4) || undefined }][next(4)];
    };
    const own = [wrote(x, pick(HOLDERS)), ...some(between, 1), wrote(f, at(x, pick(NAMES))), ...some(between, 1)];
    if (!next(6)) own[pick([0, own.length - 1])].flag = v('y');
    if (!next(6)) own[pick([0, own.length - 1])].fn = 'other';
    const test = next(3) ? f : at(x, pick(NAMES));
    return { body: [...some(statement, 2), ...own], end: { test, yes: end(1), no: end(1), pcs: [++pc] } };
  };
  const block = (_, n) => {
    const plain = next(2) ? { body: some(statement, 5), end: end(2) } : looksForIt();
    return { id: String(n), pc: ++pc, ...plain };
  };
  const blocks = () => Array.from({ length: 1 + next(3) }, block);
  const once = (list) => [...new Map(list.map((f) => [str(f), f])).values()];
  const live = once([...some(place, 5), v('a')]);
  const holds = () => pick([num(7), num(0), { ...num(3), 2: 'assumed' }, ...HOLDERS]);
  return {
    bodies: new Map([
      ['main', blocks()],
      ['other', blocks()],
    ]),
    live: new Map(live.map((f) => [str(f), f])),
    knows: once(some(place, 4)).map((f) => [f, [...Object.values(holds())]]),
    objects: once(some(place, 6)).map((f) => [f, 1 + next(4)]),
  };
}
const isSame = (a, b) => str(a) === str(b);
const lookup = (pairs) => (f) => pairs.find(([g]) => isSame(f, g))?.[1];

function fromJavaScript({ bodies, live, knows, objects }) {
  const object = lookup(objects);
  const used = usedOtherwise(bodies, (f) => {
    const id = object(f);
    return id === undefined ? undefined : new Ref(id);
  });
  const turns = []; // In which order they were asked for
  const knownAt = lookup(knows);
  const isSettled = settle(bodies, live, (f) => {
    turns.push(told(f));
    return knownAt(f);
  });
  const all = () => [...bodies.values()].map(toldBlocks);
  const settled = all();
  const left = [];
  const known = {
    places: new Places(new Set(), new Set(), () => false),
    isText: ([kind, given]) => kind === 'num' && typeof given === 'string',
    leave: (f, pc) => left.push([told(f), pc]),
  };
  const found = [...bodies.values()].map((blocks) => withoutKnownMethods(blocks, known));
  return { used: used && [...used].sort((a, b) => a - b), isSettled, turns, settled, found, left, asked: all() };
}
const lineOf = ({ bodies, live, knows, objects }) =>
  str({
    functions: [...bodies].map(([id, blocks]) => ({ id, entry: '0', blocks: toldBlocks(blocks) })),
    live: [...live.values()].map(told),
    knows: knows.map(([f, g]) => [told(f), told(g)]),
    objects: objects.map(([f, id]) => [told(f), num(id)]),
  });
function inRust(lines) {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'c1-settled-'));
  try {
    writeFileSync(path.join(folder, 'lines'), lines.join('\n'));
    const given = ['settled', path.join(folder, 'lines')];
    return execFileSync(built('c1-compare'), given, { encoding: 'utf8', maxBuffer: 1 << 29 })
      .trim()
      .split('\n');
  } finally {
    rmSync(folder, { recursive: true });
  }
}

test('random programs are settled the same way in Rust', { skip }, () => {
  const seeds = Array.from({ length: COUNT }, (_, n) => SEED + n);
  const out = inRust(seeds.map((seed) => lineOf(randomProgram(seed))));
  const seen = { used: 0, isSettled: 0, left: 0 };
  for (const [n, seed] of seeds.entries()) {
    const says = fromJavaScript(randomProgram(seed));
    assert.deepEqual(JSON.parse(out[n]), JSON.parse(str(says)), `=${seed}\n${lineOf(randomProgram(seed))}`);
    seen.used += says.used?.length ? 1 : 0;
    seen.isSettled += says.isSettled ? 1 : 0;
    seen.left += says.left.length ? 1 : 0;
  }
  for (const [what, count] of Object.entries(seen)) assert.ok(count > COUNT / 10, `${what} only ${count} times`);
});

test('the methods that the language has are really there', { skip }, () => {
  const holders = [...LANGUAGE, 'document', 'constructor'];
  const own = holders.flatMap((name) => Object.getOwnPropertyNames(globalThis[name] ?? {}));
  const inherited = [String, Function, Object].flatMap((of) => Object.getOwnPropertyNames(of.prototype));
  const names = [...new Set([...own, ...inherited, 'fromCharCode x', 'nothing', '', ' '])];
  const asked = [
    ...holders.flatMap((holder) => names.map((name) => [holder, name])),
    ...names.map((name) => ['', name]),
  ];
  const [said] = inRust([str({ methods: asked })]).map(JSON.parse);
  const NEVER = new Set(['prepareStackTrace', 'caller', 'arguments']); // See src/known-methods.js
  const reallyHas = (holder, name) => {
    const object = holder ? LANGUAGE.has(holder) && globalThis[holder] : String.prototype;
    return !!object && !NEVER.has(name) && typeof Reflect.get(object, name, 'text') === 'function';
  };
  // A newer engine can have more of them than the list.
  const wrong = asked.filter(([holder, name], n) => said[n] && !reallyHas(holder, name));
  const missing = asked.filter(([holder, name], n) => !said[n] && reallyHas(holder, name));
  assert.deepEqual(wrong, []);
  assert.ok(missing.length < 20, `not in the list: ${missing.map((pair) => pair.join('.')).join(' ')}`);
});
