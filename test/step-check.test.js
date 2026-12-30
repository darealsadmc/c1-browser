// The quick check of a trace against src/shadow.js, which works every step out one by one: both have to see the same
// steps, compare the same values and find none that differs.
import assert from 'node:assert/strict';
import test from 'node:test';
import { functionVms } from '../bench/function-vms.js';
import { yes } from '../bench/lookalikes.js';
import { generate } from '../bench/vm.js';
import { codesOf, Shadow, stepsOf } from '../src/shadow.js';
import { NO_CALLER, pieceOf, Program, StepCheck } from '../src/step-check.js';
import { run, skip } from './hook.js';

const INPUT = [9, 14, 3, 27];
const programs = Object.fromEntries(Object.entries(yes).map(([name, make]) => [name, make(INPUT)]));
for (const dispatch of ['table', 'switch', 'jump'])
  programs[dispatch] = `${generate({ seed: 7, dispatch, worker: false }).script};solve([102,114,49])`;
for (const [name, { source, seen }] of Object.entries(functionVms)) programs[name] = source(seen);
// Errors, getters, generators, callbacks, long texts and jumps in all directions.
programs.mixed = `
  let out = 0;
  const box = { get now() { return ++out; }, set now(v) { out = v; }, valueOf() { return 7; } };
  function* count(n) { let sum = 0; for (let i = 0; i < n; i++) sum += yield i * 2; return sum; }
  function risky(n) {
    try { if (n % 3 === 0) throw new Error('x' + n); return null.x; }
    catch (e) { return e.message.length; }
    finally { out++; }
  }
  for (let i = 0; i < 30; i++) {
    out += risky(i) + box.now + box * 2;
    box.now = out % 1000;
    const g = count(3);
    let r = g.next();
    while (!r.done) r = g.next(r.value + 1);
    out += r.value;
    [3, 1, 2].sort((a, b) => a - b).forEach((n) => { out ^= n << (i & 7); });
    for (const key in { a: 1, b: 2 }) out += key.charCodeAt(0);
    const { a = 5, ...rest } = { b: i, c: -i };
    out += a + rest.b;
    out += 'x'.repeat(1500 + (i % 2)).length + JSON.stringify({ toJSON() { return i; } }).length;
    out = (out * 1.5) | 0;
    out += -0 === 0 ? 1 : 2;
    out += NaN ? 1 : 0;
    switch (i % 5) { case 0: out++; break; case 1: out--; case 2: out ^= 1; break; default: out += typeof out === 'number'; }
  }
  out`;

const recordsOf = async (source, option) => (await run(source, true, null, [option])).recording.records;

for (const [name, source] of Object.entries(programs))
  for (const option of ['--steps', '--steps=all'])
    test(`the quick check sees what Shadow sees: ${name}, ${option}`, { skip }, async () => {
      const records = await recordsOf(source, option);
      const bytes = stepsOf(records);
      assert.ok(bytes.length > 1000);
      const slow = new Shadow(records).run(bytes);
      const quick = new StepCheck(records, bytes).run().end();
      assert.deepEqual([quick.steps, quick.odd, slow.odd], [slow.steps, 0, 0]);
      assert.equal(quick.compared, slow.compared);
      const inWays = quick.ways.reduce((sum, { count, steps }) => sum + count * steps, 0);
      assert.equal(inWays, quick.bytecodes, 'equal ways are equally long');
      assert.ok(quick.bytecodes >= quick.steps);
      assert.ok(quick.decided > quick.ways.length);
    });

// A formula as text, as far as a stretch can know it.
const said = (v) => (typeof v === 'object' && v ? `#${v.id}` : typeof v === 'symbol' ? '?' : JSON.stringify(v));
const shown = ({ op, name, args, v, cell, what }, depth = 0) =>
  what === 'before'
    ? `before=${said(v)}`
    : `${op}${op === 'reg' ? ` ${name}` : ''}${cell ? ` ${cell}` : ''}(${depth > 5 ? '' : args.map((a) => shown(a, depth + 1))})=${said(v)}`;
const valueIn = (event) => event.slice(event.lastIndexOf('=') + 1);
// Place and variable -> what was put there last. A generator that goes on puts all its variables back at one place.
const lastOf = (events) => new Map(events.map((event) => [event.split(' ', 2).join(' '), event]));
// What a Shadow works out: every variable that is set and every condition, with the place in the trace. From where a
// function ends that ran at the beginning, its callers go on with values from before.
function watched(records, begin) {
  const events = [];
  let depth = 0;
  let isOver = false;
  const add = (text) => isOver || events.push(`${shadow.position} ${text}`);
  const shadow = new Shadow(records, {
    head: () => shadow.cutRound(),
    put: (frame, name, node) => add(`${name} = ${shown(node)}`),
    branch: (node, answer) => add(`${answer} ${shown(node)}`),
    leave: () => (isOver ||= shadow.frames.length < depth),
  });
  if (begin) depth = shadow.begin(begin).frames.length;
  return { shadow, events };
}

