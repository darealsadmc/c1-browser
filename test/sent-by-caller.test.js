// Whether the code around a VM sends what the VM gave it. Symbol.for() stands for a way out, as in test/taint.test.js,
// because the V8 test program has none of a browser's.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from '../bench/compile.js';
import { lift } from '../src/lift.js';
import { purposeOf } from '../src/purpose.js';
import { sentByCaller } from '../src/sent-by-caller.js';
import { run, skip } from './hook.js';

const NUMBER = 'function f(n) { let h = 7; for (let i = 0; i < n; i++) { h = Math.imul(h ^ i, 16777619); } return h; }';
const TEXT =
  "function f(n) { let s = ''; for (let i = 0; i < n; i++) { s = s + String.fromCharCode(97 + i); } return s; }";
const LEFT = 'function f(n, o) { for (let i = 0; i < n; i++) { o[i] = i * 7 + 1; } return 0; }';
const CALLS = 'function f(n, o) { let h = 7; for (let i = 0; i < n; i++) { h = h * 3 + i; } o.done(h); return 0; }';
const GIVES_BACK = 'function f(n, o) { let h = 7; for (let i = 0; i < n; i++) { h = h * 3 + i; } return o; }';

// The VM as a part of a larger expression. `o` is JavaScript for its second argument.
function vm(code, o) {
  const source = compile(code, { seed: 4 }).source(o ? [9, 'OTHER'] : [9]);
  const inside = source.replace(/^([\s\S]*)\n(vm\()/, '(() => { $1\nreturn $2').replace(/;?\s*$/, '');
  return `${inside} })()`.replace('"OTHER"', o);
}
const traced = async (source) => {
  const { records } = (await run(source, true, null, ['--steps'])).recording;
  return { lifted: lift(records), records };
};
const SENT = [{ to: 'Symbol.for', argument: 0, path: [], isSure: true }];

const sending = {
  'a number': `const got = ${vm(NUMBER)}; Symbol.for('t=' + got);`,
  'a field of JSON': `const got = ${vm(NUMBER)}; Symbol.for(JSON.stringify({ a: 1, t: got }));`,
  'a text, letter by letter': `const got = ${vm(TEXT)}; let q = ''; for (const c of got) q += c.toUpperCase(); Symbol.for(q);`,
  'a number that a closure reads from an object': `const o = { k: ${vm(NUMBER)} }; const g = () => o.k >>> 3; Symbol.for('' + g());`,
  'a promise': `Promise.resolve(${vm(NUMBER)}).then((v) => Symbol.for('p' + v));`,
  'one entry of a list that the VM filled': `const out = []; ${vm(LEFT, 'out')}; Symbol.for('l' + out[3]);`,
  'the whole list': `const out = []; ${vm(LEFT, 'out')}; Symbol.for(out.join());`,
  'a variable of the page': `${vm(LEFT, 'globalThis')}; Symbol.for('g' + globalThis[3]);`,
  'what a function of the page was given': vm(CALLS, "{ done: (v) => Symbol.for('c' + v) }"),
};
for (const [name, source] of Object.entries(sending)) {
  test(`the caller sends it: ${name}`, { skip }, async () => {
    const { lifted, records } = await traced(source);
    const found = sentByCaller(lifted, records, { leaves: /^Symbol\.for$/ });
    assert.deepEqual(found, { sent: SENT, kept: [] });
    const { reasons } = purposeOf(lifted, [], () => found);
    assert.ok(reasons.includes('the program itself sent nothing, the code around it sent what it gave'));
  });
}

const other = {
  'a reading of the page': `const got = ${vm(NUMBER)}; Symbol.for('t=' + Math.random());`,
  'a constant': `const got = ${vm(NUMBER)}; Symbol.for('t=9');`,
  'what it only picked': `const got = ${vm(NUMBER)}; Symbol.for(['a' + Date.now(), 'b'][got & 0]);`,
  'a reading of a function that the VM called': vm(CALLS, "{ done: (v) => Symbol.for('c' + Math.random()) }"),
  'what the page gave to the VM': `const x = Date.now(); const got = ${vm(GIVES_BACK, 'x')}; Symbol.for('c' + x);`,
};
for (const [name, source] of Object.entries(other)) {
  test(`the caller sends something else: ${name}`, { skip }, async () => {
    const { lifted, records } = await traced(source);
    assert.deepEqual(sentByCaller(lifted, records, { leaves: /^Symbol\.for$/ }), { sent: [], kept: [] });
  });
}

test('what the VM hands to the browser itself is not its caller', { skip }, async () => {
  const { lifted, records } = await traced(vm(NUMBER.replace('return h', "Symbol.for('v' + h); return 0")));
  assert.deepEqual(sentByCaller(lifted, records, { leaves: /^Symbol\.for$/ }), { sent: [], kept: [] });
});

test('a walk that had to stop says so', { skip }, async () => {
  const { lifted, records } = await traced(sending['a number']);
  const found = sentByCaller(lifted, records, { leaves: /^Symbol\.for$/, limits: { seconds: 0 } });
  assert.match(found.ended, /^Too much to follow/);
  const { reasons } = purposeOf(lifted, [], () => found);
  assert.ok(reasons.some((r) => r.endsWith('was not followed to the end')));
});
