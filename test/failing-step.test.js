// One step of the clean-up that fails takes nothing else down: it is left out, the script stays as it was before it,
// and the answer says which step it was and where.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { deobfuscate } from '../src/deobfuscate.js';

const SOURCE = `var out = [];
function twice(n) { return n * (1 + 1); }
var _0xab = { k: 'joined', add: function (a, b) { return a + b; } };
out.push(_0xab.add(twice(4), 0x10));
if (1 < 2) { out.push(_0xab['k']); } else { out.push('never'); }
out.join();`;
const run = (code) => vm.runInNewContext(code, {}, { timeout: 1000 });
const literal = (round, value) => round.nodes.find((x) => x.type === 'Literal' && x.value === value);

// Each fails in another way. `near` is where the first text or function it touches stands in SOURCE.
const AT_TEXT = '3:18';
const STEPS = [
  {
    near: AT_TEXT,
    why: /TypeError/,
    step: function throwsAtOnce(round) {
      for (const node of round.each(round.nodes))
        if (node.type === 'Literal' && node.value === 'joined') throw new TypeError('a name of the page');
    },
  },
  {
    near: AT_TEXT,
    why: /TypeError/,
    step: function throwsWhenWritten(round) {
      const node = literal(round, 'joined');
      if (node) round.change.set(node, () => null.nothing);
    },
  },
  {
    why: /its result was no script/,
    step: function writesNoScript(round) {
      const node = literal(round, 'joined');
      if (node) round.change.set(node, () => '1 +* 2');
    },
  },
  {
    near: '4:20',
    why: /its result read a variable that it had removed/,
    step: function readsWhatIsGone(round) {
      const twice = round.scope.variables.find((v) => v.name === 'twice');
      if (twice) round.change.put(twice.at, () => '');
    },
  },
];

for (const { step, near, why } of STEPS)
  test(`the other steps go on beside one that fails: ${step.name}`, async () => {
    const good = await deobfuscate(SOURCE);
    const { code, notes, counts, places } = await deobfuscate(SOURCE, { more: [step], places: true });
    assert.equal(code, good.code);
    assert.deepEqual(counts, good.counts);
    assert.equal(run(code), '24,joined');
    assert.ok(places);
    const [note, ...rest] = notes;
    assert.deepEqual(rest, good.notes);
    assert.match(note, new RegExp(`^the step ${step.name} failed`));
    assert.match(note, why);
    if (near) assert.ok(note.includes(` near ${near} of the original`), note);
    assert.doesNotMatch(note, /name of the page|joined|twice/);
  });

test('two steps that fail are both named, and nothing else is lost', async () => {
  const good = await deobfuscate(SOURCE);
  const { code, notes } = await deobfuscate(SOURCE, { more: [STEPS[3].step, STEPS[0].step] });
  assert.equal(code, good.code);
  assert.equal(notes.filter((n) => / failed /.test(n)).length, 2);
});

test('a step that fails among many is found in a few rounds', async () => {
  let begun = 0;
  const count = () => {
    begun++;
  };
  await deobfuscate(SOURCE, { more: [count] });
  const without = begun;
  begun = 0;
  const others = Array.from({ length: 60 }, () => () => {});
  const more = [count, ...others.slice(0, 41), STEPS[3].step, ...others.slice(41)];
  const { notes } = await deobfuscate(SOURCE, { more });
  assert.match(notes[0], /^the step readsWhatIsGone failed/);
  assert.ok(begun - without <= 9, `${begun - without} more rounds for more than 60 steps`);
});

test('a clean-up without a fault says nothing of steps', async () => {
  const { notes } = await deobfuscate(SOURCE);
  assert.deepEqual(notes.filter((n) => /the step/.test(n)), []); // prettier-ignore
});

test('a text that is no script is still an error', async () => {
  await assert.rejects(deobfuscate('var = 1'), SyntaxError);
});
