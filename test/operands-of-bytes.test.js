// A number in a program that is no byte but several: the handler reads them in a loop, puts them into a list and looks
// at them through another one. They stand in the program, so what C1 writes has the number and no loop.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { vmOf } from './analysis.js';
import { skip as noCore } from './built-core.js';
import { skip as noHook } from './hook.js';

const skip = noHook || noCore;
const LOOP = (bytes) => `for (let i = 0; i < ${bytes}; i++) b[i] = p[at++];`;
// What the handler does, and what the program holds for it
const HANDLERS = {
  'a list and another one on its buffer': [
    `const b = new Uint8Array(8); ${LOOP(8)} r[d] = new Float64Array(b.buffer)[0];`,
    new Uint8Array(new Float64Array([2.5]).buffer),
    /2\.5/,
  ],
  'both lists made before the loop': [
    `const f = new Float32Array(1), b = new Uint8Array(f.buffer); ${LOOP(4)} r[d] = f[0];`,
    new Uint8Array(new Float32Array([-0.75]).buffer),
    /0\.75/,
  ],
  'a question about the number': [
    `const b = new Uint8Array(4); ${LOOP(4)} if (new Int32Array(b.buffer)[0] > 1000) r[d] = 1001; else r[d] = 3;`,
    new Uint8Array(new Int32Array([70000]).buffer),
    /1001/,
  ],
  'a look in each round': [
    `const w = new Uint16Array(1), b = new Uint8Array(w.buffer); let s = 0;
     for (let i = 0; i < 2; i++) { b[i] = p[at++]; s = s * 7 + w[0]; } r[d] = s;`,
    [5, 1],
    /296/, // 5 * 7 + 261
  ],
  'a list written through both in each round': [
    `const w = new Uint16Array(1), b = new Uint8Array(w.buffer); let s = 0;
     for (let i = 0; i < 2; i++) { w[0] = 7 + i; b[1] = p[at++]; s = s * 7 + w[0]; } r[d] = s;`,
    [5, 1],
    /9273/, // (7 + 5 * 256) * 7 + 8 + 256
  ],
};
// r[2] = the number, then r[0] += r[2] and r[1]-- until r[1] is 0
const scriptOf = (body, bytes) => `(function (r) {
  const p = [1, 2, ${[...bytes]}, 2, 0, 2, 3, 1, 4, 1, ${2 + bytes.length}, 5, 0];
  const handlers = [
    ,
    () => { const d = p[at++]; ${body} },
    () => { const d = p[at++]; r[d] = r[d] + r[p[at++]]; },
    () => { r[p[at++]]--; },
    () => { const d = p[at++], to = p[at++]; if (r[d] > 0) at = to; },
    () => { done = true; out = r[p[at++]]; },
  ];
  let at = 0, done = false, out;
  while (!done) handlers[p[at++]]();
  return out;
})`;

for (const [name, [body, bytes, says]] of Object.entries(HANDLERS))
  test(name, { skip }, async () => {
    const source = `${scriptOf(body, bytes)}([6, 4, 0])`;
    const [records] = await traceOf(source);
    const found = await vmOf(records, { which: 1, runScript: resultOf });
    const { state, why } = found.reading;
    const text = found.script(1).source;
    const about = `${state}: ${why.join('; ')}\n${text}`;
    assert.equal(runInNewContext(text), runInNewContext(source), about);
    assert.match(state, /^(checked|fits|assumed)$/, about);
    assert.doesNotMatch(text, /Array\(/, about);
    if (says) assert.match(text, says, about);
  });

test('a number of the input in such a list is no number of the program', { skip }, async () => {
  const body = `const w = new Uint16Array(1), b = new Uint8Array(w.buffer); let s = 0;
    for (let i = 0; i < 2; i++) { w[0] = r[1] + i; w[0] = 7; b[1] = p[at++] + r[1]; s = s * 7 + w[0]; } r[d] = s;`;
  const source = `${scriptOf(body, [5, 1])}([6, 4, 0])`;
  const [records] = await traceOf(source);
  const found = await vmOf(records, { which: 1, runScript: resultOf });
  const text = found.script(1).source;
  let gave;
  try {
    gave = runInNewContext(text);
  } catch (e) {
    assert.ok(e.isStop, text); // C1 says that it does not know
    return;
  }
  assert.equal(gave, runInNewContext(source), text);
});
