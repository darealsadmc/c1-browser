// The code behind a text, taken out of plain programs and out of a VM. What is known: the program itself, so the code
// also has to give what the program gives for inputs that were never recorded, unless it says that it does not.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { compile } from '../bench/compile.js';
import { programs } from '../bench/programs.js';
import { described, layerSaid } from '../src/extract-verbs.js';
import { asFile, cutOut, extract, neededBy } from '../src/extract.js';
import { layerOf } from '../src/layers.js';
import { sentBy } from '../src/payload-verbs.js';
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

// What a script hands out as bytes. `out` is the name of the last thing, so that the original can be asked too.
const BYTES = {
  'an array': 'const out = new Uint8Array(6); for (let i = 0; i < 6; i++) out[i] = (t >>> i) ^ (i * 7);',
  'its buffer': 'const a = new Uint8Array(6); for (let i = 0; i < 6; i++) a[i] = t >>> i; const out = a.buffer;',
  'a part of it':
    'const a = new Uint8Array(9); for (let i = 0; i < 9; i++) a[i] = t >>> i; const out = a.subarray(2, 5);',
  'numbers seen as bytes':
    'const w = new Uint32Array(2); w[0] = t; w[1] = t ^ 5; const out = new Uint8Array(w.buffer); out[1] ^= 9;',
  'a DataView':
    'const d = new DataView(new ArrayBuffer(8)); d.setUint32(0, t >>> 0); d.setUint8(5, d.getUint8(1) ^ 3); const out = d.buffer;',
  'letters as bytes': 'const out = Uint8Array.from(String(t), (c) => c.charCodeAt(0) ^ 20);',
  'a copy from before a change':
    'const a = [t & 255, t & 3]; const b = a.slice(); a[0] = 9; const out = new Uint8Array(4); out.set(b, 1);',
  RC4: `const s = [...Array(256).keys()]; let j = 0; const key = String(t);
    for (let i = 0; i < 256; i++) { j = (j + s[i] + key.charCodeAt(i % key.length)) & 255; [s[i], s[j]] = [s[j], s[i]]; }
    const out = new Uint8Array(5); let a = 0, b = 0;
    for (let n = 0; n < 5; n++) { a = (a + 1) & 255; b = (b + s[a]) & 255; [s[a], s[b]] = [s[b], s[a]];
      out[n] = s[(s[a] + s[b]) & 255] ^ 'hello'.charCodeAt(n); }`,
};
const hexOf = (v) =>
  Buffer.from(
    ArrayBuffer.isView(v) ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength) : new Uint8Array(v),
  ).toString('hex');
const isBytes = (v) => typeof v !== 'string';

test('bytes, whatever they were written through', { skip }, async () => {
  for (const [name, code] of Object.entries(BYTES)) {
    // What happens after it was handed out is not in it.
    const source = `{ const t = Date.now(); ${code} Symbol.for({ body: out }); new Uint8Array(out.buffer ?? out).fill(1); }`;
    const { recording } = await run(source, true, undefined, ['--steps']);
    const found = extract(recording.records, isBytes);
    assert.ok(found?.isRight, `${name}: ${found?.why}\n${found?.code}`);
    assert.deepEqual(found.given.map((i) => i.reading), ['Date.now'], `${name}\n${found.code}`); // prettier-ignore
    const original = (t) => hexOf(runInNewContext(`const t = ${t}; ${code} out;`));
    assert.equal(hexOf(found.value), original(found.given[0].value), name);
    const other = 1234567890123; // As many digits
    const [{ name: input }] = found.given;
    assert.equal(
      hexOf(runInNewContext(`(${found.code})`)({ [input]: other })),
      original(other),
      `${name}\n${found.code}`,
    );
  }
});

test('bytes that are only partly explained are said to be wrong, with the number of them', { skip }, async () => {
  // Nobody here knows what sort() did.
  const source =
    'const t = Date.now(); const a = new Uint8Array(4); a[0] = 200; a[1] = t & 7; a.sort(); Symbol.for(a);';
  const { recording } = await run(source, true, undefined, ['--steps']);
  const sent = Uint8Array.of(0, 0, 3, 200);
  const found = extract(recording.records, (v) => isBytes(v) && hexOf(v) === hexOf(sent), { sent });
  assert.equal(found.isRight, false);
  assert.match(found.why, /^\d of 4 bytes are others, the first at \d$/);
  assert.match(described(found).checked, /^NOT right/);
  // The steps never show the 2 of this list, because nothing reads it.
  const literal =
    'const t = Date.now(); const o = new Uint8Array(4); o.set([t & 255, 2].slice(), 1); Symbol.for(o); Symbol.for(String(t & 255));';
  const { records } = (await run(literal, true, undefined, ['--steps'])).recording;
  const first = Number(extract(records, (v) => /^\d+$/.test(v)).value);
  const unseen = extract(records, () => false, { sent: Uint8Array.of(0, first, 2, 0) });
  assert.deepEqual([unseen.isRight, unseen.why], [false, '1 of 4 bytes are others, the first at 2']);
  assert.equal(extract(recording.records, () => false, { sent: Uint8Array.of(1, 2) }), null, 'another length is another thing'); // prettier-ignore
});