for (const name of ['stack', 'packed', 'switch', 'closures', 'mixed'])
  test(`Shadow gives the same formulas when it begins at a round of a loop: ${name}`, { skip }, async () => {
    const records = await recordsOf(programs[name], '--steps');
    const bytes = stepsOf(records);
    const whole = watched(records);
    whole.shadow.run(bytes);
    const rounds = [];
    const open = (stretch, { last }) => last >= 0 && rounds.push(stretch);
    const check = new StepCheck(records, bytes, { open }).run().end();
    assert.ok(rounds.length > 5);
    const every = Math.ceil(rounds.length / 25);
    const right = lastOf(whole.events);
    let compared = 0;
    let inside = 0; // Of a longer formula: not compared
    for (const stretch of rounds.filter((_, n) => n % every === 0)) {
      const state = check.stateAt(stretch);
      const part = watched(records, state);
      part.shadow.run(bytes, 150, state.position);
      const got = lastOf(part.events);
      for (const [target, event] of got) {
        const other = right.get(target) ?? '';
        // A value from before the round has its formula there, so only the value is compared.
        const known = event.lastIndexOf('before=');
        if (known < 0) assert.equal(event, other, `stretch ${stretch}`);
        else if (/^\d+ \S+ = before=/.test(event)) assert.equal(valueIn(event), valueIn(other), `${stretch}: ${event}`);
        else inside++;
        compared++;
      }
      const last = parseInt(part.events.at(-1) ?? '0', 10);
      for (const [target, event] of right) {
        const position = parseInt(event, 10);
        const isIn = position >= state.position && position < last;
        if (isIn && valueIn(event) !== '?') assert.ok(got.has(target), `stretch ${stretch} misses ${event}`);
      }
    }
    assert.ok(compared > 100 && inside < compared / 50, `${inside} of ${compared}`);
  });

test('the states of several stretches in one pass are those that are asked for one by one', { skip }, async () => {
  const records = await recordsOf(programs.closures, '--steps');
  const check = new StepCheck(records).run().end();
  const before = { steps: check.steps, compared: check.compared, p: check.p };
  const some = Array.from({ length: 20 }, (_, n) => Math.floor((n * check.stretches) / 20));
  let n = 0;
  for (const state of check.statesAt(some)) assert.deepEqual(state, new StepCheck(records).run().stateAt(some[n++]));
  assert.equal(n, some.length);
  assert.deepEqual({ steps: check.steps, compared: check.compared, p: check.p }, before);
  assert.equal(check.odd, 0);
});

// Everything the eyes see, as text.
function seenBy(records, bytes, generates) {
  const seen = [];
  const eyes = {
    touch: (object, key, isWrite) => seen.push(`${isWrite ? 'w' : 'r'} ${said(object)} ${said(key)}`),
    scope: (number, slot, isWrite) => seen.push(`${isWrite ? 'w' : 'r'} scope ${number} ${slot}`),
    leave: ({ acc }) => seen.push(`left ${said(acc)}`),
  };
  new StepCheck(records, bytes, eyes, { generates }).run().end();
  return seen;
}
for (const name of Object.keys(programs))
  test(`generated functions and the loop over numbers find the same: ${name}`, { skip }, async () => {
    const records = await recordsOf(programs[name], '--steps');
    const bytes = stepsOf(records);
    const [made, loop] = [true, false].map((generates) => new StepCheck(records, bytes, {}, { generates }).run().end());
    for (const field of ['steps', 'compared', 'decided', 'odd', 'stretches', 'ways'])
      assert.deepEqual(made[field], loop[field]);
    for (const field of ['way', 'position', 'caller', 'site']) assert.deepEqual(made[field], loop[field]);
    for (let n = 0; n < made.stretches; n++) {
      if (made.caller[n] === NO_CALLER) continue;
      const { at } = codesOf(records).get(made.ways[made.way[made.caller[n]]].code);
      assert.ok(at.has(made.site[n]) && made.caller[n] < n);
    }
    const [one, other] = [true, false].map((generates) => seenBy(records, bytes, generates));
    assert.ok(one.length > 0);
    assert.deepEqual(one, other);
  });

