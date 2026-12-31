// Formulas of a lifted VM, see src/lift.js: what they are made of, what they give, and how they read.
import './big-int-json.js';
import { accessorOf, GETS, SETS } from './accessors.js';
import { CALC, calculate, DELETES, equal, isCode, OTHER, Ref } from './shadow.js';

// What the interpreter made with its own constructors and functions inherits its code, which no program holds.
// `INTERPRETER` is defined by src/program-heading.js.
const MADE = {
  array: '[]',
  object: '{}',
  instance: '{ __proto__: INTERPRETER }',
  function: 'Object.setPrototypeOf(function () { INTERPRETER.code; }, INTERPRETER)',
};
export const UNKNOWN = Symbol('cannot be worked out');
const isFormula = Array.isArray;

// Functions of the language that depend on nothing but what they are given.
const TEXT = new Set([
  'charAt',
  'charCodeAt',
  'codePointAt',
  'at',
  'slice',
  'substring',
  'substr',
  'indexOf',
  'concat',
  'toString',
]);
const OF_TEXTS = new Set(['fromCharCode', 'fromCodePoint']); // They belong to String, whatever they are called on
/** Whether this is a function of Math itself. `Math.toString` is there as well, and it belongs to every object. */
export const isOfMath = (name) => Object.hasOwn(Math, name) && typeof Math[name] === 'function';
const ALONE =
  /^(parseInt|parseFloat|isNaN|isFinite|escape|unescape|(en|de)codeURI(Component)?|String|Number|Boolean|BigInt)$/;
/** Whether a function is the same one wherever it is called, and is written without what it was called on. */
export const isStatic = (name) => isOfMath(name) || OF_TEXTS.has(name) || ALONE.test(name);
/** Whether text() knows by its name alone where a function of the language lives. */
export const hasOwner = (name) => isStatic(name) || name === 'assign' || /^as(Int|Uint)N$/.test(name);
export function pure(name, self, values) {
  if (values.some((v) => v instanceof Ref || typeof v === 'symbol')) return UNKNOWN;
  if (isOfMath(name) && values.every((v) => typeof v === 'number')) return Math[name](...values);
  if (name === 'fromCharCode') return String.fromCharCode(...values);
  if (name === 'parseInt' || name === 'parseFloat') return Number[name](...values);
  return typeof self === 'string' && TEXT.has(name) ? self[name](...values) : UNKNOWN;
}

export const parts = (f) => f.slice(1).filter(isFormula);
// All parts, each before those inside it, from left to right. Formulas can be deep, so nothing is handed up by levels.
export function* walk(f) {
  const left = [f];
  while (left.length) {
    const g = left.pop();
    yield g;
    for (let n = g.length - 1; n > 0; n--) if (isFormula(g[n])) left.push(g[n]);
  }
}
/** The same for several formulas, but what they share only once: `h ^ h >>> 7` in a loop doubles with every round. */
export function* walkShared(formulas) {
  const seen = new Set(formulas);
  for (const f of seen) {
    yield f;
    for (let n = 1; n < f.length; n++) if (isFormula(f[n])) seen.add(f[n]);
  }
}
// A number, a text or another plain value. Formulas are compared as JSON, which writes all of these the same or not at
// all, so they carry their name.
export const num = (v) =>
  v === undefined || Object.is(v, -0) || (typeof v === 'number' && !Number.isFinite(v))
    ? ['num', v, null, Object.is(v, -0) ? '-0' : String(v)]
    : ['num', v];
