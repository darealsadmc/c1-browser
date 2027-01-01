// Who put each field into a text that was handed out, and which calls gave what is in it: core/src/taint/origins.rs.
// Each random program is made of functions with a name of their own, so who reads, who writes and who calls them is
// known before it runs. V8 says what was sent. Symbol.for() stands for a way out. In test/field-origin.test.js are
// programs whose answers were set one by one. `C1_SEED` and `C1_COUNT` choose other programs.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomFrom } from '../bench/blind/random.js';
import { followFrom } from '../src/core.js';
import { skip as noCore } from './built-core.js';
import { run, skip as noHook } from './hook.js';

const skip = noHook || noCore;
const SEED = Number(process.env.C1_SEED ?? 1);
const COUNT = Number(process.env.C1_COUNT ?? 20);
const FIELDS = 6;

// What field `n` holds: JavaScript for it, its readings as [name, function], and whether it is one of them unchanged
const VALUES = [
  (n) => ({ code: `random${n}()`, reads: [['Math.random', `random${n}`]], isWhole: true }),
  (n) => ({ code: `clock${n}()`, reads: [['Date.now', `clock${n}`]], isWhole: true }),
  (n) => ({ code: `String(random${n}()).slice(2, 7)`, reads: [['Math.random', `random${n}`]] }),
  (n) => ({ code: `random${n}() + '-' + clock${n}()`, reads: [['Date.now', `clock${n}`], ['Math.random', `random${n}`]] }), // prettier-ignore
  (n) => ({ code: `'x${n}x'`, reads: [] }),
  (n) => ({ code: `${n} + 100`, reads: [] }),
];
// How it gets into an object `o`: the functions for it, the statement, who puts it there, and who asks for the value
const WAYS = [
  (n, v) => ({ has: `function put${n}(o) { o.k${n} = ${v}; }`, does: `put${n}(o);`, put: [`put${n}`] }),
  (n, v) => ({ has: `function put${n}(o) { o['k' + ${n}] = ${v}; }`, does: `put${n}(o);`, put: [`put${n}`] }),
  (n, v) => ({
    has: `function put${n}(o, v) { o.k${n} = v; } function give${n}(o) { put${n}(o, ${v}); }`,
    ...{ does: `give${n}(o);`, put: [`put${n}`, `give${n}`], asks: [`give${n}`] },
  }),
  // Those who copy it only pass it on.
  (n, v) => ({
    has: `function make${n}(o) { return { ...o, k${n}: ${v} }; }`,
    ...{ does: `o = make${n}(o);`, put: [`make${n}`] },
  }),
];
// V8 makes a literal of constants in one piece and nobody is seen writing into it, so this is only for readings.
const LITERAL = (n, v) => ({
  has: `function make${n}() { return { k${n}: ${v} }; }`,
  ...{ does: `Object.assign(o, make${n}());`, put: [`make${n}`] },
});
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const inBase64 = (n, round) => round((n * 4) / 3);
// What is made of the JSON before it goes out, and where a place of the JSON is in that
const FORMS = [
  { code: 't', at: (_, n) => n },
  { code: 'btoa(t)', at: (_, n, round) => inBase64(n, round) },
  { code: 'packed(t)', at: (_, n, round) => inBase64(n, round) },
  { code: `'a=1&d=' + encodeURIComponent(t) + '&e=2'`, at: (t, n) => 6 + encodeURIComponent(t.slice(0, n)).length },
  { code: 'bytesOf(t)', at: (_, n) => n },
  { code: 'copied(t)', at: (_, n) => n },
  // One letter becomes two, so all behind it moves.
  { code: `('\u00df' + t).toUpperCase()`, at: (_, n) => n },
];
const HELPERS = `
  function copied(t) {
    let o = '';
    for (const c of t) o += c;
    return o;
  }
  // An encoder of its own
  function packed(t) {
    const at = (n) => '${LETTERS}'[n & 63];
    let o = '';
    for (let i = 0; i < t.length; i += 3) {
      const n = (t.charCodeAt(i) << 16) | ((t.charCodeAt(i + 1) || 0) << 8) | (t.charCodeAt(i + 2) || 0);
      o += at(n >> 18) + at(n >> 12) + (i + 1 < t.length ? at(n >> 6) : '=') + (i + 2 < t.length ? at(n) : '=');
    }
    return o;
  }
  function bytesOf(t) {
    const b = new Uint8Array(t.length);
    for (let i = 0; i < t.length; i++) b[i] = t.charCodeAt(i);
    return b;
  }`;
const MAIN = ['main', '']; // The script itself has no name.

