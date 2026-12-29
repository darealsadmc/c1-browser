// The code behind a text, taken out of plain programs and out of a VM. What is known: the program itself, so the code
// also has to give what the program gives for inputs that were never recorded, unless it says that it does not.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { compile } from '../bench/compile.js';
import { programs } from '../bench/programs.js';
import { described } from '../src/extract-verbs.js';
import { extract } from '../src/extract.js';
import { run, skip } from './hook.js';

const traced = async (source, options) => {
  const { recording } = await run(source, true, undefined, ['--steps']);
  return extract(recording.records, () => true, options);
};
const isText = ({ seen }) => typeof seen[0] === 'string';
// The arguments of a program as expressions that hang on the clock, which is the reading here.
const argumentsOf = (program) =>
  isText(program)
    ? ['("hello " + t)']
    : program.seen.map((a) => JSON.stringify(a).replace(/-?\d+/g, (n) => `(t % 1000 + ${n})`));
const plainly = (program) =>
  `${program.code}\nconst t = Date.now(); Symbol.for(String(f(${argumentsOf(program).join(', ')})));`;
function inVm(program, options) {
  const given = argumentsOf(program);
  let source = compile(program.code, options).source(given.map((_, n) => `@@${n}`));
  given.forEach((text, n) => {
    source = source.replace(`"@@${n}"`, () => text);
  });
  const start = source.lastIndexOf('\nvm(') + 1;
  return `${source.slice(0, start)}const t = Date.now(); Symbol.for(String(${source.slice(start)}));`;
}
const made = ({ code, given }, value) =>
  String(runInNewContext(`(${code})`)(Object.fromEntries(given.map((i) => [i.name, value]))));
const asked = (program, t) =>
  String(runInNewContext(`${program.code}\n((t) => f(${argumentsOf(program).join(', ')}))`)(t));

// Its steps hang on single bits, so what was recorded is only one way through it.
const HANGS_ON_INPUT = new Set(['crc32', 'sort']);

for (const [where, write] of [
  ['a plain program', plainly],
  ['a VM', (p) => inVm(p, { seed: 5 })],
]) {
  test(`the calculation of a hash or cipher, from ${where}`, { skip }, async () => {
    for (const [name, program] of Object.entries(programs)) {
      const found = await traced(write(program));
      assert.ok(found.isRight, `${name}: ${found.why}`);
      assert.deepEqual([...found.given.map((i) => i.reading)], ['Date.now'], name);
      assert.deepEqual(found.lost, [], name);
      assert.doesNotMatch(found.code, /while|vm|switch/, name);
      assert.equal(found.decisions.times > 0, HANGS_ON_INPUT.has(name), `${name}: ${found.decisions.times} decisions`);
      if (HANGS_ON_INPUT.has(name)) continue;
      assert.ok(found.code.split('\n').length < 70, `${name}: too long`);
      // Another time, and for texts also another length.
      for (const t of [1234567890123, 987654321098, ...(isText(program) ? [7, 1e20] : [])])
        assert.equal(made(found, t), asked(program, t), `${name} at ${t}`);
      if (isText(program)) assert.deepEqual(found.loops.map((l) => l.isFixed), [false], name); // prettier-ignore
    }
  });
}

test('what depends on decisions is right for the recording and says so', { skip }, async () => {
  const found = await traced(plainly(programs.crc32));
  const { checked, only_for_this_recording: limits } = described(found);
  assert.match(checked, /gave exactly/);
  assert.ok(
    limits.some((l) => /decided \d+ times at 2 places /.test(l)),
    limits.join('\n'),
  );
  assert.ok(
    limits.some((l) => /^All \d+ loops run as often as in the recording$/.test(l)),
    limits.join('\n'),
  );
});

