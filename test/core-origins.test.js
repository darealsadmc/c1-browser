// Who put each field into a text that was handed out, and what the code around a VM sent: core/src/taint/origins.rs and
// vm.rs beside src/put-by.js and src/sent-by-caller.js, which answer where there is no core.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from '../bench/compile.js';
import { followFrom } from '../src/core.js';
import { deepFields } from '../src/deep-fields.js';
import { isWayOut } from '../src/equal-requests.js';
import { lift } from '../src/lift.js';
import { PutBy } from '../src/put-by.js';
import { sentByCaller } from '../src/sent-by-caller.js';
import { OTHER, Ref } from '../src/shadow.js';
import { followInJavaScript } from '../src/taint.js';
import { isSameInBoth } from './core-follow.js';
import { skip as noCore } from './core.js';
import { run, skip as noHook } from './hook.js';
import { programOf } from './taint-programs.js';

const skip = noHook || noCore;
const SEED = Number(process.env.C1_SEED ?? 1);
const COUNT = Number(process.env.C1_COUNT ?? 20);
const AT_ONCE = 10; // Programs in one trace

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
// What a script makes of `a`, a list of what a random program gave out, before it goes out.
const FORMS = [
  `JSON.stringify({ a, b: { c: a[0], d: [a[1], 1] }, e: 'x' })`,
  `btoa(JSON.stringify({ a: a.map(String), n: a.length }))`,
  `'x=' + encodeURIComponent(a[0]) + '&y=' + encodeURIComponent(JSON.stringify({ q: a[1], w: String(a[2]).toUpperCase() }))`,
  `(() => {
    const o = {};
    const set = (k, v) => { o[k] = v; };
    a.forEach((v, n) => set('k' + n, v));
    const c = Object.assign({}, o, { z: Date.now() });
    return JSON.stringify([c, { ...c }]);
  })()`,
  `(() => {
    const t = JSON.stringify({ first: a[0], last: String(a[1]).slice(1, 4) });
    const b = new Uint8Array(t.length);
    for (let i = 0; i < t.length; i++) b[i] = t.charCodeAt(i);
    let s = '';
    for (const x of b) s += String.fromCharCode(x);
    return s;
  })()`,
  `a.map((v) => 'v=' + String(v).replace(/[^\\w]/g, '_')).join('&')`,
  // An encoder of its own
  `(() => {
    const t = JSON.stringify({ u: a[0], k: 'const' }).replace(/[^\\x20-\\x7e]/g, '?');
    const at = (n) => '${LETTERS}'[n & 63];
    let o = '';
    for (let i = 0; i < t.length; i += 3) {
      const n = (t.charCodeAt(i) << 16) | ((t.charCodeAt(i + 1) || 0) << 8) | (t.charCodeAt(i + 2) || 0);
      o += at(n >> 18) + at(n >> 12) + (i + 1 < t.length ? at(n >> 6) : '=') + (i + 2 < t.length ? at(n) : '=');
    }
    return o;
  })()`,
  `decodeURIComponent(encodeURIComponent(JSON.stringify({ i: a[0], j: ['', a[1]] })))`,
  `'plain and constant'`,
];
const sendingAll = (codes) => `
  ${codes.map((code, n) => `${/\bawait\b/.test(code) ? 'async ' : ''}function p${n}(out) {\n${code}\n}`).join('\n')}
  const forms = [${FORMS.map((form) => `function send(a) { return ${form}; }`).join(',\n')}];
  const hand = (form, a) => { try { Symbol.for(form(a)); } catch {} };
  (async () => {
    for (const program of [${codes.map((_, n) => `p${n}`)}]) {
      const a = [Math.random()];
      try { await program((value) => { if (a.length < 5) a.push(value); }); } catch {}
      for (const form of forms) hand(form, a);
    }
  })();`;
