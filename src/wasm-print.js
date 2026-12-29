// Writes the statements of wasm-tree.js as JavaScript that can be run, see wasm-runtime.js for the words in it.
//
// Numbers of 32 bits are ordinary numbers here, so a sum has to be cut to 32 bits before somebody looks at its sign
// or
// size, and nowhere else: `a + b | 0`. Which cut is needed follows from the range that a value can have and from what
// is
// done with it. `want` says that:
//   s     from -2^31 to 2^31-1         u     from 0 to 2^32-1
//   any   right in its last 32 bits    bool  only whether it is 0
import { positions } from './wasm-tree.js';
import { signatureOf, typesOf } from './wasm-names.js';
import { opOf } from './wasm-opcodes.js';
import { canSwap, inside, not, valuesOf } from './wasm-tidy.js';

// How strongly operators bind, as in the grammar of JavaScript.
const ONE = 20;
const UNARY = 14;
const TIMES = 12;
const PLUS = 11;
const SHIFT = 10;
const LESS = 9;
const EQUAL = 8;
const AND = 7;
const XOR = 6;
const OR = 5;
const ALSO = 4;
const ELSE = 3;
const PICK = 2;

const LIMITS = {
  i32: { s: [-(2 ** 31), 2 ** 31 - 1], u: [0, 2 ** 32 - 1], safe: 2 ** 53, zero: 0, one: 1 },
  i64: { s: [-(2n ** 63n), 2n ** 63n - 1n], u: [0n, 2n ** 64n - 1n], safe: 2n ** 200n, zero: 0n, one: 1n },
};
const least = (list) => list.reduce((a, b) => (b < a ? b : a));
const most = (list) => list.reduce((a, b) => (b > a ? b : a));
// All numbers with as many bits as the larger of two, with and without a sign.
const upTo = (n, one) => {
  let top = one;
  while (top <= n) top *= one + one;
  return top - one;
};
const ROUND = 0x10000;
const wide = (n) => (n < 0 ? `-0x${(-n).toString(16)}` : `0x${n.toString(16)}`);

const OPERATORS = { add: ['+', PLUS], sub: ['-', PLUS], and: ['&', AND], or: ['|', OR], xor: ['^', XOR] };
const COMPARED = { eq: '===', ne: '!==', lt: '<', gt: '>', le: '<=', ge: '>=' };
const HELPED = {
  'i32.trunc_f': 'trunc',
  'i32.trunc_sat_f': 'trunc_sat',
  'i64.trunc_f': 'trunc64',
  'i64.trunc_sat_f': 'trunc64_sat',
};
const BITS = {
  'i32.reinterpret_f32': 'bits_of_f32',
  'i64.reinterpret_f64': 'bits_of_f64',
  'f32.reinterpret_i32': 'f32_of_bits',
  'f64.reinterpret_i64': 'f64_of_bits',
};
const IN_MATH = { abs: 'abs', ceil: 'ceil', floor: 'floor', trunc: 'trunc', sqrt: 'sqrt', min: 'min', max: 'max' };

export class Printer {
  constructor(m, names, { comment = () => '', counted = false } = {}) {
    Object.assign(this, { m, names, comment, counted });
    this.natives = new Map(); // Name -> { code, bytes of what follows, takes, gives }: done by the engine itself
  }

  // ---- Values: { text, binds, low, high, minus: it may be -0, bool: 'real' or 'like' }
  plain(text, type, more = {}) {
    const [low, high] = LIMITS[type]?.s ?? [];
    return { text, binds: ONE, low, high, ...more };
  }
  in(v, binds) {
    return v.binds < binds ? `(${v.text})` : v.text;
  }
  fit(v, type, want) {
    const limits = LIMITS[type];
    if (!limits) return v;
    if (want === 'bool') return v.bool || !this.isLoose(v, limits) ? v : this.fit(v, type, 's');
    if (v.bool && !(want === 'any' && v.bool === 'real'))
      return { ...v, text: `${this.in(v, ELSE)} ? 1 : 0`, binds: PICK, bool: undefined };
    if (want === 'any') return v.low < -limits.safe || v.high > limits.safe ? this.fit(v, type, 's') : v;
    const [low, high] = limits[want];
    if (v.low >= low && v.high <= high && !v.minus) return v;
    const range = { low, high };
    if (type === 'i64') return { text: `${want}64(${v.text})`, binds: ONE, ...range };
    if (want === 's') return { text: `${this.in(v, OR)} | 0`, binds: OR, ...range };
    return { text: `${this.in(v, SHIFT)} >>> 0`, binds: SHIFT, ...range };
  }
  // Whether 0 and 2^32 could be mixed up.
  isLoose(v, { s, u }) {
    return v.low < s[0] || v.high > u[1] || (v.low < 0 && v.high > s[1]);
  }
  as(e, want) {
    return this.fit(this.value(e, want), e.type, want);
  }
  text(e, want = 's') {
    return this.as(e, want).text;
  }