const BODY = `
  const s = 'k' + Date.now();
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  const list = [...String(Math.random())].map((c) => c + '.');`;
test('one field of a text, without what the others need', { skip }, async () => {
  const joined = `{"v":3,"fp":"' + (h >>> 0) + '","dice":"' + list.join('') + '"}`;
  for (const body of [`'${joined}'`, "JSON.stringify({ v: 3, in: { fp: String(h >>> 0) }, dice: list.join('') })"]) {
    const source = `(() => {${BODY} Symbol.for(${body}); })()`;
    const hash = await traced(source, { field: body.includes('in:') ? 'in.fp' : 'fp' });
    assert.ok(hash.isRight, hash.why);
    assert.deepEqual(hash.given.map((i) => i.reading), ['Date.now']); // prettier-ignore
    assert.match(hash.code, /Math\.imul/);
    assert.doesNotMatch(hash.code, /join|stringify/);
    const dice = await traced(source, { field: 'dice' });
    assert.ok(dice.isRight, dice.why);
    assert.deepEqual(dice.given.map((i) => i.reading), ['Math.random']); // prettier-ignore
    assert.doesNotMatch(dice.code, /imul/);
    await assert.rejects(traced(source, { field: 'nothing' }), /no field nothing/);
  }
});

test('objects, lists and places that an input chooses', { skip }, async () => {
  const sources = [
    // Written at places that the reading decides, as RC4 does it.
    `const S = []; for (let i = 0; i < 16; i++) S[i] = i; const k = String(Date.now()); let j = 0;
     for (let i = 0; i < 16; i++) { j = (j + S[i] + k.charCodeAt(i % k.length)) & 15; const t = S[i]; S[i] = S[j]; S[j] = t; }
     Symbol.for(S.join());`,
    `const T = [...'abcdefghij']; let s = ''; for (const c of String(Date.now())) s += T[c]; Symbol.for(s);`,
    `const b = [...String(Date.now())].map((c) => c.charCodeAt(0) ^ 3).reduce((a, b) => (a * 31 + b) | 0, 7);
     Symbol.for('h' + b);`,
    `const t = new Uint8Array(8); const k = Date.now(); for (let i = 0; i < 8; i++) t[i] = k >>> i; t.reverse();
     const o = { a: { b: [...t].slice(2), n: Math.floor(k / 7) } };
     Symbol.for(encodeURIComponent(JSON.stringify(o)).split('').reverse().join(''));`,
  ];
  for (const source of sources) {
    const found = await traced(source);
    assert.ok(found.isRight, `${found.why}\n${found.code}`);
    assert.deepEqual(found.given.map((i) => i.reading), ['Date.now'], source); // prettier-ignore
    assert.equal(made(found, found.given[0].value), found.text);
    // The same program with another clock, of the same length.
    const now = 1212121212121;
    let sent;
    runInNewContext(source, { Date: { now: () => now }, Symbol: { for: (x) => void (sent = x) } });
    assert.equal(made(found, now), sent, found.code);
  }
});

test('out of VMs that others wrote', { skip }, async () => {
  const read = (name) => fs.readFileSync(new URL(`../bench/others/${name}`, import.meta.url), 'utf8');
  const input = "'hello' + Date.now() % 1000";
  const { code: original } = JSON.parse(read('js-virtualizer/fnv.json'));
  const sources = {
    'js-virtualizer': `${read('js-virtualizer/fnv.js')}\n{ const out = String(f(${input})); Symbol.for(out); }`,
    'js-vm-guard': `globalThis.INPUT = [${input}];\n${read('js-vm-guard/fnv.packed.js')}\nSymbol.for(String(globalThis.OUTPUT));`,
  };
  for (const [name, source] of Object.entries(sources)) {
    const found = await traced(source);
    assert.ok(found.isRight, `${name}: ${found.why}`);
    assert.deepEqual(found.given.map((i) => i.reading), ['Date.now'], name); // prettier-ignore
    assert.deepEqual(found.loops.map((l) => l.isFixed), [false], name); // prettier-ignore
    assert.ok(found.code.split('\n').length < 12, found.code);
    const now = 1234567890007; // One digit instead of up to three
    const expected = runInNewContext(`${original}\nf('hello7')`);
    assert.equal(Number(made(found, now)) >>> 0, expected >>> 0, `${name}\n${found.code}`);
  }
});

test('a value that nothing explains is an input without a name', { skip }, async () => {
  // Symbols and their descriptions are not among what is followed.
  const found = await traced(`const x = Symbol('a' + Date.now()).description.length; Symbol.for('n' + (x + 1));`);
  const { inputs, only_for_this_recording: limits } = described(found);
  assert.ok(found.isRight);
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].missing, 'not known what gave it');
  assert.ok(limits.some((l) => /1 input without a reading/.test(l)));
});