test('nothing of the page gets into a generated function', { skip }, async () => {
  const evil = '\u2028*/globalThis.wasHere=1;/*`${globalThis.wasHere=1}`';
  const text = JSON.stringify(evil);
  const source = `function run(a, o) {
    let s = ${text};
    for (let i = 0; i < 9; i++) {
      o[${text}] = s + i;
      s = o[${text}] === ${text} ? -5 : ${text};
      if (typeof s === 'string') a += -2147483648 + 1.5e300 * i;
      o.wasHere = a | 7;
    }
    return a;
  }
  run(3, { [${text}]: 1 });`;
  const records = await recordsOf(source, '--steps');
  const words = new Set(
    `return S f R a const B bytes let h x n skipped false true if else p defined value check undefined null acc last
    steps typeof two one typeOf TYPES OTHER instanceof Ref call put get scope varint spoil P lists C number string
    neg not bool gave special`.split(/\s+/),
  );
  let pieces = 0;
  for (const code of codesOf(records).values()) {
    const program = new Program(code);
    for (const offset of code.at.keys())
      for (const isWatched of [true, false]) {
        const { text: made } = pieceOf(program, offset, isWatched);
        assert.deepEqual(
          [...new Set(made.match(/[\p{L}_$][\w$]*/gu))].filter((word) => !words.has(word)),
          [],
        );
        assert.match(made, /^[\w\s{}()[\]=<>!&|;:?,.+\-*/%^~']*$/);
        pieces++;
      }
  }
  assert.ok(pieces > 100);
  new StepCheck(records).run().end();
  assert.equal(globalThis.wasHere, undefined);
});

test('a long text that was put together stays known, in Shadow too', { skip }, async () => {
  const source = `(() => {
    let all = '';
    const add = (piece) => { all += piece; };
    for (let i = 0; i < 40; i++) add('piece ' + i + ' '.repeat(90));
    return all.length;
  })()`;
  const records = await recordsOf(source, '--steps');
  const joined = [];
  const shadow = new Shadow(records, {
    head: () => shadow.cutRound(),
    at: (step, { acc }, { name }) => name.startsWith('Sta') && acc.op === '+' && joined.push(typeof acc.v),
  });
  shadow.run(stepsOf(records));
  assert.ok(joined.length >= 40);
  assert.deepEqual(new Set(joined), new Set(['string']));
  const check = new StepCheck(records).run().end();
  assert.deepEqual([shadow.compared, shadow.odd], [check.compared, 0]);
});

test('a value that does not follow from the code is noticed', { skip }, async () => {
  const records = await recordsOf(programs.mixed, '--steps=all');
  const swapped = records.map((r) =>
    r.kind === 'FunctionCode'
      ? { ...r, fields: { ...r.fields, value: r.fields.value.toString().replaceAll('"BitwiseXor"', '"BitwiseOr"') } }
      : r,
  );
  assert.ok(new StepCheck(swapped).run().end().odd > 0);
});

test('a jump that does not go where the values say is noticed, also without every value', { skip }, async () => {
  const records = await recordsOf(programs.mixed, '--steps');
  const swapped = records.map((r) =>
    r.kind === 'FunctionCode'
      ? {
          ...r,
          fields: { ...r.fields, value: r.fields.value.toString().replaceAll('"TestLessThan"', '"TestGreaterThan"') },
        }
      : r,
  );
  for (const generates of [true, false]) {
    const bytes = stepsOf(records);
    const check = new StepCheck(swapped, bytes, {}, { generates }).run().end();
    assert.ok(check.odd > 0);
    assert.equal(new StepCheck(records, bytes, {}, { generates }).run().end().odd, 0);
  }
});

test('a trace with a missing function or a piece cut out goes on behind the hole', { skip }, async () => {
  const records = await recordsOf(programs.table, '--steps=all');
  const bytes = stepsOf(records);
  const whole = new StepCheck(records, bytes).run().end();
  const middle = bytes.length >> 1;
  const cut = Buffer.concat([bytes.subarray(0, middle), bytes.subarray(middle + 1001)]);
  assert.throws(() => {
    const strict = new StepCheck(records, cut).run().end();
    assert.equal(strict.odd, 0);
  });
  const rest = new StepCheck(records, cut).run(cut.length, { goesOn: true }).end();
  assert.ok(rest.holes.length > 0 && rest.steps > whole.steps / 2, `${rest.steps} of ${whole.steps}`);

  const { ways } = whole;
  const [{ code: missing }] = [...ways].sort((a, b) => a.count * a.steps - b.count * b.steps);
  const without = records.filter((r) => r.kind !== 'FunctionCode' || r.fields.object !== missing);
  assert.ok(whole.isWhole && whole.firstBehind === Infinity);
  assert.ok(!rest.isWhole && rest.firstBehind > 0 && rest.firstBehind < rest.stretches);
  assert.ok(rest.position[rest.firstBehind] >= rest.holes[0].to);
  assert.ok(rest.position[rest.firstBehind - 1] <= rest.holes[0].from);
  const left = new StepCheck(without, bytes).run(bytes.length, { goesOn: true }).end();
  assert.ok(left.holes.length > 0 && left.steps > 0 && left.odd === 0, `${left.steps} of ${whole.steps}`);
});
