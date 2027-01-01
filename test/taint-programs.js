// Random programs whose answers can be tested without another opinion: each reads some numbers, calculates without a
// decision that hangs on one of them, and hands texts out. A reading that src/taint.js does not name for a letter must
// not change that letter, and that is tried by running the program again with another number, see untrue().
import { follow } from '../src/taint.js';
import { run } from './hook.js';

/** Random numbers that are the same for the same seed: from 0 up to `below`. */
export function dice(seed) {
  let state = seed >>> 0;
  return (below) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

const LETTERS = ['a', 'xyz', '-', '%', 'é', '€', '😀', '"', '\\', ' q ', '0', 'Zz', 'a,b', '1.5', '\n'];
// Always as many letters
const TEXTS = [
  '`${1e8 + ((Math.random() * 9e8) | 0)}`',
  '(0x1000000 + ((Math.random() * 0xf000000) | 0)).toString(16)',
  '(6e7 + ((Math.random() * 2e9) | 0)).toString(36)',
];
const PATTERNS = ['/[a-f]/g', '/\\d+/g', '/\\d/', '/(\\d)(\\w)/g', '/[^a-z]/gi', '/$/', '/x*/g', '/\\W+/g'];
// Stands around each value that is a text, a list or an object. For untrue() it becomes a call that notes its shape.
const [OPEN, CLOSE] = ['/*<*/', '/*>*/'];
const WHAT = ['n', 's', 'l', 't', 'o', 'b', 'w', 'm', 'd', 'u', 'a', 'e'];

// n number, s text, l list of numbers, t list of texts, o object { p, q, r: [..] }, b bytes, w Uint16Array, m Map,
// d DataView with 16 bytes, u Set, a list of such objects, e object { a, b } with two of them
class Program {
  #lines = [];
  #vars = Object.fromEntries(WHAT.map((kind) => [kind, []]));
  #count = 0;
  constructor(roll, only) {
    this.roll = roll;
    this.only = only;
  }
  one = (list) => list[this.roll(list.length)];
  small = (below = 5) => String(this.roll(below));
  name = () => `v${this.#count++}`;
  line = (text) => this.#lines.push(text);
  var(kind, text) {
    const name = this.name();
    this.line(`${this.one(['let', 'var'])} ${name} = ${text};`);
    this.#vars[kind].push(name);
    return name;
  }
  has = (kind) => this.#vars[kind].length > 0;
  old = (kind) => this.one(this.#vars[kind].slice(-6));
  text = () => JSON.stringify(this.one(LETTERS));
  // A value of a kind: mostly one that is there, sometimes a new one.
  get(kind, depth = 0) {
    if (this.has(kind) && (depth > 2 || this.roll(3))) return this.old(kind);
    if (depth > 2) return { n: this.small(300), s: this.text(), l: '[1, 2]', t: `['u', 'v']`, o: `{ p: 1, q: 'k', r: [3] }`, b: 'new Uint8Array([7, 8, 9])', w: 'new Uint16Array(3)', m: `new Map([['k', 5]])`, d: 'new DataView(new ArrayBuffer(16))', u: `new Set(['u', 3])`, a: `[{ p: 1, q: 'k', r: [3] }, { p: 2, q: 'l', r: [4] }]`, e: `{ a: { p: 1, q: 'k', r: [3] }, b: { p: 2, q: 'l', r: [4] } }` }[kind]; // prettier-ignore
    return this.make(kind, depth + 1);
  }
  make(kind, depth) {
    const text = this.one(MAKES[kind])((k) => this.get(k, depth), this);
    return kind === 'n' ? text : `${OPEN}${text}${CLOSE}`;
  }
  code(inputs, size) {
    // One in three waits for promises. These are lines of their own: no `await` can stand in a callback.
    const isAsync = this.roll(3) === 0;
    for (let n = 0; n < inputs; n++) {
      const raw = 'Math.random()';
      if (this.roll(3)) this.var('n', `Math.floor(${raw} * ${this.one([10, 256, 1000, 70000])})`);
      else this.var('s', this.one(TEXTS));
    }
    for (const kind of WHAT) this.var(kind, this.get(kind, 1));
    for (let n = 0; n < size; n++) {
      if (this.roll(2)) {
        const kind = this.one(WHAT);
        this.var(kind, this.make(kind, 1));
      } else this.one(isAsync && this.roll(2) ? WAITS : STEPS)(this);
    }
    for (let n = 0; n < 3; n++) this.line(`out(${this.one(OUTS)((k) => this.old(k), this)});`);
    return this.#lines.join('\n');
  }
}

const OUTS = [
  (g) => g('s'),
  (g) => g('s'),
  (g) => `${g('s')} + ${g('n')}`,
  (g) => `${g('l')}.join()`,
  (g) => `${g('t')}.join('|')`,
  (g) => `JSON.stringify(${g('o')})`,
  (g) => `JSON.stringify([${g('o')}, ${g('l')}, ${g('t')}])`,
  (g) => `String.fromCharCode(...${g('b')})`,
  (g) => `[...${g('w')}].join('.')`,
  (g) => `Array.from(${g('m')}, ([k, v]) => k + '=' + v).join('&')`,
  (g) => `[...${g('m')}.values()].join('&')`,
  (g) => `${g('b')}.join()`,
  (g) => `[...${g('u')}].join('/')`,
  (g) => `new Uint8Array(${g('d')}.buffer).join(' ')`,
  (g) => `JSON.stringify(${g('a')})`,
  (g) => `JSON.stringify(${g('e')})`,
];

const ENDS = [
  '.length',
  '[0]',
  '.at(-1)',
  '.slice(-1)[0]',
  '.reverse()[0]',
  '.slice().length',
  '.map((x) => x + 1).length',
  '.reduce((a, b) => (a * 31 + b) | 0, 7)',
];
const MAKES = {
  n: [
    (g, p) => `(${g('n')} ${p.one(['+', '-', '^', '&', '|'])} ${g('n')})`,
    (g, p) => `(${g('n')} ${p.one(['+', '*', '^', '>>>', '<<', '%'])} ${1 + p.roll(9)})`,
    (g) => `Math.imul(${g('n')}, ${g('n')})`,
    (g, p) => `Math.${p.one(['max', 'min'])}(${g('n')}, ${g('n')})`,
    (g) => `${g('s')}.length`,
    (g, p) => `(${g('s')}.charCodeAt(${p.small()}) | 0)`,
    (g) => `(${g('s')}.charCodeAt(${g('n')}) | 0)`,
    (g, p) => `(${g('l')}[${p.small()}] | 0)`,
    (g) => `(${g('l')}[(${g('n')} >>> 0) % 3] | 0)`,
    (g, p) => `(${g('l')}.at(${p.one([0, 1, -1, -2])}) | 0)`,
    (g) => `${g('l')}.length`,
    // A reading says where the list ends. What only asks whether an entry is there is a decision, and is not here.
    (g, p) => `(${g(p.one(['l', 'b']))}.slice(0, 1 + (${g('n')} & 1))${p.one(ENDS)} | 0)`,
    (g) => `${g('l')}.reduce((a, b) => (a * 31 + b) | 0, 7)`,
    (g) => `(${g('l')}.indexOf(${g('n')}))`,
    (g) => `(${g('o')}.p | 0)`,
    (g) => `(${g('o')}.r[0] | 0)`,
    (g, p) => `(${g('b')}[${p.small()}] | 0)`,
    (g, p) => `(${g('w')}[${p.small(3)}] | 0)`,
    (g) => `new DataView(${g('w')}.buffer).getUint8(1)`,
    (g) => `parseInt(${g('s')}, 16)`,
    (g) => `(parseInt(${g('s')}, 36) | 0)`,
    (g) => `(${g('m')}.get('k') | 0)`,
    (g) => `${g('m')}.size`,
    (g) => `${g('s')}.indexOf('a')`,
    (g) => `((x, y = 3) => x + y)(${g('n')})`,
    (g) => `(function () { return arguments.length + arguments[0]; })(${g('n')}, ${g('n')})`,
    (g) => `((...rest) => rest[1])(${g('n')}, ${g('n')})`,
    (g) => `(({ p, ...rest }) => rest.r.length)(${g('o')})`,
    (g, p) => `(${g('d')}.${p.one(['getInt8', 'getUint8'])}(${p.small(16)}))`,
    (g, p) => `(${g('d')}.${p.one(['getInt16', 'getUint16', 'getInt32', 'getUint32'])}(${p.small(12)}, ${p.one(['true', 'false'])}))`, // prettier-ignore
    (g, p) => `(${g('d')}.${p.one(['getFloat32', 'getFloat64'])}(${p.small(8)}, true) | 0)`,
    (g) => `Number(BigInt.asUintN(16, BigInt(${g('n')}) * 3n))`,
    (g) => `${g('u')}.size`,
    (g) => `({ a: ${g('n')}, get x() { return this.a + 1; } }).x`,
    (g) => `(+{ valueOf() { return ${g('n')}; } })`,
    (g) => `${g('l')}.values().next().value`,
    (g) => `((it) => (it.next(), it.next().value))((function* () { yield ${g('n')}; yield ${g('n')}; })())`,
    (g, p) => `(${g('a')}[${p.small(2)}].p | 0)`,
    (g) => `(${g('a')}[${g('n')} & 1].p | 0)`,
    (g) => `(${g('a')}.at(${g('n')} & 1).r[0] | 0)`,
    (g) => `(${g('a')}.reduce((all, x) => all + x.p, 0) | 0)`,
    (g) => `(${g('e')}.a.p | 0)`,
    (g) => `(${g('e')}['ab'[${g('n')} & 1]].p | 0)`,
    (g) => `[() => ${g('n')}, () => 2][${g('n')} & 1]()`,
    (g) => `({ f: () => 1, g: () => 2 })['fg'[${g('n')} & 1]]()`,
    (g) => `((x) => x.p | 0)(${g('a')}[${g('n')} & 1])`,
    (g) => `((it) => (it.next(), it.next(${g('n')}).value))((function* () { const x = yield 1; yield x + 2; })())`,
  ],
  s: [
    (g) => `(${g('s')} + ${g('s')})`,
    (g) => `(${g('s')} + ${g('n')})`,
    (g) => `\`\${${g('n')}}/\${${g('s')}}\``,
    (g, p) => `${g('s')}.slice(${p.one([0, 1, 2, -3])}, ${p.one([2, 4, 9, -1])})`,
    (g, p) => `${g('s')}.substring(${p.small()}, ${p.small(9)})`,
    (g, p) => `${g('s')}.substr(${p.small()}, ${p.small(9)})`,
    (g) => `${g('s')}.slice(0, (${g('n')} >>> 0) % 4)`,
    (g, p) => `${g('s')}.charAt(${p.small()})`,
    (g, p) => `(${g('s')}[${p.small()}] ?? '')`,
    (g) => `('0123456789abcdef'[${g('n')} & 15])`,
    (g, p) => `${g('s')}.${p.one(['toUpperCase', 'toLowerCase', 'trim', 'trimStart', 'trimEnd', 'normalize'])}()`,
    (g, p) => `${g('s')}.${p.one(['padStart', 'padEnd'])}(${p.small(12)}, ${g('s')})`,
    (g, p) => `${g('s')}.repeat(${p.small(4)})`,
    (g) => `${g('s')}.concat(${g('n')}, ${g('s')})`,
    (g) => `${g('t')}.join('')`,
    (g) => `${g('t')}.join(${g('s')})`,
    (g) => `${g('l')}.join(',')`,
    (g) => `String(${g('l')})`,
    (g, p) => `(${g('n')} >>> 0).toString(${p.one([2, 10, 16, 36])})`,
    (g, p) => `(${g('n')} / 7).toFixed(${p.small()})`,
    (g) => `encodeURIComponent(${g('s')}.toWellFormed())`,
    (g) => `encodeURI(${g('s')}.toWellFormed())`,
    (g) => `decodeURIComponent(encodeURIComponent(${g('s')}.toWellFormed()))`,
    (g) => `escape(${g('s')})`,
    (g) => `JSON.stringify(${g('o')})`,
    (g) => `JSON.stringify({ a: ${g('s')}, b: [${g('n')}, ${g('s')}], c: null })`,
    (g) => `JSON.stringify(${g('t')})`,
    (g) => `JSON.stringify(${g('s')})`,
    (g) => `String.fromCharCode(${g('n')} & 127, 65, ${g('n')} & 127)`,
    (g) => `String.fromCharCode(...${g('b')})`,
    (g) => `String.fromCharCode.apply(null, ${g('b')})`,
    (g) => `String.fromCodePoint((${g('n')} >>> 0) % 70000 + 1).toWellFormed()`,
    (g, p) => `${g('s')}.replace(${p.one(PATTERNS)}, ${p.one([`'<$&>'`, `'$1'`, `'$$'`, `''`])})`,
    (g, p) => `${g('s')}.replace(${p.one(PATTERNS)}, ${g('s')}.replaceAll('$', ''))`,
    (g, p) => `${g('s')}.replace(${p.one(PATTERNS)}, (all) => '(' + all + ')')`,
    (g, p) => `${g('s')}.replace(${p.one(PATTERNS)}, (all) => all.charCodeAt(0) + ';')`,
    (g) => `${g('s')}.replaceAll('a', ${g('s')}.replaceAll('$', ''))`,
    (g) => `${g('s')}.split('').reverse().join('')`,
    (g) => `[...${g('s')}].map((c) => c + '.').join('')`,
    (g) => `(${g('t')}[1] ?? '')`,
    (g) => `(${g('t')}.at(-1) ?? '')`,
    (g) => `String(${g('o')}.q)`,
    (g) => `String(${g('o')}['q'])`,
    (g) => `[...${g('b')}].map((x) => x.toString(16).padStart(2, '0')).join('')`,
    (g) => `Array.from(${g('b')}, (x) => String.fromCharCode(x ^ 5)).join('')`,
    (g) => `[...${g('m')}.keys()].join('')`,
    (g) => `[...${g('m')}].join(';')`,
    (g) => `Object.keys(${g('o')}).join()`,
    (g) => `Object.values(${g('o')}).join()`,
    (g) => `Object.entries(${g('o')}).join('&')`,
    (g) => `((a, b) => { let r = ''; for (const c of a) r = c + r; return r + b; })(${g('s')}, ${g('s')})`,
    (g) => `((a) => { let r = ''; for (let n = 0; n < a.length; n++) r += String.fromCharCode(a.charCodeAt(n) ^ 1); return r; })(${g('s')})`, // prettier-ignore
    (g) => `(function* (a) { yield a; yield* a; })(${g('s')}).toArray().join('')`,
    (g) => `String(new (class { constructor(a) { this.a = a; } toString() { return '<' + this.a + '>'; } })(${g('s')}))`, // prettier-ignore
    (g) => `({ get x() { return ${g('s')}; } }).x`,
    (g) => `(${g('s')}.match(/[a-z]+/g) ?? ['none']).join('_')`,
    (g) => `(${g('s')}.match(/(.)(.)/) ?? ['none']).join('_')`,
    (g) => `(/(\\w)(\\w*)/.exec(${g('s')})?.[2] ?? '')`,
    (g) => `new Date(${g('n')} * 1000).toISOString()`,
    (g) => `[...${g('u')}].join('')`,
    (g) => `${g('d')}.getBigUint64(0).toString()`,
    (g) => `((o) => { o.x = ${g('s')}; return o.y; })({ set x(v) { this.y = v + '^'; } })`,
    (g) => `Object.defineProperty({}, 'x', { get() { return ${g('s')}; } }).x`,
    (g) => `\`\${{ [Symbol.toPrimitive](hint) { return hint + ${g('s')}; } }}\``,
    (g) => `JSON.stringify({ toJSON() { return { z: ${g('s')} }; } })`,
    (g) => `JSON.stringify(${g('o')}, (k, v) => (k === 'p' ? ${g('n')} : v))`,
    (g) => `JSON.stringify(${g('o')}, null, 1)`,
    (g) => `String(JSON.parse(JSON.stringify(${g('o')}), (k, v) => (k === 'q' ? v + '!' : v)).q)`,
    (g) => `new Proxy(${g('o')}, { get: (o, k) => String(o[k]) + k }).q`,
    (g) => `[...{ *[Symbol.iterator]() { yield ${g('s')}; yield* ${g('t')}; } }].join('')`,
    (g) => `[...{ [Symbol.iterator]: () => { let n = 0; return { next: () => ({ done: n > 1, value: ${g('s')} + n++ }) }; } }].join('')`, // prettier-ignore
    (g) => `${g('t')}.values().map((x) => x + ';').toArray().join('')`,
    (g) => `(([a, ...b]) => b.join('') + a)((function* () { yield ${g('s')}; yield ${g('n')}; yield 'z'; })())`,
    (g) => `[...${g('t')}.entries()].join('/')`,
    (g) => `new (class { b = ${g('s')}; get c() { return this.b + 'c'; } })().c`,
    (g) => `new (class extends (class { constructor(a) { this.a = a; } }) { get b() { return super.toString().length + this.a; } })(${g('s')}).b`, // prettier-ignore
    (g) => `((...a) => a.join('.'))(...${g('u')}, ...${g('b')})`,
    (g, p) => `String(${g('a')}[${p.small(2)}].q)`,
    (g) => `String(${g('a')}[${g('n')} & 1].q)`,
    (g) => `JSON.stringify(${g('a')}[${g('n')} & 1])`,
    (g) => `JSON.stringify(${g('a')})`,
    (g) => `${g('a')}.map((x) => x.q).join()`,
    (g) => `Object.values(${g('e')}).map((x) => x.q).join()`,
    (g) => `Object.entries(${g('a')}[${g('n')} & 1]).join('&')`,
    (g) => `[(x) => x + 'a', (x) => x + 'b'][${g('n')} & 1](${g('s')})`,
    (g) => `(({ a: { q }, b }) => q + b.p)(${g('e')})`,
    (g) => `Reflect.apply(String.prototype.concat, ${g('s')}, [${g('s')}, 'r'])`,
    (g) => `((f) => f(${g('s')}))(((a, b) => a + b).bind(null, ${g('s')}))`,
  ],
  l: [
    (g) => `[${g('n')}, ${g('n')}, ${g('n')}]`,
    (g) => `[${g('n')}, ...${g('l')}]`,
    (g) => `${g('l')}.concat(${g('n')}, ${g('l')})`,
    (g, p) => `${g('l')}.slice(${p.one([0, 1, -2])})`,
    (g) => `${g('l')}.map((x, n) => x + n)`,
    (g) => `${g('l')}.map((x) => ${g('n')})`,
    (g) => `${g('l')}.filter((x, n) => n % 2 === 0)`,
    (g) => `[...${g('s')}].map((c) => c.charCodeAt(0))`,
    (g) => `Array.from(${g('b')})`,
    (g) => `Array.from({ length: 4 }, (_, n) => n * ${g('n')})`,
    (g) => `[...${g('w')}]`,
    (g, p) => `${g('l')}.${p.one(['toReversed()', 'toSorted()', 'toSorted((a, b) => a - b)', 'toSpliced(1, 1, 9)', 'with(0, 4)', 'flat()'])}`, // prettier-ignore
    (g) => `${g('o')}.r.slice()`,
    (g) => `JSON.parse(JSON.stringify(${g('l')}))`,
    (g) => `new Array(3).fill(${g('n')})`,
    (g) => `[[${g('n')}], [${g('n')}, 5]].flat()`,
    (g) => `[${g('n')}, 3].flatMap((x) => [x, 0])`,
    (g) => `(([a, , b = 4]) => [b, a])(${g('l')})`,
    (g) => `(([a, ...rest]) => rest)(${g('l')})`,
  ],
  t: [
    (g) => `[${g('s')}, ${g('s')}]`,
    (g, p) => `${g('s')}.split(${p.one([`''`, `','`, `'a'`, '/\\d/', '/([a-f])/', `'-'`])})`,
    (g) => `${g('t')}.concat([${g('s')}])`,
    (g) => `${g('t')}.map((x) => x.toUpperCase())`,
    (g) => `${g('l')}.map(String)`,
    (g) => `Array.from(${g('s')})`,
    (g) => `[...${g('t')}].reverse()`,
    (g) => `[...${g('t')}].sort()`,
    (g) => `Object.values(${g('o')}).map(String)`,
    (g) => `Object.keys(${g('o')})`,
    (g) => `JSON.parse(JSON.stringify(${g('t')}))`,
    (g) => `Array.from(${g('m')}, ([k, v]) => k + v)`,
  ],
  o: [
    (g) => `{ p: ${g('n')}, q: ${g('s')}, r: [${g('n')}] }`,
    (g) => `{ p: 4, q: 'q', r: ${g('l')} }`,
    (g) => `{ ...${g('o')}, p: ${g('n')} }`,
    (g) => `Object.assign({}, ${g('o')}, { q: ${g('s')} })`,
    (g) => `Object.assign({ z: ${g('s')} }, ${g('o')})`,
    (g) => `JSON.parse(JSON.stringify(${g('o')}))`,
    (g) => `Object.fromEntries(Object.entries(${g('o')}))`,
    (g) => `Object.create(${g('o')}, { q: { value: ${g('s')}, enumerable: true, writable: true } })`,
    (g) => `new (class { constructor(p, q) { this.p = p; this.q = q; this.r = [q]; } })(${g('n')}, ${g('s')})`,
    (g) => `(({ p, ...rest }) => ({ p: rest.q, ...rest }))(${g('o')})`,
    (g) => `{ p: 1, ['f' + ${g('s')}]: 2, q: ${g('s')}, r: [] }`,
    (g, p) => `${g('a')}[${p.small(2)}]`,
    (g) => `${g('a')}[${g('n')} & 1]`,
    (g) => `{ ...${g('a')}[${g('n')} & 1] }`,
    (g) => `${g('e')}.b`,
    (g) => `${g('e')}['ab'[${g('n')} & 1]]`,
    (g) => `${g('a')}.find((x, n) => n === 1)`,
  ],
  a: [
    (g) => `[${g('o')}, ${g('o')}]`,
    (g) => `[{ p: 1, q: ${g('s')}, r: [2] }, { p: ${g('n')}, q: 'k', r: [3] }]`,
    (g, p) => `${g('a')}.${p.one(['slice()', 'toReversed()', 'concat([])', 'filter((x) => x)'])}`,
    (g) => `${g('a')}.map((x) => ({ ...x }))`,
    (g) => `JSON.parse(JSON.stringify(${g('a')}))`,
    (g) => `[...${g('a')}].reverse()`,
    (g) => `Object.values(${g('e')})`,
  ],
  e: [
    (g) => `{ a: ${g('o')}, b: ${g('o')} }`,
    (g) => `{ ...${g('e')}, a: ${g('o')} }`,
    (g) => `Object.fromEntries(Object.entries(${g('e')}))`,
    (g) => `{ a: ${g('a')}[0], b: ${g('a')}[${g('n')} & 1] }`,
  ],
  b: [
    (g) => `Uint8Array.of(${g('n')}, ${g('n')}, 7)`,
    (g) => `new Uint8Array(${g('l')})`,
    (g) => `Uint8Array.from(${g('l')})`,
    (g) => `Uint8Array.from(${g('s')}, (c) => c.charCodeAt(0))`,
    (g, p) => `${g('b')}.slice(${p.small(3)})`,
    (g, p) => `${g('b')}.subarray(${p.small(3)}, ${p.small(6)})`,
    (g) => `${g('b')}.map((x) => x ^ 3)`,
    (g) => `new Uint8Array(${g('w')}.buffer)`,
    (g) => `new Uint8Array(${g('w')})`,
    (g) => `new Uint8Array([...${g('b')}, ...${g('b')}])`,
    (g) => `new Uint8Array(4).fill(${g('n')}, 1, 3)`,
    // Without NaN, whose bits V8 chooses, and not always the same ones
    (g) => `new Uint8Array(new Float64Array([${g('n')} || 0, 1]).buffer)`,
  ],
  w: [
    (g) => `Uint16Array.of(${g('n')}, ${g('n')}, ${g('n')})`,
    (g) => `new Uint16Array(${g('l')})`,
    (g) => `new Uint16Array(new Uint32Array([${g('n')}, ${g('n')}]).buffer)`,
    (g) => `new Uint16Array(new Uint8Array([${g('n')}, 1, ${g('n')}, 2]).buffer)`,
    (g) => `${g('w')}.slice()`,
    (g) => `${g('w')}.toReversed()`,
  ],
  m: [
    (g) => `new Map([['k', ${g('n')}], ['j', ${g('s')}]])`,
    (g) => `new Map(Object.entries(${g('o')}))`,
    (g) => `new Map(${g('m')})`,
    (g) => `new Map([[${g('s')}, 1], ['k', ${g('n')}]])`,
  ],
  d: [
    () => 'new DataView(new ArrayBuffer(16))',
    (g) => `new DataView(new Float64Array([${g('n')} || 0, ${g('n')} || 0]).buffer)`,
    (g) => `new DataView(Uint8Array.from({ length: 16 }, (_, n) => n * ${g('n')}).buffer)`,
    (g) => `new DataView(${g('d')}.buffer.slice(0))`,
  ],
  u: [
    (g) => `new Set([${g('s')}, ${g('n')}])`,
    (g) => `new Set(${g('l')})`,
    (g) => `new Set(${g('s')})`,
    (g) => `new Set([...${g('u')}, ${g('s')}])`,
    (g) => `${g('u')}.union(new Set([${g('n')}]))`,
  ],
};

// Lines of an async function that wait for something.
const WAITS = [
  (p) => p.var('s', `await Promise.resolve(${p.old('s')})`),
  (p) => p.var('n', `await (async (a) => { await null; return a + 1; })(${p.old('n')})`),
  (p) => p.var('s', `await new Promise((ok) => ok(${p.old('s')}))`),
  (p) => p.var('s', `(await Promise.all([${p.old('s')}, ${p.old('n')}, 'c'])).join('+')`),
  (p) => p.var('n', `(await Promise.all([${p.old('s')}, Promise.resolve(${p.old('n')})]))[1]`),
  (p) => p.var('s', `await Promise.reject(${p.old('s')}).catch((e) => e + '?')`),
  (p) => p.var('n', `await Promise.resolve(${p.old('n')}).then((v) => v * 2).finally(() => 5)`),
  (p) => p.var('s', `String((await Promise.allSettled([${p.old('s')}, Promise.reject(${p.old('n')})]))[1].reason)`),
  (p) => p.var('s', `await Promise.race([${p.old('s')}, new Promise(() => {})])`),
  (p) => p.var('s', `await Promise.any([Promise.reject(1), ${p.old('s')}])`),
  (p) => p.var('s', `await { then(ok) { ok(${p.old('s')}); } }`),
  (p) => p.var('s', `await ((a) => new Promise((ok) => Promise.resolve().then(() => ok(a + 'l'))))(${p.old('s')})`),
  (p) => p.line(`try { await Promise.reject(${p.old('s')}); } catch (e) { ${p.old('s')} = e + '!'; }`),
  (p) => p.line(`for await (const x of [Promise.resolve(${p.old('s')}), ${p.old('n')}]) ${p.old('s')} += x;`),
  (p) => p.line(`for await (const x of (async function* () { yield ${p.old('s')}; yield 1; })()) ${p.old('s')} += x;`),
  (p) => p.line(`await Promise.all(${p.old('l')}.map(async (x, n) => { await null; ${p.old('l')}[n] = x + 1; }));`),
  (p) => {
    const all = p.var('o', `${OPEN}{ p: ${p.old('n')}, q: '', r: [] }${CLOSE}`);
    p.line(`await Promise.resolve(${p.old('s')}).then((v) => { ${all}.q = v; });`);
  },
];
const WAITING = /\bawait\b/;

const STEPS = [
  (p) => p.line(`${p.old('l')}.push(${p.get('n', 1)});`),
  (p) => p.line(`${p.old('l')}.unshift(${p.get('n', 1)});`),
  (p) => p.var('n', `(${p.old('l')}.pop() | 0)`),
  (p) => p.var('n', `(${p.old('l')}.shift() | 0)`),
  (p) => p.line(`${p.old('l')}.splice(1, 1, ${p.get('n', 1)}, ${p.get('n', 1)});`),
  (p) => p.line(`${p.old('l')}[${p.small()}] = ${p.get('n', 1)};`),
  (p) => p.line(`${p.old('l')}[(${p.get('n', 1)} >>> 0) % 3] = ${p.get('n', 1)};`),
  (p) => p.line(`${p.old('l')}.reverse();`),
  (p) => p.line(`${p.old('l')}.sort();`),
  (p) => p.line(`${p.old('l')}.sort((a, b) => b - a);`),
  (p) => p.line(`${p.old('l')}.fill(${p.get('n', 1)}, 1);`),
  (p) => p.line(`${p.old('l')}.copyWithin(0, 1);`),
  (p) => p.line(`${p.old('l')}.length = ${p.small(4)};`),
  (p) => p.line(`${p.old('t')}.push(${p.get('s', 1)});`),
  (p) => p.line(`${p.old('t')}[0] = ${p.get('s', 1)};`),
  (p) => p.line(`${p.old('o')}.p = ${p.get('n', 1)};`),
  (p) => p.line(`${p.old('o')}.q = ${p.get('s', 1)};`),
  (p) => p.line(`${p.old('o')}['x' + ${p.get('n', 1)}] = 1;`),
  (p) => p.line(`${p.old('o')}.r = ${p.old('l')};`),
  (p) => p.line(`delete ${p.old('o')}.p;`),
  (p) => p.line(`Object.defineProperty(${p.old('o')}, 'q', { value: ${p.get('s', 1)}, enumerable: true, writable: true, configurable: true });`), // prettier-ignore
  (p) => p.line(`${p.old('b')}[${p.small()}] = ${p.get('n', 1)};`),
  (p) => p.line(`${p.old('b')}[(${p.get('n', 1)} >>> 0) % 3] = 9;`),
  (p) => p.line(`${p.old('b')}.set(${p.old('b')}.slice(0, 2), 0);`),
  (p) => p.line(`${p.old('b')}.fill(${p.get('n', 1)}, 0, 2);`),
  (p) => p.line(`${p.old('b')}.reverse();`),
  (p) => p.line(`${p.old('b')}.copyWithin(1, 0);`),
  (p) => p.line(`${p.old('w')}[${p.small(3)}] = ${p.get('n', 1)};`),
  (p) => p.line(`new DataView(${p.old('w')}.buffer).setUint16(1, ${p.get('n', 1)}, ${p.one(['true', 'false'])});`),
  (p) => p.line(`${p.old('m')}.set('${p.one(['k', 'j', 'i'])}', ${p.get('n', 1)});`),
  (p) => p.line(`${p.old('m')}.set(${p.get('s', 1)}, ${p.get('s', 1)});`),
  (p) => p.line(`${p.old('m')}.delete('k');`),
  (p) => p.line(`${p.old('s')} += ${p.get('s', 1)};`),
  (p) => p.line(`${p.old('n')} ^= ${p.get('n', 1)};`),
  (p) => p.line(`${p.old('n')}++;`),
  (p) => {
    const [to, from] = [p.old('s'), p.old('l')];
    p.line(`for (const x of ${from}) ${to} += x + ' ';`);
  },
  (p) => {
    const [to, from] = [p.old('s'), p.old('o')];
    p.line(`for (const k in ${from}) ${to} += k + ':' + ${from}[k];`);
  },
  (p) => p.line(`for (let k = 0; k < 3; k++) ${p.old('l')}[k] = (${p.old('l')}[k] ^ ${p.old('n')}) + k;`),
  (p) => p.line(`[${p.old('n')}, ${p.old('n')}] = [${p.get('n', 1)}, ${p.get('n', 1)}];`),
  (p) => p.line(`({ p: ${p.old('n')}, q: ${p.old('s')} = 'none' } = { p: ${p.get('n', 1)}, q: ${p.get('s', 1)} });`),
  (p) => p.line(`try { throw ${p.get('s', 1)}; } catch (e) { ${p.old('s')} = e + '!'; }`),
  (p) => p.line(`${p.old('l')}.forEach((x, k) => { ${p.old('b')}[k] = x; });`),
  (p) => p.line(`${p.old('d')}.setInt8(${p.small(16)}, ${p.get('n', 1)});`),
  (p) => p.line(`${p.old('d')}.${p.one(['setUint16', 'setInt32'])}(${p.small(12)}, ${p.get('n', 1)}, ${p.one(['true', 'false'])});`), // prettier-ignore
  (p) => p.line(`${p.old('d')}.${p.one(['setFloat32', 'setFloat64'])}(${p.small(8)}, ${p.get('n', 1)});`),
  (p) => p.line(`${p.old('d')}.setUint8((${p.get('n', 1)} >>> 0) % 16, ${p.get('n', 1)});`),
  (p) => p.line(`${p.old('d')}.setBigInt64(0, BigInt(${p.get('n', 1)}));`),
  (p) => p.line(`${p.old('u')}.add(${p.get('s', 1)});`),
  (p) => p.line(`${p.old('u')}.forEach((x) => { ${p.old('s')} += x; });`),
  (p) => p.line(`for (const x of ${p.old('u')}) ${p.old('s')} += x;`),
  (p) => p.line(`for (const [k, v] of ${p.old('m')}) ${p.old('s')} += k + v;`),
  (p) => p.line(`${p.old('a')}[${p.small(2)}].p = ${p.get('n', 1)};`),
  (p) => p.line(`${p.old('a')}[${p.get('n', 1)} & 1].p = ${p.get('n', 1)};`),
  (p) => p.line(`${p.old('a')}[${p.get('n', 1)} & 1].q = 'w';`),
  (p) => p.line(`${p.old('a')}[${p.get('n', 1)} & 1].r[0] = ${p.get('n', 1)};`),
  (p) => p.line(`Object.assign(${p.old('a')}[${p.get('n', 1)} & 1], { p: 8 });`),
  (p) => p.line(`${p.old('a')}[${p.get('n', 1)} & 1] = ${p.get('o', 1)};`),
  (p) => p.line(`${p.old('a')}.push(${p.get('o', 1)});`),
  (p) => p.line(`${p.old('a')}.forEach((x) => { x.p++; });`),
  (p) => p.line(`for (const x of ${p.old('a')}) ${p.old('s')} += x.q;`),
  (p) => p.line(`${p.old('e')}['ab'[${p.get('n', 1)} & 1]].p = ${p.get('n', 1)};`),
  (p) => p.line(`${p.old('e')}['ab'[${p.get('n', 1)} & 1]] = ${p.get('o', 1)};`),
  (p) => p.line(`${p.old('e')}.b = ${p.get('o', 1)};`),
  (p) => p.line(`${p.old('o')}['pq'[${p.get('n', 1)} & 1]] = 6;`),
  (p) => p.line(`for (const [n, x] of ${p.old('l')}.entries()) ${p.old('n')} ^= x + n;`),
  (p) => p.line(`Object.defineProperty(${p.old('o')}, 'g', { get: () => ${p.get('s', 1)}, enumerable: true, configurable: true });`), // prettier-ignore
];

/** The body of a program that gives texts to out(). It reads `inputs` numbers from Math.random(). */
export const programOf = (seed, { inputs = 4, size = 8 } = {}) => new Program(dice(seed)).code(inputs, size);

// What a text or a list looks like without saying what is in it: every letter by its kind.
function shapeOf(v) {
  if (typeof v === 'string')
    return v
      .replace(/\d/g, '0')
      .replace(/[a-z]/g, 'a')
      .replace(/[A-Z]/g, 'A')
      .replace(/[^\n-\x7f]/g, '~');
  if (v instanceof Map || v instanceof Set) return `Map ${v.size}`;
  if (Array.isArray(v) && v.length < 1000) return `[${v.map(shapeOf)}]`;
  if (!v || typeof v !== 'object' || 'length' in v) return v?.length;
  return `{${Object.keys(v).map(shapeOf)}}`;
}
/**
 * What a program hands out when Math.random() gives these numbers, or null when it fails: { texts, shapes }. `shapes`
 * says how all texts, lists and objects on the way looked.
 */
export async function outcomeOf(code, numbers) {
  const [texts, shapes] = [[], []];
  let at = 0;
  const math = Object.create(Math, { random: { value: () => numbers[at++] } });
  const out = (text) => texts.push(String(text));
  const seen = (v) => {
    shapes.push(shapeOf(v));
    return v;
  };
  try {
    const Kind = WAITING.test(code) ? (async () => {}).constructor : Function;
    await new Kind('Math', 'out', 'seen', code.replaceAll(OPEN, 'seen(').replaceAll(CLOSE, ')'))(math, out, seen);
  } catch {
    return null;
  }
  return { texts, shapes: shapes.join('\n') };
}

const START = '#program ';
/**
 * Runs programs in the V8 with the hook and gives for each { code, numbers, outs }, or null when it failed. `numbers`
 * is what Math.random() gave, `outs` has { text, pieces } for each text; a piece is { text, from }, and in `from` the
 * readings have the names i0, i1 and so on.
 */
export async function traced(codes) {
  const body = codes.map((code, n) => `${WAITING.test(code) ? 'async ' : ''}function p${n}(out) {\n${code}\n}`).join('\n'); // prettier-ignore
  const runs = codes.map((_, n) => `Symbol.for('${START}${n}'); try { await p${n}((t) => Symbol.for('=' + t)); } catch { Symbol.for('#failed'); }`); // prettier-ignore
  const { recording } = await run(`${body}\n(async () => {\n${runs.join('\n')}\n})();`, true, undefined, ['--steps']);
  if (recording.problems.length) throw new Error(recording.problems.join());
  const all = [];
  const names = new WeakMap();
  const isInput = (node) => node.op === 'call' && node.callee?.v?.about === 'random';
  const told = ({ to, pieces }) => {
    if (!/\bfor$/.test(to)) return; // Given to another built-in that has no rule
    const text = pieces.map((p) => p.text).join('');
    if (text.startsWith(START)) all.push({ numbers: [], outs: [], code: codes[all.length] });
    else if (text === '#failed') all.at(-1).failed = true;
    else all.at(-1).outs.push({ text: text.slice(1), pieces: behindFirst(pieces) });
  };
  const watch = {
    begin() {},
    nameOf(node) {
      if (!isInput(node)) return null;
      if (!names.has(node)) {
        const { numbers } = all.at(-1);
        names.set(node, `i${numbers.length}`);
        numbers.push(node.v);
      }
      return names.get(node);
    },
    call(node) {
      if (all.length) this.nameOf(node);
    },
    hand: told,
    constant: told,
  };
  const { odd, unhandled } = follow(recording.records, undefined, { watch });
  return { odd, unhandled, programs: all.map((one) => (one.failed ? null : one)) };
}
// Without the sign that stands before each text. A long text is one piece without its letters.
function behindFirst([first, ...others]) {
  if (!first.text) return [first, ...others];
  const rest = { ...first, text: first.text.slice(1) };
  return rest.text ? [rest, ...others] : others;
}

const isLong = (pieces) => pieces.length === 1 && !pieces[0].text;
const isUnknown = (from) => [...from.keys()].some((name) => name.startsWith('unknown: '));
/**
 * What is not true in the answers of traced() for one program: { wrong: [{ out, name, why, before, now, pieces }],
 * judged, asked }. Each reading gets other numbers, `asked` times in all.
 *
 * What a reading is not named for must not change with it: a reading that is named nowhere in a text must not change
 * the text, and one that is named must change only the letters it is named for. That is `judged` where all texts, lists
 * and objects on the way have the same shape with the other number. How many entries or letters there are, and so what
 * stands at a place, is a decision and no part of the answer. A piece with an unknown source says itself that anything
 * can be in it.
 */
export async function untrue({ code, numbers, outs }, roll, times = 12) {
  const wrong = [];
  const same = await outcomeOf(code, numbers);
  if (!same || same.texts.length !== outs.length) return { wrong, judged: 0, asked: 0 };
  for (const [n, { text, pieces }] of outs.entries())
    if (text !== same.texts[n] && !isLong(pieces))
      wrong.push({ out: n, why: 'V8 had another text', before: same.texts[n], now: text, pieces });
  let judged = 0;
  for (const k of numbers.keys())
    for (let time = 0; time < times; time++) {
      const now = await outcomeOf(code, numbers.with(k, (roll(1 << 30) + 0.5) / (1 << 30)));
      if (!now) continue;
      if (now.shapes !== same.shapes) continue;
      judged++;
      for (const [n, text] of same.texts.entries())
        if (now.texts[n] !== text) {
          const { pieces } = outs[n];
          const why = notNamed(pieces, `i${k}`, text, now.texts[n]);
          if (why) wrong.push({ out: n, name: `i${k}`, why, before: text, now: now.texts[n], pieces });
        }
    }
  return { wrong, judged, asked: numbers.length * times };
}
function notNamed(pieces, name, text, now) {
  const canChange = ({ from }) => from.has(name) || isUnknown(from);
  if (now.length !== text.length) return null; // How many letters there are
  if (!pieces.some(canChange)) return 'the reading is not named';
  if (isLong(pieces) || shapeOf(now) !== shapeOf(text)) return null;
  let at = 0;
  for (const piece of pieces) {
    const { length } = piece.text;
    if (now.slice(at, at + length) !== piece.text && !canChange(piece))
      return `not named for ${JSON.stringify(piece.text)} at ${at}`;
    at += length;
  }
  return null;
}
