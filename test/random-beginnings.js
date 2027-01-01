// Scripts with a small VM that gets what it works with in one of many ways: as an argument, out of a list or an object
// that came in, through a copy, a condition or the page. What the VM itself does is always the same.

const PROGRAM = [0, 5, 3, 4, 0, 1, 9, 5, 4, 1, 6, 0, 4, 0, 2];
const pick = (random, all) => all[random(all.length)];

// What a register or a list begins with. `x` is a number, `y` another one or missing, `l` a list, `o` an object with a
// number and a list, `k` a number of the script.
const NUMBERS = [
  ...['x', 'x', 'y', 'k', '7', 'x + 1', 'x * 2 + k', '-x', 'l[0]', 'l[1]', 'l[l.length - 1]', 'l.length', 'o.a'],
  ...['o.b[0]', 'arguments[0]', 'arguments.length', 'rest[0]', 'x ?? 3', 'y ?? 3', 'x > 3 ? x : 7', 'x > 3 ? 7 : 8'],
  ...['x > 3 ? l[0] : l[1]', 'y === undefined ? 4 : y', '[x][0]', '[x, k][1]', '({ a: x }).a', '(() => x)()'],
  ...['own(x)', 'own(3)', 'own(l[0])', 'Number(x)', 'Math.max(x, 2)', 'Math.max(1, 2)', 'parseInt(String(x))'],
  ...[
    '[].slice.call(arguments, 1)[0]',
    '[].slice.call(arguments)[0]',
    '[...l][1]',
    'l.concat([1])[0]',
    'tables[x & 1][0]',
  ],
  ...['tables[1][0]', 'l.map((v) => v)[0]', 'new Map([[1, x]]).get(1)', 'PAGE', 'globalThis.PAGE', 'OWN', 'FIELD.a'],
  ...[
    'FIELD.b[1]',
    'globalThis.FIELD.a',
    '`${x}`.length',
    'JSON.parse("5")',
    'x && y',
    'Object.keys(o).length',
    'found.v',
  ],
];
const LISTS = [
  ...[
    'l',
    'l',
    'l',
    'o.b',
    '[x, k]',
    '[1, 2, 3]',
    'l.slice()',
    'l.slice(1)',
    '[...l]',
    'rest',
    '[].slice.call(arguments)',
  ],
  ...['x > 3 ? l : [1, 2]', 'x > 3 ? [4, 8] : [1, 2]', 'tables[x & 1]', 'tables[0]', 'Array.from(l)', 'l.concat([x])'],
  ...[
    'FIELD.b',
    'globalThis.LIST',
    'LIST',
    'new Array(3).fill(x)',
    'new Array(3).fill(1)',
    'own([x, 2])',
    'JSON.parse("[1,2,3]")',
  ],
  ...['arguments', 'found.w', 'l.filter((v) => v > 2)', 'new Uint8Array(l)', 'made'],
];
const STATEMENTS = [
  ...[
    'l[0] = x;',
    'l[1] = 3;',
    'l[x & 1] = 3;',
    'l[x & 1] = k;',
    'l.push(4);',
    'l.fill(x);',
    'l.fill(2);',
    'l = l.slice(1);',
  ],
  ...[
    'l = [...l, x];',
    'l = l.slice(x & 1);',
    'if (x > 2) l[1] = 3;',
    'if (x > 99) l[1] = 3;',
    'if (x > 99) return 0;',
  ],
  ...['try { if (x > 3) throw 1; k = 2; } catch { k = 4; }', 'try { if (x > 99) throw 1; k = 2; } catch { k = 4; }'],
  ...['if (x > 3) k = 5; else k = 6;', 'k = x; k = 3;', 'k = x;', 'k = l[0];', 'for (const v of l) k = v;', 'o.a = 1;'],
  ...[
    'for (let n = 0; n < l.length; n++) k += 1;',
    'for (let n = 0; n < 3; n++) made[n] = l[n];',
    'o.b = l;',
    'o = { a: x, b: l };',
  ],
  ...[
    'o = { a: 3, b: [x, 2] };',
    'PAGE = x;',
    'PAGE = 4;',
    'LIST = l;',
    'LIST = [1, x];',
    'FIELD.a = x;',
    'globalThis.PAGE = k;',
  ],
  ...[
    'x = x + 1;',
    'x = x;',
    'x = 6;',
    'y = x;',
    'made = l.map((v) => v + 1);',
    'Object.assign(o, { a: 4 });',
    'l.sort();',
  ],
  ...[
    'switch (x) { case 5: k = 8; break; default: k = 9; }',
    'k = x > 3 && x < 9 ? 1 : 2;',
    'made = Object.values(o.b);',
  ],
  ...[
    'arguments[0] = 4;',
    'for (const n of [1, 2]) { if (n > x) break; k += n; }',
    'LIST[0] = x;',
    'found.v = x;',
    'found.w = l;',
  ],
  ...[
    'found = [{ v: 1, w: [1, 2] }, { v: 2, w: [3, 4] }][x & 1];',
    'k = own(k);',
    'k = [].concat(l).length;',
    'delete l[0];',
  ],
];
// How the numbers of the program are read
const CODES = {
  plain: ['c[p++]', (n) => n],
  'with a key of the caller': ['(c[p++] ^ key)', (n) => n ^ 23],
  'with a key of the page': ['(c[p++] ^ KEY)', (n) => n ^ 9],
};
const HEADS = {
  arguments: ['x, y, l, o', '5, 6, [3, 7, 9], { a: 4, b: [2, 8] }'],
  'one is missing': ['x, y, l, o', '5, undefined, [3, 7, 9], { a: 4, b: [2, 8] }'],
  'from the page': ['x, y, l, o', 'PAGE, 6, LIST, FIELD'],
  rest: ['x, y, l, o, ...rest', '5, 6, [3, 7], { a: 4, b: [2, 8] }, 11, 12'],
};
// Around the function with the VM
const AROUND = [
  (f, call) => `(${f})(${call})`,
  (f, call) => `(function () { return (${f})(${call}); })()`,
  (f, call) => `(function (given) { const run = ${f}; return run(${call.replace('5', 'given')}); })(5)`,
  (f, call) =>
    `(function (given, all) { const run = ${f}; return run(${call.replace('[3, 7, 9]', 'all')}); })(1, [3, 7, 9])`,
  (f, call) => `(function (given) { const run = ${f}; return run(${call.replace('5', 'given * 2')}); })(3)`,
];
const LOOPS = {
  switch: (read) => `while (true) switch (${read}) {
    case 0: r = r * 3 + ${read} | 0; break; case 1: r = r ^ ${read}; break; case 2: return r;
    case 3: r = r + q | 0; break; case 4: r = r + (m[${read}] | 0) | 0; break; case 5: r = r + m.length | 0; break;
    case 6: m[${read}] = r & 7; break; default: throw new TypeError("no instruction"); }`,
  functions: (read) => `let out; const h = [() => { r = r * 3 + ${read} | 0; }, () => { r = r ^ ${read}; },
    () => { out = [r]; }, () => { r = r + q | 0; }, () => { r = r + (m[${read}] | 0) | 0; },
    () => { r = r + m.length | 0; }, () => { m[${read}] = r & 7; }]; while (!out) h[${read}](); return out[0];`,
};

