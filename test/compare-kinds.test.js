// compare has to tell two answers of another kind, also when nothing but the kind differs in the recording.
import assert from 'node:assert/strict';
import test from 'node:test';
import { desk } from './desk.js';
import { Site } from './shop.js';

const NONE = Buffer.alloc(0); // As the browser writes everything that is no text and no number
const CONTEXT = [NONE, 'object WebGLRenderingContext'];

for (const [name, one, other] of [
  ['an object and null', CONTEXT, [NONE, 'null']],
  ['an object and an error', CONTEXT, [NONE, 'threw']],
  ['two kinds of objects', CONTEXT, [NONE, 'object WebGL2RenderingContext']],
  ['null and undefined', [NONE, 'null'], [NONE, 'undefined']],
  ['false and the number 0', [0, 'boolean'], [0, undefined]],
  ['true and the number 1', [1, 'boolean'], [1, undefined]],
])
  test(`${name} are two answers`, async (t) => {
    const { call, file } = desk(t);
    const [a, b] = [one, other].map(([value, kind], n) => {
      const site = new Site();
      const at = site.script('https://cdn.example/a.js', 'function look(){return 1}');
      site.read(at(1), 'HTMLCanvasElement', 'getContext', value, { kind });
      return file(`${n}.c1rec`, site.end());
    });
    const { reads } = await call('compare', { a, b });
    assert.equal(reads.other_values.total, 1);
  });

const apart = async (t, ...answers) => {
  const { call, file } = desk(t);
  const [a, b] = answers.map(([value, kind], n) => {
    const site = new Site();
    const at = site.script('https://cdn.example/a.js', 'function look(){return 1}');
    return file(`${n}.c1rec`, site.read(at(1), 'HTMLCanvasElement', 'toDataURL', value, { kind }).end());
  });
  return (await call('compare', { a, b })).reads.other_values;
};
test('0 and -0 are two answers', async (t) => {
  const { total, items } = await apart(t, [0, undefined], [-0, undefined]);
  assert.equal(total, 1);
  assert.deepEqual(items[0].data.values, ['0', '-0']);
  assert.equal((await apart(t, ['x', 'string'], ['x', 'string'])).note, undefined);
});
for (const [length, name] of [
  [50, 'short'],
  [5000, 'long'],
])
  // prettier-ignore
  test(`two answers of which the same ${name} first part was kept are apart by their length`, async (t) => {
    const cut = (whole) => ['x'.repeat(length), `string, first part of ${whole} characters`];
    const { total, items } = await apart(t, cut(90_000), cut(90_001));
    assert.equal(total, 1);
    assert.match(items[0].data.values.join(), /90000 .*90001 /);
    const alike = await apart(t, cut(90_000), cut(90_000));
    assert.equal(alike.total, 0);
    assert.match(alike.note, /^Of 1 question .* first part and its length/);
  });

test('the same kind twice, and the same text or number, are one answer', async (t) => {
  const { call, file } = desk(t);
  for (const [value, kind] of [CONTEXT, [NONE, 'null'], [0, 'boolean'], [1, undefined], ['1', 'string']]) {
    const [a, b] = ['a', 'b'].map((name) => {
      const site = new Site();
      const at = site.script('https://cdn.example/a.js', 'function look(){return 1}');
      return file(`${name}.c1rec`, site.read(at(1), 'HTMLCanvasElement', 'getContext', value, { kind }).end());
    });
    const { reads } = await call('compare', { a, b });
    assert.equal(reads.other_values.total, 0, kind);
  }
});