const WHOLE = new Set(['|', '^', '&', '<<', '>>', '>>>', 'not', 'imul', 'i8', 'u8', 'i16', 'u16', 'i32', 'u32', 'pc', 'here']); // prettier-ignore
const LARGEST = 2 ** 31; // So that no sum of a few is rounded
const isWholeNumber = (f) => f[0] === 'num' && Number.isInteger(f[1]) && Math.abs(f[1]) <= LARGEST;
// Whether a formula gives a whole number whatever its inputs are. Only then may constants behind it be added up: with
// a text `x + 5 + 5` is not `x + 10`, and with a fraction it is rounded another way.
export const isWhole = (f) => {
  if (WHOLE.has(f[0]) || isWholeNumber(f)) return true;
  if (f[0] === '+' || f[0] === '-') return f.length === 3 && isWhole(f[1]) && isWhole(f[2]);
  if (f[0] === 'cell') return f[2][0] === 'num' && f[2][1] === 'length';
  return f[0] === 'call' && /^(charCodeAt|codePointAt|indexOf)$/.test(f[1]);
};
const COUNTS = new Set(['-', '*', '/', '%', '**', '|', '^', '&', '<<', '>>', '>>>']);
// Whether it is a number whatever its inputs are, so that a `+` in front of it says nothing. A calculation can give a
// BigInt as well, but not with a number on one side.
const isSurelyNumber = (f) => {
  if (f[0] === 'number' || (f[0] === 'num' && typeof f[1] === 'number')) return true;
  if (f[0] === '+') return f.length === 3 && isSurelyNumber(f[1]) && isSurelyNumber(f[2]);
  return COUNTS.has(f[0]) && f.length === 3 && (isSurelyNumber(f[1]) || isSurelyNumber(f[2]));
};
// a + b, with the constants behind a whole number added up.
export function sum(a, b) {
  if (a[0] === 'num' && b[0] === 'num' && !isRef(a[1]) && !isRef(b[1])) {
    const v = calculate('+', a[1], b[1]);
    return v === OTHER ? ['+', a, b] : num(v);
  }
  const isJoined = a[0] === '+' && isWholeNumber(a[2]) && isWholeNumber(b) && isWhole(a[1]);
  if (!isJoined) return ['+', a, b];
  const more = a[2][1] + b[1];
  return more ? ['+', a[1], num(more)] : a[1];
}
const isRef = (v) => v instanceof Ref || typeof v === 'symbol';
export const change = (f, make) => make([f[0], ...f.slice(1).map((a) => (isFormula(a) ? change(a, make) : a))]);
const sizes = new WeakMap();
/** How many parts a formula has. One that is used twice counts twice, as it does for whoever walks or prints it. */
export function sizeOf(f) {
  if (!sizes.has(f))
    sizes.set(
      f,
      f.reduce((sum, a) => (isFormula(a) ? sum + sizeOf(a) : sum), 1),
    );
  return sizes.get(f);
}
// Whether both are the same as JSON. Nothing is asked more often, and nearly always the first part differs.
export const same = (a, b) =>
  Array.isArray(a) && Array.isArray(b) ? areSame(a, b) : JSON.stringify(a) === JSON.stringify(b);
function areSame(a, b) {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let n = 0; n < a.length; n++) {
    const [v, w] = [a[n], b[n]];
    if (v === w) continue;
    if (Array.isArray(v) && Array.isArray(w)) {
      if (!areSame(v, w)) return false;
    } else if (typeof v === 'string' || typeof w === 'string') {
      // An object can become a text in JSON.
      if (typeof v === typeof w || JSON.stringify(v) !== JSON.stringify(w)) return false;
    } else if (JSON.stringify([v]) !== JSON.stringify([w])) return false; // In a list undefined and NaN are null
  }
  return true;
}

