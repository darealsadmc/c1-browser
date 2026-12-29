// Code that other people's tools obfuscated, made readable again and run against the original.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { PROGRAMS } from '../bench/ordinary.js';
import { deobfuscate } from '../src/deobfuscate.js';
import { harness } from '../src/verbs.js';
import { desk } from './desk.js';
import { run, skip } from './hook.js';

const OTHERS = path.join(import.meta.dirname, '../bench/others');
const read = (name) => fs.readFileSync(path.join(OTHERS, name), 'utf8');

async function same(code, { source, calls }) {
  for (const input of calls) {
    const [want, got] = await Promise.all([source, code].map((s) => run(`${s}\n;${input}`, false)));
    assert.equal(got.result, want.result, input);
  }
}
// Only the names of variables may differ, and what they look like.
const shape = (code) =>
  code.replace(/\s+/g, '').replace(/\b[\w$]+\b/g, (w) => (/^\d/.test(w) ? String(Number(w)) : 'x'));

for (const name of ['sums', 'shop']) {
  test(`${name}, protected with javascript-obfuscator`, { skip }, async (t) => {
    const { store, file } = desk(t);
    const program = PROGRAMS[name];
    const script = file('a.js', `${read(`javascript-obfuscator/${name}.js`)}\n;${program.calls[0]}`);
    const { code, notes, done } = await harness(store).call('deobfuscate', { script, only_script: true });
    assert.equal(notes, undefined);
    assert.ok(done.some((d) => d.endsWith('texts decoded')));
    await same(code.text, program);
    const { code: original } = await deobfuscate(`${program.source}\n;${program.calls[0]}`);
    assert.equal(shape(code.text).length <= shape(original).length * 1.1, true, code.text);
    assert.doesNotMatch(code.text, /_0x\w+\(|decodeURIComponent|\b0x/);
    // Without that promise only the end is another one.
    const shared = await harness(store).call('deobfuscate', { script });
    await same(shared.code.text, program);
    const [used, left] = shared.code.text.split('// Nothing in this script uses');
    assert.equal(shape(used), shape(code.text));
    assert.match(left, /function _0x\w+\(/);
  });
}

test('sums, protected with js-confuser', { skip }, async (t) => {
  const { store, file } = desk(t);
  const script = file('a.js', `${read('js-confuser/sums.js')}\n;${PROGRAMS.sums.calls[0]}`);
  const { code, notes } = await harness(store).call('deobfuscate', { script, only_script: true });
  assert.match(notes.join(), /not used by this script/);
  await same(code.text, PROGRAMS.sums);
  const [used] = code.text.split('// Nothing in this script uses');
  const { code: original } = await deobfuscate(`${PROGRAMS.sums.source}\n;${PROGRAMS.sums.calls[0]}`);
  assert.equal(shape(used).length < shape(original).length * 1.1, true, used);
});

test('ordinary code keeps its names and what it does', { skip }, async () => {
  for (const program of Object.values(PROGRAMS)) {
    const { code } = await deobfuscate(program.source);
    await same(code, program);
    for (const [, name] of program.source.matchAll(/^(?:function|class) (\w+)/gm))
      assert.match(code, new RegExp(`\\b${name}\\b`));
  }
});

test('shuffled blocks, relays and conditions that are no question', async () => {
  const { code, counts } = await deobfuscate(
    `
    var o = { order: '2|0|1', add: function (a, b) { return a + b; }, run: function (f, x) { return f(x); } };
    function g(n) {
      var k = o['order']['split']('|'), i = 0x0;
      while (!![]) {
        switch (k[i++]) {
          case '0': n = o['add'](n, 0x2 * 0x3); continue;
          case '1': return o['run'](String, n);
          case '2': if ('a' === 'b') { var lost = 1; n = lost; } else { n *= 2; } continue;
        }
        break;
      }
    }`,
    { isAlone: true },
  );
  assert.equal(counts.straightened, 1);
  assert.equal(code.replace(/\s+/g, ' '), 'function g(n) { n *= 2; n = n + 6; return String(n); }');
});

test('an object that something else can change stays', async () => {
  const kept = ['o.a = 3;', 'h(o);', 'o[k]++;', 'l.push(1);', 'delete o.a;', '({ x: o.a } = h);'];
  for (const change of kept) {
    const { code } = await deobfuscate(`const o = { a: 1 }; const l = [1, 2]; ${change} g(o.a, l[0], l.length);`);
    assert.match(code, change.startsWith('l') ? /g\(.*l\[0\]/ : /g\(o\.a/, change);
  }
});

test('code that eval can see is only worked out, not moved', async () => {
  const { code, notes } = await deobfuscate(
    "function f() { var a = 1 + 1; return eval('a'); } const o = { x: 1 }; g(o.x);",
  );
  assert.match(notes.join(), /eval/);
  assert.match(code, /var a = 2/);
  assert.match(code, /g\(o\.x\)/);
});

// Found by the verifier: a function that decoded twelve texts counts as a pure decoder, whatever else it looks at.
const TWELVE = Array.from({ length: 12 }, (_, n) => `out.push(d(${n}));`).join(' ');
const decoder = (body) => `const out = []; const list = 'ab cd ef gh ij kl mn op qr st uv wx'.split(' ');
  function d(n) { ${body} } ${TWELVE}`;
const IMPURE = {
  'how many arguments it got': `${decoder('return list[n].toUpperCase() + arguments.length;')} out.push(d(3, 4));`,
  'another function under its name': `${decoder('return list[n].toUpperCase();')}
  d = function (n) { return 'other' + n; }; out.push(d(3));`,
  'something that changes in between': `let more = 1; ${decoder('return list[n] + more;')} more = 2; ${TWELVE}`,
  'an argument that is missing': `${decoder('return list[n] + arguments.length;')} out.push(d(3, undefined), d(4, 5));`,
  'undefined and null': `${decoder('return list[n ?? 0] + (n === null);')} out.push(d(undefined), d(null));`,
  'the first call': `const out = []; const list = 'ab cd ef gh ij kl mn op'.split(' ');
    function d(n) { d = (m) => list[m] + 2; return list[n]; } ${TWELVE.split(' ').slice(0, 8).join(' ')} out.push(d(0));`,
};
for (const [name, body] of Object.entries(IMPURE)) {
  test(`a decoder that depends on ${name}`, { skip }, async (t) => {
    const { store, file } = desk(t);
    const source = `${body} out.join();`;
    const { code } = await harness(store).call('deobfuscate', { script: file('a.js', source) });
    const [want, got] = await Promise.all([source, code.text].map((s) => run(s, false)));
    assert.equal(got.result, want.result);
  });
}
test('a decoder that reads something of the page is named', { skip }, async (t) => {
  const { store, file } = desk(t);
  const source = `const more = globalThis.x ? 1 : 0; ${decoder('return list[n] + more;')} out.join();`;
  const { code, notes } = await harness(store).call('deobfuscate', { script: file('a.js', source) });
  assert.match(code.text, /'cd0'/);
  assert.deepEqual(notes, [
    'the decoders also read globalThis: in another run the texts could be others',
    'the decoders stand at its end as well, because another script could use them',
  ]);
});
test('clean-up comes to rest and counts nothing twice', async () => {
  const { code, counts, notes } = await deobfuscate('function f(a) { if (!0) { return a === -0; ; } a(); }');
  assert.match(code, /return a === -0;/);
  assert.deepEqual(counts, { constants: 1, branches: 2 });
  assert.deepEqual(notes, []);
  const values = { '-0': 0, '+-0': 1, '-Infinity': 0, '1 / -0': 1, '-(1 / 0)': 1, '-1e400': 0, '-1e21': 0, '-NaN': 1, '-"3"': 1, '-5n': 0, '- -5': 1, 'void 0': 1 }; // prettier-ignore
  for (const [text, times] of Object.entries(values)) {
    const made = await deobfuscate(`function f(a) { return a === ${text}; }`);
    assert.equal(made.counts.constants ?? 0, times, `${text}: ${made.code}`);
    assert.deepEqual(made.notes, [], text);
    assert.deepEqual((await deobfuscate(made.code)).counts, {}, made.code);
  }
});