  value(e, want) {
    const special = Printer.special[e.op];
    if (special) return special.call(this, e, want);
    const [type, does = ''] = e.op.split(/\.(.*)/s);
    if (does.startsWith('atomic') || /x\d+$|^v128$|^memory$/.test(type)) return this.native(e);
    if (does.startsWith('load')) return this.load(e, type, does);
    if (LIMITS[type]) return this.whole(e, type, does);
    return this.pointed(e, type, does);
  }
  number(n, type, want) {
    const end = type === 'i64' ? 'n' : '';
    const isWide = n >= ROUND || n <= -ROUND;
    if (!isWide || Number(n) % 1000 === 0) {
      const v = want === 'u' && n < 0 ? n + LIMITS[type].u[1] + LIMITS[type].one : n;
      return { text: `${v}${end}`, binds: v < 0 ? UNARY : ONE, low: v, high: v };
    }
    // Numbers like 0x811c9dc5 are known without a sign.
    const isMinus = n < 0 && Number(-n) < 2 ** 24;
    const v = n < 0 && !isMinus ? n + LIMITS[type].u[1] + LIMITS[type].one : n;
    return { text: `${wide(v)}${end}`, binds: v < 0 ? UNARY : ONE, low: v, high: v };
  }

  whole(e, type, does) {
    const limits = LIMITS[type];
    const [a, b] = e.args;
    const is32 = type === 'i32';
    if (COMPARED[does.replace(/_[su]$/, '')] || does === 'eqz') return this.test(e);
    const known = b?.op === `${type}.const` ? b.value : null;
    const both = (how, bits) => [this.as(a, how), this.as(b, bits ?? how)];
    switch (does) {
      case 'const':
        return null;
      case 'add':
      case 'sub': {
        const [x, y] = both('any');
        const isSwapped = known !== null && known < 0 && known > -ROUND;
        const isPlus = (does === 'add') !== isSwapped;
        const other = isSwapped ? this.number(-known, type) : y;
        const [low, high] = isPlus
          ? [x.low + other.low, x.high + other.high]
          : [x.low - other.high, x.high - other.low];
        if (low < -limits.safe || high > limits.safe) return this.sumOf([this.as(a, 's'), this.as(b, 's')], isPlus);
        return this.sumOf([x, other], isPlus);
      }
      case 'mul': {
        const [x, y] = both('any');
        const ends = [x.low * y.low, x.low * y.high, x.high * y.low, x.high * y.high];
        const [low, high] = [least(ends), most(ends)];
        if (low < -limits.safe || high > limits.safe) {
          if (is32) return this.plain(`Math.imul(${x.text}, ${y.text})`, type);
          const text = `${this.in(this.as(a, 's'), TIMES)} * ${this.in(this.as(b, 's'), UNARY)}`;
          return { text, binds: TIMES, low: limits.s[0] * limits.u[1], high: limits.u[1] * limits.u[1] };
        }
        const minus = is32 && (x.low < 0 || y.low < 0);
        return { text: `${this.in(x, TIMES)} * ${this.in(y, UNARY)}`, binds: TIMES, low, high, minus };
      }
      case 'div_s':
      case 'div_u':
      case 'rem_s':
      case 'rem_u':
        return this.divided(e, type, does, known);
      case 'and':
      case 'or':
      case 'xor':
        return this.bitwise(does, both('any'), type);
      case 'shl': {
        if (!is32 && known === null) return this.plain(`shl64(${this.text(a, 'any')}, ${this.text(b, 'any')})`, type);
        const x = this.as(a, 'any');
        const by = known === null ? null : is32 ? known & 31 : known & 63n;
        const text = `${this.in(x, SHIFT)} << ${by === null ? this.in(this.as(b, 'any'), PLUS) : `${by}${is32 ? '' : 'n'}`}`;
        if (!is32) return { text, binds: SHIFT, low: x.low << by, high: x.high << by };
        const isSmall = by !== null && x.low >= 0 && x.high * 2 ** by <= limits.s[1];
        return this.plain(text, type, { binds: SHIFT, ...(isSmall && { low: 0, high: x.high * 2 ** by }) });
      }
      case 'shr_s':
      case 'shr_u': {
        const sign = does.at(-1);
        if (!is32 && known === null)
          return this.plain(
            `shr64_${sign}(${this.text(a, sign)}, ${this.text(b, 'any')})`,
            type,
            sign === 'u' && this.range(type, 'u'),
          );
        const x = is32 ? this.as(a, 'any') : this.as(a, sign);
        const by = known === null ? null : is32 ? known & 31 : known & 63n;
        const count = by === null ? this.in(this.as(b, 'any'), PLUS) : `${by}${is32 ? '' : 'n'}`;
        const operator = is32 && sign === 'u' ? '>>>' : '>>';
        const isSmall = x.low >= limits[sign][0] && x.high <= limits[sign][1];
        const [low, high] = isSmall ? [x.low, x.high] : limits[sign];
        const cut = (n) => (by === null ? n : is32 ? Math.floor(n / 2 ** by) : n >> by);
        const [from, to] = by === null ? [low < 0 ? low : limits.zero, high] : [cut(low), cut(high)];
        return { text: `${this.in(x, SHIFT)} ${operator} ${count}`, binds: SHIFT, low: from, high: to };
      }
      case 'rotl':
      case 'rotr':
        return this.plain(`${does}${is32 ? '' : '64'}(${this.text(a, 'any')}, ${this.text(b, 'any')})`, type);
      case 'clz':
        if (is32) return this.plain(`Math.clz32(${this.text(a, 'any')})`, type, { low: 0, high: 32 });
        return this.plain(`clz64(${this.text(a, 'any')})`, type, { low: 0n, high: 64n });
      case 'ctz':
      case 'popcnt':
        if (!is32) return this.plain(`${does}64(${this.text(a, 'any')})`, type, { low: 0n, high: 64n });
        return this.plain(`${does}(${this.text(a, 'any')})`, type, { low: 0, high: 32 });
      case 'extend8_s':
      case 'extend16_s':
      case 'extend32_s':
        return this.extended(a, type, Number(/\d+/.exec(does)[0]));
      case 'wrap_i64':
        return this.plain(`low32(${this.text(a, 'any')})`, type);
      case 'extend_i32_s':
      case 'extend_i32_u': {
        const x = this.as(a, does.at(-1));
        return this.plain(`BigInt(${x.text})`, type, { low: BigInt(x.low), high: BigInt(x.high) });
      }
      default:
        return this.helped(e, type, does);
    }
  }
  range(type, want) {
    const [low, high] = LIMITS[type][want];
    return { low, high };
  }
  sumOf([x, y], isPlus) {
    const [low, high] = isPlus ? [x.low + y.low, x.high + y.high] : [x.low - y.high, x.high - y.low];
    const text = `${this.in(x, PLUS)} ${isPlus ? '+' : '-'} ${this.in(y, isPlus ? PLUS : TIMES)}`;
    return { text, binds: PLUS, low, high };
  }
  bitwise(does, [x, y], type) {
    const { one, zero, s } = LIMITS[type];
    const [sign, binds] = OPERATORS[does];
    const text = `${this.in(x, binds)} ${sign} ${this.in(y, binds)}`;
    const top = upTo(most([x.high, y.high, -x.low, -y.low]), one);
    let range = { low: x.low < 0 || y.low < 0 ? -top - one : zero, high: top };
    const positive = [x, y].filter((v) => v.low >= 0);
    if (does === 'and' && positive.length) range = { low: zero, high: least(positive.map((v) => v.high)) };
    // For numbers JavaScript cuts the result to 32 bits with a sign.
    if (type === 'i32' && (range.high > s[1] || range.low < s[0])) range = this.range(type, 's');
    return { text, binds, ...range };
  }
  divided(e, type, does, known) {
    const [a, b] = e.args;
    const [name, sign] = does.split('_');
    const is32 = type === 'i32';
    const end = is32 ? '' : '64';
    if (known === null || known === 0 || known === 0n || (sign === 's' && BigInt(known) === -1n)) {
      const text = `${name}${end}_${sign}(${this.text(a, sign)}, ${this.text(b, sign)})`;
      return this.plain(text, type, this.range(type, sign));
    }
    const [x, y] = [this.as(a, sign), this.as(b, sign)];
    const text = `${this.in(x, TIMES)} ${name === 'div' ? '/' : '%'} ${this.in(y, UNARY)}`;
    const size = y.high < 0 ? -y.low : y.high;
    if (name === 'rem') {
      const last = size - LIMITS[type].one;
      return { text, binds: TIMES, low: x.low < 0 ? -last : LIMITS[type].zero, high: last, minus: is32 && x.low < 0 };
    }
    if (!is32) return { text, binds: TIMES, ...this.range(type, sign) };
    if (sign === 'u') return { text: `${text} >>> 0`, binds: SHIFT, low: 0, high: Math.floor(x.high / size) };
    return this.plain(`${text} | 0`, type, { binds: OR });
  }
  extended(a, type, bits) {
    const x = this.as(a, 'any');
    if (type === 'i64') {
      const half = 2n ** BigInt(bits - 1);
      return this.plain(`BigInt.asIntN(${bits}, ${x.text})`, type, { low: -half, high: half - 1n });
    }
    const half = 2 ** (bits - 1);
    const text = `${this.in(x, SHIFT)} << ${32 - bits} >> ${32 - bits}`;
    return { text, binds: SHIFT, low: -half, high: half - 1 };
  }
  helped(e, type, does) {
    const name = HELPED[`${type}.${does.replace(/\d+_[su]$/, '')}`];
    if (name) {
      const sign = does.at(-1);
      return this.plain(`${name}_${sign}(${this.text(e.args[0])})`, type, this.range(type, sign));
    }
    if (BITS[e.op]) return this.plain(`${BITS[e.op]}(${this.text(e.args[0])})`, type);
    throw new Error(`There is no way to write ${e.op}`);
  }

