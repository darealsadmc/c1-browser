// Operands that a handler decodes itself, byte by byte: a number of several bytes, or a text that lies encrypted in a
// table of the interpreter, with its key in the program. In the code they are that number and that text.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import vm from 'node:vm';
import { chooseVm, readingOf } from '../src/candidates.js';
import { decompile } from '../src/decompile.js';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { skip } from './hook.js';

const KEY = 'k7Qz';
const codesOf = (t) => [...t].map((c) => c.charCodeAt(0));
const TABLE = ['sum: ', ' and '].map((t) =>
  String.fromCharCode(...codesOf(t).map((c, n) => c ^ KEY.charCodeAt(n % KEY.length))),
);
const bytes = (n) => [0, 8, 16, 24].map((k) => (n >>> k) & 255);
const [TEXT, NUMBER, PLACE] = [(n) => [0, ...bytes(n), ...codesOf(KEY)], (n) => [1, ...bytes(n)], (r) => [2, r]];
// 1 push, 2 add, 3 multiply, 4 put into a register, 5 end:  r1 = x * 70000; return 'sum: ' + r1 + ' and ' + y * 3
const PROGRAM = [
  ...[1, ...PLACE(0), 1, ...NUMBER(70000), 3, 4, 2, 1, ...TEXT(0), 1, ...PLACE(2), 2, 1, ...TEXT(1), 2],
  ...[1, ...PLACE(1), 1, ...NUMBER(3), 3, 2, 5],
];
const PARTS = {
  bytes: 'function bytes() { const l = []; for (let i = 0; i < 4; i++) l.push(C[p++]); return l; }',
  number: 'function number(l) { let v = 0; for (let i = l.length - 1; i >= 0; i--) v = v * 256 + l[i]; return v; }',
  text: "function text(l) { let v = ''; for (let i = 0; i < l.length; i++) v += String.fromCharCode(l[i]); return v; }",
  xor: `function xor(t, k) { let r = ''; for (let i = 0; i < t.length; i++) r += String.fromCharCode(t.charCodeAt(i) ^ k.charCodeAt(i % k.length));
    return r; }`,
  push: 's.push(v);',
  pop: 's.pop()',
  table: `const K = ${JSON.stringify(TABLE)};`,
};
const script = (own = {}) => {
  const { push, pop, table, ...functions } = { ...PARTS, ...own };
  const two = (sum) => `function () { const b = ${pop}, a = ${pop}, v = a ${sum} b; ${push} }`;
  return `(function (x, y) {
  const C = [${PROGRAM}], s = [], r = [x, y]; let p = 0, out; ${table}
  ${Object.values(functions).join('\n  ')}
  function get() {
    switch (C[p++]) {
      case 0: { const n = number(bytes()); return xor(K[n], text(bytes())); }
      case 1: return number(bytes());
      default: return r[C[p++]];
    }
  }
  const H = [, function () { const v = get(); ${push} }, ${two('+')}, ${two('*')},
    function () { r[C[p++]] = ${pop}; }, function () { out = [${pop}]; }];
  while (!out) H[C[p++]]();
  return out[0];
})`;
};
const FORMS = {
  'lists of bytes that grow': {},
  'bytes put behind the end of a list': {
    bytes:
      'function bytes() { const l = []; for (let i = 0; i < 4; i++) { const b = C[p++]; l[l.length] = b; } return l; }',
    push: 's[s.length] = v;',
  },
  'a number of shifted bytes': {
    number: 'function number(l) { let v = 0; for (let i = 0; i < 4; i++) v |= l[i] << 8 * i; return v; }',
  },
  'a text without a loop': { text: 'function text(l) { return String.fromCharCode.apply(null, l); }' },
  'letters that are counted down': {
    xor: `function xor(t, k) { let r = ''; let i = t.length; do { i--; r = String.fromCharCode(t.charCodeAt(i) ^ k.charCodeAt(i % k.length)) + r; } while (i);
      return r; }`,
  },
  // Behind the first of them the list has another length
  'pushes of several values': { push: 's.push(v, 0, 7);', pop: '(s.length -= 2, s.pop())' },
  'several values behind the end': {
    push: 's[s.length] = v; s[s.length] = 0;',
    pop: '(s.length--, s.pop())',
  },
};
const INPUTS = [[0, 0], [1, -3], [12, 0.5], [-7, 1e6]]; // prettier-ignore
const read = async (source) => {
  const [records] = await traceOf(`${source}(12, 5)`);
  const choice = await chooseVm(records, resultOf);
  assert.ok(choice.chosen, JSON.stringify(readingOf(choice)));
  return { reading: readingOf(choice), ...decompile(choice.chosen.lifted, choice.chosen.explained) };
};
for (const [name, form] of Object.entries(FORMS))
  test(`what a handler decodes is a constant: ${name}`, { skip }, async () => {
    const source = script(form);
    const { reading, code } = await read(source);
    assert.equal(reading.state, 'checked', `${reading.why} ${reading.assumed}\n${code}`);
    assert.match(code, /70000/);
    assert.match(code, /"sum: "/);
    assert.match(code, /" and "/);
    assert.doesNotMatch(code, /while|fromCharCode|unexplained/);
    const [program, own] = [vm.runInNewContext(`(${code})`), vm.runInNewContext(source)];
    // A stack that is written behind its end stays a list, which the program is given
    const given = () => (code.startsWith('function vm(mem,') ? [[]] : []);
    for (const input of INPUTS) assert.equal(program(...given(), ...input), own(...input), `${input}\n${code}`);
  });

