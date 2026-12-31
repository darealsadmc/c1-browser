// Obfuscators give each function a decoder of its own for its texts. One of them is used often and says what it is; the
// others give a text or two, and each has a loop with a `switch` that looks like an interpreter and runs longer than
// the VM. Whatever makes the text of the bytes, a VM behind them is read.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { decodersOf } from '../src/decoders.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';
import { KINDS, read, runs } from './one-instruction.js';

const LATER = 'comes with the V8 test program of build 53'; // Today's has no TextDecoder
// What makes a text of a list of bytes: beside all decoders, and in each of them.
const WAYS = {
  'TextDecoder in a function for all': {
    beside: 'const D = TextDecoder; const textOf = (bytes) => new D().decode(new Uint8Array(bytes));',
    make: 'textOf(out)',
    todo: LATER,
  },
  'TextDecoder in each': { beside: '', make: "new TextDecoder('utf-8').decode(Uint8Array.from(out))", todo: LATER },
  'letters in a function for all': {
    beside: 'const textOf = (bytes) => String.fromCharCode(...bytes);',
    make: 'textOf(out)',
  },
  'letters in each': { beside: '', make: "out.map((c) => String.fromCharCode(c)).join('')" },
};
const hidden = (words, key) =>
  JSON.stringify(words.map((word) => Array.from(word, (c) => c.charCodeAt(0) ^ key).join(' ')));
// The steps of a decoder in an order that its own numbers give, as after flattening. `other`: written another way.
const decoder = (n, words, make, other = '') => `
  const T${n} = ${hidden(words, n + 9)};
  const d${n} = (at) => {
    let state = 2, i, out, list; ${other}
    for (;;) switch (state) {
      case 0: if (i >= list.length) { state = 4; break; } state = 3; break;
      case 1: i++; state = 0; break;
      case 2: list = T${n}[at].split(' '); out = []; i = 0; state = 0; break;
      case 3: out.push(list[i] ^ ${n + 9}); state = 1; break;
      case 4: return ${make};
    }
  };`;
const OFTEN = ['charCodeAt', 'fromCharCode', 'multiply', 'prototype', 'constructor', 'toString', 'parameters', 'push'];
const SELDOM = [['imul'], ['at', 'arguments'], ['constructor'], ['name', 'the end of all']];
// An instruction that asks four decoders, each for its own names.
const BODY = 'r[t] = globalThis[x[d3(0)][d4(0)] && "Math"][d1(0)](x[d2(0)](y) ^ 21, 3);';
const disguise = ({ beside, make }, isOther) => {
  const calls = SELDOM.flatMap((words, n) => words.map((_, at) => `seen.add(d${n + 1}(${at}));`));
  const own = SELDOM.map((words, n) => decoder(n + 1, words, make, isOther ? `let more = ${n}; more++;` : ''));
  const often = [...OFTEN, ...OFTEN, ...OFTEN].map((_, at) => `seen.add(d0(${at % OFTEN.length}));`);
  return [beside, 'const seen = new Set();', decoder(0, OFTEN, make), ...own, ...often, ...calls].join('\n');
};
const VMS = {
  ...KINDS,
  questions: (body, own) => `(function (a, b, d) {
  const c = [1, 3, 0, 1, 1, 4, 0, 2, 2, 5, 3, 4, 1, 6, 0, 2, 2, 5, 5, 6, 3, 5], r = [a, b, d]; let p = 0; ${own}
  while (true) {
    const o = c[p++];
    if (o === 3) return r[c[p++]];
    const t = c[p++], x = r[c[p++]], y = r[c[p++]];
    if (o === 1) { ${body} } else if (o === 2) r[t] = String(x) + '|' + String(y);
  }
})`,
};
const RECORDED = [[31, 12, 55, 8], 1, 2];
const OTHERS = [
  [[4, 9, 17, 40], 3, 0],
  [[100, 7, 1, 60], 2, 3],
];
const direct = (source, inputs) => vm.runInNewContext(`${source}(...${JSON.stringify(inputs)})`, { TextDecoder });

for (const [what, way] of Object.entries(WAYS))
  for (const [kind, make] of Object.entries(VMS))
    test(`a VM behind decoders that hardly run is read: ${what}, ${kind}`, { skip, todo: way.todo }, async () => {
      for (const isOther of [false, true]) {
        // Each written another way: then only the function for all says that they belong together.
        if (isOther && !way.beside) continue;
        const source = make(BODY, disguise(way, isOther));
        const found = await read(source, RECORDED);
        assert.equal(found.state, 'checked', String(found.why));
        assert.doesNotMatch(found.made.code, /state|split/);
        for (const inputs of OTHERS) assert.equal(runs(found, inputs, RECORDED), direct(source, inputs));
      }
    });

test('a function of the page that makes a text is no decoder because it is called seldom', { skip }, async () => {
  const page = `const greet = (name) => 'Hello ' + textOf([name.length]);
    const again = (text) => { let s = ''; for (const c of text) s = c + s; return s; };
    greet('Ann'); again('level'); again('Ann'); textOf([1]);`;
  const [records] = await traceOf(`${disguise(WAYS['letters in a function for all'])}\n${page}`);
  const { tables } = decodersOf(records);
  // `greet` uses the function for all as well, but so does the page itself.
  assert.deepEqual([...tables.values()].map(({ name }) => name).sort(), ['d0', 'd1', 'd2', 'd3', 'd4']);
});