  // f32 and f64
  pointed(e, type, does) {
    const { args } = e;
    const [a, b] = args;
    if (COMPARED[does]) return this.test(e);
    const single = (text) => (type === 'f32' ? { text: `f32(${text})`, binds: ONE } : null);
    const operator = { add: ['+', PLUS], sub: ['-', PLUS], mul: ['*', TIMES], div: ['/', TIMES] }[does];
    if (operator) {
      const [sign, binds] = operator;
      const text = `${this.in(this.as(a), binds)} ${sign} ${this.in(this.as(b), binds + 1)}`;
      return single(text) ?? { text, binds };
    }
    if (does === 'neg') return { text: `-${this.in(this.as(a), UNARY + 1)}`, binds: UNARY };
    if (IN_MATH[does]) {
      const text = `Math.${IN_MATH[does]}(${args.map((x) => this.text(x)).join(', ')})`;
      return (does === 'sqrt' && single(text)) || { text, binds: ONE };
    }
    if (does === 'nearest' || does === 'copysign')
      return { text: `${does}(${args.map((x) => this.text(x)).join(', ')})`, binds: ONE };
    if (does === 'demote_f64') return single(this.text(a));
    if (does === 'promote_f32') return this.as(a);
    const [, from, sign] = /^convert_(i\d\d)_([su])$/.exec(does) ?? [];
    if (from) {
      const x = this.as(a, sign);
      if (from === 'i64') return { text: `${type === 'f32' ? 'f32_from64' : 'Number'}(${x.text})`, binds: ONE };
      const isExact = type === 'f64' || (x.low >= -(2 ** 24) && x.high <= 2 ** 24);
      return isExact ? { text: x.text, binds: x.binds } : single(x.text);
    }
    return this.helped(e, type, does);
  }

