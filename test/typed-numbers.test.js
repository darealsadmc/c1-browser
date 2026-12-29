// What is put into a typed array comes out as a number of its kind. A program that was recorded with a number that
// fitted has to do the same with one that does not, and with what is no number.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const text = (x) =>
  x === undefined || Object.is(x, -0) || Number.isNaN(x) ? (x === 0 ? '-0' : `${x}`) : JSON.stringify(x);
// Handler 4 puts the input into the first list, 5 copies it into the second one, and 6 takes it out again.
const script = (first, second, x) => `(function (x) {
  const c = [1, 7, 3, 1, 9, 4, 5, 6, 2], a = new ${first}(4), b = new ${second}(4);
  let p = 0, h = 77, r = 0;
  while (true) switch (c[p++]) {
    case 1: h = Math.imul(h, 31) + c[p++] | 0; break;
    case 2: return h + '|' + r;
    case 3: h = h * 3 | 0; break;
    case 4: a[1] = x; break;
    case 5: b[2] = a[1]; break;
    case 6: r = b[2]; break;
  }
})(${text(x)})`;
const VALUES = [30, 200, 255, 256, 777, -3, -129, 40000, 70000, 2 ** 31, 2 ** 32 + 5, 1.5, 254.5, -0.5, -0, NaN, '5', '1e3', 'a', '', true, null, undefined]; // prettier-ignore
const run = (source) => (0, eval)(source); // Our own code, see above
async function programOf(first, second, recorded) {
  const [records] = await traceOf(script(first, second, recorded));
  const choice = await chooseVm(records, resultOf);
  assert.match(readingOf(choice).state, /^(checked|fits)$/, readingOf(choice).why.join());
  const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
  const at = params.findIndex(({ value }) => value === recorded);
  const program = run(`(${code})`);
  return { code, gives: (x) => program(...params.map(({ value }, n) => (n === at ? x : value))) };
}

const KINDS = ['Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array', 'Float32Array', 'Float64Array']; // prettier-ignore
const PAIRS = KINDS.flatMap((kind, n) => [[kind, kind], [kind, KINDS[(n + 4) % KINDS.length]]]); // prettier-ignore
for (const [kind, other] of PAIRS) {
  test(`a value that is put into a ${kind} and then into a ${other} is converted`, { skip }, async () => {
    const { code, gives } = await programOf(kind, other, 30);
    for (const x of VALUES) {
      const [said, expected] = [gives(x), run(script(kind, other, x))];
      // The program takes undefined for the recorded input, which its heading names.
      if (x !== undefined) assert.equal(said, expected, `with ${text(x)}\n${code}`);
    }
  });
}

test('what already is of the kind is not converted again', { skip }, async () => {
  for (const second of ['Uint8Array', 'Uint16Array', 'Int32Array', 'Uint8ClampedArray']) {
    const { code } = await programOf('Uint8Array', second, 30);
    assert.equal(code.match(/& 255/g)?.length, 1, code);
    assert.doesNotMatch(code, /65535|\| 0\b.*\| 0\b.*& 255 \| 0|Clamped.*Clamped/, code);
  }
});