test('a table that the caller gives is no constant', { skip }, async () => {
  const source = script({ table: '' }).replace('(x, y)', '(x, y, K)');
  const [records] = await traceOf(`${source}(12, 5, ${JSON.stringify(TABLE)})`);
  const choice = await chooseVm(records, resultOf);
  const { code } = decompile(choice.chosen.lifted, choice.chosen.explained);
  assert.doesNotMatch(code, /"sum: "/, 'another table gives another text');
  assert.match(code, /fromCharCode/);
});

// Each changes K as x says, before r = r * 31 + K[1] * 3 + K[2]
const CHANGES = {
  'deleted from': 'delete K[x % 4];',
  'turned around': 'if (x % 2) K.reverse();',
  'filled with an input': 'K.fill(x);',
  'written to under another name': 'const L = K; L[x % 4] = 9;',
  'written to by a function that gets it': 'put(K, x % 4);',
};
for (const [name, change] of Object.entries(CHANGES))
  test(`a table that the code spells out is no constant when it is ${name}`, { skip }, async () => {
    const source = `(function (x) { const C = [1, 7, 5, 3, 1, 9, 6, 2, 3, 1, 5, 5, 8, 6, 4], K = [4, 8, 15, 16];
      function put(list, n) { list[n] = 9; }
      let p = 0, r = 77, out;
      const H = [, function () { r = Math.imul(r, 31) + C[p++] | 0; }, function () { ${change} },
        function () { r = Math.imul(r, 31) + (K[1] | 0) * 3 + (K[2] | 0) | 0; }, function () { out = [r]; },
        function () { r ^= C[p++]; }, function () { r = r * 3 | 0; }];
      while (!out) H[C[p++]]();
      return out[0]; })`;
    const [records] = await traceOf(`${source}(3)`);
    const choice = await chooseVm(records, resultOf);
    assert.ok(choice.chosen, JSON.stringify(readingOf(choice)));
    const { code } = decompile(choice.chosen.lifted, choice.chosen.explained);
    assert.notEqual(readingOf(choice).state, 'differs', code);
    // 31 * 8 or 8 * 3 worked out would stand there as a number: what is read of K has to stay a read.
    assert.match(code, /\[1\]/, code);
    assert.match(code, /\[2\]/, code);
  });

test('a loop of the program stays one, though it takes nothing from outside', { skip }, async () => {
  // r = 1; do r = r * 3 + n | 0; while (--n); return r ^ x      with n = 6
  const source = `(function (x) { const C = [1, 2, 3, 0], r = [1, 6]; let p = 0, out;
    const H = [, function () { r[0] = r[0] * 3 + r[1] | 0; }, function () { r[1]--; if (r[1]) p = 0; }, function () { out = [r[0] ^ x]; }];
    while (!out) H[C[p++]]();
    return out[0]; })`;
  const [records] = await traceOf(`${source}(9)`);
  const { chosen } = await chooseVm(records, resultOf);
  assert.match(decompile(chosen.lifted, chosen.explained).code, /while/);
});

// How a handler is picked
const PICKS = {
  'a list of functions': (all) => `const H = [${all.map((b) => `() => { ${b} }`)}]; while (!out) H[C[p++]]();`,
  'a switch': (all) => `while (!out) switch (C[p++]) { ${all.map((b, n) => `case ${n}: { ${b} break; }`).join(' ')} }`,
  questions: (all) =>
    `while (!out) { const op = C[p++]; ${all.map((b, n) => `if (op === ${n}) { ${b} }`).join(' else ')} }`,
};
const [TEXTS, CODE] = [JSON.stringify(TABLE), JSON.stringify(PROGRAM)];
// Runs PROGRAM with the texts and the code that lie in `texts` and `code`
const runOf = (pick, texts, code) => {
  const { push: _, pop: __, table: ___, ...functions } = PARTS;
  const two = (sum) => `const b = s.pop(), a = s.pop(); s.push(a ${sum} b);`;
  return `const C = ${code}, s = [], r = [x, y]; let p = 0, out;
    ${Object.values(functions).join('\n    ')}
    function get() {
      switch (C[p++]) {
        case 0: { const n = number(bytes()); return xor(${texts}[n], text(bytes())); }
        case 1: return number(bytes());
        default: return r[C[p++]];
      }
    }
    ${pick(['', 's.push(get());', two('+'), two('*'), 'r[C[p++]] = s.pop();', 'out = [s.pop()];'])}
    return out[0];`;
};
const machine = (pick, takes, sets, texts, code) =>
  `class VM { constructor(${takes}) { ${sets} } run(x, y) { const me = this; ${runOf(pick, texts, code)} } }`;