  // ---- Questions
  test(e) {
    const [type, does] = e.op.split('.');
    const real = (text, binds) => ({ text, binds, low: 0, high: 1, bool: 'real' });
    if (does === 'eqz') {
      const [a] = e.args;
      const opposite = not(a);
      if (opposite.op !== 'not' && a.op !== 'isTrue') return this.as(opposite, 'bool');
      return real(`!${this.in(this.as(a, 'bool'), UNARY)}`, UNARY);
    }
    const [, name, sign = 's'] = /^([a-z]+)(?:_([su]))?$/.exec(does);
    const [x, y] = e.args.map((a) => this.as(a, LIMITS[type] ? sign : undefined));
    const binds = /^(eq|ne)$/.test(name) ? EQUAL : LESS;
    return real(`${this.in(x, binds + 1)} ${COMPARED[name]} ${this.in(y, binds + 1)}`, binds);
  }

  // One that comes from outside and changes is shared with others.
  globalAt(n) {
    const { import: from, changes } = this.m.globals[n];
    return `${this.names.globals[n]}${from && changes ? '.value' : ''}`;
  }

  // ---- Memory
  helper(e, name) {
    const n = e.memory ?? 0;
    return n ? `memory(${n}).${name}` : name;
  }
  // The address and what is added to it. An address that is a number is written as one.
  address(e) {
    const [a] = e.args;
    const { offset } = e;
    if (a.op === 'i32.const' && (a.value >>> 0) + offset < 2 ** 32) {
      const at = (a.value >>> 0) + offset;
      return `${at < ROUND ? at : wide(at)}${this.comment({ ...a, value: at }, e)}`;
    }
    return `${this.text(a, 'any')}${offset ? `, ${offset < ROUND ? offset : wide(offset)}${this.comment({ ...a, value: offset }, e)}` : ''}`;
  }
  load(e, type, does) {
    const [, bits, sign] = /^load(\d*)_?([su]?)$/.exec(does);
    if (LETTERED[type]) return { text: `${this.helper(e, `load${type}`)}(${this.address(e)})`, binds: ONE };
    const is64 = type === 'i64';
    if (is64 && !bits) return this.plain(`${this.helper(e, 'load64')}(${this.address(e)})`, type);
    const size = Number(bits || 32);
    const text = `${this.helper(e, size === 32 ? 'load32' : `load${bits}_${sign}`)}(${this.address(e)})`;
    const [low, high] = sign === 'u' ? [0, 2 ** size - 1] : [-(2 ** (size - 1)), 2 ** (size - 1) - 1];
    if (!is64) return { text, binds: ONE, low, high };
    const inner = size === 32 && sign === 'u' ? `${text} >>> 0` : text;
    return { text: `BigInt(${inner})`, binds: ONE, low: BigInt(low), high: BigInt(high) };
  }
  store(s) {
    const [type, does] = s.op.split(/\.(.*)/s);
    const [, value] = s.args;
    const bits = /\d+$/.exec(does)?.[0];
    const name = bits ? does : type[0] === 'f' ? `store${type}` : `store${type.slice(1)}`;
    const inner = bits && type === 'i64' ? `low32(${this.text(value, 'any')})` : this.text(value, 'any');
    return `${this.helper(s, name)}(${this.address(s)}, ${inner})`;
  }

