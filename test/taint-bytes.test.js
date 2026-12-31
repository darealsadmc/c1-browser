// Bytes keep their own sources, whatever kind of view writes and reads them. Small scripts in the real V8 with a hook.
import assert from 'node:assert/strict';
import test from 'node:test';
import { follow } from '../src/taint.js';
import { run, skip } from './hook.js';

const traced = async (source) => {
  const { recording } = await run(source, true, undefined, ['--steps']);
  const out = follow(recording.records);
  assert.equal(out.odd, 0, 'every value was understood');
  return out;
};
// The test program has no browser: Symbol.for() is the way out. One line for each text that was handed out and is made
// of something: 'text | sources of each letter'. A letter without a source is a dot.
const SIGN = { value: '', maybe: '?', choice: '*' };
const said = async (source) => {
  const { handed } = await traced(source);
  const letters = ({ text, from }) =>
    Array(text.length).fill([...from].map(([name, how]) => name.at(-1) + SIGN[how]).sort().join('') || '.'); // prettier-ignore
  return handed.map(({ pieces }) => {
    const text = pieces.map((p) => p.text).join('');
    return [
      text.slice(0, text.indexOf(':')),
      pieces
        .flatMap(letters)
        .slice(text.indexOf(':') + 1)
        .join(' '),
    ];
  });
};
// Date.now ends in w and Math.random in m. R is a letter from A to Z, D a digit.
const START = `const R = () => 65 + ((Math.random() * 26) | 0), D = () => 48 + (Date.now() % 10);
const say = (name, ...codes) => Symbol.for(name + ':' + String.fromCharCode(...codes));
`;
const sources = async (source) => Object.fromEntries(await said(START + source));

test('bytes made of a list that a built-in changed hold what it put there', { skip }, async () => {
  const found = await sources(`
const r = R(), d = D(), all = (list) => new Uint8Array(list);
say('fill', ...all(new Array(3).fill(r)));
say('from the second on', ...all([65, 66, 67].fill(r, 1)));
say('flat', ...all([[r], [66, 67]].flat()));
say('from', ...Uint8Array.from([65, 66].fill(d)));
say('two letters', ...all(new Uint16Array([65, 66].fill(r))));
say('one written later', ...all(((list) => { list[1] = d; return list; })([65, 66, 67].fill(r))));
const read = all([65, 66].fill(r)); say('read', read[0], read[1]);
Symbol.for('joined:' + all([65, 66].fill(r)).join(''));
say('nothing', ...all([[65], [66]].flat()));`);
  assert.deepEqual(found, {
    fill: 'm? m? m?',
    'from the second on': 'm? m? m?',
    flat: 'm? m? m?',
    from: 'w? w?',
    'two letters': 'm? m?',
    'one written later': 'm? w m?',
    read: 'm? m?',
    joined: 'm m m m',
  });
});
test('two views on one buffer show the same bytes', { skip }, async () => {
  const found = await sources(`
const a = new Uint8Array(6), b = new Uint8Array(a.buffer), c = new Uint8Array(a.buffer, 2, 3), i = new Int8Array(a.buffer);
a[1] = R(); b[3] = D(); a[2] = 67;
say('b', b[1], b[2], b[3]);
say('c', c[0], c[1]);
say('i', i[1], i[3]);
c[1] = 66;
say('gone', a[3], a[1]);`);
  assert.deepEqual(found, { b: 'm . w', c: '. w', i: 'm w', gone: '. m' });
});

test('words are read as bytes and bytes as words, in both orders', { skip }, async () => {
  const found = await sources(`
const w = new Uint32Array(2), b = new Uint8Array(w.buffer), d = new DataView(w.buffer);
w[1] = R();
say('word', b[4], b[0]);
d.setUint16(0, 0x4142); b[2] = D();
say('view', d.getUint8(0), d.getUint8(1), d.getUint8(2), d.getUint8(4));
say('again', d.getUint8(2), d.getUint16(1) & 127, d.getUint16(0) & 127);
d.setUint32(0, R(), true);
say('little', b[0]);
const f = new Float64Array([Math.random()]), g = new Uint8Array(f.buffer);
Symbol.for('float:' + (g[3] % 9));`);
  assert.deepEqual(found, { word: 'm .', view: '. . w m', again: 'w w .', little: 'm', float: 'm' });
});

