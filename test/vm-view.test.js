// What a VM held at every step: against the VM itself, which writes its registers down as it goes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from '../bench/compile.js';
import { functionVms } from '../bench/function-vms.js';
import { hard } from '../bench/hard-vm.js';
import { explain } from '../src/explain.js';
import { lift } from '../src/lift.js';
import { harness } from '../src/verbs.js';
import { VmView } from '../src/vm-view.js';
import { desk } from './desk.js';
import { run, skip } from './hook.js';
import { heldWhoPut } from './link-judge.js';

const traced = async (source) => {
  const { result, recording } = await run(source, true, null, ['--steps']);
  return { result, records: recording.records };
};
const viewOf = (records, options) => {
  const lifted = lift(records, options);
  return new VmView(lifted, explain(lifted), options);
};
const roles = (view) => Object.fromEntries(view.roles.map((r) => [r.name, `${r.role} ${r.sure}`]));
const list = (view, name, n) => {
  const { cells } = view.step(n).values.find((v) => v.name === name);
  return Object.fromEntries(cells.map((c) => [c.key, c.value]));
};

// It counts down in register 1 and adds to register 2. `seen` is what the VM held before each instruction.
const LOOP = [1, 1, 4, 1, 2, 0, 2, 2, 1, 3, 1, 1, 4, 1, 6, 5, 2];
const own = `var C=[${LOOP}],seen=[];(function(){var r=[0,0,0],p=0,on=1,a,b,out;while(on){seen.push([p,r[1],r[2]].join());switch(C[p++]){
case 1:a=C[p++];r[a]=C[p++];break;case 2:a=C[p++];b=C[p++];r[a]=r[a]+r[b];break;case 3:a=C[p++];r[a]=r[a]-C[p++];break;
case 4:a=C[p++];b=C[p++];if(r[a])p=b;break;case 5:out=r[C[p++]];on=0}}})();seen.join(' ')`;

test('every step holds what the VM itself wrote down', { skip }, async () => {
  const { result, records } = await traced(own);
  const view = viewOf(records);
  const seen = result.split(' ').map((row) => row.split(','));
  assert.equal(view.meta.steps, seen.length);
  seen.forEach(([address, one, two], n) => {
    assert.equal(view.step(n).address, Number(address));
    const now = list(view, 'registers', n);
    if (n > 0) assert.equal(now[1], one);
    if (n > 1) assert.equal(now[2], two);
  });
  assert.equal(view.roles.find((r) => r.role === 'output').sure, 'strong'); // `seen`
  // Its last visit of the loop against the one before.
  const last = seen.findLastIndex(([address]) => address === '6');
  const { from, changes } = view.changes(last, 'here');
  assert.equal(from.n, last - 3);
  assert.deepEqual(
    changes.filter((c) => c.role === 'registers').map((c) => [c.name, c.before, c.after, c.step]),
    [
      ['registers[1]', '2', '1', last - 2],
      ['registers[2]', '7', '9', last - 3],
    ],
  );
  const { value, written_by: by, next_change: next, history } = view.value('registers[2]', last);
  assert.deepEqual([value, by, next], ['9', last - 3, last]);
  assert.deepEqual(history.map((h) => h.value), ['0', '4', '7', '9', '10']); // prettier-ignore
  const does = view.does(last);
  assert.ok(does.includes('registers[2] = registers[2] + registers[1]'));
  assert.ok(does.includes('output.length = output.length + 1'));
  assert.equal(does.at(-1), 'position = 9');
});

test('a value that something outside changed is told as that', { skip }, async () => {
  const program = [1, 1, 4, 1, 2, 0, 2, 2, 1, 6, 2, 3, 1, 1, 4, 1, 6, 5, 2];
  const { result, records } = await traced(
    own.replace(LOOP.join(), program.join()).replace('case 5:', 'case 6:a=C[p++];r.fill(70,a);break;case 5:'),
  );
  const view = viewOf(records);
  const rows = result.split(' ').map((row) => row.split(','));
  // Nobody saw `fill` write, so it shows where an instruction reads the value again.
  const adds = rows.flatMap(([address], n) => (address === '6' ? [n] : []));
  assert.deepEqual(adds.map((n) => list(view, 'registers', n)[2]), ['0', '70', '70', '70']); // prettier-ignore
  assert.deepEqual(adds.map((n) => rows[n][2]), ['0', '70', '70', '70']); // prettier-ignore
  const { history } = view.value('registers[2]', 0);
  assert.equal(history.filter((h) => h.outside).length, 4); // The last one is read by the last instruction
});

// A function decodes the program before the VM runs, and another one changes a register between its two runs.
const COUNTS = [1, 1, 4, 2, 2, 1, 3, 1, 1, 4, 1, 3, 5, 2];
const FILLED = `var C=[],r=[0,0,0];
function decode(t){for(var i=0;i<t.length;i++)C[i]=t[i]^3}
function poke(list,v){list[2]=v}
function vm(){var p=0,on=1,a,b,out;while(on){switch(C[p++]){case 1:a=C[p++];r[a]=C[p++];break;
case 2:a=C[p++];b=C[p++];r[a]=r[a]+r[b];break;case 3:a=C[p++];r[a]=r[a]-C[p++];break;
case 4:a=C[p++];b=C[p++];if(r[a])p=b;break;case 5:out=r[C[p++]];on=0}}return out}
decode([${COUNTS.map((v) => v ^ 3)}]);vm();poke(r,100);vm()`;

