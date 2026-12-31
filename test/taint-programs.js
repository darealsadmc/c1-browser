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
const WHAT = ['n', 's', 'l', 't', 'o', 'b', 'w', 'm'];

// n number, s text, l list of numbers, t list of texts, o object { p, q, r: [..] }, b bytes, w Uint16Array, m Map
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
    if (depth > 2) return { n: this.small(300), s: this.text(), l: '[1, 2]', t: `['u', 'v']`, o: `{ p: 1, q: 'k', r: [3] }`, b: 'new Uint8Array([7, 8, 9])', w: 'new Uint16Array(3)', m: `new Map([['k', 5]])` }[kind]; // prettier-ignore
    return this.make(kind, depth + 1);
  }
  make(kind, depth) {
    const text = this.one(MAKES[kind])((k) => this.get(k, depth), this);
    return kind === 'n' ? text : `${OPEN}${text}${CLOSE}`;
  }
  code(inputs, size) {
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
      } else this.one(STEPS)(this);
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
    (g) => `new Uint8Array(new Float64Array([${g('n')}, 1]).buffer)`,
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
};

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
  if (v instanceof Map) return `Map ${v.size}`;
  if (Array.isArray(v) && v.length < 1000) return `[${v.map(shapeOf)}]`;
  if (!v || typeof v !== 'object' || 'length' in v) return v?.length;
  return `{${Object.keys(v).map(shapeOf)}}`;
}
/**
 * What a program hands out when Math.random() gives these numbers, or null when it fails: { texts, shapes }. `shapes`
 * says how all texts, lists and objects on the way looked.
 */
export function outcomeOf(code, numbers) {
  const [texts, shapes] = [[], []];
  let at = 0;
  const math = Object.create(Math, { random: { value: () => numbers[at++] } });
  const out = (text) => texts.push(String(text));
  const seen = (v) => {
    shapes.push(shapeOf(v));
    return v;
  };
  try {
    new Function('Math', 'out', 'seen', code.replaceAll(OPEN, 'seen(').replaceAll(CLOSE, ')'))(math, out, seen);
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
  const body = codes.map((code, n) => `function p${n}(out) {\n${code}\n}`).join('\n');
  const runs = codes.map((_, n) => `Symbol.for('${START}${n}'); try { p${n}((t) => Symbol.for('=' + t)); } catch { Symbol.for('#failed'); }`); // prettier-ignore
  const { recording } = await run(`${body}\n${runs.join('\n')}`, true, undefined, ['--steps']);
  if (recording.problems.length) throw new Error(recording.problems.join());
  const all = [];
  const names = new WeakMap();
  const isInput = (node) => node.op === 'call' && node.callee?.v?.about === 'random';
  const told = ({ pieces }) => {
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
// Without the sign that stands before each text.
function behindFirst([first, ...others]) {
  const rest = { ...first, text: first.text.slice(1) };
  return rest.text ? [rest, ...others] : others;
}

const isUnknown = (from) => [...from.keys()].some((name) => name.startsWith('unknown: '));
/**
 * What is not true in the answers of traced() for one program: { wrong: [{ out, name, why, before, now, pieces }],
 * judged, asked }. Each reading gets other numbers, `asked` times in all.
 *
 * What a reading is not named for must not change with it. Two things are asked: a reading that is named nowhere in a
 * text must not change the text at all, and one that is named must change only the letters it is named for. The second
 * one is only `judged` where all texts and lists on the way have the same shape: how many entries there are, and so how
 * many signs stand between them, is no part of the answer. A piece with an unknown source says itself that anything can
 * be in it.
 */
export function untrue({ code, numbers, outs }, roll, times = 12) {
  const wrong = [];
  const same = outcomeOf(code, numbers);
  if (!same || same.texts.length !== outs.length) return { wrong, judged: 0, asked: 0 };
  for (const [n, { text, pieces }] of outs.entries())
    if (text !== same.texts[n])
      wrong.push({ out: n, why: 'V8 had another text', before: same.texts[n], now: text, pieces });
  let judged = 0;
  for (const k of numbers.keys())
    for (let time = 0; time < times; time++) {
      const now = outcomeOf(code, numbers.with(k, (roll(1 << 30) + 0.5) / (1 << 30)));
      if (!now) continue;
      const isSame = now.shapes === same.shapes;
      judged += isSame ? 1 : 0;
      for (const [n, { text, pieces }] of outs.entries())
        if (now.texts[n] !== text) {
          const why = notNamed(pieces, `i${k}`, text, now.texts[n], isSame);
          if (why) wrong.push({ out: n, name: `i${k}`, why, before: text, now: now.texts[n], pieces });
        }
    }
  return { wrong, judged, asked: numbers.length * times };
}
function notNamed(pieces, name, text, now, isSame) {
  const canChange = ({ from }) => from.has(name) || isUnknown(from);
  if (now.length !== text.length) return null; // An empty text cannot say what it was made of
  if (!pieces.some(canChange)) return 'the reading is not named';
  if (!isSame || shapeOf(now) !== shapeOf(text)) return null;
  let at = 0;
  for (const piece of pieces) {
    const { length } = piece.text;
    if (now.slice(at, at + length) !== piece.text && !canChange(piece))
      return `not named for ${JSON.stringify(piece.text)} at ${at}`;
    at += length;
  }
  return null;
}
