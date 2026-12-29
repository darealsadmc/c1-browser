// A picture of a canvas in a body: the same answer whatever its length is. Base64 ends with "=" for two of three
// lengths, and then its data address was taken for a form, so nobody asked who made it.
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import { Flows, PACKING } from '../src/flows.js';
import { formFields, isForm, stateOf } from '../src/unwrap.js';

const HEAD = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const LENGTHS = [3000, 3001, 3002];
const picture = (length) => {
  const rest = crypto.createHash('shake256', { outputLength: length }).update('pixels').digest();
  return `data:image/png;base64,${Buffer.concat([HEAD, rest]).toString('base64')}`;
};
const AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';

// `takes`: [name, group, what it gave, what it was given], in the order in which they ran.
async function follow(takes, upload) {
  const who = { url: 'https://a.test/a.js', fn: 'report' };
  const items = takes.map(([name, group], n) => ({
    ...{ id: n + 1, kind: 'take', group, name, how: 'called', page: 'P', at: n * 10, who, stack: [] },
  }));
  const id = items.length + 1;
  const request = { id, kind: 'send', url: 'https://t.test/', page: 'P', at: id * 10, done: true, took: 5 };
  items.push({ ...request, sent: upload.length, stack: [] });
  const raws = new Map(takes.map(([, , value, args], n) => [n + 1, { value, kind: typeof value, args }]));
  const pages = new Map([['P', { url: 'https://a.test/' }]]);
  const bodies = new Map([[id, { upload: Buffer.from(upload), body: Buffer.alloc(0) }]]);
  return new Flows({ items, raws, pages, bodies }).of(id);
}

test('a picture of any length has its reading as its maker, and both parts of the answer say so', async () => {
  const endings = new Set();
  for (const length of LENGTHS) {
    const data = picture(length);
    endings.add(/=*$/.exec(data)[0]);
    const body = JSON.stringify({ ua: AGENT, picture: data });
    const { packed, holds } = await follow(
      [
        ['Navigator.userAgent', 'Browser and device', AGENT],
        ['HTMLCanvasElement.toDataURL', 'Canvas', data],
        ['JSON.stringify', PACKING, body, [{}]],
      ],
      body,
    );
    assert.ok(holds.some((h) => h.from === 2 && h.sure));
    assert.deepEqual([packed.sure, packed.state, packed.why], [true, 'packed', undefined], `${length} bytes`);
    assert.deepEqual(
      packed.steps.map((s) => s.name),
      ['HTMLCanvasElement.toDataURL', 'JSON.stringify'],
    );
  }
  assert.equal(endings.size, 3);
});

test('a picture that a call was given has its reading as its maker too', async () => {
  for (const length of LENGTHS) {
    const letters = Buffer.from(picture(length)).toString('base64');
    const { packed } = await follow(
      [
        ['HTMLCanvasElement.toDataURL', 'Canvas', picture(length)],
        ['Window.btoa', PACKING, letters, [picture(length)]],
      ],
      JSON.stringify({ d: letters }),
    );
    assert.deepEqual([packed.sure, packed.steps.map((s) => s.id)], [true, [1, 2]], `${length} bytes`);
  }
});

test('what nobody was seen making stays unknown at every length', async () => {
  for (const length of LENGTHS) {
    const body = JSON.stringify({ picture: picture(length) });
    const put = ['JSON.stringify', PACKING, body, [{}]];
    const never = [
      [put], // No reading
      [['HTMLCanvasElement.toDataURL', 'Canvas', picture(length + 3)], put], // Of another picture
      [['Storage.getItem', 'Storage', picture(length)], put], // Kept for the page, which made it
      [
        put,
        ['Window.btoa', PACKING, 'something else here', ['x']],
        ['Navigator.userAgent', 'Browser and device', AGENT],
      ],
    ];
    for (const takes of never) {
      const { packed } = await follow(takes, body);
      assert.deepEqual([packed.sure, packed.state], [false, 'unknown'], `${length} bytes`);
      assert.deepEqual(packed.why.map((w) => w.at), ['picture']); // prettier-ignore
    }
  }
});

test('a data address is no form', () => {
  for (const text of [...LENGTHS.map(picture), 'data:text/html;charset=utf-8;base64,/w==', 'data:;base64,/w=='])
    assert.equal(isForm(text), false, text.slice(0, 40));
  assert.deepEqual(new Set(LENGTHS.map((n) => stateOf(JSON.stringify({ p: picture(n) })).state)), new Set(['unknown']));
  // A name can begin with the same letters.
  assert.ok(isForm('data:a=1,2'));
  assert.deepEqual({ ...formFields('data=a,b&n=1') }, { data: 'a,b', n: '1' });
});