test('set, slice, subarray, fill, copyWithin, from, of, map and copies move bytes', { skip }, async () => {
  const found = await sources(`
const b = new Uint8Array(8);
b.set([65, R(), 66], 1);
const s = b.subarray(1, 4), c = b.slice(2, 4), t = new Uint8Array(12);
s[2] = D();
say('b', b[1], b[2], b[3]);
say('c', c[0], c[1]);
t.set(b, 4);
say('t', t[5], t[6], t[7]);
t.copyWithin(0, 5, 8);
say('moved', t[0], t[1], t[2], t[6]);
t.fill(70, 1, 2);
say('filled', t[0], t[1], t[2]);
const n = new Uint8Array(b), f = Uint8Array.from(b), o = Uint8Array.of(65, R()), m = b.map((x) => x || 65);
say('n', n[1], n[2], n[3]); say('f', f[1], f[2], f[3]); say('o', o[0], o[1]); say('m', m[0], m[2], m[3]);
const e = new Uint8Array(b.buffer.slice(2, 4)); say('e', e[0], e[1]);
const last = b.subarray(-6, -4); say('last', last[0], last[1]);
b.set([1, 2, 3], 1); say('over', 64 + b[1], 64 + b[2], n[2]);`);
  assert.deepEqual(found, {
    b: '. m w', c: 'm .', t: '. m w', moved: '. m w m', filled: '. . w', n: '. m w', f: '. m w', o: '. m', m: '. m w', e: 'm w', last: 'm w', over: '. . m',
  }); // prettier-ignore
});

test('bytes become a text through apply, spreading, join and callbacks', { skip }, async () => {
  const found = await sources(`
const b = new Uint8Array([65, R(), 67, D()]), also = new Uint8Array(b.buffer);
Symbol.for('apply:' + String.fromCharCode.apply(null, also));
Symbol.for('spread:' + String.fromCharCode(...also));
Symbol.for('hex:' + Array.from(also, (x) => x.toString(16)).join(''));
let r = ''; for (const x of also) r += String.fromCharCode(x); Symbol.for('of:' + r);
let q = ''; also.forEach((x) => { q += String.fromCharCode(x); }); Symbol.for('each:' + q);
Symbol.for('at:' + String.fromCharCode(also.at(-1), also.at(0)));`);
  const all = '. m . w';
  assert.deepEqual(found, { apply: all, spread: all, of: all, each: all, hex: '. . m m . . w w', at: 'w .' });
});

test('a buffer that somebody else could have written to does not pass for a constant', { skip }, async () => {
  // Atomics.store is a function without a rule, and nobody follows a BigInt64Array.
  const lines = await said(`${START}
const b = new Uint8Array(8), a = new Int32Array(b.buffer);
Atomics.store(a, 0, R());
Symbol.for('atomic:' + b[0]);
const c = new Uint8Array(8), big = new BigInt64Array(c.buffer);
big[0] = BigInt(R());
Symbol.for('big:' + c[0]);`);
  const found = Object.fromEntries(lines);
  assert.match(found.atomic ?? 'nothing', /m|e/);
  assert.match(found.big ?? 'nothing', /m/);
});

