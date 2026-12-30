// Programs for a small VM that hand one value on in all the ways a script has for it, and then use it for something
// that an interpreter may only do with its own numbers. The value is an input, or a number of the program itself.

// What gives back `x`, and nothing else. `r` are the registers of the VM: r[4] holds x, and r[5] the number that it is
// as well.
export const PATHS = {
  'a register': 'x',
  'a variable of a closure': '(() => { var v = x; return (() => v)(); })()',
  'an argument of a function': '((q) => q)(x)',
  'the rest of the arguments': '((...q) => q[1])(0, x)',
  arguments: '(function () { return arguments[1]; })(0, x)',
  'arguments that are the parameters': '(function (q) { arguments[0] = x; return q; })(0)',
  'a parameter with a default': '((q = x) => q)()',
  'call()': '(function (q) { return q; }).call(null, x)',
  'apply() with a list': '(function (q, w) { return w; }).apply(null, [0, x])',
  'a bound function': '(function (q, w) { return w; }).bind(null, 0, x)()',
  'Reflect.apply()': 'Reflect.apply((q) => q, null, [x])',
  'a list that is turned round': '[x, 0, 0].reverse()[2]',
  'a list that is pushed along': '(() => { var l = [x]; l.unshift(0, 0); return l[2]; })()',
  'a list that loses its first': '(() => { var l = [0, x]; l.shift(); return l[0]; })()',
  'a list that is cut': '(() => { var l = [0, 0, x]; l.splice(0, 2); return l[0]; })()',
  'a list that is put into another': '(() => { var l = [0, 0]; l.splice(1, 0, x); return l[1]; })()',
  'a list that is sorted': '[x, 9, 1].sort()[1]',
  'a list that is copied within itself': '[0, 0, x].copyWithin(0, 2)[0]',
  'push() and pop()': '(() => { var l = [0]; l.push(x); return l.pop(); })()',
  'a list that is filled': '[0, 0].fill(x)[1]',
  'a copy of a list': '[0, x].slice(1)[0]',
  'two lists in one': '[0].concat([x])[1]',
  'a list that is spread': '[0, ...[x]][1]',
  'a list that is taken apart': '(() => { var [, q] = [0, x]; return q; })()',
  'an object that is taken apart': '(() => { var { q } = { q: x }; return q; })()',
  'an object that is spread': '({ ...{ q: x } }).q',
  'a prototype': '(() => { var b = {}, o = Object.create(b); b.q = x; return o.q; })()',
  'a prototype that comes later': '(() => { var o = {}; Object.setPrototypeOf(o, { q: x }); return o.q; })()',
  'the prototype of a class': '(() => { function C() {} var o = new C(); C.prototype.q = x; return o.q; })()',
  'a constructor': 'new (function C(q) { this.q = q; })(x).q',
  'a field of a class': 'new (class { q = x; })().q',
  'a getter': '({ get q() { return x; } }).q',
  'a setter': '(() => { var o = { set q(v) { this.w = v; } }; o.q = x; return o.w; })()',
  'defineProperty()': "Object.defineProperty({}, 'q', { value: x }).q",
  'a getter that is defined': "Object.defineProperty({}, 'q', { get: () => x }).q",
  'Object.assign()': 'Object.assign({ q: 0 }, { q: x }).q',
  'Object.assign() with the same value': '(() => { var o = { q: r[5] }; Object.assign(o, { q: x }); return o.q; })()',
  'the same value once more': '(() => { var o = { q: r[5] }; o.q = x; return o.q; })()',
  'the same value over all': '(() => { var l = [r[5], r[5]]; l.fill(x); return l[1]; })()',
  'the same value by Reflect': "(() => { var o = { q: r[5] }; Reflect.set(o, 'q', x); return o.q; })()",
  'the same value through a second name': '(() => { var o = { q: r[5] }, w = [o]; w[0].q = x; return o.q; })()',
  'the same value from a call back': '(() => { var o = { q: r[5] }; [x].forEach((v) => { o.q = v; }); return o.q; })()',
  'the same value into a list that moved': '(() => { var l = [0, r[5]]; l.shift(); l[0] = x; return l[0]; })()',
  'a call back of forEach()': '(() => { var q; [x].forEach((v) => { q = v; }); return q; })()',
  'a call back of map()': '[x].map((v) => v)[0]',
  'a call back of reduce()': '[0, x].reduce((a, b) => b)',
  'a call back of find()': '[0, x].find((v) => v)',
  'a call back of sort()': '(() => { var q = 0; [x, x].sort((a) => { q = a; return 0; }); return q; })()',
  'a call back of from()': 'Array.from({ length: 1 }, () => x)[0]',
  'a generator': '(function* () { yield x; })().next().value',
  'what a generator gets':
    '(() => { var g = (function* () { var q = yield 0; yield q; })(); g.next(); return g.next(x).value; })()',
  'a loop over values': '(() => { for (var v of [x]) return v; })()',
  'a Map': "new Map([['q', x]]).get('q')",
  'set() of a Map': "new Map().set('q', x).get('q')",
  'values of an object': 'Object.values({ q: x })[0]',
  'entries of an object': 'Object.entries({ q: x })[0][1]',
  JSON: 'JSON.parse(JSON.stringify([x]))[0]',
  'an error': '(() => { try { throw x; } catch (e) { return e; } })()',
  'an error with a property':
    "(() => { try { throw Object.assign(new Error('q'), { q: x }); } catch (e) { return e.q; } })()",
  'a finally': '(() => { try { return x; } finally { r[0] = 0; } })()',
  'a Proxy': 'new Proxy({}, { get: () => x }).q',
  'a Proxy around an object': 'new Proxy({ q: x }, {}).q',
  'a symbol as the name': '(() => { var s = Symbol(), o = {}; o[s] = x; return o[s]; })()',
  'a variable of the page': '(() => { globalThis.inputPath = x; return inputPath; })()',
  'a variable without a declaration': '(() => { inputPath2 = x; return globalThis.inputPath2; })()',
  'a direct eval': "(() => { var v = 0; eval('v = x'); return v; })()",
  'a variable that eval makes': "(() => { eval('var w = x'); return w; })()",
  'new Function()': "new Function('q', 'return q')(x)",
  with: '(() => { var o = { q: 0 }; with (o) { q = x; } return o.q; })()',
  'a choice': '(x || 0)',
  'a list in a list': '[[0], [[x]]][1][0][0]',
  'valueOf()': 'Object(x).valueOf()',
  'an iterator of its own':
    '(() => { var [q] = { [Symbol.iterator]: () => ({ next: () => ({ value: x, done: false }), return: () => ({}) }) }; return q; })()',
};