const WAYS = {
  'a constructor': (pick) =>
    `${machine(pick, 'K, C', 'this.K = K; this.C = C;', 'me.K', 'me.C')} const m = new VM(${TEXTS}, ${CODE}); m.run`,
  'a constructor that copies it': (pick) =>
    `${machine(pick, 'K, C', 'this.K = K.slice(); this.C = [...C];', 'me.K', 'me.C')}
    const m = new VM(${TEXTS}, ${CODE}); m.run`,
  'an object with settings': (pick) =>
    `${machine(pick, 'o', 'this.o = o;', 'me.o.texts', 'me.o.code')}
    const m = new VM({ texts: ${TEXTS}, code: ${CODE} }); m.run`,
  'a function that makes the machine': (pick) =>
    `const make = (K, code) => (x, y) => { ${runOf(pick, 'K', 'code')} }; const run = make(${TEXTS}, ${CODE}); run`,
};
for (const [way, of] of Object.entries(WAYS))
  for (const [kind, pick] of Object.entries(PICKS))
    test(`a table of the script that comes in through ${way} is a constant: ${kind}`, { skip }, async () => {
      const source = of(pick);
      const { reading, code } = await read(source);
      assert.equal(reading.state, 'checked', `${reading.why}\n${code}`);
      assert.match(code, /"sum: "/);
      assert.match(code, /" and "/);
      assert.doesNotMatch(code, /while|fromCharCode/);
      const at = source.lastIndexOf(' ');
      const own = vm.runInNewContext(`${source.slice(0, at)} (x, y) => ${source.slice(at)}(x, y)`);
      const program = vm.runInNewContext(`(${code})`);
      for (const input of INPUTS) assert.equal(program(...input), own(...input), `${input}\n${code}`);
    });

// r = r * 31 + K[1] * 3 + K[2] with a K that is what the machine works on, or that is not always the same
const works = (pick) => `class VM {
  constructor(K) { this.K = K; this.C = [1, 7, 5, 3, 1, 9, 2, 1, 5, 5, 8, 3]; }
  run(x) {
    const me = this, C = me.C, K = me.K; let p = 0, r = 77, out;
    ${pick([
      '',
      'r = Math.imul(r, 31) + C[p++] | 0;',
      'r = Math.imul(r, 31) + (K[1] | 0) * 3 + (K[2] | 0) | 0;',
      'out = [r ^ (x | 0)];',
      '',
      'r ^= C[p++];',
    ])}
    return out[0];
  }
}`;
const GIVEN = {
  'all that the machine got': 'new VM([4, 8, 15]).run()',
  'all that it got, and its method calls another one':
    'class W extends VM { go() { return this.exec(0); } exec(n) { return this.run(n); } } new W([4, 8, 15]).go()',
  'in the machine that a function gets': 'function start(m, x) { return m.run(x); } start(new VM([4, 8, 15]), 3)',
  'in settings that the method gets':
    'class W extends VM { go(o) { this.K = o.args; return this.run(o.x); } } new W().go({ args: [4, 8, 15], x: 3 })',
  'copied from a list of the caller': 'const f = (list, x) => { return new VM([...list]).run(x); }; f([4, 8, 15], 3)',
  'cut from a list of the caller': 'const f = (list, x) => { return new VM(list.slice()).run(x); }; f([4, 8, 15], 3)',
};
for (const [where, call] of Object.entries(GIVEN))
  for (const [kind, pick] of Object.entries(PICKS))
    test(`a list that is an input stays one, ${where}: ${kind}`, { skip }, async () => {
      const [records] = await traceOf(`${works(pick)} ${call}`);
      const choice = await chooseVm(records, resultOf);
      const { code } = decompile(choice.chosen.lifted, choice.chosen.explained);
      assert.equal(readingOf(choice).state, 'checked', code);
      assert.match(code, /= 8, \w+ = 15/, 'both entries are parameters');
    });

