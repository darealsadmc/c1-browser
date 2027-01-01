// Where each field of a payload came from: its readings, the functions that read them and the one that put the value
// into what was sent. Small programs in the real V8 with the hook, with the answers known in advance.
import assert from 'node:assert/strict';
import test from 'node:test';
import { FieldOrigin } from '../src/field-origin.js';
import { fieldsFrom, findSent } from '../src/payload.js';
import { run, skip } from './hook.js';

// Base64 as scripts write it themselves: a table, six bits at a time.
const PACK = `const T = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
function pack(s) {
  let r = '';
  for (let i = 0; i < s.length; i += 3) {
    const [a, b, c] = [s.charCodeAt(i), s.charCodeAt(i + 1), s.charCodeAt(i + 2)];
    r += T[a >> 2] + T[((a & 3) << 4) | (b >> 4)];
    r += (i + 1 < s.length ? T[((b & 15) << 2) | (c >> 6)] : '=') + (i + 2 < s.length ? T[c & 63] : '=');
  }
  return r;
}
`;
// The test program has no browser: Symbol.for() is the way out.
async function originsOf(source) {
  const { recording } = await run(source, true, undefined, ['--steps']);
  const { handed, odd } = findSent(recording.records, () => true);
  assert.equal(odd, 0);
  const script = { url: 'https://a.example/x.js', source, line: 0, column: 0 };
  const origin = new FieldOrigin(script);
  const lines = source.split('\n');
  const nameOf = (place) => place && (place.fn || 'the script');
  return new Map(
    fieldsFrom(handed).map((field) => {
      const { put, readings } = origin.of(field);
      const said = {
        text: field.text,
        from: readings.map((r) => `${r.name} ${r.how} ${r.calls.length}x by ${r.by.map(nameOf)}`).sort(),
        put: [put.by, ...put.callers].map(nameOf).join(' < '),
        ...(put.isExact && { at: lines[put.by.line - 1].slice(put.by.column - 1) }),
      };
      return [field.name, said];
    }),
  );
}

test('who put a field into a text that grew piece by piece', { skip }, async () => {
  const found = await originsOf(`let s = '{"a":"' + Math.random();
for (let n = 0; n < 700; n++) s += 'x';
function add() { s += Math.random(); }
s += '","r":';
add();
Symbol.for(s + '}');`);
  const { text: _, ...r } = found.get('r');
  assert.deepEqual(r, { from: ['Math.random value 1x by add'], put: 'add < the script' });
});

test('who read it and who wrote it into the object, through a coding of the script and a form', { skip }, async () => {
  const found = await originsOf(`${PACK}
function clock() { return Date.now(); }
function fill(o) {
  o.t = clock();
  o.deep = { r: Math.random(), fixed: 'text' };
}
function pair(k, v) { return k + '=' + v; }
function send(o) {
  Symbol.for(pair('d', encodeURIComponent(pack(JSON.stringify(o)))) + '&' + pair('n', Math.random()));
}
const o = { v: 3 };
fill(o);
send(o);`);
  assert.deepEqual([...found.keys()], ['d', 'd (base64).v', 'd (base64).t', 'd (base64).deep.r', 'd (base64).deep.fixed', 'n']); // prettier-ignore
  const { text: _, ...time } = found.get('d (base64).t');
  assert.deepEqual(time, { from: ['Date.now value 1x by clock'], put: 'fill < the script', at: 't = clock();' });
  assert.deepEqual(found.get('d (base64).deep.r').from, ['Math.random value 1x by fill']);
  assert.equal(found.get('d (base64).deep.r').put, 'fill < the script');
  assert.deepEqual(found.get('d (base64).deep.fixed'), { text: 'text', from: [], put: 'fill < the script', at: "fixed: 'text' };" }); // prettier-ignore
  // The name v stands in more than one place of the script, so the line is not known.
  assert.deepEqual(found.get('d (base64).v'), { text: '3', from: [], put: 'the script' });
  // The second call of Math.random, and not the first.
  assert.deepEqual(found.get('n').from, ['Math.random value 1x by send']);
  assert.equal(found.get('n').put, 'pair < send < the script');
  assert.equal(found.get('d').put, 'pair < send < the script');
});

