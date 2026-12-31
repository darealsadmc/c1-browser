// The search for what belongs to one call of a program begins again whenever something turns out to be in other hands.
// It has to end with a program that makes many objects and gives each of them away: what counts is how many statements
// it goes through, and not how long that takes on this machine.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openFrames } from '../src/call-frames.js';
import { num } from '../src/formula.js';

const STACK = ['object', 'the stack'];
const top = ['var', 'top'];
const entry = (n) => ['cell', STACK, ['+', top, num(n)]];
const block = (id, body, end) => ({ id, pc: 0, body: body.map((s) => ({ pc: 0, ...s })), end });

// A function that calls itself with a frame of two places on a stack. Before that, the program makes `objects` objects
// that a function of the page gets. `more`: something else that it gets.
function programWith(objects, more) {
  const given = Array.from({ length: objects }, (_, n) => [
    { to: ['var', `o${n}`], f: ['fresh', 'object'] },
    { to: ['cell', ['var', `o${n}`], num('at')], f: num(n) },
    { to: ['var', `t${n + 1000}`], f: ['call', 'seen', num(undefined), ['var', `o${n}`]], kept: true },
  ]).flat();
  if (more) given.push({ to: ['var', 't999'], f: ['call', 'seen', num(undefined), more], kept: true });
  const call = [
    { to: entry(2), f: ['-', entry(0), num(1)] },
    { to: top, f: ['+', top, num(2)] },
    { to: ['var', 'nothing'], f: num(undefined), fn: 'f 0' },
  ];
  const main = block('main 0', [...given, { to: top, f: num(0) }, { to: entry(0), f: num(7) }, ...call], {
    returns: ['var', 'out'],
  });
  const asked = block('f 0', [], { test: ['<', entry(0), num(1)], yes: { go: 'f 2' }, no: { go: 'f 1' } });
  const back = [
    { to: ['var', 'out'], f: entry(0) },
    { to: top, f: ['-', top, num(2)] },
  ];
  return new Map([
    ['main', [main]],
    ['f 0', [asked, block('f 1', call, { go: 'f 2' }), block('f 2', back, { back: true })]],
  ]);
}
function search(objects, more) {
  const work = { done: 0 };
  let helpers = 0;
  const start = {
    variable: () => ({ value: 0 }),
    slot: () => undefined,
    object: (name) => (name === 'the stack' ? 1 : undefined),
    reachedFrom: (id) => [id],
  };
  const about = { start, isShared: () => false, helper: () => ['var', `t${helpers++}`], nameOf: (id) => id, work };
  const found = openFrames(programWith(objects, more), 'main 0', about);
  return { found, work: work.done };
}

const perObject = (n) => search(n).work / n;

test('a few objects that others have do not hide the frames of the calls', () => {
  assert.deepEqual([...search(3).found.takes.keys()], ['f 0']);
});
// One object after another would be 60,000 statements for 190 of them, four times as many for twice as many.
test('with many objects the search takes a bounded number of steps for each, and finds the frames', () => {
  for (const n of [190, 400, 1000]) {
    assert.ok(search(n).found, `${n} objects`);
    assert.ok(perObject(n) < 200, `${n} objects: ${perObject(n)} statements for each`);
  }
  assert.ok(perObject(1000) < perObject(190), 'it grows faster than the program does');
});
test('a search that cannot find anything ends: others have the list with the frames as well', () => {
  for (const n of [3, 190, 1000]) {
    const { found, work } = search(n, STACK);
    assert.equal(found, null, `${n} objects`);
    assert.ok(work < 20_000 + 100 * n, `${n} objects: ${work} statements`);
  }
});
