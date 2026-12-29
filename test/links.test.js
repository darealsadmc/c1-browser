// Who wrote a value last. The judge is Shadow, which knows the values: what a read gives has to be what the write gave
// that is named as the last one.
import assert from 'node:assert/strict';
import test from 'node:test';
import { functionVms } from '../bench/function-vms.js';
import { yes } from '../bench/lookalikes.js';
import { CALLER, Links, MAYBE, NOBODY, READ, WRITE } from '../src/links.js';
import { Ref, Shadow, isSame, stepsOf } from '../src/shadow.js';
import { run, skip } from './hook.js';

const recordsOf = async (source) => (await run(source, true, null, ['--steps'])).recording.records;

const programs = {
  stack: yes.stack([9, 14, 3, 27]),
  packed: yes.packed([9, 14, 3, 27]),
  registers: functionVms.registers.source(functionVms.registers.seen),
  closures: functionVms.closures.source(functionVms.closures.seen),
  mixed: `
    const list = [];
    const table = { a: 1 };
    let sum = 0;
    function put(object, key, v) { object[key] = v; }
    function get(object, key) { return object[key]; }
    for (let i = 0; i < 40; i++) {
      put(list, i % 7, i * 3);
      put(table, 'k' + (i % 5), get(list, i % 7) ^ i);
      if (i % 9 === 0) list.push(i);
      if (i % 11 === 0) list.reverse();
      if (i % 13 === 5) sum += list.pop() + list.length;
      if (i === 30) list.length = 2;
      sum = (sum + get(table, 'k' + (i % 3)) + (get(list, i % 6) ?? 0)) | 0;
    }
    sum;`,
};

// The reads and writes that Shadow sees, in the order of the bytecodes: { isWrite, v }.
function eventsOf(records) {
  const events = [];
  const waiting = new Map(); // Frame -> the read whose value comes next
  const resizing = new Map(); // Frame -> { name, given }: push or pop of a list, until V8 says what it gave
  const shadow = new Shadow(records, {
    at(step, f, { name, operands }) {
      const read = waiting.get(f.id);
      if (read) read.v = f.acc.v;
      waiting.delete(f.id);
      const { name: change, given } = resizing.get(f.id) ?? {};
      const { v } = f.acc;
      if (change === 'push') for (const one of given) events.push({ isWrite: true, v: one });
      if (change === 'pop' && v !== undefined) events.push({ isWrite: false, v }, { isWrite: true, v: undefined });
      // Later lengths are not known here after a pop.
      if (change) events.push({ isWrite: true, v: change === 'push' ? v : Symbol('length') });
      resizing.delete(f.id);
      const [callee, list, ...more] = operands.map((one) => f.regs.get(one)?.node.v);
      const isResizing =
        /^CallProperty\d$/.test(name) && callee?.what === 'native' && /^(push|pop)$/.test(callee.about);
      if (isResizing && list.what === 'Array')
        resizing.set(f.id, { name: callee.about, given: more.slice(0, Number(name.at(-1))) });
      const isScope = /ContextSlot/.test(name);
      const isGet = /^Get(Named|Keyed)Property$/.test(name);
      const isPut = /^(Set(Named|Keyed)Property|Define(Named|Keyed)OwnProperty|StaInArrayLiteral)/.test(name);
      if (!isScope && !isGet && !isPut) return;
      if (!isScope && !(f.regs.get(operands[0])?.node.v instanceof Ref)) return;
      const isWrite = isPut || name.startsWith('Sta');
      const event = { isWrite, v: isWrite ? f.acc.v : undefined };
      events.push(event);
      if (!isWrite) waiting.set(f.id, event);
    },
  });
  shadow.run(stepsOf(records));
  return events;
}

for (const [name, source] of Object.entries(programs))
  test(`a read gives what the last write gave: ${name}`, { skip }, async () => {
    const records = await recordsOf(source);
    const right = eventsOf(records);
    const links = new Links(records).run();
    assert.equal(links.events, right.length);
    const wrote = new Map(); // Place -> the last write
    let compared = 0;
    right.forEach(({ isWrite, v }, n) => {
      const { kind, place, writer, stretch } = links.event(n);
      assert.equal(kind === WRITE, isWrite);
      const before = wrote.get(place);
      if (kind === READ) assert.equal(writer, before ? before.stretch : NOBODY);
      const { object } = links.placeOf(place);
      const known = [v, before?.v].every((one) => typeof one !== 'symbol');
      if (kind === READ && before && known) {
        assert.ok(isSame(v, before.v), `event ${n} of object ${object}: ${String(v)} | ${String(before.v)}`);
        compared++;
      }
      if (isWrite) wrote.set(place, { stretch, v });
    });
    assert.ok(compared > 30, `${compared} reads compared`);
  });

test('a read behind a built-in function that can change the object says so', { skip }, async () => {
  const records = await recordsOf(programs.mixed);
  const links = new Links(records).run();
  const kinds = Map.groupBy(links.columns.kind, (kind) => kind);
  assert.ok(kinds.get(MAYBE).length > 0 && kinds.get(READ).length > kinds.get(MAYBE).length);
});

// `make` is a statement, and the function reads `key` of `it` once behind it.
const kindBehind = async (make, key) => {
  const links = new Links(await recordsOf(`(() => { ${make}; return it.${key}; })()`)).run();
  const kinds = [];
  for (let n = 0; n < links.events; n++) {
    const { place, kind } = links.event(n);
    if (kind !== WRITE && links.placeOf(place).key === key) kinds.push(kind);
  }
  return kinds.at(-1);
};

test(
  'a pattern that was tested can have another lastIndex, and what Number and create were given stays',
  { skip },
  async () => {
    assert.equal(await kindBehind(`const it = /x/g; it.lastIndex = 0; it.test('axb')`, 'lastIndex'), MAYBE);
    assert.equal(await kindBehind(`const it = { a: 1 }; it.a = 2; Number(it)`, 'a'), READ);
    assert.equal(await kindBehind(`const it = { a: 1 }; it.a = 2; Object.create(it)`, 'a'), READ);
  },
);

test('registers come from a stretch of the same function, or from its caller', { skip }, async () => {
  const records = await recordsOf(programs.mixed);
  const links = new Links(records).run();
  const { check } = links;
  let rounds = 0;
  for (let n = 0; n < check.stretches; n++) {
    const { code } = check.ways[check.way[n]];
    for (const [register, writer] of links.inputsOf(n)) {
      if (writer === CALLER) assert.match(register, /^(a\d+|<this>)$/);
      if (writer === CALLER || writer === NOBODY) continue;
      assert.ok(writer < n);
      assert.equal(check.ways[check.way[writer]].code, code);
      rounds++;
    }
  }
  assert.ok(rounds > 40);
});