test('the object counts as it was when it became a text', { skip }, async () => {
  const found = await originsOf(`
function first(o) { o.a = Date.now(); }
function later(o) { o.a = Math.random(); }
function copy(o) { return { ...o, b: 1 }; }
const o = {};
first(o);
const text = JSON.stringify(copy(o));
later(o);
Symbol.for(text);`);
  assert.deepEqual(found.get('a').from, ['Date.now value 1x by first']);
  assert.equal(found.get('a').put, 'first < the script', 'the copy only passed it on');
  assert.equal(found.get('b').put, 'copy < the script');
});

test('lists that are joined, texts in texts and values that are cut and changed', { skip }, async () => {
  const found = await originsOf(`
function add(list, name, value) { list.push(name + '=' + encodeURIComponent(value)); }
function inner() { const o = {}; o.q = 'a"b' + Date.now(); return JSON.stringify(o); }
const list = [];
add(list, 'up', ('x' + Math.random()).toUpperCase().slice(0, 6));
add(list, 'json', JSON.stringify({ deep: inner() }));
add(list, 'street', 'stra\\u00dfe'.toUpperCase());
Symbol.for(list.join('&'));`);
  assert.deepEqual(found.get('up').from, ['Math.random value 1x by the script']);
  assert.equal(found.get('up').put, 'add < the script');
  assert.equal(found.get('json.deep').put, 'the script');
  assert.equal(found.get('json.deep.q').put, 'inner < the script');
  assert.deepEqual(found.get('json.deep.q').from, ['Date.now value 1x by inner']);
  assert.match(found.get('json.deep.q').text, /^a"b\d+$/);
  assert.equal(found.get('street').text, 'STRASSE', 'one letter that becomes two');
});

test(
  'a field that was put together out of several readings has all of them, and one of many calls is counted',
  { skip },
  async () => {
    const found = await originsOf(`
function dice(n) { let s = ''; for (let i = 0; i < n; i++) s += (Math.random() * 9) | 0; return s; }
for (let i = 0; i < 5; i++) Math.random();
Symbol.for('{"id":"' + Date.now() + '-' + dice(4) + '","end":true}');`);
    assert.deepEqual(found.get('id').from, ['Date.now value 1x by the script', 'Math.random value 4x by dice']);
    assert.deepEqual(found.get('end').from, []);
  },
);

test('a body of bytes has the same fields as the text in it', { skip }, async () => {
  const found = await originsOf(`
function collect(o) { o.t = Date.now(); return o; }
function pack(text) {
  const b = new Uint8Array(text.length + 4), d = new DataView(b.buffer);
  for (let i = 0; i < text.length; i++) d.setUint8(i, text.charCodeAt(i));
  return b.slice(0, text.length);
}
Symbol.for(pack(JSON.stringify(collect({ r: Math.random() }))));`);
  assert.deepEqual([...found.keys()], ['r', 't']);
  assert.deepEqual(found.get('t').from, ['Date.now value 1x by collect']);
  assert.equal(found.get('t').put, 'collect < the script');
  assert.deepEqual(found.get('r').from, ['Math.random value 1x by the script']);
});

test('bytes that are no text are found as bytes', { skip }, async () => {
  const source =
    'const b = new Uint8Array(6); b[1] = 200; b[2] = 128 + Math.random() * 9; b[5] = 255; Symbol.for(b.buffer);';
  const { recording } = await run(source, true, undefined, ['--steps']);
  const { handed } = findSent(recording.records, (v) => typeof v !== 'string' && v.length === 6 && v[5] === 255);
  const letters = handed.pieces.flatMap((p) => [...p.text].map(() => [...p.from.keys()].join()));
  assert.deepEqual(letters, ['', '', 'Math.random', '', '', '']);
});