  // SIMD and threads: the engine does the instruction itself, in a module with nothing else in it.
  native(e) {
    const { takes, gives, name } = opOf(e.code);
    const { offset = 0, lane, lanes, memory = 0 } = e;
    const word = [
      name.replace(/\W/g, '_'),
      ...(lane !== undefined ? [lane] : []),
      ...(lanes ?? []),
      ...(memory ? [`m${memory}`] : []),
    ].join('_');
    const hasPlace = e.offset !== undefined;
    this.natives.set(word, {
      code: e.code,
      takes: typesOf(takes),
      gives: typesOf(gives),
      hasPlace,
      memory,
      lane,
      lanes,
    });
    const args = e.args.map((a) => this.text(a));
    if (hasPlace) args.splice(1, 0, String(offset));
    return this.plain(`${word}(${args.join(', ')})`, typesOf(gives)[0]);
  }
  given(args) {
    return args.map((a) => `${this.text(a)}${this.comment(a)}`).join(', ');
  }

  static special = {
    'i32.const'(e, want) {
      return this.number(e.value, 'i32', want);
    },
    'i64.const'(e, want) {
      return this.number(e.value, 'i64', want);
    },
    'f32.const'(e) {
      if (Number.isNaN(e.value) && e.bits !== 0x7fc00000) return { text: `f32_of_bits(${wide(e.bits)})`, binds: ONE };
      const short = shortest(e.value);
      return Math.fround(short) === short || !Number.isFinite(short)
        ? pointedNumber(short)
        : { text: `f32(${short})`, binds: ONE };
    },
    'f64.const'(e) {
      if (Number.isNaN(e.value) && e.bits !== 0x7ff8000000000000n)
        return { text: `f64_of_bits(${wide(BigInt.asIntN(64, e.bits))}n)`, binds: ONE };
      return pointedNumber(e.value);
    },
    'v128.const'(e) {
      return { text: `${wide(e.value)}n`, binds: ONE };
    },
    'local.get'(e) {
      return this.plain(this.locals[e.index], e.type);
    },
    'global.get'(e) {
      return this.plain(this.globalAt(e.index), e.type);
    },
    isTrue(e) {
      const v = this.as(e.args[0], 'bool');
      return { ...v, bool: v.bool ?? 'like' };
    },
    not(e) {
      return { text: `!${this.in(this.as(e.args[0], 'bool'), UNARY)}`, binds: UNARY, low: 0, high: 1, bool: 'real' };
    },
    'and also'(e) {
      const [a, b] = e.args.map((x) => this.in(this.as(x, 'bool'), ALSO));
      return { text: `${a} && ${b}`, binds: ALSO, low: 0, high: 1, bool: 'like' };
    },
    'or else'(e) {
      const [a, b] = e.args.map((x) => this.in(this.as(x, 'bool'), ELSE));
      return { text: `${a} || ${b}`, binds: ELSE, low: 0, high: 1, bool: 'like' };
    },
    choose(e) {
      return this.pick(e, e.args);
    },
    select(e) {
      const [a, b, test] = e.args;
      const isFree = [a, b].every((x) => !x.effect && !x.traps && canSwap(test, x));
      if (isFree) return this.pick(e, [test, a, b]);
      return this.plain(`select(${this.text(a)}, ${this.text(b)}, ${this.text(test, 'bool')})`, e.type);
    },
    call(e) {
      return this.plain(`${this.names.functions[e.index]}(${this.given(e.args)})`, e.type);
    },
    call_indirect(e) {
      const [index] = e.args.slice(-1);
      const args = e.args.slice(0, -1);
      const table = this.names.tables[e.table];
      const signature = `'${signatureOf(e.signature)}'`;
      const given = args.length ? [this.given(args)] : [];
      // The module calculates the index after the arguments.
      const text = args.every((a) => canSwap(a, index))
        ? `${table}.call(${[this.text(index, 'any'), signature, ...given].join(', ')})`
        : `${table}.call_last(${[signature, ...given, this.text(index, 'any')].join(', ')})`;
      return this.plain(text, e.type);
    },
    'ref.null': () => ({ text: 'null', binds: ONE }),
    'ref.func'(e) {
      return { text: this.names.functions[e.index], binds: ONE };
    },
    'ref.is_null'(e) {
      return {
        text: `${this.in(this.as(e.args[0]), EQUAL + 1)} === null`,
        binds: EQUAL,
        low: 0,
        high: 1,
        bool: 'real',
      };
    },
    'table.get'(e) {
      return { text: `${this.names.tables[e.table]}.get(${this.text(e.args[0], 'any')})`, binds: ONE };
    },
    'table.size'(e) {
      return this.plain(`${this.names.tables[e.table]}.size()`, 'i32');
    },
    'table.grow'(e) {
      return this.plain(`${this.names.tables[e.table]}.grow(${this.given(e.args)})`, 'i32');
    },
    'memory.size'(e) {
      return this.plain(`${this.helper(e, 'memory_size')}()`, 'i32', { low: 0, high: 65536 });
    },
    'memory.grow'(e) {
      return this.plain(`${this.helper(e, 'memory_grow')}(${this.text(e.args[0], 'any')})`, 'i32');
    },
  };
  pick(e, [test, a, b]) {
    const [x, y] = [this.as(a, 's'), this.as(b, 's')];
    const text = `${this.in(this.as(test, 'bool'), ELSE)} ? ${this.in(x, PICK)} : ${this.in(y, PICK)}`;
    const range = LIMITS[e.type] && { low: least([x.low, y.low]), high: most([x.high, y.high]) };
    return { text, binds: PICK, ...range };
  }

