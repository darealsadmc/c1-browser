// A source belongs to the entry it was written to, and not to the list, Map or object around it. Readings are fractions
// here and constants are whole numbers, so every value shows by itself what it is.
import assert from 'node:assert/strict';
import test from 'node:test';
import { follow } from '../src/taint.js';
import { run, skip } from './hook.js';

const isReading = (text) => /^0\.|e-/.test(text);

// What each Symbol.for() was given, that held anything but constants: [text, 'source:kind ...'].
async function handedOut(code) {
  const { recording } = await run(code, true, undefined, ['--steps']);
  assert.deepEqual(recording.problems, []);
  const { handed, odd } = follow(recording.records);
  assert.equal(odd, 0);
  return handed
    .filter(({ to }) => /\bfor$/.test(to))
    .map(({ pieces }) => {
      const from = pieces.flatMap((p) => [...p.from].map(([name, how]) => `${name}:${how}`));
      return [pieces.map((p) => p.text).join(''), [...new Set(from)].sort().join(' ')];
    });
}

const R = 'Math.random()';
// Each gives a list: the constants in it must have no source, and the readings theirs for certain.
const EXACT = {
  push: `const a = [560, 5]; a.push(${R}); [a.at(0), a[1], a.at(-1), a.length]`,
  pop: `const a = [560]; a.push(${R}); [a.pop(), a.pop(), a.length]`,
  unshift: `const a = [560]; a.unshift(${R}); [a[1], a[0]]`,
  shift: `const a = [560, ${R}, 7]; [a.shift(), a[0], a[1]]`,
  'pop after shift': `const a = [560, ${R}]; a.unshift(7); a.shift(); a.shift(); [a.pop(), a.length]`,
  splice: `const a = [1, ${R}, 3, 4]; const b = a.splice(1, 2, 8, ${R}, 9); [b[0], b[1], ...a]`,
  slice: `const a = [1, ${R}, 3].slice(-2); [a[0], a[1]]`,
  concat: `const a = [1].concat([2, ${R}], 4); [...a]`,
  reverse: `const a = [1, 2, ${R}]; a.reverse(); [a[0], a[1], a[2]]`,
  spread: `const a = [1, ...[2, ${R}], 3]; [a[0], a[1], a[2], a[3]]`,
  'spread of arguments': `const f = (...r) => [r[1], r[0]]; f(...[560, ${R}])`,
  'spread after an argument': `const f = (a, b, c) => [a, b, c]; f(1, ...[560, ${R}])`,
  'taken apart': `const [a, , b] = [1, 2, ${R}]; [a, b]`,
  iterated: `const out = []; for (const x of [1, ${R}, 3]) out.push(x); out`,
  'given to a callback': `const out = []; [1, ${R}, 3].forEach((x, i) => out.push(x, i)); out`,
  map: `[1, ${R}, 3].map((x) => x)`,
  filter: `[0, ${R}, 3].filter((x) => x)`,
  Map: `const m = new Map([['z', 1]]); m.set('a', 560); m.set('b', ${R}); [m.get('a'), m.get('b'), m.get('z'), m.size]`,
  'object spread': `const o = { ...{ a: 1, b: ${R} } }; [o.a, o.b]`,
  'object assign': `const o = Object.assign({ c: 2 }, { a: 1, b: ${R} }); [o.a, o.b, o.c]`,
  'defined property': `const o = { a: 1 }; Object.defineProperty(o, 'b', { value: ${R} }); [o.a, o.b]`,
  'function of the language': `${R}; [Math.abs(560), Math.floor(5.5), Math.max(5, 7), Math.PI > 3 ? 1 : 0]`,
  'text split': `const a = ('7 ' + ${R} + ' 9').split(' '); [a[0], a[1], a[2]]`,
  'list joined and split': `const l = [1, 2]; l.push(${R}); const a = l.join(' ').split(' '); [a[0], a[2]]`,
};
for (const [name, code] of Object.entries(EXACT)) {
  test(`which entry holds the reading: ${name}`, { skip }, async () => {
    // The last expression of the code is the list.
    const at = code.lastIndexOf('; ') + 1;
    const all = await handedOut(`${code.slice(0, at)} for (const x of ${code.slice(at)}) Symbol.for(String(x));`);
    for (const [text, from] of all) assert.deepEqual([text, from], [text, isReading(text) ? 'Math.random:value' : '']);
    const { result } = await run(`${code.slice(0, at)} [${code.slice(at)}].flat().map(String).join('|')`, false);
    assert.equal(all.length, result.split('|').filter(isReading).length);
  });
}

// Where the trace does not tell which entry it is, nothing is said for certain.
const UNSURE = {
  sort: `const a = [3, 5]; a.push(${R}); a.sort(); Symbol.for(a[2]);`,
  'parsed JSON': `const o = JSON.parse('{"a":1,"b":' + ${R} + '}'); Symbol.for(o.a);`,
  'given to a function without a rule': 'const o = { a: 1 }; Symbol.for(o); o.b = 2; Symbol.for(o.a);',
};
for (const [name, code] of Object.entries(UNSURE)) {
  test(`one entry may hold it: ${name}`, { skip }, async () => {
    const [, from] = (await handedOut(code)).at(-1);
    assert.match(from, /:maybe/);
    assert.doesNotMatch(from, /:value/);
  });
}

