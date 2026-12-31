// A name with a dot in it is another way than a name inside of another, wherever a field is written or looked for.
import assert from 'node:assert/strict';
import test from 'node:test';
import { bodyOf } from '../src/body-forms.js';
import { deepFields } from '../src/deep-fields.js';
import { isInside, joined, lastName, nextName, wayTo } from '../src/field-way.js';
import { payloadIn } from '../src/payload-cases.js';
import { readField, RequestFields } from '../src/request-fields.js';
import { Session } from '../src/session.js';
import { placesOfFields } from '../src/text-fields.js';
import { leaves } from '../src/unwrap.js';
import { Site } from './shop.js';

const TWO = '{"a.b":1,"a":{"b":2,"c.d":{"e":3}},"plain":4}';
const WAYS = ['["a.b"]', 'a.b', 'a["c.d"].e', 'plain'];

test('ways are written and taken apart alike', () => {
  assert.equal(wayTo(['a', 0, 'b.c', 'd (base64)', 'user[name]']), 'a.0["b.c"].d (base64).user[name]');
  assert.deepEqual([joined('', '["a.b"]'), joined('x', '["a.b"]')], ['["a.b"]', 'x["a.b"]']);
  assert.deepEqual([joined('x', 'y'), joined('x', '')], ['x.y', 'x']);
  assert.deepEqual(['a.b', '["a.b"]', 'x["say \\"a.b\\""]', 'x'].map(lastName), ['b', 'a.b', 'say "a.b"', 'x']);
  const next = ['x.y.z', 'x["y.z"].k', 'x (base64).y', 'x.y["k.l"]'].map((w) => nextName(w, 'x'));
  assert.deepEqual(next, ['y', 'y.z', '(base64)', 'y']);
  assert.ok(isInside('a["b.c"]', 'a') && !isInside('ab', 'a') && !isInside('["a.b"]', 'a'));
}); // prettier-ignore

test('every list of fields has an address for each', () => {
  const found = leaves(TWO).filter((l) => !l.opened);
  assert.deepEqual(found.map((l) => [l.at, l.text]), WAYS.map((w, n) => [w, String(n + 1)])); // prettier-ignore
  assert.deepEqual(placesOfFields(TWO).map((f) => f.name), WAYS); // prettier-ignore
  assert.deepEqual(deepFields(TWO).filter((f) => !f.opened).map((f) => f.name), WAYS); // prettier-ignore
  const form = `a.b=5&a=${encodeURIComponent('{"b":6}')}`;
  assert.deepEqual(leaves(form).filter((l) => !l.opened).map((l) => l.at), ['["a.b"]', 'a.b']); // prettier-ignore
  assert.deepEqual(deepFields(form).filter((f) => !f.opened).map((f) => f.name), ['["a.b"]', 'a.b']); // prettier-ignore
});

test('a column shows the field that was asked for', async () => {
  const site = new Site('https://a.example/');
  const at = site.script('https://a.example/a.js', 'function a(){}');
  const send = (body) => site.request(at(1), 'https://a.example/event', { method: 'POST', body });
  send(TWO);
  send('user.name=ada&x=1');
  send('{"k.l":1,"k.l":2}');
  const session = new Session();
  session.feed(site.end());
  session.end();
  const fields = new RequestFields(session);
  const values = async (text) => (await fields.values(session.items, readField(text))).map(([, value]) => value);
  const expected = {
    'sent:$["a.b"]': ['1'],
    'sent:$.a.b': ['2'],
    'sent:a.b': ['2'],
    'sent:$.a["c.d"].e': ['3'],
    'sent:$.a': ['{b: 2, ["c.d"].e: 3}'],
    'sent:user.name': ['ada'],
    'sent:k.l': ['1, 2'],
  };
  for (const [text, all] of Object.entries(expected)) assert.deepEqual(await values(text), all, text);
});

test('a payload is asked by the same names, and a name with a dot also without quotes', () => {
  const of = (whole, field) => payloadIn({ bytes: Buffer.from(whole) }, { part: 'body', field });
  assert.deepEqual(WAYS.map((w) => of(TWO, w).input), ['1', '2', '3', '4']); // prettier-ignore
  assert.equal(of('user.name=ada&x=1', 'user.name').input, 'ada');
  assert.match(of('{"k.l":1,"k.l":2}', '["k.l"]').missing, /more than once/);
});

test('a reading stands beside its own field in a body', () => {
  const place = (as, text, field) => {
    const {
      sites,
      fields,
      text: shown,
    } = bodyOf(Buffer.from(text), {
      as,
      holds: [{ from: 1, name: 'Screen.width', field: `body ${field}`, how: 'as it is', sure: true }],
    });
    if (fields) return fields.filter((f) => f.events?.length).map((f) => f.name);
    return sites.map((s) => shown.slice(s.at, s.end));
  };
  assert.deepEqual(WAYS.map((w) => place('JSON', TWO, w)), [['1'], ['2'], ['3'], ['4']]); // prettier-ignore
  assert.deepEqual(place('Form', 'a.b=5&a=7', '["a.b"]'), ['a.b']);
  assert.deepEqual(place('Form', 'a.b=5&a=7', 'a'), ['a']);
});
