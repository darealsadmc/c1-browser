// What a step gave is what it gave then, not what became of that list later.
import assert from 'node:assert/strict';
import test from 'node:test';
import { cutOut, extract } from '../src/extract.js';
import { layerSaid } from '../src/extract-verbs.js';
import { run, skip } from './hook.js';

const changes = {
  'turned round': 'l.reverse()',
  'made longer': 'l.push("x")',
  'another first entry': 'l[0] = "x"',
};
for (const [name, change] of Object.entries(changes))
  test(`a list that is ${name} after split`, { skip }, async () => {
    const source = `const l = String(Date.now()).split(""); ${change}; Symbol.for(l.join(""));`;
    const { recording } = await run(source, true, undefined, ['--steps']);
    const { calculations } = layerSaid(cutOut(recording.records, () => true));
    const [text, list] = calculations.map(({ data }) => data.fields);
    assert.match(list.does, /\.split\(""\)$/);
    assert.deepEqual(JSON.parse(list.gave), JSON.parse(text.gave).split(''));
  });

// What it reads twice, so that both states of the list are steps of their own.
const gaveOf = async (source) => {
  const { recording } = await run(source, true, undefined, ['--steps']);
  const { calculations } = layerSaid(cutOut(recording.records, () => true));
  return calculations.map(({ data }) => data.fields);
};

test('a part of a list that gets longer later', { skip }, async () => {
  const steps = await gaveOf(`
    const l = String(Date.now()).split("");
    const cut = l.slice(0, 2);
    cut.push("x");
    l.reverse();
    Symbol.for(l.join("-") + "|" + cut.join("-"));`);
  const gave = (word) => steps.filter((s) => s.does.includes(word)).map((s) => JSON.parse(s.gave));
  const digits = [...gave('String(')[0]];
  assert.deepEqual(gave('.split('), [digits]);
  assert.deepEqual(gave('.slice('), [digits.slice(0, 2)]);
  assert.deepEqual(gave('.join(').toSorted(), [digits.toReversed().join('-'), `${digits[0]}-${digits[1]}-x`].toSorted()); // prettier-ignore
});

test('bytes that another view of the same buffer changes later', { skip }, async () => {
  const steps = await gaveOf(`
    const bytes = new Uint8Array(3);
    bytes[0] = Date.now() % 200;
    bytes[1] = bytes[0];
    const part = bytes.slice(0, 2);
    const other = new Uint8Array(bytes.buffer);
    other[0] = 65;
    part[1] = 9; // In its own copy
    Symbol.for(Array.from(bytes).join(",") + "|" + part.join(","));`);
  const first = Number(steps[0].gave);
  const find = (word) => steps.find((s) => s.does.includes(word));
  assert.deepEqual(JSON.parse(find('new Uint8Array(3)').gave), { 0: 0, 1: 0, 2: 0 });
  assert.deepEqual(JSON.parse(find('.slice(').gave), { 0: first, 1: first });
  assert.deepEqual(JSON.parse(find('Array.from(').gave), [65, first, 0]);
  assert.ok(find('[0] = 65'), 'the change through the other view stands among the steps');
});

test('the code of one field has what another view of its bytes wrote', { skip }, async () => {
  const { recording } = await run(
    `const bytes = new Uint8Array(2);
    bytes[0] = Date.now() % 200;
    const other = new Uint8Array(bytes.buffer);
    other[1] = bytes[0] ^ 3;
    const id = Array.from(bytes).join("-");
    Symbol.for(JSON.stringify({ id, n: 1 }));`,
    true,
    undefined,
    ['--steps'],
  );
  const { isRight, text, given } = extract(recording.records, () => true, { field: 'id' });
  assert.ok(isRight, text);
  const [first, second] = JSON.parse(text).id.split('-').map(Number);
  assert.equal(second, first ^ 3);
  assert.deepEqual(given.map((g) => g.reading), ['Date.now']); // prettier-ignore
});

// The trace does not hold a BigInt of more than 16384 bits.
test('a calculation that nobody could check says so', { skip }, async () => {
  const source = `const n = Date.now(), l = []; l[1] = BigInt(n) ** 500n * 3n; l[0] = n; Symbol.for('t' + l[n * 0]);`;
  const { records } = (await run(source, true, undefined, ['--steps'])).recording;
  const part = cutOut(records, () => true);
  const { calculations } = layerSaid(part, { limit: 100 });
  const unchecked = calculations.filter(({ checked }) => checked);
  assert.equal(unchecked.length, part.lines.filter((line) => typeof line.v === 'symbol').length);
  assert.ok(unchecked.length > 0, JSON.stringify(calculations));
  for (const { checked, data } of unchecked) {
    assert.match(checked, /^no/);
    assert.match(data.fields.missing, /does not hold/);
  }
});