// The same in three instructions with others between them: `m` is a variable of the VM.
export const LONG_PATHS = {
  'a list that moves later': ['m = [x, 0]', 'm.reverse()', 'm[1]'],
  'a list that loses its first later': ['m = [0, x]', 'm.shift()', 'm[0]'],
  'a list that grows in front later': ['m = [x]', 'm.unshift(0)', 'm[1]'],
  'a list whose copy moves': ['m = [0, x]', 'm = m.slice().reverse()', 'm[0]'],
  'the registers themselves': ['r[0] = x', 'r.push(r.splice(0, 1)[0])', 'r.pop()'],
  'a prototype that is written later': ['m = Object.create(w)', 'w.q = x', 'm.q'],
  'a prototype that is changed later': ['m = {}', 'Object.setPrototypeOf(m, { q: x })', 'm.q'],
  'a prototype behind a deleted property': ['m = Object.create({ q: x }); m.q = r[5]', 'delete m.q', 'm.q'],
  'a call back that is kept': ['m = () => x', 'm = m.bind(null)', '[0].map(m)[0]'],
  'a call back that writes later': ['m = (v) => { w.q = v; }', '[x].forEach(m)', 'w.q'],
  'a getter that is asked later': ['m = { get q() { return w.q; } }', 'w.q = x', 'm.q'],
  'the same value written later': ['m = { q: r[5] }', 'm.q = x', 'm.q'],
  'the same value written by another name': ['m = { q: r[5] }; w.o = m', 'w.o.q = x', 'm.q'],
  'the same value written by a built-in function': ['m = [r[5]]', 'm.splice(0, 1, x)', 'm[0]'],
  'the same value by a kept call back': ['m = { q: r[5] }', '[x].map((v) => (m.q = v))', 'm.q'],
  'the same value in a moved list': ['m = [0, r[5]]; m.shift()', 'm.fill(x)', 'm[0]'],
  'a Map that is asked later': ['m = new Map()', "m.set('q', x)", "m.get('q')"],
  'a generator that waits': ['m = (function* () { yield 0; yield x; })()', 'm.next()', 'm.next().value'],
  'two views of one buffer': ['m = new Float64Array(1)', 'w.b = new Float64Array(m.buffer); w.b[0] = x', 'm[0]'],
};

// `r[2]` is the value, and the last instructions do this with it.
const ENDS = {
  counter: ['k = r[2]', 'k++'],
  program: ['P[1] = r[2]', ''],
  name: ['P[r[2]] = 3', ''],
};
const TABLE_ENDS = {
  'name of a handler': ['H[r[2] + 20] = H[3]', ''],
  'place in the table': ['Object.assign(H, { [r[2] + 20]: H[3] })', ''],
  'code of a handler': ["H[12] = new Function('return ' + r[2])", ''],
  'code from eval': ["H[12] = (0, eval)('(() => ' + r[2] + ')')", ''],
};
export const END_NAMES = [...Object.keys(ENDS), ...Object.keys(TABLE_ENDS)];

const ROUND = [1, 1, 3, 5, 3, 1, 3, 3, 8];
const ROUNDS = Array.from({ length: 10 }, () => ROUND).flat();

/**
 * `path`: of PATHS or LONG_PATHS. `end`: of END_NAMES. `isInput`: whether the value is an input, or a number of the
 * program, which is the same one.
 */
export function programOf(path, end, isInput) {
  const [first, second, third] = Array.isArray(path) ? path : ['', '', path];
  const [use, then] = ENDS[end] ?? TABLE_ENDS[end];
  const program = [...ROUNDS, 1, 5, 7, 4, 6, ...ROUND, 10, ...ROUND, 11, 7, 8, ...ROUNDS, 9];
  const work = {
    1: 'var a = P[i++]; r[a] = P[i++];',
    3: 'out = out ^ k;',
    4: `r[4] = ${isInput ? 'input[0]' : 'r[5]'};`,
    5: 'var c = P[i++]; r[c] = r[P[i++]];',
    6: `var x = r[4]; ${first};`,
    7: `${use};`,
    8: `${then};`,
    10: `var x = r[4]; ${second};`,
    11: `var x = r[4]; r[2] = ${third};`,
  };
  const start = 'var i = 0, k = 0, m, w = {}, out = 0, r = [0, 0, 0, 0, 0, 0];';
  const all = Object.entries(work);
  const machine =
    end in ENDS
      ? `for (;;) switch (P[i++]) { ${all.map(([n, code]) => `case ${n}: { ${code} break; }`).join('\n')}
         case 9: return out; }`
      : `var isOver = false, H = { ${all.map(([n, code]) => `${n}: function () { ${code} }`).join(',\n')},
         9: function () { isOver = true; } };
         while (!isOver) H[P[i++]]();
         return out;`;
  return `(function (input, P) { ${start}\n${machine} })([7, 8], [${program}]);`;
}