/** { source, expected, at }: `expected` has for each text that goes out its fields: name -> what has to be said */
function programOf(seed) {
  const { below, pick } = randomFrom(seed);
  const [functions, puts, adds, expected] = [[], [], [], [{}, {}, {}, {}]];
  for (let n = 1; n <= FIELDS; n++) {
    const value = pick(VALUES)(n);
    const { has, does, put, asks = put } = pick(value.reads.length ? [...WAYS, LITERAL] : WAYS)(n, value.code);
    // A reading that nobody sends, before the one that is sent
    functions.push(`function random${n}() { ${pick(['', 'Math.random(); '])}return Math.random(); }`);
    functions.push(`function clock${n}() { return Date.now(); }`, has);
    puts.push(does);
    const about = (by, asking, writes) => ({
      ...{ put: [...by, ...MAIN], writes, isWhole: !!value.isWhole },
      reads: value.reads.map(([name, reader]) => [name, reader, ...asking, ...MAIN]),
    });
    expected[0][`k${n}`] = about(put, asks, true);
    // The same put together as a text, where nobody writes it into an object
    functions.push(`function add${n}(s) { return s + '&k${n}=' + (${value.code}); }`);
    adds.push(`s = add${n}(s);`);
    expected[1][`k${n}`] = about([`add${n}`], [`add${n}`], false);
  }
  // What the object holds later is another thing.
  const late = 1 + below(FIELDS);
  functions.push(`function later(o) { o.k${late} = 'later'; }`);
  const isLate = { put: ['later', ...MAIN], writes: true, isWhole: false, reads: [] };
  expected[2] = { ...expected[0], [`k${late}`]: isLate };
  // A whole text that goes through two functions: the last one made what is sent.
  functions.push('function inner(s) { return s.toUpperCase(); }', 'function outer(s) { return s.slice(0); }');
  const random = ['Math.random', 'random1', ...MAIN];
  expected[3] = { all: { put: ['outer', ...MAIN], writes: false, isWhole: true, reads: [random] } };
  const form = pick(FORMS);
  const source = `${HELPERS}
  ${functions.join('\n  ')}
  const sent = [];
  function send(v) { sent.push(typeof v === 'string' ? v : String.fromCharCode(...v)); Symbol.for(v); }
  function main() {
    let o = {}, s = String(Date.now());
    ${puts.join(' ')}
    { const t = JSON.stringify(o); send(${form.code}); }
    ${adds.join(' ')}
    send(s);
    later(o);
    send(JSON.stringify(o));
    send(outer(inner(String(random1()))));
  }
  main();
  sent.join('|');`;
  return { source, expected, forms: [form, { code: 's' }, FORMS[0], { code: 'all' }] };
}
// The fields of a text that was sent. No value has a letter that JSON or a form would write in another way.
function fieldsOf(text, { code, at }) {
  if (code === 's')
    return [...text.matchAll(/&(k\d+)=([\w.-]+)/g)].map(({ 1: name, 2: v, index }) => {
      const from = index + name.length + 2;
      return { name, text: v, from, to: from + v.length, layer: { text, from, to: from + v.length } };
    });
  if (code === 'all') {
    const place = { from: 0, to: text.length };
    return [{ name: 'all', text, ...place, layer: { text, ...place } }];
  }
  const inside = /%22/.test(text) ? decodeURIComponent(/d=([^&]+)/.exec(text)[1]) : text;
  const json = /^(SS)?\{/.test(inside) ? inside : atob(inside);
  return [...json.matchAll(/"(k\d+)":"?([\w.-]+)/gi)].map(({ 0: all, 1: name, 2: v, index }) => {
    const to = index + all.length;
    const from = to - v.length;
    const whole = { from: at(json, from, Math.floor), to: at(json, to, Math.ceil) };
    return { name: name.toLowerCase(), text: v, ...whole, layer: { text: json, from, to } };
  });
}

test('who put each field into a text, and who read what is in it', { skip, timeout: 240_000 }, async () => {
  for (let seed = SEED; seed < SEED + COUNT; seed++) {
    const { source, expected, forms } = programOf(seed);
    const { recording, result } = await run(source, true, undefined, ['--steps']);
    const sent = result.split('|');
    const asks = ({ to, text }) => {
      const n = to === 'Symbol.for' ? sent.indexOf(text) : -1;
      return n < 0 ? null : fieldsOf(text, forms[n]);
    };
    const { found, odd } = followFrom(recording.records, { asks });
    assert.equal(odd, 0);
    assert.deepEqual(
      found.map(({ pieces }) => pieces.map((piece) => piece.text).join('')),
      sent,
      `seed ${seed}`,
    );
    const named = ({ name, callers, start, end }) => {
      const own = source.slice(start, end);
      assert.ok(!name || own.startsWith('(') || own.includes(name), `${name} stands somewhere else`);
      return [name, ...callers.map((caller) => caller.name)];
    };
    for (const [n, { origins }] of found.entries()) {
      const said = origins.map(({ name, text, sources, put, reads }) => {
        const isWhole = reads.length === 1 && String(reads[0].v) === text;
        const own = { put: named(put), writes: put.writes, isWhole };
        const by = reads.map((read) => [read.name, ...named(read.by)]).sort();
        assert.deepEqual(
          [...sources].sort(),
          by.map(([reading]) => [reading, 'value']).sort(),
          `${seed}, ${n}: ${name}`,
        );
        return [name, { ...own, reads: by }];
      });
      assert.deepEqual(Object.fromEntries(said), expected[n], `text ${n} of seed ${seed}`);
    }
  }
});

test('a field right beside readings has nothing of them', { skip }, async () => {
  const source = "const text = Date.now() + 'own' + Math.random(); Symbol.for(text); text;";
  const { recording } = await run(source, true, undefined, ['--steps']);
  const asks = ({ to, text }) => {
    if (to !== 'Symbol.for') return null;
    const own = text.indexOf('own');
    const places = { before: [0, own], own: [own, own + 3], behind: [own + 3, text.length] };
    return Object.entries(places).map(([name, [from, to]]) => {
      return { name, text: text.slice(from, to), from, to, layer: { text, from, to } };
    });
  };
  const [{ origins }] = followFrom(recording.records, { asks }).found;
  assert.deepEqual(
    origins.map(({ name, sources }) => [name, ...sources]),
    [['before', ['Date.now', 'value']], ['own'], ['behind', ['Math.random', 'value']]],
  );
});
