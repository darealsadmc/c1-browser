// Programs that build a text letter by letter: in a new list that is joined, with +=, or out of numbers of letters. The
// text stands in the code as one, but only where nothing else can see it half done.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const letters = (text) => [text.length, ...[...text].map((c) => c.charCodeAt(0) ^ 90)];
const READ = 'String.fromCharCode(c[p++] ^ 90)';
const HANDLERS = `case 1: { const n = c[p++], t = []; for (let i = 0; i < n; i++) t.push(${READ}); r[c[p++]] = t.join(''); break; }
    case 2: { let n = c[p++], t = ''; while (n--) t += ${READ}; r[c[p++]] = t; break; }
    case 3: { const n = c[p++], t = []; for (let i = 0; i < n; i++) t.push(c[p++] ^ 90); r[c[p++]] = String.fromCharCode.apply(null, t); break; }
    case 4: { const n = c[p++], t = []; for (let i = 0; i < n; i++) t.push(${READ}); r[c[p++]] = t.join('-'); break; }
    case 5: r[c[p++]] = []; break;
    case 6: r[c[p++]].push(${READ}); break;
    case 7: r[c[p++]] = r[c[p++]].join(''); break;
    case 8: r[c[p++]] = ''; break;
    case 9: r[c[p++]] += ${READ}; break;
    case 10: r[c[p++]] += r[c[p++]]; break;
    case 11: r[c[p++]].push(r[c[p++]]); break;
    case 12: r[c[p++]] = r[c[p++]]; break;
    case 13: r[c[p++]] = r[c[p++]].length; break;
    case 14: o.t = ''; break;
    case 15: o.t += ${READ}; break;
    case 16: r[c[p++]] = o.t; break;
    case 17: o.t += r[c[p++]]; break;
    case 18: return r[c[p++]];`;
const MOVES = [12, 4, 0, 12, 3, 4, 12, 4, 3, 12, 3, 0, 12, 4, 0, 12, 3, 4]; // A VM of three steps is not looked for
const script = (program, x) => `(function (x) {
  const c = ${JSON.stringify([...MOVES, ...program, 18, 0])}, r = [x, 0, 0, 0, 0], o = {};
  let p = 0;
  while (true) switch (c[p++]) {
    ${HANDLERS}
  }
})(${JSON.stringify(x)})`;
const run = (source) => (0, eval)(source); // Our own code, see above
const INPUTS = ['k', '', 'a longer one', 7, -1.5, null];
const each = (text, letter) => [...text].flatMap((c) => letter(c.charCodeAt(0) ^ 90));

async function decompiled(program, seen = 'in') {
  const choice = await chooseVm((await traceOf(script(program, seen)))[0], resultOf);
  const { code, params } = decompile(choice.chosen.lifted, choice.chosen.explained);
  const vm = new Function('stopped', `return ${code}`)((why) => {
    throw new Error(`stopped: ${why}`);
  });
  const given = (x) => params.map(({ value }) => (value === seen ? x : value));
  return { state: readingOf(choice).state, code, gives: (x) => vm(...given(x)) };
}
async function isRight(program, as = 'checked') {
  const { state, code, gives } = await decompiled(program);
  assert.equal(state, as, code);
  for (const x of INPUTS) assert.equal(gives(x), run(script(program, x)), `${x}\n${code}`);
  return code;
}

const TOGETHER = {
  'a list that one instruction fills and joins': [[1, ...letters('hello you'), 1, 10, 0, 1], 'hello you'],
  '+= in one instruction': [[2, ...letters('hello you'), 1, 10, 0, 1], 'hello you'],
  'numbers of letters given with apply()': [[3, ...letters('hello you'), 1, 10, 0, 1], 'hello you'],
  'joined with something between': [[4, ...letters('hello'), 1, 10, 0, 1], 'h-e-l-l-o'],
  'an instruction for each letter': [[5, 1, ...each('hello', (n) => [6, 1, n]), 7, 2, 1, 10, 0, 2], 'hello'],
  '+= with an instruction for each letter': [[8, 1, ...each('hello', (n) => [9, 1, n]), 10, 0, 1], 'hello'],
  '+= on a field of an object': [[14, ...each('hello', (n) => [15, n]), 16, 1, 10, 0, 1], 'hello'],
  'two texts at the same time': [
    [8, 1, 5, 2, ...each('hello', (n) => [9, 1, n, 6, 2, n]), 7, 2, 2, 10, 0, 1, 10, 0, 2],
    'hellohello',
  ],
};
for (const [name, [program, text]] of Object.entries(TOGETHER))
  test(`a text stands in the code as one: ${name}`, { skip }, async () => {
    // That String is String in String.fromCharCode.apply() is taken for granted.
    const code = await isRight(program, /apply/.test(name) ? 'assumed' : 'checked');
    assert.ok(code.includes(JSON.stringify(text)), code);
    assert.doesNotMatch(code, /push|join|"h"/);
  });