  // ---- Statements
  effect(s) {
    const args = () => s.args.map((a) => this.text(a, 'any')).join(', ');
    const table = this.names.tables[s.table];
    switch (s.op) {
      case 'memory.fill':
        return `${this.helper(s, 'memory_fill')}(${args()})`;
      case 'memory.copy':
        return `${this.helper(s, 'memory_copy')}(${args()}${s.memory2 !== s.memory ? `, ${s.memory2}` : ''})`;
      case 'memory.init':
        return `${this.helper(s, 'memory_init')}(${s.data}, ${args()})`;
      case 'data.drop':
        return `drop_data(${s.data})`;
      case 'elem.drop':
        return `drop_elements(${s.element})`;
      case 'table.set':
      case 'table.fill':
        return `${table}.${s.op.slice(6)}(${args()})`;
      case 'table.copy':
        return `${table}.copy(${args()}${s.table2 !== s.table ? `, ${s.table2}` : ''})`;
      case 'table.init':
        return `${table}.init(${s.element}, ${args()})`;
      default:
        return /^[if]\d\d\.store/.test(s.op) ? this.store(s) : this.native(s).text;
    }
  }
}
const LETTERED = { f32: true, f64: true };
// What a person would have written for a number of 32 bits.
function shortest(n) {
  for (let digits = 1; digits < 9; digits++)
    if (n && Math.fround(Number(n.toPrecision(digits))) === n) return Number(n.toPrecision(digits));
  return n;
}
function pointedNumber(n) {
  const text = Object.is(n, -0) ? '-0' : String(n);
  return { text, binds: text.startsWith('-') ? UNARY : ONE };
}