test('all of a list has all that is in it, for certain', { skip }, async () => {
  const [[, from]] = await handedOut(`const a = [3, 5]; a.push(${R}); a.sort(); Symbol.for(a.join());`);
  assert.equal(from, 'Math.random:value');
});

// --- Random programs ---

test('what a function is given with `...` keeps its sources, whatever is spread', { skip }, async () => {
  const said = async (code) => {
    const [found] = await handedOut(`const r = ${R}, all = (...a) => a.join('_'); Symbol.for(String(${code}));`);
    return found?.[1] ?? 'constant';
  };
  const [sure, may] = ['Math.random:value', 'Math.random:maybe'];
  const wanted = {
    'all(...new Float64Array([r, 2]))': sure,
    'all(...new Float64Array([r, 2])).split("_")[1]': 'constant',
    '((...a) => a[1])(...new Float64Array([r, 2]))': 'constant',
    '(function () { return arguments[1]; })(0, ...new Float64Array([r, 2]))': sure,
    'all(1, ...String(r))': sure,
    'all(1, ..."abc")': 'constant',
    '((...a) => a[2])(1, ...("x" + r))': sure,
    '((...a) => a[1])(1, ...("x" + r))': 'constant',
    'all(1, ...new Set([r, 2]))': sure,
    '((...a) => a[1])(1, ...new Set([r, 2]))': may,
    'all(1, ...new Map([[r, 2]]))': sure,
    'all(1, ...[r].values())': sure,
    'all(1, ...(function* () { yield r; })())': sure,
    'all(1, ...new Set([5, 2]))': 'constant',
    'new (class { constructor(...a) { this.a = a; } })(1, ...String(r)).a.join("")': sure,
    'all.call(null, 1, ...new Set([r]))': sure,
  };
  const found = {};
  for (const code of Object.keys(wanted)) found[code] = await said(code);
  assert.deepEqual(found, wanted);
});

function programs(seed) {
  let state = seed;
  let next = 1000;
  const any = (n) => {
    state = (state * 1103515245 + 12345) & 0x7fffffff;
    return (state >> 8) % n;
  };
  const value = () => (any(3) ? String(next++) : R);
  const literal = () => `[${Array.from({ length: any(5) }, value).join(', ')}]`;
  const l = () => `l${any(3)}`;
  const place = () => any(7) - 2;
  const lines = [
    () => `${l()}.push(${value()}, ${value()});`,
    () => `${l()}.unshift(${value()});`,
    () => `out(${l()}.pop());`,
    () => `out(${l()}.shift());`,
    () => `${l()}.reverse();`,
    () => `${l()}.sort();`,
    () => `${l()}.splice(${place()}, ${any(3)}, ${value()});`,
    () => `${l()} = ${l()}.splice(${place()}, ${any(3)});`,
    () => `${l()} = ${l()}.slice(${place()}, ${place()});`,
    () => `${l()} = ${l()}.concat(${l()}, ${value()});`,
    () => `${l()} = [...${l()}, ${value()}, ...${l()}];`,
    () => `out(${l()}.at(${place()}));`,
    () => `${l()}[${any(6)}] = ${value()};`,
    () => `for (const x of ${l()}) out(x);`,
    () => `${l()}.length = ${any(4)};`,
    () => `m.set(${any(4)}, ${value()});`,
    () => `out(m.get(${any(4)}));`,
    () => `for (const x of m.values()) out(x);`,
    () => `o = { ...o, k${any(3)}: ${value()} };`,
    () => `Object.assign(o, { k${any(3)}: ${value()} });`,
    () => `out(o.k${any(3)});`,
    () => `${l()} = ${l()}.filter((x) => x);`,
    () => `${l()} = ${l()}.map((x) => x);`,
    () => `${l()}.fill(${value()});`,
    () => `out(${l()}.find((x) => x > 1000));`,
    () => `out(${l()}.join(' ').split(' ')[${any(3)}]);`,
    () => `((...r) => out(r[1]))(...${l()});`,
  ];
  return [
    `let l0 = ${literal()}, l1 = ${literal()}, l2 = ${literal()}, o = {}; const m = new Map();`,
    ...Array.from({ length: 25 }, () => lines[any(lines.length)]()),
  ].join('\n');
}
test('random programs: no constant has a reading for certain, and no reading is lost', { skip }, async () => {
  for (let seed = 1; seed <= 25; seed++) {
    const code = programs(seed * 7919);
    const all = await handedOut(`const out = (x) => Symbol.for(String(x));\n${code}`);
    const wrong = all.filter(([text, from]) => !isReading(text) && /Math\.random:value/.test(from));
    assert.deepEqual(wrong, [], code);
    const { result } = await run(`const all = [], out = (x) => all.push(String(x));\n${code}\nall.join('|')`, false);
    const readings = result.split('|').filter(isReading).length;
    assert.equal(all.filter(([text, from]) => isReading(text) && from).length, readings, code);
  }
});
