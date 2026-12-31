// A payload is made again from its own trace and compared byte for byte. Known: what the script calculated, and what
// it took from somewhere the trace does not show.
import assert from 'node:assert/strict';
import test from 'node:test';
import { compareBytes, rebuild } from '../src/rebuild.js';
import { run, skip } from './hook.js';

const traced = async (source) => (await run(source, true, undefined, ['--steps'])).recording.records;
const HASH = `const s = 'k' + Date.now(); let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }`;
const states = (found) => Object.fromEntries(found.fields.map((f) => [f.name, f.state]));

test('where two lists of bytes part', () => {
  const of = (a, b) => compareBytes(Buffer.from(a), Buffer.from(b));
  assert.deepEqual(of('abcdef', 'abcdef'), { same: 6, stretches: [] });
  assert.deepEqual(of('abcdef', 'aXYdeZ'), { same: 3, stretches: [{ from: 1, to: 3 }, { from: 5, to: 6 }] }); // prettier-ignore
  assert.deepEqual(of('abc', 'ab'), { same: 2, stretches: [{ from: 2, to: 3 }] });
  assert.deepEqual(of('ab', 'abc'), { same: 2, stretches: [{ from: 2, to: 3 }] });
});

test('a text that the script calculated is explained to the last byte', { skip }, async () => {
  const records = await traced(`${HASH} Symbol.for('{"v":3,"n":"\u00e4","fp":"' + (h >>> 0) + '"}');`);
  const found = rebuild(records, () => true);
  assert.equal(found.why, undefined);
  assert.deepEqual([found.isSame, found.isExplained, found.same], [true, true, found.size]);
  assert.equal(states(found).fp, 'calculated');
  assert.deepEqual([found.states.copied, found.states.unclear], [0, 0]);
  assert.equal(
    Object.values(found.states).reduce((a, b) => a + b),
    found.size,
  );
});

test('a byte that was sent and is another one here is named', { skip }, async () => {
  const records = await traced(`${HASH} Symbol.for('fp=' + (h >>> 0));`);
  const { size } = rebuild(records, () => true);
  let text;
  rebuild(records, (v) => typeof v === 'string' && (text = v, true)); // prettier-ignore
  const sent = Buffer.from(text);
  sent[4] ^= 1;
  const found = rebuild(records, () => true, { sent });
  assert.deepEqual([found.isSame, found.isExplained, found.same], [false, false, size - 1]);
  assert.deepEqual(found.stretches, [{ from: 4, to: 5 }]);
});

test('a value that only the trace has is not called explained', { skip }, async () => {
  // The callback of a native sort hides nothing, but the text of an error is made by V8 alone.
  const hidden = `let e; try { null.x; } catch (x) { e = x; } const m = e.message;`;
  const records = await traced(`${HASH} ${hidden} Symbol.for(JSON.stringify({ fp: String(h >>> 0), m }));`);
  const found = rebuild(records, () => true);
  assert.deepEqual([found.isSame, found.isExplained], [true, false]);
  assert.deepEqual(states(found), { fp: 'calculated', m: 'copied' });
  assert.ok(found.states.copied > 10);
  assert.ok(found.copied.length > 0);
});

test('bytes', { skip }, async () => {
  const records = await traced(`${HASH} const b = new Uint8Array(6);
    for (let i = 0; i < 6; i++) b[i] = h >>> i; Symbol.for(b);`);
  const found = rebuild(records, (v) => typeof v !== 'string');
  assert.ok(found, 'handed out');
  assert.deepEqual([found.size, found.same, found.isExplained, found.states.calculated], [6, 6, true, 6]);
});

test('a part that is written in the script is constant, also beside a reading', { skip }, async () => {
  const states = async (text) => {
    const found = rebuild(await traced(`const now = Date.now(); Symbol.for(${text});`), () => true);
    assert.ok(found.isExplained);
    assert.deepEqual([found.states.copied, found.states.unclear], [0, 0]);
    return [found.fields.map((f) => `${f.name} ${f.state}`).join(), found.states.constant];
  };
  assert.deepEqual(await states("'/m?k=1&z=\u00e4&t=' + now"), ['k constant,z constant,t calculated', 14]);
  assert.deepEqual(await states("'/m?t=' + now + '&k=' + 'ab'.slice(1)"), ['t calculated,k constant', 9]);
  assert.deepEqual(await states("JSON.stringify({ k: 1, j: 'a', now })"), ['k constant,j constant,now calculated', 22]);
  assert.deepEqual(await states("'t=' + now + '&k=' + ((now % 1) + 5)"), ['t calculated,k calculated', 5]);
});
