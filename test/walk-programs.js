// Random programs for the walk, of what an instruction keeps from one round to the next: literals in literals, values
// that a built-in function changes where nobody sees it, functions that run in the middle of a loop, and variables of
// the page. The same seed gives the same program.
import { randomFrom } from '../bench/blind/random.js';

const NAMES = ['a', 'b', 'c'];
export function keepsOf(seed) {
  const { below, pick } = randomFrom(seed);
  const number = () => pick([below(9), -below(4), below(3) / 2, 1e9 + below(5)]);
  const known = () => pick([number(), number(), `'t${below(4)}'`, 'true', 'null']);
  // A list or an object as it stands in the code
  const literal = (depth, isPlain) => {
    const entry = () =>
      pick([known, known, () => (isPlain ? known() : pick(['i', 'g', 's % 7'])), () => literal(depth - 1, isPlain)])();
    if (!depth) return known();
    if (below(2)) return `[${Array.from({ length: below(5) }, entry).join(', ')}]`;
    return `{ ${NAMES.slice(0, 1 + below(3)).map((name) => `${name}: ${entry()}`).join(', ')} }`; // prettier-ignore
  };
  const list = () => pick(['l', 'm', 'kept', 'o.b']);
  const at = () => pick([below(4), below(4), 'i % 3', "'length'", `'${below(3)}'`]);
  const place = () => pick([() => `${list()}[${pick([below(4), below(4), 'i % 3'])}]`, () => `o.${pick(NAMES)}`, () => 'g', () => 'h'])(); // prettier-ignore
  const value = () => pick([number, () => 'i', () => `${list()}[${at()}]`, () => `o.${pick(['a', 'c'])}`, () => 'g + 1', () => pick(['ONE', 'TWO', 'THREE + i']), () => `n(${place()})`])(); // prettier-ignore
  // What a built-in function reads whole
  const whole = () =>
    pick([
      list,
      list,
      () => 'o',
      () => 'all',
      () => literal(3),
      () => pick(['bytes', 'tagged', 'table', 'wide', 'pairs', 'late']),
    ])();
  const statement = (depth) =>
    pick([
      () => `${place()} = ${value()};`,
      () => `${place()} = ${value()};`,
      () => `s += t(JSON.stringify(${whole()}));`,
      () => `s += t(JSON.stringify(${whole()}));`,
      () => `s += t(String(${whole()}));`,
      () => `s += n(${value()}) + n(${list()}[${at()}]);`,
      () => `s += Object.keys(${pick(['o', 'l', 'all'])}).length + n(Object.values(o)[0]);`,
      () => `${pick(['l', 'm'])} = ${literal(2)};`,
      () => `o = { a: ${known()}, b: [${known()}, ${literal(1)}], c: ${literal(2)} };`,
      () => `l?.push?.(${value()}); s += n(m?.pop?.());`,
      () => `${pick(['kept', 'kept', 'l'])}.${pick(['sort', 'reverse'])}?.(); s += n(kept[${below(3)}]);`,
      () => `delete ${pick(['o.a', 'kept[1]', 'l[0]'])}; s += n(o.a) + n(kept[1]);`,
      () => `Object.assign(${pick(['o', 'kept'])}, ${pick(['{ a: i }', '[i, 7]', 'l'])}); s += n(o.a) + n(kept[0]);`,
      () => `bytes[${below(4)}] = ${value()}; s += bytes[${pick(['0', 'i % 4'])}];`,
      () => `kept.forEach((v, k) => { ${pick(['s += n(v);', 'l[k] = v;', 'g = k;'])} });`,
      () =>
        `s += n(Math.max(...${pick(['kept', '[i, 4]', '[l, 2]'])})) + f${below(3)}.apply(null, ${list()}?.concat?.(1) ?? []);`,
      () => `Math.max.apply(null, ${pick(['kept', '[g, i]', 'm'])} ?? []); s += n(kept[${below(3)}]);`,
      () =>
        `Reflect.set(${pick(['o', 'kept'])}, ${pick(["'a'", '0'])}, ${pick([literal(1), 'i', known()])}); s += t(o.a) + n(kept[0]);`,
      () =>
        `kept.${pick(['fill([i], 1, 2)', 'splice(0, 1, [9, i])', 'unshift(i)', 'copyWithin(0, 1, 3)', 'fill(i)'])}; s += t(kept[0]) + n(kept[1]);`,
      () => `${pick(['bytes', 'tagged', 'table', 'wide', 'n', 'late'])}.${pick(NAMES)} = ${value()};`,
      () => `${list()}[${below(3)}] = i + ${below(3)}; s += f${below(3)}.apply(null, ${list()}) + n(${list()}[0]);`,
      () => `odd.${pick(NAMES)} = ${value()}; s += t(odd.${pick(NAMES)}) + n(odd.a);`,
      () =>
        // The value of a place that a reviver wrote is replaced by what the next call gives.
        `JSON.parse('[1, 2]', function (k, v) { if (k === '0') this[1] = ${value()}; if (k) return [v]; s += n(v[1]); return v; });`,
      () => `s += f${below(3)}(${value()});`,
      () => `${pick(['with (o) { a = i; s += n(a); }', "eval('g = g + 1');", 'all.push([i, [l, 1]]);'])}`,
      () => `if (${value()} > ${below(6)}) { ${depth ? statement(depth - 1) : 's++;'} }`,
      () => (depth ? `for (let j = 0; j < 2; j++) { ${statement(depth - 1)} ${statement(depth - 1)} }` : 's--;'),
      () => `try { if (i % 2) throw [i, ${literal(1)}]; s++; } catch (e) { s += t(JSON.stringify(e)) + n(e[0]); }`,
    ])();
  const some = (count) => Array.from({ length: count }, () => statement(1)).join('\n  ');
  const made = [0, 1, 2].map((n) => `function f${n}(x) { let s = x | 0, i = ${n}; ${some(1 + below(2)).replace(/f[0-2](?=[(.])/g, n ? `f${n - 1}` : 'n')} return n(s); }`); // prettier-ignore
  return `var g = 1; let h = 2; const n = (v) => (typeof v === 'number' && v === v ? v : 1), t = (v) => (v ? v.length : 0);
let l = ${literal(2, true)}, m = [1, ${literal(1, true)}], o = { a: 1, b: [3, [4]], c: { a: [5] } };
var ONE = 11, TWO = 't2', THREE = 3;
class Tagged { a = 1; b = [2]; }
class Table extends Map { a = [1]; }
class Wide extends Uint8Array { a = [3]; }
const kept = [5, 3, [1, 2], 4], all = [], bytes = new Uint8Array(4), tagged = new Tagged(), table = new Table(), wide = new Wide(2), pairs = new Map([[1, [2]]]);
const late = new Date(0), odd = new Proxy({}, { get: (_, name) => (name === 'a' ? [g] : g) });
${made.join('\n')}
let s = 0;
for (let i = 0; i < ${3 + below(4)}; i++) {
  l ??= []; m ??= []; o ??= {}; o.b ??= [];
  ${some(3 + below(5))}
}
Math.trunc(n(s));`;
}