const SEEN = {
  'a letter is the input': [5, 1, 6, 1, 57, 11, 1, 0, 6, 1, 56, 7, 0, 1],
  'the list has a second name': [5, 1, 12, 2, 1, 6, 1, 57, 6, 1, 56, 7, 3, 1, 6, 1, 55, 13, 4, 2, 10, 0, 3, 10, 0, 4],
  'its length is asked half way': [5, 1, 6, 1, 57, 13, 3, 1, 6, 1, 56, 7, 2, 1, 10, 0, 3, 10, 0, 2],
  'it is joined twice': [5, 1, 6, 1, 57, 7, 2, 1, 6, 1, 56, 7, 3, 1, 10, 0, 2, 10, 0, 3],
  'half of the text is read': [14, 15, 57, 16, 1, 15, 56, 16, 2, 10, 0, 1, 10, 0, 2],
  'an input stands in the text': [14, 15, 57, 17, 0, 15, 56, 15, 55, 16, 1, 10, 0, 1],
  'a list of a list': [5, 1, 6, 1, 57, 5, 2, 11, 2, 1, 6, 1, 56, 7, 3, 2, 10, 0, 3],
};
for (const [name, program] of Object.entries(SEEN))
  test(`what is seen half done stays right: ${name}`, { skip }, () => isRight(program));

test('a text with several lines stands in several lines', { skip }, async () => {
  const code = await isRight([14, 1, ...letters('one {\n  "two"\n}'), 1, 17, 1, 16, 2, 10, 0, 2]);
  assert.match(code, /"one \{\\n" \+\n +" {2}\\"two\\"\\n" \+\n +"\}"/);
});

// The interpreter gets a new handler out of a text, so the program only fills a list that it never reads.
const evaluating = (read) => `(function (x) {
  const code = 'H[7] = function () { r = Math.imul(r, 31) + 7 | 0; }';
  const c = [1, code.length, ...[...code].map((l) => l.charCodeAt(0) ^ 90), 7, 7, 7, 7, 7, 7, 7, 2], H = {};
  let p = 0, r = x, out;
  H[1] = function () { const n = c[p++], t = []; for (let i = 0; i < n; i++) t.push(${READ}); ${read} };
  H[2] = function () { out = r; };
  while (out === undefined) H[c[p++]]();
  return out;
})(5)`;
const codeOf = async (source) => {
  const { chosen } = await chooseVm((await traceOf(source))[0], resultOf);
  return decompile(chosen.lifted, chosen.explained).code;
};
test('a text that only becomes a handler is written as one', { skip }, async () => {
  const code = await codeOf(evaluating("eval(t.join(''));"));
  assert.ok(code.includes('"H[7] = function () { r = Math.imul(r, 31) + 7 | 0; }"'), code);
  assert.doesNotMatch(code, /push/);
});
test('a list that nothing reads is no text', { skip }, async () => {
  const code = await codeOf(evaluating('H[7] = function () { r = Math.imul(r, 31) + 7 | 0; };'));
  assert.doesNotMatch(code, /"H\[7\]/);
});

// Counted and not timed: how often anything is written as JSON says how many formulas were looked at.
async function lookedAt(times) {
  const program = Array.from({ length: times }, () => [1, ...letters('ab'), 1, 10, 0, 1]).flat();
  const { chosen } = await chooseVm((await traceOf(script(program, 'in')))[0], null);
  const { stringify } = JSON;
  let calls = 0;
  JSON.stringify = (...what) => {
    calls++;
    return stringify(...what);
  };
  try {
    decompile(chosen.lifted, chosen.explained);
  } finally {
    JSON.stringify = stringify;
  }
  return calls;
}
test('twice as many texts are no more than about twice the work', { skip }, async () => {
  const [some, twice] = [await lookedAt(40), await lookedAt(80)];
  assert.ok(twice < 2.6 * some, `${some} and ${twice}`);
});