test('a file that runs by itself, and fails when something in it is changed', { skip }, async () => {
  const sources = [
    `const t = Date.now(); let h = 7; for (const c of 'a\\u2028"' + t) h = Math.imul(h ^ c.charCodeAt(0), 31); Symbol.for('\u20ac' + h);`,
    `const t = Date.now(); ${BYTES['numbers seen as bytes']} Symbol.for(out.subarray(1, 7));`,
  ];
  for (const [n, source] of sources.entries()) {
    const { recording } = await run(source, true, undefined, ['--steps']);
    const found = extract(recording.records, n ? isBytes : () => true);
    const text = asFile(found, ['A note']);
    const ran = (code) => spawnSync(process.execPath, ['--input-type=module', '-'], { input: code, encoding: 'utf8' });
    const good = ran(text);
    assert.equal(good.status, 0, `${text}\n${good.stderr}`);
    assert.match(good.stdout, /^The same as in the recording/);
    const [, now] = /now: (\d+)/.exec(text);
    const bad = ran(text.replace(`now: ${now}`, `now: ${Number(now) + 1}`));
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /Not what was recorded/);
  }
});

test('decisions stand apart from the calculations, and what was left out is counted', { skip }, async () => {
  const source = `function pick(t) { return t % 2 ? 'odd' : 'even'; }
    const t = Date.now(); let n = 0; for (let i = 0; i < 9; i++) if ((t >>> i) & 1) n += i;
    for (let i = 0; i < 500; i++) globalThis.other = i * 3;
    Symbol.for(pick(t) + (n ^ t));`;
  const { recording } = await run(source, true, undefined, ['--steps']);
  const found = extract(recording.records, () => true);
  const told = described(found);
  const { now } = Object.fromEntries(found.given.map((i) => [i.name, i.value]));
  const ones = [...Array(9).keys()].filter((i) => Math.floor(now / 2 ** i) % 2).length;
  const [inLoop, inPick] = told.decisions.items;
  assert.deepEqual([told.decisions.places, told.decisions.times], [2, 10]);
  assert.deepEqual([inLoop.times, inLoop.yes, inPick.times], [9, ones, 1]);
  assert.equal(inPick.data.fields.function, 'pick');
  assert.deepEqual(inPick.made_of, [{ api: 'Date.now' }]);
  const { before, after, steps_left_out: out, unknown_sources: unknown } = told.size;
  assert.ok(before.steps > 5000 && out > 5000 && before.steps === out + after.steps, JSON.stringify(told.size));
  assert.ok(before.trace_bytes > 1000 && after.characters === found.code.length);
  assert.equal(unknown, 0);
});

test('layer by layer, every calculation is reached and nothing is hidden', { skip }, async () => {
  const source = plainly(programs.fnv1a);
  const { recording } = await run(source, true, undefined, ['--steps']);
  const part = cutOut(recording.records, () => true);
  const all = neededBy(part.lines, part.result);
  assert.ok(all.length > 30);
  const met = new Set();
  const asked = new Set();
  const open = [undefined];
  while (open.length) {
    const step = open.pop();
    if (asked.has(step)) continue;
    asked.add(step);
    const layer = layerOf(part, { step, limit: 5 });
    assert.ok(layer.shown.length <= 5);
    for (const { line } of layer.shown) met.add(line);
    // Whatever a calculation is made of is shown, still open, or an input.
    const told = new Set([...layer.shown, ...layer.open].map((l) => l.line));
    for (const { line } of layer.shown) for (const { s } of line.args) assert.ok(!s || s.op === 'input' || told.has(s));
    for (const { line, name, behind } of layer.open) {
      assert.equal(behind, neededBy(part.lines, { s: line }).length);
      open.push(name);
    }
  }
  assert.deepEqual(new Set(all), met);

  const top = layerSaid(part, { limit: 3 });
  assert.equal(top.calculations.length, 3);
  assert.equal(top.behind_this, all.length);
  assert.equal(top.size.unknown_sources, 0);
  assert.match(top.calculations.at(-1).data.fields.does, /#\d+/);
  assert.deepEqual(top.not_shown[0].made_of, [{ api: 'Date.now' }]);
  const [{ step }] = top.not_shown;
  assert.equal(layerSaid(part, { step }).calculations.at(-1).step, step);
  assert.throws(() => layerOf(part, { step: '1' }), /No calculation of this value/);
});

test('a reading inside of a template text', { skip }, async () => {
  const found = await traced('const t = Date.now(); Symbol.for(`/m?t=${t}&k=${(t % 7) + 5}`);');
  assert.ok(found.isRight, found.why);
  assert.equal(made(found, 15), '/m?t=15&k=6');
});

test('the messages of a WebSocket are found by their number', async () => {
  const messages = [
    { sent: true, bytes: Buffer.from('first') },
    { sent: false, bytes: Buffer.from('answer') },
    { sent: true, bytes: Buffer.of(0xff, 0, 1) },
  ];
  const opened = { session: { bodies: new Map([[7, { messages }]]) } };
  const item = { id: 7, sent: 8 };
  await assert.rejects(sentBy(opened, item), /2 messages were sent here/);
  await assert.rejects(sentBy(opened, item, 3), /There is no message 3; 2 were sent/);
  const first = await sentBy(opened, item, 1);
  assert.deepEqual([first.is('first'), first.is('answer'), first.part], [true, false, 'message']);
  const second = await sentBy(opened, item, 2);
  assert.deepEqual([second.is(Uint8Array.of(0xff, 0, 1)), second.is(Uint8Array.of(0xff, 0))], [true, false]);
});