// With more places than a walk keeps the formulas of. It throws old ones away in the middle of a loop, and in functions
// that run there.
export function manyPlacesOf(seed) {
  const { below, pick } = randomFrom(seed);
  const [first, second] = [20_000 + below(12_000), 11_000 + below(7000)];
  const from = () => pick(['i', `i % ${2 + below(9)}`, 's & 7', 'a[i % 60]']);
  return `const a = [], b = { x: [] }; let s = 0;
function fill(list, count, k) { for (let i = 0; i < count; i++) list[i] = k + ${from().replace('a[', 'list[')}; return list[${below(60)}]; }
s += fill(a, ${first}, 1) | 0;
for (let i = 0; i < 4; i++) { const was = a[${below(60)}] + i; a[i] = was * 2; b.x[i] = ${from()};
  if (i === 2) s += a.indexOf(-1) + [a, b.x, [1]].indexOf(0);
  s += fill(i % 2 ? b.x : [], ${second}, i) | 0; s = (s + was + a[i] + b.x[i] + (a[${first - 9} + i] | 0)) | 0; }
s;`;
}
/** Random places for a walk from the middle: [[begin, end] …] as parts of the whole, in their order. */
export function placesOf(seed) {
  const { below } = randomFrom(seed);
  const begins = Array.from({ length: 6 }, () => below(1000) / 1000).sort((a, b) => a - b);
  return begins.map((from) => [from, Math.min(1, from + (1 + below(300)) / 1000)]);
}