/** A script, by random numbers from `random(n)`, each below `n` */
export function randomBeginning(random) {
  const [head, call] = pick(random, Object.values(HEADS));
  const [read, hidden] = CODES[pick(random, ['plain', 'plain', 'plain', ...Object.keys(CODES)])];
  const code = PROGRAM.map(hidden);
  const before = Array.from({ length: random(4) }, () => pick(random, STATEMENTS));
  const isInPage = random(4) === 0;
  const hasStart = random(6) === 0;
  const more = `${read.includes('key') ? ', key' : ''}${hasStart ? ', start' : ''}`;
  const given = `${read.includes('key') ? ', 23' : ''}${hasStart ? ', 1' : ''}`;
  const isRest = head.includes('...');
  const params = isRest ? head : head + more;
  // Nothing can stand behind `...rest`.
  const own = isRest ? `const key = 23, start = ${hasStart ? 1 : 0};` : hasStart ? '' : 'const start = 0;';
  const numbers = JSON.stringify(hasStart ? [2, ...code] : code);
  const body = `function (${params}) {
    ${isRest ? '' : 'const rest = [1, 2];'} ${own}
    const c = ${isInPage ? 'CODE' : numbers}, tables = [[1, 2], [3, 4]];
    let k = 2, made = [], found = { v: 1, w: [5, 6] }, p = start; const own = (v) => v;
    ${before.join('\n    ')}
    let r = ${pick(random, NUMBERS)}, q = ${pick(random, NUMBERS)}, m = ${pick(random, LISTS)};
    ${pick(random, Object.values(LOOPS))(read)}
  }`;
  return `var PAGE = ${pick(random, ['5', "JSON.parse('5')"])}, OWN = 3, KEY = 9, LIST = [3, 1, 2], CODE = ${numbers};
  var FIELD = { a: 4, b: [6, 2] };
  ${pick(random, AROUND)(body, isRest ? call : call + given)}`;
}
