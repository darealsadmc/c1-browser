// Every value of a body has to be listed with the digits and the letters that were sent.
import assert from 'node:assert/strict';
import test from 'node:test';
import { bodyOf } from '../src/body-forms.js';
import { fields } from '../src/diff.js';
import { exactJson, readSlowly } from '../src/exact-json.js';
import { findPath, jsonLayout, pathAt, readPath, sayPath } from '../src/json-text.js';
import { payloadIn } from '../src/payload-cases.js';
import { RequestFields } from '../src/request-fields.js';
import { headFieldsOf, fieldsOf } from '../src/sent.js';
import { learnNamed } from '../src/secrets.js';
import { placesOfFields } from '../src/text-fields.js';
import { decoded, leaves } from '../src/unwrap.js';

const texts = (body) => leaves(body).map((leaf) => leaf.text);

test('a form keeps every value of a name that comes more than twice', () => {
  const found = texts('v=first&v=second&v=third&v=fourth');
  for (const text of ['first', 'second', 'third', 'fourth']) assert.ok(found.includes(text), text);
});

test('a form with parts keeps every value of a name that comes more than twice', () => {
  const part = (text) => `--B\r\nContent-Disposition: form-data; name="v"\r\n\r\n${text}\r\n`;
  const found = texts(`${['first', 'second', 'third'].map(part).join('')}--B--\r\n`);
  for (const text of ['first', 'second', 'third']) assert.ok(found.includes(text), text);
});

test('a form is opened when its first name has brackets', () => {
  const found = texts('ids[]=11&ids[]=22&user[name]=ann');
  for (const text of ['11', '22', 'ann']) assert.ok(found.includes(text), text);
});

test('a number keeps all its digits', () => {
  const body = '{"id":12345678901234567890,"next":9007199254740993}';
  assert.ok(texts(body).includes('12345678901234567890'));
  assert.ok(texts(body).includes('9007199254740993'));
  assert.match(JSON.stringify(decoded(body)), /12345678901234567890/);
});

const ways = (body) => leaves(body).flatMap(({ at, name, text }) => (at ? [[at, name, text]] : []));

test('each value has an address of its own, and the name that was sent beside it', () => {
  assert.deepEqual(ways('v=A&w=1&v=B&v[0]=C&v=D'), [
    ['v[[0]]', 'v', 'A'],
    ['w', undefined, '1'],
    ['v[1]', 'v', 'B'],
    ['v[0]', undefined, 'C'],
    ['v[2]', 'v', 'D'],
  ]);
  assert.deepEqual(ways('{"a":{"b":1,"b":[2],"__proto__":3},"n":[1.10,-0,1e400,1.5]}'), [
    ['a.b[0]', 'b', '1'],
    ['a.b[1].0', undefined, '2'],
    ['a.__proto__', undefined, '3'],
    ['n.0', undefined, '1.10'],
    ['n.1', undefined, '-0'],
    ['n.2', undefined, '1e400'],
    ['n.3', undefined, '1.5'],
  ]);
});

test('the reader with places and the one without give the same addresses', () => {
  for (const text of [
    'v=A&w=1&v=B&v[0]=C&v=D',
    'user%5Bname%5D=ann&ids[]=1&ids[]=2',
    '{"a":{"b":1,"b":2},"n":[1,2]}',
  ]) {
    const places = placesOfFields(text).map((f) => [f.name, text.slice(f.from, f.to)]);
    assert.deepEqual(places, ways(text).map(([at, , value]) => [at, value])); // prettier-ignore
  }
});

const sessionWith = (text) => ({ bodies: new Map([[1, { upload: Buffer.from(text) }]]) });
test('fields of a request, its address and its cookies lose nothing', async () => {
  const session = sessionWith('v=first&v=second&v=third&user[name]=ann');
  const item = { id: 1, kind: 'send', url: 'https://a.example/?v=1&v=2&v=3' };
  const all = (await fieldsOf(session, item)).filter((f) => !f.opened).map((f) => `${f.at}=${f.text}`);
  assert.deepEqual(all, [
    'address v[0]=1',
    'address v[1]=2',
    'address v[2]=3',
    'body v[0]=first',
    'body v[1]=second',
    'body v[2]=third',
    'body user[name]=ann',
  ]);
  const read = async (name) => (await new RequestFields(session).values([item], { part: 'sent', name }))[0]?.[1];
  assert.equal(await read('v'), 'first, second, third');
  assert.equal(await read('v[1]'), 'second');
  assert.equal(await read('user[name]'), 'ann');
  const cookies = await headFieldsOf({ sentHeaders: [['Cookie', 'sid=one; sid=two; x=3']] });
  assert.deepEqual(
    cookies.map((c) => [c.at, c.name, c.text]),
    [
      ['cookie sid[0]', 'cookie sid', 'one'],
      ['cookie sid[1]', 'cookie sid', 'two'],
      ['cookie x', undefined, '3'],
    ],
  );
});