// Generators and async functions that wait for each other, scopes that closures keep, errors, loops over names, calls
// from a built-in function, and recursion: what runs or waits when a walk begins somewhere in the middle.
// that a built-in function calls, and recursion: what runs or waits when a walk begins somewhere in the middle.
export function middlesOf(seed) {
  const { below, pick } = randomFrom(seed);
  const value = () =>
    pick(['i', 'x', 'at', `${below(9)}`, 'l[i % 3]', 'l.length', 'o.a', 'n(e)', 'up()', '`${x}`.length']);
  function statement(depth, isPaused) {
    const inner = () => statement(depth - 1, isPaused);
    const flat = [
      () => `out += n(${value()});`,
      () => `at = ${value()};`,
      () => `l.push(${value()}); out += l.length;`,
      () => `out += n(l.pop()) + l.length;`,
      () => `l[${pick(['0', 'i % 3', 'l.length'])}] = ${value()};`,
      () => `o = { a: ${value()}, b: [${value()}, 2] }; out += n(o.b[0]);`,
      () => `out += [1, 2].map((v) => v + n(${value()}))[${below(2)}];`,
      () => `[3, ${below(4)}].forEach((v) => { l.push(v); at = n(at) + v; });`,
      () => `out += n(turn(waiting[${below(3)}], ${value()}));`,
      () => `if (x > 0) out += work(x - 1, ...l.slice(0, ${below(3)}));`,
      () => `{ const { a, ...rest } = o; out += n(a) + n(rest.b?.[1]); }`,
      () => `out += n(new Point(${value()}).sum);`,
      () => `try { out += fails(${value()}); at = 1; } catch (e) { out += n(e); }`,
      ...(isPaused ? [() => `x = n(${isPaused} ${value()});`, () => `out += n(${isPaused} at);`] : []),
    ];
    const deep = [
      () => `{ let at = ${pick(['x', 'e', 'l[1]', '3'])}; const up = () => at++; ${inner()} out += up(); ${inner()} }`,
      () =>
        `for (let i = 0; i < ${1 + below(3)}; i++) { let at = i; kept.push(() => (at += x)); ${inner()} out += n(kept.at(-1)()); }`,
      () =>
        `try { ${inner()} if (i % 2 === ${below(2)}) throw ${value()}; ${inner()} } catch (e) { out += n(e); ${inner()} }`,
      () => `try { ${inner()} } finally { out++; }`,
      () => `for (const k in o) { ${inner()} out += k.length + n(o[k]); }`,
      () => `for (const v of [${value()}, 2]) { ${inner()} }`,
      () => `if (${value()} > ${below(5)}) { ${inner()} } else { ${inner()} }`,
    ];
    return pick(depth ? [...flat, ...deep, ...deep, ...deep] : flat)();
  }
  const body = (
    count,
    isPaused,
  ) => `let out = 0, at = 1, i = 0, e = 2, l = [x, 5, 6], o = { a: x, b: [1] }; const up = () => at;
  ${Array.from({ length: count }, () => statement(2, isPaused)).join('\n  ')}
  return out;`;
  return `let calls = 0; const kept = [], n = (v) => (typeof v === 'number' && v === v ? v % 1e6 : 1);
class Point { #x; constructor(x) { this.#x = x; this.y = 2; } get sum() { return n(this.#x) + this.y; } }
const turn = (g, v) => { if (!g || calls++ > 40) return 0; try { return g.next(v).value; } catch (e) { return 7; } };
function fails(x) { let sum = 0; for (let i = 0; i < 3; i++) sum += n(x) + i; if (sum % 2) throw sum; return sum; }
function work(x, ...more) { if (calls++ > 40) return more.length; ${body(2 + below(2))} }
function* gives(x) { ${body(2 + below(3), 'yield')} }
async function waits(x) { ${body(1 + below(3), 'await')} }
const waiting = [gives(1), gives(2)]; waiting.push(gives(3));
let s = 0; for (let i = 0; i < 3; i++) { s += n(turn(waiting[i], i)) + work(i, 1, 2); waits(i).then((v) => { s += work(v % 3); }); s += n(turn(waiting[i % 2], s)); }
s;`;
}