// What only the recording knows. A call that gave nothing gave `undefined`, and that is known as well.
function knownOf(f, { known }) {
  const key = JSON.stringify(f);
  return known?.has(key) ? known.get(key) : UNKNOWN;
}
// `at`: { read(object, key), variable(name), object(name), pc, next, program, opcode, results }
export function evaluate(f, at) {
  const all = (list) => {
    const values = list.map((a) => evaluate(a, at));
    return values.includes(UNKNOWN) || values.includes(OTHER) ? null : values;
  };
  switch (f[0]) {
    case 'num':
      return f[1];
    case 'op':
      return at.read(at.program, at.pc + f[1]);
    case 'next':
      return at.next === undefined ? UNKNOWN : at.read(at.program, at.next + f[1]);
    case 'pc':
      return at.pc + f[1];
    case 'here':
      return at.here === undefined ? UNKNOWN : at.here + f[1];
    case 'at':
      return at.here === undefined ? UNKNOWN : at.read(at.program, at.here + f[1]);
    case 'to':
      return at.next ?? UNKNOWN;
    case 'opcode':
      return at.opcode;
    case 'var':
      return at.variable(f[1]);
    case 'object':
      return at.object(f[1]);
    case 'result':
      return f[1] in at.results ? at.results[f[1]] : UNKNOWN;
    case 'given':
    case 'new':
    case 'fresh':
    case 'closure':
    case 'list':
    case 'copy':
    case 'rest':
    case 'regexp':
    case 'iterator':
    case 'names':
    case 'spread':
    case 'global':
    case 'guest':
      return UNKNOWN;
    case 'cell':
    case 'char': {
      const values = all(f.slice(1));
      if (!values) return UNKNOWN;
      const [object, key] = values;
      // `object[[]]`: only the browser knows what the key is as a text.
      if (isRef(key)) return knownOf(f, at);
      if (typeof object !== 'string') return at.read(object, key);
      if (f[0] === 'char') return object.charCodeAt(key);
      // A method of a text is one of the browser's functions, which only the recording knows.
      return typeof key === 'number' || key === 'length' ? object[key] : knownOf(f, at);
    }
    case 'typeof': {
      const v = evaluate(f[1], at);
      if (v === UNKNOWN || v === OTHER) return UNKNOWN;
      return !(v instanceof Ref) ? typeof v : v.what === 'text' ? 'string' : isCode(v) ? 'function' : 'object';
    }
    case 'isObject': {
      const v = evaluate(f[1], at);
      return v === UNKNOWN ? v : v instanceof Ref && v.what !== 'text';
    }
    case 'pick': {
      const key = evaluate(f[1], at);
      const n = f.findIndex((a, k) => k > 1 && k % 2 === 0 && Object.is(a[1], key));
      return n < 0 ? UNKNOWN : f[n + 1][1];
    }
    case 'threw':
      return at.threw ?? UNKNOWN;
    case 'invoke':
    case 'in':
    case 'instanceof':
      return knownOf(f, at);
    case 'call': {
      const key = JSON.stringify(f);
      if (at.known?.has(key)) return at.known.get(key);
      const self = f[2] ? evaluate(f[2], at) : undefined;
      const values = all(f.slice(3));
      return values ? pure(f[1], self, values) : UNKNOWN;
    }
    default: {
      const values = all(f.slice(1));
      if (!values || !CALC[f[0]]) return UNKNOWN;
      if (!values.some((v) => v instanceof Ref)) {
        const v = calculate(f[0], ...values);
        return v === OTHER ? UNKNOWN : v;
      }
      if (f[0] === '!') return false;
      const is = /^[=!]=/.test(f[0]) ? equal(...values, f[0].length === 3) : OTHER;
      // Which number or text an object gives is only in the recording: `0 == object` asks its valueOf().
      return is === OTHER ? knownOf(f, at) : is === (f[0][0] === '=');
    }
  }
}

const RANK = {
  '&&': 4,
  '||': 3,
  '**': 13,
  '*': 12,
  '/': 12,
  '%': 12,
  '+': 11,
  '-': 11,
  '<<': 10,
  '>>': 10,
  '>>>': 10,
  '<': 9,
  '>': 9,
  '<=': 9,
  '>=': 9,
  in: 9,
  instanceof: 9,
  '==': 8,
  '!==': 8,
  '!=': 8,
  '===': 8,
  '&': 7,
  '^': 6,
  '|': 5,
};
const literal = (v) =>
  typeof v === 'string'
    ? JSON.stringify(v)
    : typeof v === 'bigint'
      ? `${v}n`
      : Object.is(v, -0)
        ? '-0'
        : isNumberish(v) && v > 99999
          ? `0x${v.toString(16)}`
          : String(v);
const isNumberish = (v) => Number.isInteger(v);
// Constants of hashes are known by their unsigned number: 0x811c9dc5 and not -2128831035.
const isWideNegative = (v) => isNumberish(v) && v < -99999 && v >= -(2 ** 31);
const unsigned = (v) => `0x${(v >>> 0).toString(16)} | 0`;
const BITWISE = new Set(['|', '^', '&', '<<', '>>', '>>>']);
export const numberText = (v) => (isWideNegative(v) ? unsigned(v) : literal(v));

