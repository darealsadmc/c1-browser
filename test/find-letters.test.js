// Texts that a page gave to btoa() with signs or few letters, which do not open unless somebody looks for them.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { lettersIn } from '../src/byte-text.js';
import { desk } from './desk.js';
import { shop } from './shop.js';

const FORMS = {
  'a sentence with ¿ and ½': ['Ñandú 3½ ¿sí?', '¿sí'],
  'degrees after a number': ['20 °C', '20 °C'],
  'a short word': ['niño', 'niño'],
  'a short word without a sign': ['hello', 'hello'],
  'other upper and lower case': ['NIÑO', 'niño'],
  'signs of money and law': ['© 2026 · £5 «sale»', '«sale»'],
};
const PLACES = {
  'a field of JSON': (packed) => [{ body: JSON.stringify({ d: packed }) }, 'body d (base64)'],
  'a form without the "="': (packed) => [{ body: `a=1&d=${packed.replace(/=+$/, '')}` }, 'body d (base64)'],
  'the whole body': (packed) => [{ body: packed }, 'body (base64)'],
};
for (const [name, [given, wanted]] of Object.entries(FORMS)) {
  for (const [place, make] of Object.entries(PLACES)) {
    test(`${name} is found in ${place}`, async (t) => {
      const { call, file } = desk(t);
      const [request, field] = make(btoa(given));
      const extra = (site, at) => site.request(at(4), 'https://collect.example/packed', request);
      const found = await call('find', { recording: file('shop.c1rec', shop({ extra })), text: wanted });
      assert.equal(found.requests?.total, 1);
      assert.deepEqual(
        found.requests.items[0].found_in.map((f) => [f.where, f.field]),
        [['sent', field]],
      );
    });
  }
}

test('it is found in an answer, in a value that was read, in code and by a search over all recordings', async (t) => {
  const { call, file, save } = desk(t);
  const packed = btoa('Señor, ¿20 °C o 3½ más?');
  const extra = (site, at) => {
    site.request(at(4), 'https://collect.example/given', { answer: JSON.stringify({ d: packed }) });
    site.read(at(3), 'Window', 'btoa', packed, { args: [] });
    site.script('https://shop.example/words.js', `show(atob("${packed}"));`);
  };
  const source = file('shop.c1rec', shop({ extra }));
  const found = await call('find', { recording: source, text: '¿20 °C' });
  assert.deepEqual([found.requests?.total, found.readings?.total, found.code?.total], [1, 1, 1]);
  save(source);
  const all = await call('search', { text: '¿20 °C' });
  assert.ok(all.total > 0, JSON.stringify(all).slice(0, 300));
});

test('bytes that cannot be letters give no text, and another text is not found', async (t) => {
  let some = 0;
  for (let n = 0; n < 2000; n++) {
    const bytes = crypto.createHash('sha256').update(String(n)).digest();
    some += lettersIn(bytes.toString('base64')).length;
  }
  assert.ok(some < 20, `${some} of 2000 random values`);
  const { call, file } = desk(t);
  const extra = (site, at) => site.request(at(4), 'https://collect.example/p', { body: `d=${btoa('niño')}` });
  assert.equal((await call('find', { recording: file('shop.c1rec', shop({ extra })), text: 'niña' })).total, 0);
});