test('a reading is marked at the value it went into, not at the first of that name', () => {
  const text = 'v=first&v=second&v=third';
  const holds = [{ from: 7, name: 'Navigator.platform', field: 'body v[1]', how: 'as it is', sure: false }];
  const { fields } = bodyOf(Buffer.from(text), { as: 'Form', holds });
  assert.deepEqual(
    fields.map((f) => [f.value, !!f.events]),
    [
      ['first', false],
      ['second', true],
      ['third', false],
    ],
  );
  const inText = (body) => {
    const { text: shown, sites } = bodyOf(Buffer.from(body), { as: 'Text', holds });
    return sites.map((s) => shown.slice(s.at, s.end));
  };
  assert.deepEqual(inText(text), ['second']);
  assert.deepEqual(inText('{"v":"first","v":"second"}'), ['"second"']);
});

test('code for one field is told when a request has several of that name', () => {
  const found = payloadIn({ bytes: Buffer.from('v=1&v=2') }, { part: 'body', field: 'v' });
  assert.match(found.missing, /more than once/);
  assert.deepEqual(payloadIn({ bytes: Buffer.from('v=1&v=2') }, { part: 'body', field: 'v[1]' }), { input: '2' });
});

test('every password of a list is hidden', () => {
  const named = [];
  learnNamed({ addNamed: (v) => named.push(v) }, Buffer.from('password=aaaa1&password=bbbb2&password=cccc3').toString('base64')); // prettier-ignore
  assert.deepEqual(named.toSorted(), ['aaaa1', 'bbbb2', 'cccc3']);
});

test('exact JSON is JSON.parse, but for the digits', () => {
  const texts = [
    '{"a":[],"b":{},"c":[[],{"d":null}],"e":"\\u00e9\\n\\"","2":true,"1":false}',
    ' [ 1 , -2.5 , 1e+21 , "" ] ',
    '"x"',
    '7',
    'null',
  ];
  for (const text of texts) assert.deepEqual(exactJson(text), JSON.parse(text));
  assert.equal(exactJson(`${'['.repeat(100000)}${']'.repeat(100000)}`).length, 1);
  for (const text of ['', '{', '[1,]', '{"a"}', '01', "{'a':1}", '[1] 2'])
    assert.throws(() => exactJson(text), SyntaxError);
  assert.equal(JSON.stringify(exactJson('[1.10,12345678901234567890]')), '[1.10,12345678901234567890]');
});

test('a comparison of captures sees every value', () => {
  const store = {
    all: () => [{ url: 'https://a.example/x?v=1&v=2&v=3', method: 'POST', status: 200, req_body: 'body' }],
    get: () => Buffer.from('ids[]=5&ids[]=6&j={"id":12345678901234567890}'),
  };
  const found = Object.values(fields(store, 1));
  for (const value of ['1', '2', '3', '5', '6', '12345678901234567890']) assert.ok(found.includes(value), value);
});

test('the way to a value in the shown JSON leads to one of several with that name', () => {
  const text = '{"a":{"v":1,"v":2}}';
  const { tokens } = jsonLayout(text);
  const way = pathAt(text, tokens, text.indexOf('2'));
  assert.deepEqual(way, ['a', 'v[1]']);
  assert.equal(findPath(text, tokens, readPath(sayPath(way))).at, text.indexOf('2'));
});

test('the quick way through JSON.parse gives what reading letter by letter gives', () => {
  let seed = 7;
  const pick = (list) => list[(seed = (seed * 48271) % 2147483647) % list.length];
  const numbers = ['0', '-0', '1.0', '1.5', '12345678901234567890', '1e3', '1E-7', '0.0000001', '1e21', '5e-324', '2e400', '123456789012345678', '9007199254740993', '1234567.1234567']; // prettier-ignore
  const texts = ['"a"', '"b"', '"\\u0061"', '"a\\"b"', '"1.10"', '":"', '"\\\\"', '"__proto__"', '"0"'];
  const blank = () => pick(['', '', '', ' ', '\n']);
  const several = (one) => Array.from({ length: pick([0, 1, 2, 3]) }, () => blank() + one() + blank()).join(',');
  const value = (depth) => {
    const kind = pick(depth > 3 ? ['number', 'text'] : ['number', 'text', 'list', 'object', 'object']);
    if (kind === 'number') return pick(numbers);
    if (kind === 'text') return pick([...texts, 'null', 'true']);
    if (kind === 'list') return `[${several(() => value(depth + 1))}]`;
    return `{${several(() => `${pick(texts)}${blank()}:${blank()}${value(depth + 1)}`)}}`;
  };
  for (let n = 0; n < 20000; n++) {
    const text = `[${value(0)}]`;
    assert.deepEqual(exactJson(text), readSlowly(text), text);
  }
});

test('a member called backslash does not change the names of later ones, as it does in JSON.parse of V8 14.6', () => {
  JSON.parse('{"a":1,"\\\\":1}');
  assert.deepEqual(Object.keys(exactJson('{"a":1,"\\n":1}')), ['a', '\n']);
  assert.deepEqual(Object.keys(exactJson('{"a":1, "\\u0062":1}')), ['a', 'b']);
});