// Calculations with BigInts of all sizes, beside numbers, texts and everything else that V8 takes there or answers with
// an error.
export function bigIntsOf(seed) {
  const { below, pick } = randomFrom(seed);
  const digits = (count) => Array.from({ length: count }, () => pick([...'0123456789abcdef', '0', 'f', 'f'])).join('');
  const small = () => `${pick(['', '-'])}${below(12)}n`;
  const literal = () =>
    pick([small, small, small, () => `${pick(['', '-'])}0x${digits(pick([8, 16, 16, 17, 24, 32, 40, 64]))}n`])();
  const big = () => pick([literal, () => pick(['a', 'b', 'c', 'l[i % 3]', 'o.x', 'h']), () => pick(['a', 'b', 'c'])])();
  const other = () =>
    pick(['i', '1.5', '-0', 'NaN', 'Infinity', '2 ** 70', 'true', 'null', 'undefined', '{}', "''", `'${below(9)}'`, "'0x1f'", "' -7 '", "'1n'", "'q'", "'-0x5'"]); // prettier-ignore
  const any = () => (below(4) ? big() : other());
  const sum = () => `${big()} ${pick(['+', '-', '*', '*', '/', '%', '&', '|', '^'])} ${any()}`;
  const value = () =>
    pick([
      sum,
      sum,
      sum,
      () => `(${sum()}) ${pick(['+', '-', '*', '/', '%', '&', '|', '^'])} (${sum()})`,
      () =>
        `${big()} ${pick(['<<', '>>'])} ${pick([`${pick(['', '-'])}${below(200)}n`, `${16000 + below(800)}n`, 'BigInt(i)', '-99999999999999999999n', '1'])}`,
      () =>
        `(${pick(['0n', '1n', '-1n', '2n', '-3n', 'a', 'b'])}) ** ${pick([`${below(9)}n`, `${below(200)}n`, '-1n', '16383n', '16384n', '16385n', '2'])}`,
      () => `${pick(['-', '~'])}${big().replace(/^-/, '')}`,
      () => `-(${big()})`,
      () => `0n ${pick(['<<', '>>', '>>>'])} ${pick(['20000n', '16384n', '16385n', '-20000n'])}`,
      () => `${pick([`+${pick(['a', 'b'])}`, `a >>> ${big()}`, 'b >>> 1'])}`,
      () => `BigInt.asUintN(${pick([8, 32, 64])}, ${big()})`,
      () => `BigInt(${pick(['i', "'12'", '2 ** 60', '1.5'])})`,
      () => `(${other()}) ${pick(['-', '*', '|', '>>', '**'])} ${big()}`,
    ])();
  const asked = () =>
    pick([
      () => `${any()} ${pick(['<', '>', '<=', '>=', '==', '!=', '===', '!=='])} ${big()}`,
      () => `${big()} ${pick(['<', '>', '<=', '>=', '==', '===', '=='])} ${any()}`,
      () => `!${big().replace(/^-/, '')}`,
      () => `typeof ${big().replace(/^-/, '')} === 'bigint'`,
      () => big(),
    ])();
  const text = () => pick([() => `\`\${${big()}}\``, () => `'x' + ${big()}`, () => `${big()} + '-'`, () => `String(${big()})`])(); // prettier-ignore
  const statement = (depth) => {
    const inner = () => statement(depth - 1);
    const flat = [
      () => `${pick(['a', 'b', 'c'])} = ${value()};`,
      () => `${pick(['a', 'b', 'c'])} = ${value()};`,
      () => `${pick(['a', 'b', 'c'])}${pick(['++', '--'])};`,
      () => `${pick(['l[i % 3]', 'o.x', 'h', 'o[c]', 'l[1n]', 'w[0]'])} = ${value()};`,
      () => `s += (${text()}).length;`,
      () => `s += ${asked()} ? 1 : 2;`,
      () => `s += n(${pick(['l[1n]', 'o[a]', 'o[5n]', 'words[a & 1n]', '[b, 1].length', 'w[1]', 'l.indexOf(a)'])});`,
      () => `bytes[0] = ${pick(['1', 'a'])}; s += bytes[0];`,
      () => `m.set(a, s); s += n(m.get(b));`,
      () =>
        `l.${pick(['sort()', 'reverse()', `fill(${big()}, 1)`, 'unshift(a)', 'copyWithin(0, 1)'])}; s += (l[0] + l[1]) % 5n ? 1 : 2;`,
      () =>
        `w.${pick([`fill(${big()})`, `set([${big()}, 1n])`, 'sort()'])}; s += w[0] === w[1] ? 1 : 3; bytes.fill(3); s += bytes[0];`,
    ];
    const deep = [
      () => `if (${asked()}) { ${inner()} } else { ${inner()} }`,
      () => `for (let k = 0n; k < ${1 + below(3)}n; k++) { ${inner()} l.push(k); }`,
      () => `switch (${big()}) { case 1n: ${inner()} break; case ${literal()}: ${inner()} break; default: s++; }`,
      () => `s += f(${big()}, ${any()});`,
    ];
    return `try { ${pick(depth ? [...flat, ...deep] : flat)()} } catch (e) { s++; }`;
  };
  const some = (count) => Array.from({ length: count }, () => statement(1)).join('\n  ');
  return `const n = (v) => (typeof v === 'number' && v === v ? v : 1); var h = 3n; let s = 0;
let a = 5n, b = BigInt('${1 + below(1e9)}'), c = -1n; const l = [1n, 2, -7n], o = { x: 4n, 5: 8 }, words = [6, 7];
const w = new BigInt64Array(2), bytes = new Uint8Array(1), m = new Map();
function f(x, y) { let i = 1; ${some(2).replaceAll('f(', 'n(')} return n(x) + (typeof y === 'bigint' ? 2 : 1); }
for (let i = 0; i < 3; i++) {
  ${some(8 + below(6))}
}
s;`;
}
// Functions that a built-in one calls from deeper and deeper in it. V8 says that the first of them has ended only when
// the next one is over, so it lies between others that run.
export function endedOf(seed) {
  const { below, pick } = randomFrom(seed);
  const statement = () =>
    pick([
      's++;',
      `for (let i = 0; i < ${1 + below(3)}; i++) s += i;`,
      `at = s % ${2 + below(5)};`,
      `if (s % 2) return ${pick(['s', 'at', '[s, at]'])};`,
      `try { if (s % 3 === 1) throw at; } catch (e) { s += e; }`,
      `if (turns++ < 6) s += run${below(2)}(1);`,
      `[2, 1].forEach((v) => { s += v; });`,
    ]);
  const some = () => Array.from({ length: 1 + below(4) }, statement).join(' ');
  const called = () => `deep(${below(4)}, () => { let at = s; ${some()} return at; })`;
  const calls = () =>
    pick([
      () => `JSON.stringify([${Array.from({ length: 2 + below(4) }, called).join()}]).length`,
      () => `JSON.stringify({ a: ${called()}, get b() { let at = 1; ${some()} return ${called()}; } }).length`,
      () => `Array.from(three(), (v) => { let at = v; ${some()} return at; }).length`,
      () => `[3, 1, 2].sort((a, b) => { let at = a; s += at; return a - b; })[0]`,
    ])();
  const run = (n) => `function run${n}(x) { let at = x; s += ${calls()}; ${some()} s += ${calls()}; return at; }`;
  return `let s = 0, turns = 0; const deep = (n, toJSON) => (n ? [deep(n - 1, toJSON)] : { toJSON });
function three() { let n = 0; return { [Symbol.iterator]: () => ({ next() { n++; return { done: n > 3, value: n }; } }) }; }
${run(0)}
${run(1)}
for (let i = 0; i < 3; i++) { run0(i); run1(i); }
s;`;
}
// VMs whose handlers do to their lists and objects what functions of the language can do to them, and whose registers
// lie in lists, in objects, in variables that functions share and in those of the interpreter.
export function handlersOf(seed) {
  const { below, pick } = randomFrom(seed);
  const list = () => pick(['S', 'S', 'M', 'M', 'o.l', 'w', 'later']);
  const value = () =>
    pick(['a', 'i', 'r', 'k', `${below(9)}`, 'o.x', 'S.length', 'M[a % 5]', 'S[S.length - 1]', "'t' + a", 'undefined']);
  const statement = () =>
    pick([
      () => `${list()}.push(${value()});`,
      () => `${list()}.push(${value()}, ${value()});`,
      () => `r = n(${list()}.pop());`,
      () => `${list()}.length = ${pick(['0', '1', 'a % 4', `${pick(['S', 'M'])}.length >> 1`])};`,
      () => `${list()}[${pick(['0', 'a % 7', 'S.length'])}] = ${value()};`,
      () => `r = n(${list()}[${pick(['0', '1', 'a % 7'])}]);`,
      () =>
        `${list()}.${pick(['shift()', 'reverse()', `unshift(${value()})`, `splice(${below(3)}, ${below(3)})`, `splice(1, 1, ${value()})`, 'sort()', `fill(${value()}, ${below(3)})`, 'copyWithin(0, 1)'])};`,
      () => `r = ${list()}.${pick(['shift', 'pop'])}() === undefined ? 1 : 2;`,
      () => `k = ${value()};`,
      () => `o.x = ${value()};`,
      () => `o = { x: ${value()}, l: ${pick(['S', '[]', 'M', '[a, 2]'])} };`,
      () => `t[${below(4)}] = a; t.${pick(['fill(3, 1)', 'reverse()', 'set([1, 2], 1)', 'sort()'])}; r = t[1];`,
      () => `o[[a]] = ${value()};`,
      () => `o[${pick(['mark', 'Symbol.iterator'])}] = ${value()};`,
      () => `if (deep < 1) r = n(${pick(['run', 'other'])}([${below(6)}, 2, ${below(6)}, 5, 6, 0], a % 5));`,
      () => `outside(${list()});`,
      () => `calls[a % 2](${list()});`,
      () => `{ class Point { y = ${value()}; } r = n(new Point().y) + Point.name.length; }`,
      () =>
        `{ const one = ${list()}; one.length = 1; one[1] = ${value()}; ${pick(['Object.assign(one, { q: 1 });', '[6].forEach([].push, one);'])} }`,
      () =>
        `{ const one = ${list()}; ${pick(['one[1] = 5;', 'one.push(a);', 'one.pop();', ''])} calls[a % 2](one); ${pick(['one.reverse();', 'one[0] = 4;', 'one.length = 1;', ''])} }`,
      () => `[1, 2].forEach((v) => { ${list()}.push(v); });`,
      () => `for (let j = 0; j < ${1 + below(3)}; j++) ${list()}.${pick(['push(j)', 'pop()', 'shift()'])};`,
      () => `if (a % 2) { S = ${pick(['[]', 'M', 'S.slice(1)'])}; }`,
      () => `with (o) { x = ${value()}; r = n(x); }`,
    ])();
  const handler = () => Array.from({ length: 1 + below(3) }, statement).join(' ');
  const count = 6;
  const cases = (first) =>
    Array.from({ length: count }, (_, at) => `case ${at + first}: ${handler()} break;`).join('\n        ');
  const code = Array.from({ length: 24 + below(30) }, () => [below(count), below(12)]).flat();
  const run = (name) => `function ${name}(C, input) {
  let S = [input, 1, 2], M = [3, , 4], r = 0, p = 0, i = 0; var o = { x: 1, l: later }; const own = () => r++;
  deep++;
  try {
    while (p < C.length) {
      const op = C[p++], a = C[p++]; i++;
      switch (op) {
        ${cases(0)}
      }
      ${pick(['', 'own();', 'if (i % 5 === 0) outside(S);'])}
    }
  } finally { deep--; }
  return S.length + n(r);
}`;
  return `var k = 0, deep = 0, later = [7, 8, 9]; const n = (v) => (typeof v === 'number' && v === v ? v : 1), mark = Symbol('mark');
const w = [1, 2, 3], t = new Uint8Array(4);
function outside(list) { if (list.length > 40) list.length = 3; ${pick(['list.reverse();', 'list.push(5);', 'list.shift();', 'list[0] = later;', 'list.sort((a, b) => a - b);', ''])} later.${pick(['push(1)', 'shift()', 'reverse()', 'unshift(2)', 'sort((a, b) => a - b)'])}; if (later.length > 9) later.length = 2; }
const calls = [outside, (list) => { ${pick(['list[1] = 6;', 'list.push(1, 2);', 'list.length = 1;'])} ${pick(['list.pop();', 'list.shift();', 'list[0] = 3;', 'list.fill(4);'])} }];
${run('run')}
${run('other')}
outside(w); const program = [${code}]; let s = 0;
for (let round = 0; round < 2; round++) { s += run(program, round); outside(w); outside(later); }
s;`;
}
