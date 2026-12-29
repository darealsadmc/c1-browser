// Names in the C1 page: what the tools left, what a person adds, and what is shown when both are there.
import assert from 'node:assert/strict';
import test from 'node:test';
import { pageModule } from './page-files.js';

const { Names } = await pageModule('given-names.js');
const thing = { kind: 'handler', script: 'a'.repeat(64), start: 10, opcode: '9' };
const kept = {
  names: [{ id: 'n1', ...thing, name: 'mix', note: null, refs: [], by: 'ann', person: false, created: '2026-01-01T00:00:00.000Z' }],
  checks: [],
}; // prettier-ignore

function desk({ refuses, isOld } = {}) {
  let text = '';
  const drawn = [];
  const ask = async (question) => {
    if (isOld) throw new Error('the browser did not answer');
    if (question === 'names') return JSON.stringify(kept);
    if (question === 'names/new') return text;
    if (refuses) throw new Error('no answer');
    text += `${JSON.stringify({ ...JSON.parse(decodeURIComponent(question.slice(6))), person: true })}\n`;
    return {};
  };
  const names = new Names((ms) => drawn.push(ms), ask);
  return { names, drawn };
}
const settled = () => new Promise((done) => setTimeout(done, 10));

test('a name of an agent is there, and that of a person goes before it', async () => {
  const { names, drawn } = desk();
  names.want();
  await settled();
  assert.deepEqual([names.of(thing).name, names.of(thing).state, drawn.length], ['mix', 'suggestion', 1]);
  assert.equal(await names.name(thing, 'xor', 'r[a] ^= r[b]'), true);
  const now = names.of(thing);
  assert.deepEqual([now.name, now.note, now.state, now.by], ['xor', 'r[a] ^= r[b]', 'stated', 'C1 page']);
  assert.deepEqual(now.earlier.map((e) => e.name), ['mix']); // prettier-ignore
});

test('a person can agree with a name or not', async () => {
  const { names } = desk();
  names.want();
  await names.check('n1', false, 'it adds');
  assert.equal(names.of(thing).state, 'refuted');
  await names.check('n1', true);
  assert.equal(names.of(thing).state, 'confirmed');
});

test('of many answers in one millisecond the last one counts', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-01T00:00:00.000Z') });
  const { names } = desk();
  for (let n = 0; n < 20; n++) {
    await names.check('n1', n % 2 === 1);
    assert.equal(names.of(thing).state, n % 2 ? 'confirmed' : 'refuted', `answer ${n + 1}`);
  }
});

test('a browser that cannot keep names is said, and nothing is shown as kept', async () => {
  const { names } = desk({ refuses: true });
  assert.equal(await names.name(thing, 'xor'), false);
  assert.equal(names.of(thing), undefined);
  assert.equal(names.error, 'Not kept: no answer');
  const old = desk({ isOld: true }).names;
  assert.equal(await old.name(thing, 'xor'), false);
  assert.equal(old.error, 'Not kept: this build of the browser has no place for names and marks');
});
