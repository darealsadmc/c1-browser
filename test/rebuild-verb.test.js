// The verb that checks an explanation: a recorded request, and the trace of the script that made it in place of the
// replay in a browser.
import assert from 'node:assert/strict';
import test from 'node:test';
import { findSent } from '../src/payload.js';
import { opener } from '../src/opened.js';
import { rebuildVerbs } from '../src/rebuild-verbs.js';
import { render } from '../src/untrusted.js';
import { desk } from './desk.js';
import { run, skip } from './hook.js';
import { unknownFields } from './hostile.js';
import { HOME, Site } from './shop.js';

const HASH = `const s = 'k' + Date.now(); let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }`;

// `change` makes another text of what the script gave, as if that had been sent.
async function rebuilt(t, last, { change = (v) => v, ...input } = {}) {
  const { recording } = await run(`${HASH} Symbol.for(${last});`, true, undefined, ['--steps']);
  let body;
  findSent(recording.records, (v) => typeof v === 'string' && ((body = v), true));
  const site = new Site(HOME);
  const line = site.script('https://shop.example/a.js', 'function send(){}');
  site.request(line(1), 'https://collect.example/x', { method: 'POST', body: change(body) });
  const { store, file } = desk(t);
  const traces = { records: async () => ({ records: recording.records, threads: 1, notes: [] }) };
  const kind = (type) => (description) => ({ type, description });
  const { rebuild } = rebuildVerbs({ str: kind('string'), int: kind('integer'), open: opener(store), traces });
  const answer = render(await rebuild.run({ recording: file('a.c1rec', site.end()), script: 1, ...input }), true);
  assert.deepEqual(unknownFields(answer), []);
  return answer;
}
const states = ({ fields }) => fields.items.map((f) => [f.data.field, f.state]);

test('a request that the readings explain', { skip }, async (t) => {
  const found = await rebuilt(t, `'{"v":3,"fp":"' + (h >>> 0) + '"}'`);
  assert.equal(found.verdict, 'explained');
  assert.equal(found.bytes.sent, found.bytes.same);
  assert.deepEqual([found.bytes.copied, found.bytes.unclear], [0, 0]);
  assert.ok(states(found).some(([name, state]) => name === 'fp' && state === 'calculated'));
  assert.equal(found.request.event > 0, true);
});

test('one field is listed, and a name that is not there is an error with those that are', { skip }, async (t) => {
  const source = `'{"v":3,"fp":"' + (h >>> 0) + '"}'`;
  assert.deepEqual(states(await rebuilt(t, source, { field: 'v' })), [['v', 'constant']]);
  await assert.rejects(rebuilt(t, source, { field: 'x' }), /has no field x; it has v, fp/);
});

test('what no script handed out is said to be missing', { skip }, async (t) => {
  const found = await rebuilt(t, `'fp=' + (h >>> 0)`, { change: (v) => `${v}0` });
  assert.match(found.missing, /No traced script was seen handing out the body/);
  assert.equal(found.verdict, undefined);
});

test('a value that was only taken over from the trace is named, with its step', { skip }, async (t) => {
  // V8 makes the text of an error, no calculation of the script gives it.
  const hidden = `(() => { try { null.x; } catch (e) { return e.message; } })()`;
  const found = await rebuilt(t, `JSON.stringify({ fp: String(h >>> 0), m: ${hidden} })`);
  assert.equal(found.verdict, 'copied');
  assert.equal(found.bytes.sent, found.bytes.same);
  assert.deepEqual(states(found), [['fp', 'calculated'], ['m', 'copied']]); // prettier-ignore
  assert.ok(found.bytes.copied > 10 && found.taken_over.total > 0);
  assert.equal(typeof found.taken_over.items[0].step, 'number');
});

test('it is a check: other values are refused, and no body is given', { skip }, async (t) => {
  const { call } = desk(t);
  for (const name of ['values', 'inputs', 'readings', 'set', 'send', 'out'])
    await assert.rejects(
      call('rebuild', { recording: 'a.c1rec', [name]: '{"Date.now":1}' }),
      new RegExp(`Unknown argument ${name}`),
    );
  const text = 'a text of the page that stands in the body as it is, long enough to be seen again';
  const found = await rebuilt(t, `JSON.stringify({ fp: String(h >>> 0), text: ${JSON.stringify(text)} })`);
  assert.equal(found.verdict, 'explained');
  assert.equal(JSON.stringify(found).includes(text), false);
});
