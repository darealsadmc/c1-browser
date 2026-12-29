// JSON.parse of Node 26.7 can give a member whose name has an escape the name of another member, also of one in a text
// that it read before. Every reader of what a page wrote is tried with such texts, right after the one that causes it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { runChain } from '../src/byte-chain.js';
import { judged } from '../src/code-check.js';
import { deepFields } from '../src/deep-fields.js';
import { exactJson, parsedJson, prettyJson } from '../src/exact-json.js';
import { fields } from '../src/diff.js';
import { canLock, lockedRun } from '../src/locked-run.js';
import { shrinkText } from '../src/shrink-text.js';
import { follow } from '../src/taint.js';
import { leaves } from '../src/unwrap.js';
import { run, skip } from './hook.js';

const BEFORE = String.raw`{"bb":1,"\\":2}`;
const TEXT = String.raw`{"bb":2,"\"":1}`;
const VALUE = { bb: 2, '"': 1 };
const poison = () => JSON.parse(BEFORE);

test('the readers give every member its own name', async () => {
  poison();
  assert.deepEqual(exactJson(TEXT), VALUE);
  poison();
  assert.deepEqual(parsedJson(TEXT), VALUE);
  poison();
  assert.equal(prettyJson(TEXT), JSON.stringify(VALUE, null, 2));
  poison();
  assert.deepEqual(
    [...leaves(TEXT)].map((leaf) => leaf.at),
    ['', 'bb', '"'],
  );
  poison();
  assert.deepEqual(deepFields(JSON.stringify({ in: TEXT })).map((f) => f.name), ['in', 'in.bb', 'in."']); // prettier-ignore
  poison();
  const row = { method: 'POST', url: 'https://a.example/', status: 200, req_body: 'x' };
  const store = { all: () => [row], get: () => Buffer.from(TEXT) };
  assert.deepEqual(Object.keys(fields(store, 1)).filter((name) => /body/.test(name)).map((name) => name.split('body')[1]), ['(json).bb', '(json)."']); // prettier-ignore
  poison();
  const [{ bytes }] = await runChain(Buffer.from(TEXT), [{ name: 'json' }]);
  assert.deepEqual(exactJson(Buffer.from(bytes).toString()), VALUE);
});

test('parsedJson gives what a script gets, exactJson what was sent', () => {
  const text = String.raw`{"a":1.10,"\n":12345678901234567890,"a":[1e2,-0],"__proto__":{"\\":"\\"}}`;
  const seen = parsedJson(text);
  assert.deepEqual(Object.keys(seen), ['a', '\n', '__proto__']);
  assert.deepEqual([seen.a, seen['\n']], [[100, -0], 12345678901234567000]);
  assert.match(JSON.stringify(exactJson(text)), /1\.10.*12345678901234567890/);
  for (const bad of ['{"\\n":}', '', '{"a\\n":1,}']) assert.throws(() => parsedJson(bad), SyntaxError);
});

test('checked code: its answers, and JSON.parse inside of the room', { skip: !canLock() }, async () => {
  const code = `function decode(p) { JSON.parse(${JSON.stringify(BEFORE)}); return JSON.parse(p); }
function encode(v) { return JSON.stringify(v); }
function check(v) {
  const got = JSON.parse(${JSON.stringify(TEXT)}, (k, x) => (k === 'bb' ? undefined : x));
  const plain = JSON.parse('[1,{"a":[2,3]}]', (k, x) => (typeof x === 'number' ? x + 1 : x));
  return Object.keys(v).join() === 'bb,"' && JSON.stringify(got) === '{"\\\\"":1}' && JSON.stringify(plain) === '[2,{"a":[3,4]}]';
}`;
  const { results } = await lockedRun(code, [{ id: 1, input: JSON.stringify(TEXT) }]);
  const answers = results.get(1);
  poison();
  assert.deepEqual(parsedJson(answers.first.value), VALUE);
  poison();
  assert.equal(judged(TEXT, answers), null);
  const rules = { of: 2, fields: { bb: { kinds: ['number'], in: 2 }, '"': { kinds: ['number'], in: 2 } } };
  poison();
  assert.equal(judged(TEXT, answers, rules), null);
});

test('a payload made shorter keeps its names and digits', async () => {
  poison();
  const { text } = await shrinkText(String.raw`{"bb":2,"\"":1.10}`, (some) => some.includes('1.10'), { tries: 6 });
  assert.equal(text, String.raw`{"\"":1.10}`);
});

test('the origin of a member with such a name', { skip }, async () => {
  const code = `const o = {}; o.bb = 2; o['"'] = Date.now(); Symbol.for(JSON.stringify(o));`;
  const { recording } = await run(code, true, undefined, ['--steps']);
  poison();
  const { handed } = follow(recording.records);
  const made = handed.at(-1).pieces.filter((p) => p.from.size);
  assert.deepEqual(made.map((p) => [/^\d+$/.test(p.text), ...p.from.keys()]), [[true, 'Date.now']]); // prettier-ignore
});