test('what no instruction wrote names the function that did', { skip }, async () => {
  const { records, result } = await traced(FILLED);
  assert.equal(Number(result), 110);
  const lifted = lift(records);
  const view = new VmView(lifted, explain(lifted), { records });
  const last = view.meta.steps - 1;
  const { name: program } = view.roles.find((r) => r.role === 'program');
  const named = (slot, n) => {
    const { code, isCertain } = view.putBy(slot, n);
    return [code.name, isCertain];
  };
  assert.deepEqual(named(`${program}[4]`, last), ['decode', true]);
  const [id] = view.placesOf('registers[2]', last);
  const poked = [...lifted.states.history(id)].find((w) => w.how === 'outside');
  assert.equal(poked.v, 100);
  assert.deepEqual(named('registers[2]', poked.step), ['poke', true]);
  assert.equal(view.putBy('registers[2]', last), undefined); // An instruction did it

  const found = heldWhoPut(records, lifted.states);
  assert.deepEqual(found.different, []);
  assert.ok(found.certain > COUNTS.length);

  const { records: plain } = await traced(own);
  const literal = lift(plain);
  const made = new VmView(literal, explain(literal), { records: plain }).putBy(`${program}[4]`, 0);
  assert.deepEqual([made.code, made.isCertain], [null, true]);
});

test('a built-in function that changed a value is told as uncertain', { skip }, async () => {
  const { records } = await traced(own.replace('case 3:', 'case 3:r.fill(70,2);'));
  const lifted = lift(records);
  const view = new VmView(lifted, explain(lifted), { records });
  const { states } = lifted;
  const [id] = view.placesOf('registers[2]', 0);
  const { step } = [...states.history(id)].find((w) => w.how === 'outside');
  const { code, isCertain, why } = view.putBy('registers[2]', step + 1);
  assert.deepEqual([code.name, isCertain, why], ['', false, 'fill']);
});

test('what each value is, with a reason and how sure', { skip }, async () => {
  const of = async (source) => roles(viewOf((await traced(source)).records));
  assert.deepEqual(await of(hard(3).source({ name: 'chrome', list: [5, 9, 1000] })), {
    position: 'position strong',
    program: 'program strong',
    handlers: 'handlers strong',
    stack: 'stack likely',
    stack2: 'stack likely',
    registers: 'registers strong',
    variable: 'variables likely',
    key: 'key strong',
  });
  const calls = await of(functionVms.stack.source([3, 4]));
  assert.deepEqual([calls.stack, calls.registers], ['stack likely', undefined]);
  const inText = compile('function f(n) { let a = 1; for (let i = 0; i < n; i++) { a = a * 3 + i; } return a; }', { seed: 2, inText: true }); // prettier-ignore
  assert.match((await of(inText.source([9]))).program, /^program/);
});

test('the choice of a person stands, and the rest is worked out around it', { skip }, async () => {
  const { records } = await traced(functionVms.stack.source([3, 4]));
  const slot = viewOf(records).roles.find((r) => r.role === 'stack').slot;
  const view = viewOf(records, { choices: new Map([[slot, 'registers']]) });
  const row = view.roles.find((r) => r.slot === slot);
  assert.deepEqual([row.role, row.name, row.sure], ['registers', 'registers', 'chosen']);
  assert.match(row.why, /worked out was stack/);
  assert.match(view.does(0).join(), /registers\[/);
});

test('the vm command tells roles, a state and one value', { skip }, async (t) => {
  const { store, file } = desk(t);
  const recording = file('own.js', own);
  const { call } = harness(store);
  const vm = (show, more) => call('vm', { recording, show, ...more });
  const { values, steps } = await vm('values');
  assert.equal(steps, 15);
  const { slot } = values.find((v) => v.role === 'registers').data;
  const state = await vm('state', { step: 5, against: 'here' });
  assert.deepEqual(state.against, { step: 2, address: 6 });
  const lines = state.changes.lines.filter((line) => line.startsWith('registers'));
  assert.deepEqual(lines, ['registers[1]: 4 -> 3  @3', 'registers[2]: 0 -> 4  @2']);
  const value = await vm('value', { step: 5, slot: `${slot}.2`, limit: 2 });
  assert.deepEqual([value.data.value, value.total, value.more], ['4', 5, 'after: 2']);
  await assert.rejects(vm('state', { step: 99 }), /steps 0 to 14/);
  await assert.rejects(vm('values', { as: '#1=nothing' }), /role is one of/);
  // Position and program are chosen before anything is cut into steps.
  const program = values.find((v) => v.role === 'program').data.slot;
  const position = values.find((v) => v.role === 'position').data.slot;
  const chosen = await vm('values', { as: `${program}=program,${position}=position` });
  assert.deepEqual([chosen.steps, chosen.values[0].confidence, chosen.values[1].confidence], [15, 'chosen', 'chosen']);
  await assert.rejects(vm('values', { as: `${slot}=program` }), /No code is picked with numbers from/);
  const { values: other } = await vm('values', { as: `${slot}=memory` });
  assert.equal(other.find((v) => v.data.slot === slot).confidence, 'chosen');
});