test('an entry that is not always the same stays an input beside those that the code says', { skip }, async () => {
  const call = 'const T = [4, 8, 15], m = new VM(T); T[1] = Math.random(); m.run(3)';
  const [records] = await traceOf(`${works(PICKS['a switch'])} ${call}`);
  const { chosen } = await chooseVm(records, resultOf);
  assert.match(decompile(chosen.lifted, chosen.explained).code, /function vm\(\w+ = 0\.\d+/);
});

// Which of several lists the machine is made with hangs on something that came in. All of them stand in the code.
const LISTS = `const T = [[4, 8, 15], [1, 2, 3]], N = { a: [4, 8, 15], b: [1, 2, 3] }, S = [{ k: [4, 8, 15] }, { k: [1, 2, 3] }];
  function pick(n) { return n > 1 ? T[1] : T[0]; }
  function find(n) { return T[n]; }`;
const PICKED = {
  'by ?:': 'function f(n, x) { return new VM(n > 1 ? [1, 2, 3] : [4, 8, 15]).run(x); } f(0, 3)',
  'by if': 'function f(n, x) { let l = [4, 8, 15]; if (n > 1) l = [1, 2, 3]; return new VM(l).run(x); } f(0, 3)',
  'out of a list': 'function f(n, x) { return new VM(T[n]).run(x); } f(0, 3)',
  'by its name': 'function f(n, x) { return new VM(N[n]).run(x); } f("a", 3)',
  'by a function': 'function f(n, x) { return new VM(pick(n)).run(x); } f(0, 3)',
  'by a function, out of a list': 'function f(n, x) { return new VM(find(n)).run(x); } f(0, 3)',
  'with the settings that it is in': 'function f(n, x) { return new VM(S[n].k).run(x); } f(0, 3)',
  'and copied': 'function f(n, x) { return new VM([...T[n]]).run(x); } f(0, 3)',
};
const readOf = async (script) => {
  const [records] = await traceOf(script);
  const choice = await chooseVm(records, resultOf);
  return { ...readingOf(choice), code: decompile(choice.chosen.lifted, choice.chosen.explained).code };
};
for (const [how, call] of Object.entries(PICKED))
  for (const [kind, pick] of Object.entries(PICKS))
    test(`a list that an input picks is no constant, ${how}: ${kind}`, { skip }, async () => {
      const { state, why, code } = await readOf(`${works(pick)} ${LISTS} ${call}`);
      assert.match(code, /= 8, \w+ = 15/, 'both entries are parameters');
      assert.equal(state, 'checked', `${why}\n${code}`);
      // The program with the entries of the other list, and the script that works on that one
      const program = vm.runInNewContext(`(${code})`);
      const own = vm.runInNewContext(`${works(pick)} (list, x) => new VM(list).run(x)`);
      const lists = [[4, 8, 15], [1, 2, 3]]; // prettier-ignore
      for (const [a, b, c] of lists) assert.equal(program(b, c, 77, 6), own([a, b, c], 6), code);
    });

// Here the machine is there before anything is called, and the script says nothing of what the clock does.
const BY_CLOCK = {
  'out of a list': 'T[Date.now() % 1]',
  'and copied': '[...T[Math.floor(Math.random())]]',
  'by ?:': 'Date.now() > 5 ? T[0] : T[1]',
  'by a function': '(() => { if (Date.now() > 5) return T[0]; return T[1]; })()',
  'with the settings that it is in': 'S[Date.now() % 1].k',
};
const made = (pick, which) => `${works(pick)} ${LISTS} const m = new VM(${which}); m.run(3)`;
for (const [how, which] of Object.entries(BY_CLOCK))
  for (const [kind, pick] of Object.entries(PICKS))
    test(`a list that the clock picks is no constant, ${how}: ${kind}`, { skip }, async () => {
      const { state, code } = await readOf(made(pick, which));
      assert.match(code, /= 8, \w+ = 15/);
      assert.match(state, /^(checked|fits)$/, code);
    });
for (const which of ['T[0]', 'S[0].k', '[...T[0]]'])
  for (const [kind, pick] of Object.entries(PICKS))
    test(`a list that nothing picks is one, ${which}: ${kind}`, { skip }, async () => {
      const { state, code } = await readOf(made(pick, which));
      assert.equal(state, 'checked');
      assert.match(code, /39/, '8 * 3 + 15');
    });

test(
  'an input that decides about the result and that the program does not have is a difference',
  { skip },
  async () => {
    // Each way has a call of its own, so nothing meets again before the machine runs.
    const call = `function f(n, x) { if (n > 1) return new VM([1, 2, 3]).run(x); return new VM([4, 8, 15]).run(x) + n; }
    f(0, 3)`;
    const { state } = await readOf(`${works(PICKS['a switch'])} ${call}`);
    assert.equal(state, 'differs');
  },
);
