// Of a long value the recording holds the first part and the length. Where both are the same nobody knows whether the
// rest was, so compare has to say that it did not see it.
import assert from 'node:assert/strict';
import test from 'node:test';
import { desk } from './desk.js';
import { Site } from './shop.js';

test('compare says that only the first part of a value was compared', async (t) => {
  const { call, file } = desk(t);
  const [a, b] = ['a', 'b'].map((name) => {
    const site = new Site();
    const at = site.script('https://cdn.example/a.js', 'function look(){return 1}');
    site.read(at(1), 'HTMLCanvasElement', 'toDataURL', 'x'.repeat(300), {
      kind: 'string, first part of 900 characters',
    });
    return file(`${name}.c1rec`, site.end());
  });
  const { reads } = await call('compare', { a, b });
  assert.match(JSON.stringify(reads.other_values), /first part/);
});
