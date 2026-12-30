// Values that a recording does not tell by themselves: calculations with objects, names that are objects, and which of
// two writes to one place came later.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const START = `case 0: r[c[p]] = c[p + 1]; p += 2; break; case 1: r[c[p]] = r[c[p + 1]] * 3 + r[c[p + 2]] | 0; p += 3; break;
  case 2: r[c[p]] = r[c[p + 1]] ^ r[c[p + 2]]; p += 3; break; case 3: return r[c[p]];`;
const script = (code, more) =>
  `(function (a) { const c = [${code}], r = [a, 5, 7, 11, 13, 17, 19]; let p = 0;
  for (;;) switch (c[p++]) { ${START} ${more} } })`;
const read = async (source, input) => {
  const choice = await chooseVm((await traceOf(`${source}(${input})`))[0], resultOf);
  const { lifted, explained } = choice.chosen ?? assert.fail(JSON.stringify(readingOf(choice)));
  return { explained, reading: readingOf(choice), made: decompile(lifted, explained) };
};
function compare(source, { code, params }, input, others) {
  const f = vm.runInThisContext(source);
  const stopped = (why) => {
    throw Object.assign(new Error(why), { isStop: true });
  };
  const mine = vm.runInThisContext(`(function (stopped, unexplained) { return ${code}; })`)(stopped, stopped);
  const found = { right: 0, wrong: 0, stops: 0 };
  for (const x of others) {
    try {
      const is = mine(
        ...params.map(({ value }) =>
          value === input ? x : value?.what === 'Array' ? [x, 5, 7, 11, 13, 17, 19] : value,
        ),
      );
      found[Object.is(is, f(x)) ? 'right' : 'wrong']++;
    } catch (e) {
      if (!e.isStop) throw e;
      found.stops++;
    }
  }
  return found;
}
const OTHERS = [0, 1, 2, 3, 4, 40, -9, 1000];
const isExplained = ({ score }) => score.stepsExplained === score.steps;

test('an instruction that calculates with an object is explained', { skip }, async () => {
  const source = script(
    '4,5, 2,6,5,5, 2,0,0,6, 1,0,0,1, 4,5, 5,6,5, 2,0,0,6, 1,0,0,2, 3,0',
    'case 4: r[c[p++]] = Math; break; case 5: r[c[p]] = -r[c[p + 1]] | 0; p += 2; break;',
  );
  const { explained, reading, made } = await read(source, 23);
  assert.ok(isExplained(explained), made.code);
  assert.deepEqual(compare(source, made, 23, OTHERS), { right: 8, wrong: 0, stops: 0 }, made.code);
  assert.match(reading.state, /^(checked|fits|assumed)$/, JSON.stringify(reading));
});

test('of two writes the later one stays, also where they meet only sometimes', { skip }, async () => {
  const source = script(
    '4,3,4,3,0, 1,0,3,4, 4,5,3,3,0, 2,0,0,5, 4,4,5,4,0, 1,0,4,5, 4,6,4,4,0, 1,0,0,6, 2,0,0,3, 1,0,0,4, 3,0',
    `case 4: { const x = r[c[p + 3]]; r[c[p]] = x + 1 | 0; r[c[p + 1]] = x * 5 | 0; r[c[p + 2]] = x ^ 9; p += 4; break; }`,
  );
  const { explained, made } = await read(source, 23);
  assert.ok(isExplained(explained), made.code);
  assert.deepEqual(compare(source, made, 23, OTHERS), { right: 8, wrong: 0, stops: 0 }, made.code);
});

test('two writes that met each time stop where they do not', { skip }, async () => {
  const more = 'case 4: { const k = r[c[p++]]; r[6] = 1; r[4 + (k & 2)] = 9; break; }';
  const source = script('1,3,3,1, 4,0, 1,0,0,6, 1,0,0,4, 2,0,0,3, 1,0,0,1, 3,0', more);
  const { made } = await read(source, 22);
  const { right, wrong } = compare(source, made, 22, OTHERS);
  assert.equal(wrong, 0, made.code);
  assert.ok(right >= 2, made.code);
});

test('a name that is an object says nothing about what else is there', { skip }, async () => {
  const more =
    'case 4: { const o = {}; o[[]] = r[c[p + 1]]; o[[5]] = 2; r[c[p]] = o[""] + o["5"] | 0; p += 2; break; }';
  const source = script('4,3,0, 2,0,0,3, 1,0,0,1, 4,4,0, 1,0,0,4, 3,0', more);
  const { reading, made } = await read(source, 23);
  const { wrong } = compare(source, made, 23, OTHERS);
  assert.ok(wrong === 0 || !/^(checked|fits)$/.test(reading.state), `${JSON.stringify(reading)}\n${made.code}`);
});

test('what stands behind a loop is known, unless the loop reads the program', { skip }, async () => {
  const more = `case 4: r[c[p++]] = { x: r[c[p++]] & 3 | 40 }; break;
    case 5: { let n = r[c[p++]] & 1, s = 0; for (let i = 0; i < n; i++) s += c[p++]; r[c[p++]] = s; break; }
    case 6: {
      const from = r[c[p++]], to = r[c[p++]], v = r[c[p++]];
      let s = 0;
      to.x = 7;
      for (let i = 0; i < from.x; i++) s += i ^ v;
      r[c[p++]] = s;
      break;
    }`;
  // The object that is written to can be the one that says how many rounds there are.
  const plain = script('4,3,0, 4,4,1, 6,3,4,0,5, 1,0,0,5, 4,4,0, 6,4,3,0,5, 1,0,0,5, 2,0,0,1, 3,0', more);
  const { explained, made } = await read(plain, 22);
  assert.ok(isExplained(explained), made.code);
  assert.doesNotMatch(made.code, /unexplained/);
  assert.deepEqual(compare(plain, made, 22, OTHERS), { right: 8, wrong: 0, stops: 0 }, made.code);
  // With an odd number the first 5 takes one operand more, and what it wrote to is another register then.
  for (const input of [22, 23]) {
    const reading = script('1,3,3,1, 5,0,4,6, 1,0,0,4, 2,0,0,6, 5,1,2,5, 1,0,0,5, 3,0', more);
    const { made } = await read(reading, input);
    assert.equal(compare(reading, made, input, OTHERS).wrong, 0, made.code);
  }
});

test('what an instruction asks about an object that it has just made is known', { skip }, async () => {
  // As an instruction that makes a function with the variables it uses. Without any of them no loop has a round.
  const more = `case 4: {
      const to = c[p++], n = c[p++], places = new Array(n);
      for (let i = 0; i < n; i++) places[i] = { at: c[p++], isOwn: c[p++] };
      const made = { v: 3 }, more = [];
      made.junk = made && 73;
      made.used = more;
      for (let i = 0; i < places.length; i++) more.push(places[i].isOwn ? r[places[i].at] : 1);
      r[to] = made;
      break;
    }
    case 5: r[c[p]] = r[c[p + 1]].v + r[c[p + 1]].junk ^ r[c[p + 1]].used.length; p += 2; break;`;
  for (const places of ['0', '2,0,1,1,0']) {
    const source = script(`1,0,0,1, 4,3,${places}, 5,4,3, 1,0,0,4, 4,3,${places}, 5,4,3, 2,0,0,4, 3,0`, more);
    const { explained, made } = await read(source, 22);
    assert.ok(isExplained(explained), made.code);
    assert.doesNotMatch(made.code, /unexplained/);
    assert.deepEqual(compare(source, made, 22, OTHERS), { right: 8, wrong: 0, stops: 0 }, made.code);
  }
});

test('a list that an instruction made is only empty as long as nobody else had it', { skip }, async () => {
  // A function that fills it, one that finds it in another object, and entries that make it longer.
  const more = `case 4: {
      const to = c[p++], n = c[p++], list = new Array(n), other = [], box = {};
      fill(list, r[0]);
      box.list = other;
      look(box, r[1]);
      let s = 0;
      for (let i = 0; i < list.length; i++) s += list[i] ?? 100;
      for (let i = 0; i < other.length; i++) s = s * 3 + (other[i] ?? 1000);
      const more = [4, 5];
      for (let i = 0; i < more.length; i++) s += more[i];
      more[n + 2] = 1;
      for (let i = 0; i < more.length; i++) s = s * 2 + (more[i] ?? 9) | 0;
      r[to] = s;
      break;
    }`;
  const others = 'const fill = (l, v) => l.push(v & 63), look = (b, v) => { b.list[1] = v; };';
  const source = script('1,0,0,1, 4,3,0, 1,0,0,3, 4,4,1, 2,0,0,4, 3,0', more).replace(
    'let p = 0;',
    `let p = 0; ${others}`,
  );
  const { made } = await read(source, 22);
  assert.deepEqual(compare(source, made, 22, OTHERS), { right: 8, wrong: 0, stops: 0 }, made.code);
});