const traced = async (source) => (await run(source, true, undefined, ['--steps'])).recording.records;

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sorted = (map) => map && [...map].sort(([a], [b]) => byText(a, b));
// The core keeps no objects. Of a text that the trace cut it has what the trace says.
const plain = (v) => {
  if (v instanceof Ref) return v.what === 'text' ? [v.what, v.id, v.length, v.about] : 'not kept';
  return v === OTHER ? 'not kept' : [typeof v, String(v)];
};
const readOf = ({ name, v, by }) => JSON.stringify([name, plain(v), by]);
// All that is known of a text, the sources and readings in the order of their names
const told = ({ origins, step, to, argument, path, pieces }) => ({
  ...{ step, to, argument, path, isCut: !!origins.isCut },
  text: pieces.map((piece) => piece.text).join(''),
  fields: origins.map(({ sources, reads, ...field }) => ({
    ...field,
    sources: sorted(sources),
    reads: reads?.map(readOf).sort(byText),
  })),
});

test('who put each field into a text is the same in Rust', { skip, timeout: 240_000 }, async () => {
  let fields = 0;
  for (let from = 0; from < COUNT; from += AT_ONCE) {
    const random = Array.from({ length: 3 * AT_ONCE }, (_, n) =>
      programOf(SEED + 3 * from + n, { inputs: 3, size: 8 }),
    );
    const codes = random.filter(isSameInBoth).slice(0, AT_ONCE);
    const records = await traced(sendingAll(codes));
    const watch = new PutBy(() => true);
    followInJavaScript([...records], { wanted: () => true, watch });
    const asks = ({ to, text, isConstant }) => (!isConstant || isWayOut(to) ? deepFields(text) : null);
    const said = followFrom([...records], { asks });
    assert.ok(said, 'the core gave no answer');
    assert.equal(said.found.length, watch.found.length);
    for (const [n, one] of watch.found.entries()) {
      fields += one.origins.length;
      assert.deepEqual(told(said.found[n]), told(one), `text ${n} of the programs from ${SEED + from} on`);
    }
  }
  assert.ok(fields > COUNT * 50, `only ${fields} fields`);
});

const NUMBER = 'function f(n) { let h = 7; for (let i = 0; i < n; i++) { h = Math.imul(h ^ i, 16777619); } return h; }';
const LEFT = 'function f(n, o) { for (let i = 0; i < n; i++) { o[i] = i * 7 + 1; } return 0; }';
const CALLS = 'function f(n, o) { let h = 7; for (let i = 0; i < n; i++) { h = h * 3 + i; } o.done(h); return 0; }';
function vm(code, seed, o) {
  const source = compile(code, { seed }).source(o ? [9, 'OTHER'] : [9]);
  const inside = source.replace(/^([\s\S]*)\n(vm\()/, '(() => { $1\nreturn $2').replace(/;?\s*$/, '');
  return `${inside} })()`.replace('"OTHER"', o);
}
const around = (seed) => [
  `const got = ${vm(NUMBER, seed)}; Symbol.for('t=' + got); Symbol.for('u' + Math.random()); Symbol.for('v' + [1, 2][got & 1]);`,
  `const o = { k: ${vm(NUMBER, seed)} }; const g = () => o.k >>> 3; Promise.resolve(g()).then((v) => Symbol.for('p' + v));`,
  `const out = [Date.now()]; ${vm(LEFT, seed, 'out')}; Symbol.for(out.join()); Symbol.for(JSON.stringify({ out }));`,
  `${vm(CALLS, seed, "{ done: (v) => { Symbol.for('c' + v); Symbol.for('d' + Math.random()); } }")};`,
  vm(NUMBER.replace('return h', "Symbol.for('v' + h); return 0"), seed),
];
function withoutCore(work) {
  const { C1_CORE } = process.env;
  process.env.C1_CORE = '';
  try {
    return work();
  } finally {
    process.env.C1_CORE = C1_CORE;
  }
}
test('what the code around a VM sent is the same in Rust', { skip, timeout: 240_000 }, async () => {
  let sent = 0;
  for (let seed = SEED; seed < SEED + COUNT / 4; seed++) {
    for (const source of around(seed)) {
      const records = await traced(source);
      const lifted = lift(records);
      const ask = () => sentByCaller(lifted, [...records], { leaves: /./ });
      const [rust, js] = [ask(), withoutCore(ask)];
      sent += js.sent.length;
      assert.deepEqual(rust, js, `seed ${seed}: ${source.slice(-120)}`);
    }
  }
  assert.ok(sent >= COUNT, `only ${sent} were sent`);
});
