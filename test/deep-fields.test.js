// Fields that stand inside other codings, and the characters of the whole text that each one stands on.
import assert from 'node:assert/strict';
import test from 'node:test';
import { MOST, deepFields } from '../src/deep-fields.js';
import { fieldsFrom, noField } from '../src/payload.js';
import { placesOfFields } from '../src/text-fields.js';
import { leaves } from '../src/unwrap.js';

const b64 = (text) => Buffer.from(text).toString('base64');
const shown = (text) => deepFields(text).map((f) => [f.name, f.text]);

test('each value is named with the way to it and read as the page meant it', () => {
  const inner = '{"ua":"Mozi\\"lla é 😀","n":[1,true]}';
  assert.deepEqual(shown(`a=1&d=${encodeURIComponent(b64(inner))}&s=x+y%21&e=`), [
    ['a', '1'],
    ['d', b64(inner)],
    ['d (base64).ua', 'Mozi"lla é 😀'],
    ['d (base64).n.0', '1'],
    ['d (base64).n.1', 'true'],
    ['s', 'x y!'],
    ['e', ''],
  ]);
  assert.deepEqual(
    shown(JSON.stringify({ p: JSON.stringify({ w: 5 }), h: Buffer.from('{"k":"v"}').toString('hex') })),
    [
      ['p', '{"w":5}'],
      ['p.w', '5'],
      ['h', '7b226b223a2276227d'],
      ['h (hex).k', 'v'],
    ],
  );
  assert.deepEqual(shown('/in?q=a%26b&q=2'), [
    ['q[0]', 'a&b'],
    ['q[1]', '2'],
  ]);
  // The end of base64 is no form.
  assert.deepEqual(shown(b64('k=1&v=2222')), [
    ['(base64).k', '1'],
    ['(base64).v', '2222'],
  ]);
  for (const plain of ['', 'x', 'plain words', '12345678901234']) assert.deepEqual(shown(plain), [['', plain]]);
});

test('a value stands on the characters that change when it changes, and on no other', () => {
  const wrap = {
    'JSON in base64 in a form': (v) => `a=1&d=${encodeURIComponent(b64(JSON.stringify({ k: 'é', v, z: 9 })))}&t=0`,
    'JSON in JSON': (v) => JSON.stringify({ d: JSON.stringify({ q: '"', v }) }),
    'a form in base64': (v) => b64(`k=1&v=${v}&z=2`),
    hex: (v) => JSON.stringify({ d: Buffer.from(JSON.stringify({ v })).toString('hex') }),
    'base64 in base64': (v) => b64(JSON.stringify({ d: b64(JSON.stringify({ v, more: 'text' })) })),
  };
  for (const [name, make] of Object.entries(wrap)) {
    const [one, other] = [make('abcdefg'), make('zyxwvut')];
    const field = deepFields(one).find((f) => /(^|\.)v$/.test(f.name));
    assert.equal(field?.text, 'abcdefg', name);
    const changed = [...one].flatMap((c, n) => (c === other[n] ? [] : [n]));
    assert.ok(changed.length >= 7, name);
    assert.ok(field.from <= changed[0] && changed.at(-1) < field.to, `${name}: all that changed`);
    // One character of base64 holds bits of two bytes, twice when it is done twice.
    assert.ok(changed[0] - field.from <= 2 && field.to - changed.at(-1) <= 3, `${name}: little more`);
  }
});

// Only addresses inside of values are named otherwise: src/unwrap.js takes all before the "=" for the name.
test('names and values are those that the rest of C1 shows', () => {
  let seed = 7;
  const next = (n) => {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 1;
    return (seed >>> 8) % n;
  };
  const word = () => ['x', 'Zürich', 'a b+c', '{', '100%', 'https://a.example/x', 'Win32', '0'][next(8)];
  const value = (depth) => {
    const kind = depth > 3 ? next(3) : next(9);
    if (kind < 2) return word();
    if (kind === 2) return next(100000);
    const some = Object.fromEntries(Array.from({ length: 1 + next(3) }, (_, n) => [`f${n}`, value(depth + 1)]));
    if (kind < 5) return some;
    if (kind === 5) return Object.values(some);
    const text = kind === 6 ? new URLSearchParams(some).toString() : JSON.stringify(some);
    return kind === 7 ? b64(text) : text;
  };
  let nested = 0;
  for (let n = 0; n < 400; n++) {
    const text = JSON.stringify({ a: value(0), b: value(0) });
    const known = new Set(leaves(text).map((l) => JSON.stringify([l.at, l.text])));
    for (const field of deepFields(text)) {
      if (field.name.includes('(base64)')) nested++;
      assert.ok(known.has(JSON.stringify([field.name, field.text])), `${field.name}: ${field.text} of ${text}`);
    }
  }
  assert.ok(nested > 100, `${nested} fields were inside base64`);
});

test('padded base64 is one value and no form', () => {
  const text = b64('{"a":1}');
  assert.match(text, /==$/);
  assert.deepEqual(placesOfFields(text).map((f) => f.name), ['']); // prettier-ignore
  assert.deepEqual(placesOfFields('a=').map((f) => f.name), ['a']); // prettier-ignore
});

test('a list that is cut says so, and so does the error about a field behind its end', () => {
  const sent = (length) => JSON.stringify([...Array(length).fill(1), { last: 2 }]);
  const asHanded = (text) => ({ pieces: [{ text, from: new Map() }] });
  assert.equal(deepFields(sent(10)).isCut, undefined);
  const cut = fieldsFrom(asHanded(sent(MOST)));
  assert.deepEqual([cut.length, cut.isCut], [MOST, true]);
  const said = noField('5000.last', cut);
  assert.match(said, /first 5000 fields are looked at/);
  assert.ok(said.length < 1000, 'not every name');
  assert.doesNotMatch(noField('x', fieldsFrom(asHanded(sent(3)))), /looked at/);
});
