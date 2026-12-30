// Forms of the language as instructions of a small VM, beside those of the map in bench/language: the decompiled
// program has to answer inputs that nobody recorded, whatever way the form is written in.
import assert from 'node:assert/strict';
import test from 'node:test';
import { isHere } from '../bench/language/build.js';
import { measure } from '../bench/language/measure.js';

const skip = !isHere && 'the build and its V8 test program are not here';
const LISTS = [[[5, 3, 9], 'l'], [[2, 8, 4], 'm'], [[6, 1], 'n'], [[4, 0, 3, 2], 'o']]; // prettier-ignore

/** Each of `forms` is [code, input that is recorded, that of the second recording, others…]. */
function exact(what, forms) {
  test(what, { skip }, async () => {
    const marks = await measure(forms.map(([code, ...inputs]) => ({ of: code, code, inputs })));
    for (const [code] of forms) {
      const { mark, why } = marks.get(code);
      assert.equal(mark, 'exact', `${code}: ${why}`);
    }
  });
}

exact('lists made of what is in others', [
  ['[...x]', ...LISTS],
  ['[[...x], y]', ...LISTS],
  ['[...x, 1, y]', ...LISTS],
]);
exact('arguments out of a list', [
  ['new Array(...x)', ...LISTS],
  ['new Array(y, ...x)', ...LISTS],
  ['new Array(...x, 1, y)', ...LISTS],
  ['[[y].concat(...x), y]', ...LISTS],
  ['[[y].concat(...x, 1), y]', ...LISTS],
]);