// The same steps are done here with a list of names for each byte, and both have to come to the same answer.
test('random writes and copies agree with a plain model of the bytes', { skip }, async () => {
  let seed = 11;
  const pick = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const SIZE = 16;
  const KINDS = [['Uint8', 1], ['Int8', 1], ['Uint16', 2], ['Int32', 4], ['Uint32', 4], ['Float32', 4], ['Float64', 8]]; // prettier-ignore
  for (let round = 0; round < 60; round++) {
    const model = Array.from({ length: SIZE }, () => new Set());
    const code = ['const u = new Uint8Array(16), d = new DataView(u.buffer);'];
    const want = [];
    for (const [name] of KINDS) code.push(`const v${name} = new ${name}Array(u.buffer);`);
    const reads = () => {
      const [name, size] = KINDS[pick(5)];
      const at = pick(SIZE / size);
      const label = `r${want.length}`;
      code.push(`Symbol.for('${label}:' + v${name}[${at}]);`);
      const from = new Set(model.slice(at * size, (at + 1) * size).flatMap((one) => [...one]));
      want.push([label, [...from].sort().join('')]);
    };
    for (let n = 0; n < 40; n++) {
      const [name, size] = KINDS[pick(KINDS.length)];
      const at = pick(SIZE / size);
      const [value, from] = [
        ['Math.random() * 250', 'm'],
        ['Date.now() % 251', 'w'],
        [`${pick(200)}`, ''],
      ][pick(3)];
      const kind = pick(6);
      if (kind === 5) {
        // From one window to another onto the same bytes, that overlap: as numbers of the same kind or of another one.
        const [to, start, count] = [pick(8), pick(8), 1 + pick(8)];
        const as = pick(2) ? 'Uint8' : 'Int8';
        code.push(`u.set(new ${as}Array(u.buffer, ${start}, ${count}), ${to});`);
        const old = model.slice(start, start + count);
        old.forEach((one, k) => (model[to + k] = one));
      } else if (kind === 0) {
        const [to, start, count] = [pick(8), pick(8), 1 + pick(8)];
        code.push(`u.copyWithin(${to}, ${start}, ${start + count});`);
        const old = model.slice(start, start + count);
        old.forEach((one, k) => (model[to + k] = one));
      } else {
        const isView = kind === 1;
        code.push(isView ? `d.set${name}(${at * size}, ${value}, ${pick(2) === 1});` : `v${name}[${at}] = ${value};`);
        for (let k = 0; k < size; k++) model[at * size + k] = new Set(from);
      }
      if (n % 3 === 0) reads();
    }
    const { handed } = await traced(code.join('\n'));
    const found = new Map(
      handed.map(({ pieces }) => {
        const all = new Set(pieces.flatMap((p) => [...p.from].map(([name, how]) => name.at(-1) + SIGN[how])));
        return [pieces[0].text.split(':')[0], [...all].sort().join('')];
      }),
    );
    for (const [label, from] of want) assert.equal(found.get(label) ?? '', from, `${label} in ${code.join('\n')}`);
  }
});
// The list has as many entries as V8 makes of the number, and what comes behind it is followed as before.
test('a length that is no whole number', { skip }, async () => {
  const from = async (made) => {
    const { handed, ended } =
      await traced(`${START}const n = Date.now(), u = ${made}; new Uint8Array(u.buffer ?? u)[1] = D();
Symbol.for(u); say('a', ...new Uint8Array(u.buffer ?? u)); Symbol.for('end' + n);`);
    assert.equal(ended, undefined, made);
    return handed.map(({ pieces }) => pieces.map((p) => [p.text.replace(/\d/g, '0').length, ...p.from]));
  };
  const same = {
    'new Uint8Array(3)': ['new Uint8Array(3.7)', 'new Uint8Array(7 / 2)', 'new Uint8Array(new Float64Array([3.2])[0])'],
    'new ArrayBuffer(8)': ['new ArrayBuffer(8.9)'],
    'new Uint8Array(0)': ['new Uint8Array(NaN)', 'new Uint8Array(-0.5)', 'new Float64Array(0.9)'],
  };
  for (const [whole, others] of Object.entries(same)) {
    const is = await from(whole);
    assert.equal(is.at(-1).at(-1)[1][0], 'Date.now', 'the end was reached');
    for (const made of others) assert.deepEqual(await from(made), is, made);
  }
});