// `const { a, ...rest } = from` gives a new object without some of the names. These are not read, or a getter would run
// for nothing.
const restText = (from, without) =>
  `((o, ...left) => Object.fromEntries(Reflect.ownKeys(o).filter((k) => !left.includes(k) && ` +
  `{}.propertyIsEnumerable.call(o, k)).map((k) => [k, o[k]])))(${[from, ...without].join(', ')})`;
// The name that a number is in an object.
const asName = (f) => (typeof f[1] === 'number' && f[0] === 'num' ? num(String(f[1])) : f);

// JavaScript-like text. `names`: { variable(name), object(name), operand(n), address(n) } say what things are called.
export function text(f, names = {}, outer = 0) {
  const t = (a, rank = 0) => text(a, names, rank);
  const wrap = (s, rank) => (rank < outer ? `(${s})` : s);
  switch (f[0]) {
    case 'num': {
      if (outer === 0 && isWideNegative(f[1])) return `${unsigned(f[1])}${f[2] ? ` /* ${f[2]} */` : ''}`;
      const isSigned = typeof f[1] === 'number' && literal(f[1])[0] === '-';
      // `150.toFixed(2)` is no JavaScript: the point belongs to the number.
      const isHolder = typeof f[1] === 'number' && outer >= 20;
      const plain = (isSigned && outer > 11) || isHolder ? `(${literal(f[1])})` : literal(f[1]);
      return f[2] ? `${plain} /* ${f[2]} */` : plain;
    }
    case 'op':
      return names.operand?.(f[1]) ?? `op${f[1]}`;
    case 'next':
      return `next${f[1]}`;
    case 'pc':
      return names.address?.(f[1]) ?? (f[1] ? `pc${f[1] < 0 ? '' : '+'}${f[1]}` : 'pc');
    case 'opcode':
      return 'opcode';
    case 'var':
      return names.variable?.(f[1]) ?? f[1];
    case 'object':
      return names.object?.(f[1]) ?? f[1];
    case 'result':
      return `result${f[1]}`;
    case 'to':
      return 'to';
    case 'list':
      return `[${f
        .slice(1)
        .map((a) => t(a))
        .join(', ')}]`;
    case 'spread':
      return `...${t(f[1])}`;
    case 'copy':
      return `({ ...${t(f[1])} })`;
    case 'rest':
      return restText(
        t(f[1]),
        f.slice(2).map((a) => t(asName(a))),
      );
    case 'names':
      return `((o) => { const names = []; for (const k in o) names.push(k); return names; })(${t(f[1])})`;
    case 'regexp':
      return `/${f[1][1]}/${f[2][1]}`;
    case 'iterator':
      return `${t(f[1], 20)}[Symbol.iterator]()`;
    case 'here':
      return f[1] ? `here+${f[1]}` : 'here';
    case 'at':
      return `at${f[1]}`;
    case 'operand':
      return f[1];
    case 'threw':
      return 'it threw';
    case 'invoke': {
      const [, callee, self, ...args] = f;
      const list = args.map((a) => t(a)).join(', ');
      const method = callee[0] === 'cell' && same(callee[1], self);
      if (method || (self[0] === 'num' && self[1] === undefined)) return `${t(callee, 20)}(${list})`;
      return `${t(callee, 20)}.call(${[t(self), ...(args.length ? [list] : [])].join(', ')})`;
    }
    case 'given':
      return `<${f[1]}>`;
    case 'global':
    case 'guest':
      return f[1];
    case 'closure':
      return `${t(f[1], 20)}(${f
        .slice(2)
        .map((a) => t(a))
        .join(', ')})`;
    case 'fresh':
      return MADE[f[1]] ?? '<a new object>';
    case 'new':
      return `new ${t(f[1], 20)}(${f
        .slice(2)
        .map((a) => t(a))
        .join(', ')})`;
    case 'char':
      return `${t(f[1], 20)}.charCodeAt(${t(f[2])})`;
    case 'cell': {
      const accessor = accessorOf(f[2]);
      if (accessor) {
        const { kind, key } = accessor;
        return `Object.getOwnPropertyDescriptor(${t(f[1])}, ${t(key)}).${kind}`;
      }
      return (
        names.cell?.(f) ??
        (f[2][0] === 'num' && typeof f[2][1] === 'string' && /^[A-Za-z_$][\w$]*$/.test(f[2][1])
          ? `${t(f[1], 20)}.${f[2][1]}`
          : `${t(f[1], 20)}[${t(f[2])}]`)
      );
    }
    case 'call': {
      const [, name, self, ...args] = f;
      if (name === GETS) return t(['cell', self, args[0]], 20);
      if (name === SETS) return wrap(`${t(['cell', self, args[0]], 20)} = ${t(args[1], 2)}`, 2);
      if (name === DELETES) return wrap(`delete ${t(self, 20)}[${t(args[0])}]`, 14);
      if (/^as(Int|Uint)N$/.test(name)) return `BigInt.${name}(${args.map((a) => t(a)).join(', ')})`;
      const isAlone = !self || (self[0] === 'num' && self[1] === undefined);
      const owner = isOfMath(name) ? 'Math.' : isAlone ? (OF_TEXTS.has(name) ? 'String.' : name === 'assign' ? 'Object.' : '') : `${t(self, 20)}.`; // prettier-ignore
      return `${owner}${name}(${args.map((a) => t(a)).join(', ')})`;
    }
    case 'neg':
      return wrap(`-${t(f[1], 15)}`, 14);
    case 'not':
      return wrap(`~${t(f[1], 15)}`, 14);
    case '!':
      return wrap(`!${t(f[1], 15)}`, 14);
    case 'bool':
      return wrap(`!!${t(f[1], 15)}`, 14);
    case 'number':
      return isSurelyNumber(f[1]) ? t(f[1], outer) : wrap(`+${t(f[1], 15)}`, 14);
    case 'typeof':
      return wrap(`typeof ${t(f[1], 15)}`, 14);
    case 'text':
      return `\`\${${t(f[1])}}\``;
    case 'f32':
      return `Math.fround(${t(f[1])})`;
    case 'isObject': // An arrow, so that what is asked about runs once
      return `((v) => Object(v) === v)(${t(f[1])})`;
    case 'clamped':
      return `Uint8ClampedArray.of(${t(f[1])})[0]`;
    case 'imul':
      return `Math.imul(${t(f[1])}, ${t(f[2])})`;
    case 'pick': {
      const known = [];
      for (let n = 2; n < f.length; n += 2) known.push(`${t(f[1], 9)} === ${t(f[n], 9)} ? ${t(f[n + 1], 2)} : `);
      return wrap(`${known.join('')}stopped("never read this entry of a list in the code")`, 2);
    }
    case '?':
      return wrap(`${t(f[1], 3)} ? ${t(f[2], 2)} : ${t(f[3], 2)}`, 2);
    default:
  }
  const rank = RANK[f[0]];
  if (!rank)
    return `${f[0]}(${parts(f)
      .map((a) => t(a))
      .join(', ')})`;
  // a + -1 reads as a - 1, but not if a can be a text.
  if (f[0] === '+' && f[2][0] === 'num' && typeof f[2][1] === 'number' && f[2][1] < 0 && !f[2][2] && isWhole(f[1]))
    return wrap(`${t(f[1], 11)} - ${literal(-f[2][1])}`, 11);
  // The only one that goes from right to left, and it takes no sign on its left.
  if (f[0] === '**') return wrap(`${t(f[1], 15)} ** ${t(f[2], rank)}`, rank);
  const isBitwise = BITWISE.has(f[0]);
  const side = (g, r) => (isBitwise && g[0] === 'num' && isWideNegative(g[1]) ? `(${t(g)})` : t(g, r));
  return wrap(`${side(f[1], rank)} ${f[0]} ${side(f[2], rank + 1)}`, rank);
}