// ---- Functions

const INDENT = '  ';
class Lines extends Printer {
  // Finds the statement that can declare each variable: the first that has to do with it, if that gives it a value
  // and
  // stands in the same list as all others, or outside of them. The rest is declared in front.
  declare({ body, types, given, own }) {
    const uses = new Map(); // Statement -> its variables, with those of the statements in it
    const read = (e, all) => {
      if (e.op === 'local.get') all.add(e.index);
      for (const a of e.args) read(a, all);
    };
    const note = (s) => {
      const all = new Set(s.do === 'set' ? [s.to] : s.do === 'several' ? s.to : []);
      for (const e of valuesOf(s)) read(e, all);
      for (const x of inside(s).flat()) for (const v of note(x)) all.add(v);
      uses.set(s, all);
      return all;
    };
    const early = [];
    const place = (v, list) => {
      const [s, ...more] = list.filter((x) => uses.get(x).has(v));
      if (s.do === 'set' && s.to === v && !s.value.reads.includes(v)) return this.declares.add(s);
      const holders = inside(s).filter((inner) => inner.some((x) => uses.get(x).has(v)));
      const isInOne = !more.length && holders.length === 1 && !valuesOf(s).some((e) => e.reads.includes(v));
      return isInOne ? place(v, holders[0]) : early.push(v);
    };
    const all = new Set(body.flatMap((s) => [...note(s)]));
    for (const v of all) if (v >= given) place(v, body);
    return early.sort((a, b) => a - b).map((v) => ({ v, isOwn: v < own, type: types[v] }));
  }
  // [{ depth, text, at: positions of the instructions that this line does }]
  print(f, lifted) {
    this.lines = [];
    this.locals = this.names.variables(f, lifted);
    this.declares = new Set();
    this.named = new Set(); // Labels that a jump needs
    this.inner = []; // Labels of the loops and switches around the statement that is written
    const early = this.declare(lifted);
    const params = this.locals.slice(0, lifted.given).join(', ');
    this.line(0, `function ${this.names.functions[f.index]}(${params}) {`, []);
    // A variable of the module is 0 before its first value. Those that the lifter added always get one first.
    const zero = ({ isOwn, type }) =>
      isOwn ? ` = ${{ i64: '0n', v128: '0n', i32: '0', f32: '0', f64: '0' }[type] ?? 'null'}` : '';
    for (let n = 0; n < early.length; n += 8)
      this.line(
        1,
        `let ${early
          .slice(n, n + 8)
          .map((d) => `${this.locals[d.v]}${zero(d)}`)
          .join(', ')};`,
        [],
      );
    const from = this.arms;
    this.arm(lifted.body, 1);
    this.armsOf.set(f.index, { from, to: this.arms });
    this.line(0, '}', []);
    return this.lines;
  }
  line(depth, text, at) {
    this.lines.push({ depth, text, at: [...new Set(at)].sort((a, b) => a - b) });
  }
  arms = 0;
  armsOf = new Map(); // Function -> its first arm and the one after its last
  arm(list, depth) {
    if (this.counted) this.line(depth, `tick(${this.arms++});`, []);
    this.list(list, depth);
  }
  list(list, depth) {
    for (const s of list) this.statement(s, depth);
  }
  whereOf(s) {
    return [...s.at, ...valuesOf(s).flatMap(positions)];
  }
  statement(s, depth) {
    const at = this.whereOf(s);
    const say = (text) => this.line(depth, text, at);
    const value = (e) => `${this.text(e)}${this.comment(e)}`;
    switch (s.do) {
      case 'set':
        return say(`${this.declares.has(s) ? 'let ' : ''}${this.locals[s.to]} = ${value(s.value)};`);
      case 'several':
        return say(`[${s.to.map((v) => this.locals[v]).join(', ')}] = ${value(s.value)};`);
      case 'global':
        return say(`${this.globalAt(s.index)} = ${value(s.value)};`);
      case 'store':
        return say(`${this.effect(s)};`);
      case 'run':
        return say(`${this.text(s.value, 'bool')};`);
      case 'trap':
        return say("trap('unreachable');");
      case 'return': {
        const list = s.values.map(value);
        return say(list.length > 1 ? `return [${list.join(', ')}];` : `return${list.length ? ` ${list[0]}` : ''};`);
      }
      case 'leave':
        return say(`break L${s.label};`);
      case 'exit':
        return say(this.inner.at(-1) === s.label ? 'break;' : `break L${this.marked(s.label)};`);
      case 'again':
        return say(
          this.inner.findLast((l) => l !== null) === s.label ? 'continue;' : `continue L${this.marked(s.label)};`,
        );
      case 'if':
        return this.question(s, depth, at);
      case 'block':
        this.line(depth, `L${s.label}: {`, at);
        this.list(s.body, depth + 1);
        return this.line(depth, '}', []);
      case 'repeat':
      case 'while':
      case 'until':
        return this.loop(s, depth, at);
      case 'switch':
        return this.choice(s, depth, at);
      default:
        throw new Error(`There is no way to write ${s.do}`);
    }
  }
  question(s, depth, at, before = '') {
    this.line(depth, `${before}if (${this.text(s.test, 'bool')}) {`, at);
    this.arm(s.yes, depth + 1);
    const [only, ...more] = s.no;
    if (only?.do === 'if' && !more.length) return this.question(only, depth, this.whereOf(only), '} else ');
    if (only) {
      this.line(depth, '} else {', []);
      this.arm(s.no, depth + 1);
    }
    return this.line(depth, '}', []);
  }
  marked(label) {
    this.named.add(label);
    return label;
  }
  loop(s, depth, at) {
    const here = this.lines.length;
    const before = this.named;
    this.named = new Set();
    this.inner.push(s.label);
    const open = s.do === 'until' ? 'do {' : `while (${s.do === 'while' ? this.text(s.test, 'bool') : 'true'}) {`;
    this.line(depth, open, s.do === 'until' ? [] : at);
    this.arm(s.body, depth + 1);
    this.inner.pop();
    this.line(depth, s.do === 'until' ? `} while (${this.text(s.test, 'bool')});` : '}', s.do === 'until' ? at : []);
    if (this.named.has(s.label)) this.lines[here].text = `L${s.label}: ${open}`;
    for (const label of this.named) before.add(label);
    this.named = before;
  }
  choice(s, depth, at) {
    this.line(depth, `switch (${this.text(s.value, 'u')}) {`, at);
    this.inner.push(null);
    const arm = (heads, body) => {
      heads.slice(0, -1).forEach((h) => this.line(depth + 1, `${h}:`, []));
      this.line(depth + 1, `${heads.at(-1)}: {`, []);
      this.arm(body, depth + 2);
      if (!JUMPED.has(body.at(-1)?.do)) this.line(depth + 2, 'break;', []);
      this.line(depth + 1, '}', []);
    };
    for (const { values, body } of s.cases) arm(values.map((n) => `case ${n}`), body); // prettier-ignore
    if (s.other.length) arm(['default'], s.other);
    this.inner.pop();
    this.line(depth, '}', []);
  }
}
const JUMPED = new Set(['leave', 'again', 'exit', 'return', 'trap']);

export const printerFor = (m, names, options) => new Lines(m, names, options);
export const textOf = (lines) => lines.map(({ depth, text }) => INDENT.repeat(depth) + text).join('\n');
