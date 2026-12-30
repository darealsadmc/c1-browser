// Functions of the language with a small example of each:
// [name, code, input that is recorded, that of the second recording, others…]
import { INTERNATIONAL } from './international.js';

const same = (names, make, inputs) => names.map((name) => [name, make(name), ...inputs]);
const last = (name) => name.split('.').at(-1);

const FRACTIONS = [[0.5], [0.25], [0.75], [-0.125]];
const WORDS = [['  Abc '], [' dEf  '], ['Ghi'], ['   jKL']];
const LISTS = [[[5, 3, 9, 1]], [[2, 8, 4, 7]], [[6, 1, 1, 12]], [[4, 0, 3, 2]]];
const LISTS_AND = [
  [[5, 3, 9, 1], 3],
  [[2, 8, 4, 7], 8],
  [[1, 6, 1], 1],
  [[4, 10, 3], 2],
  [[0, 1], 7],
];
const PAIRS = [[[['a', 1], ['b', 2]], 'b'], [[['c', 3], ['d', 4]], 'c'], [[['e', 5], ['f', 6]], 'f'], [[['g', 7], ['h', 8]], 'g']]; // prettier-ignore
const NUMBERS = [[300, 2], [77, 3], [1000, 1], [513, 0]]; // prettier-ignore

const math = [
  ...same(
    'abs asin asinh atan atanh cbrt ceil cos cosh exp expm1 floor fround f16round log1p round sign sin sinh sqrt tan tanh trunc'
      .split(' ')
      .map((name) => `Math.${name}`),
    (name) => `${name}(x)`,
    FRACTIONS,
  ),
  ...same(['Math.acos'], (name) => `${name}(x)`, FRACTIONS),
  ...same(['Math.acosh', 'Math.log', 'Math.log2', 'Math.log10', 'Math.clz32'], (name) => `${name}(x)`, [
    [1.5],
    [7],
    [100],
    [2048],
  ]),
  ...same(['Math.atan2', 'Math.hypot', 'Math.max', 'Math.min', 'Math.pow'], (name) => `${name}(x, y)`, [
    [3, 4],
    [5, 2],
    [1, 6],
    [7, 0.5],
  ]),
  ['Math.imul', 'Math.imul(x, y)', [123456789, 31], [987654321, 33], [-5, 77], [2 ** 31, 3]],
  ['Math.random', 'Math.random() < 2 ? x : y', [1, 5], [2, 6], [3, 7], [4, 8]],
];

const string = [
  ...same(
    'toLowerCase toUpperCase toLocaleLowerCase toLocaleUpperCase trim trimStart trimEnd'
      .split(' ')
      .map((name) => `String.prototype.${name}`),
    (name) => `x.${last(name)}()`,
    WORDS,
  ),
  ...same(['String.prototype.at', 'String.prototype.charAt', 'String.prototype.charCodeAt', 'String.prototype.codePointAt'], (name) => `x.${last(name)}(y)`, [['hello', 1], ['world', 2], ['another', 4], ['é and ü', 0]]), // prettier-ignore
  ...same(['String.prototype.includes', 'String.prototype.indexOf', 'String.prototype.lastIndexOf', 'String.prototype.startsWith', 'String.prototype.endsWith'], (name) => `x.${last(name)}(y)`, [['banana', 'an'], ['anna', 'na'], ['nanny', 'nan'], ['xyz', 'zy'], ['cab', 'ab']]), // prettier-ignore
  ...same(['String.prototype.slice', 'String.prototype.substring', 'String.prototype.substr'], (name) => `x.${last(name)}(y, z)`, [['abcdefgh', 2, 5], ['ijklmnop', 1, 4], ['qrstuvwx', 0, 3], ['yz012345', 3, 7]]), // prettier-ignore
  ...same(['String.prototype.padStart', 'String.prototype.padEnd'], (name) => `x.${last(name)}(y, z)`, [['ab', 5, '*'], ['cde', 6, '-'], ['f', 4, 'xy'], ['long', 2, '*']]), // prettier-ignore
  ['String.prototype.concat', 'x.concat(y)', ['ab', 'cd'], ['ef', 'gh'], ['i', 'jkl'], ['', 'm']],
  ['String.prototype.repeat', 'x.repeat(y)', ['ab', 3], ['c', 2], ['de', 4], ['f', 0]],
  ['String.prototype.replace', 'x.replace(y, "-")', ['a.b.c', '.'], ['d,e,f', ','], ['gg', 'g'], ['h', 'i']],
  ['String.prototype.replaceAll', 'x.replaceAll(y, "-")', ['a.b.c', '.'], ['d,e,f', ','], ['gg', 'g'], ['h', 'i']],
  ['String.prototype.split', 'x.split(y).length', ['a.b.c', '.'], ['d,e,f', ','], ['ghg', 'g'], ['h', 'i']],
  ['String.prototype.match', 'x.match(/[a-z]+/)[0]', ['12ab'], ['cd34'], ['5efg6'], ['h']],
  ['String.prototype.matchAll', '[...x.matchAll(/[a-z]/g)].length', ['12ab'], ['c34'], ['5efg6'], ['7']],
  ['String.prototype.search', 'x.search(/[a-z]/)', ['12ab'], ['cd34'], ['5efg6'], ['1234']],
  ['String.prototype.normalize', 'x.normalize("NFD").length', ['é'], ['ab'], ['üö'], ['aéb']],
  ['String.prototype.localeCompare', 'x.localeCompare(y)', ['a', 'b'], ['d', 'c'], ['e', 'e'], ['g', 'f']],
  ['String.prototype.isWellFormed', 'x.slice(y).isWellFormed()', ['a😀', 0], ['b😀', 1], ['c😀', 2], ['😀', 1]],
  ['String.prototype.toWellFormed', 'x.slice(y).toWellFormed()', ['a😀', 0], ['b😀', 1], ['c😀', 2], ['😀', 1]],
  ['String.prototype[Symbol.iterator]', '[...x].length', ['a😀'], ['bcd'], ['e'], ['fghij']],
  ['String.prototype.toString', 'x.toString()', ['a'], ['b'], ['cd'], ['']],
  ['String.prototype.valueOf', 'x.valueOf()', ['a'], ['b'], ['cd'], ['']],
  ['String', 'String(x)', [12], [3.5], [-7], [1e21]],
  ['String.fromCharCode', 'String.fromCharCode(x, y)', [72, 105], [74, 111], [233, 65], [8364, 48]],
  ['String.fromCodePoint', 'String.fromCodePoint(x, y)', [72, 105], [74, 111], [128512, 65], [8364, 48]],
  ['String.raw', 'String.raw({ raw: x }, y)', [['a', 'b'], 1], [['c', 'd'], 2], [['e', 'f'], 'g'], [['', ''], 3]],
];

// A method that changes the list in place also shows what it left.
const array = [
  ...same(['Array.prototype.at', 'Array.prototype.includes', 'Array.prototype.indexOf', 'Array.prototype.lastIndexOf'], (name) => `x.${last(name)}(y)`, LISTS_AND), // prettier-ignore
  ...same(['Array.prototype.reverse', 'Array.prototype.sort', 'Array.prototype.toReversed', 'Array.prototype.toSorted', 'Array.prototype.flat', 'Array.prototype.pop', 'Array.prototype.shift'], (name) => `[x.${last(name)}(), x]`, LISTS), // prettier-ignore
  ...same(['Array.prototype.push', 'Array.prototype.unshift', 'Array.prototype.fill'], (name) => `[x.${last(name)}(y), x]`, LISTS_AND), // prettier-ignore
  ...same(['Array.prototype.join', 'Array.prototype.concat'], (name) => `x.${last(name)}(y)`, LISTS_AND),
  ...same(['Array.prototype.every', 'Array.prototype.some', 'Array.prototype.filter', 'Array.prototype.find', 'Array.prototype.findIndex', 'Array.prototype.findLast', 'Array.prototype.findLastIndex'], (name) => `x.${last(name)}((one) => one > y)`, LISTS_AND), // prettier-ignore
  ...same(['Array.prototype.map', 'Array.prototype.flatMap'], (name) => `x.${last(name)}((one) => one * y)`, LISTS_AND),
  ...same(['Array.prototype.reduce', 'Array.prototype.reduceRight'], (name) => `x.${last(name)}((sum, one) => sum * 3 + one, y)`, LISTS_AND), // prettier-ignore
  ['Array.prototype.forEach', '((sum) => (x.forEach((one) => (sum += one * y)), sum))(0)', ...LISTS_AND],
  ['Array.prototype.slice', 'x.slice(y, z)', [[1, 2, 3, 4], 1, 3], [[5, 6, 7, 8], 0, 2], [[9, 10], 1, 2], [[1, 2, 3], -2, 3]], // prettier-ignore
  ['Array.prototype.splice', '[x.splice(y, z), x]', [[1, 2, 3, 4], 1, 2], [[5, 6, 7, 8], 0, 3], [[9, 10], 1, 1], [[1, 2, 3], 0, 1]], // prettier-ignore
  ['Array.prototype.toSpliced', 'x.toSpliced(y, 1, z)', [[1, 2, 3, 4], 1, 7], [[5, 6, 7, 8], 0, 9], [[9, 10], 1, 8], [[1, 2, 3], 2, 5]], // prettier-ignore
  ['Array.prototype.with', 'x.with(y, z)', [[1, 2, 3, 4], 1, 7], [[5, 6, 7, 8], 0, 9], [[9, 10], 1, 8], [[1, 2, 3], 2, 5]], // prettier-ignore
  ['Array.prototype.copyWithin', 'x.copyWithin(0, y)', [[1, 2, 3, 4], 2], [[5, 6, 7, 8], 1], [[9, 10], 1], [[1, 2, 3], 2]], // prettier-ignore
  ['Array.prototype.entries', 'x.entries().next().value[1]', ...LISTS],
  ['Array.prototype.keys', '[...x.keys()].length', [[1, 2]], [[3]], [[4, 5, 6]], [[]]],
  ['Array.prototype.values', 'x.values().next().value', ...LISTS],
  ['Array.prototype.toString', 'x.toString()', ...LISTS],
  ['Array.prototype.toLocaleString', 'x.toLocaleString()', ...LISTS],
  ['Array', 'Array(x, y)', [1, 2], [3, 4], [5, 6], [7, 8]],
  ['Array.of', 'Array.of(x, y)', [1, 2], [3, 4], [5, 6], [7, 8]],
  ['Array.from', 'Array.from(x)', ['ab'], ['cde'], ['f'], ['ghij']],
  ['Array.isArray', 'Array.isArray(x)', [[1]], [2], [[]], ['3']],
];

const TYPED = ['Int8Array', 'Uint8Array', 'Uint8ClampedArray', 'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array', 'Float16Array', 'Float32Array', 'Float64Array']; // prettier-ignore
const MANY = [[[300, -2, 7.5], 1], [[70000, 5, -1], 2], [[9, 255, 256], 0], [[-129, 1e10, 3], 1]]; // prettier-ignore
const bytes = (method, takes) => [`TypedArray.prototype.${method}`, `[...Uint8Array.from(x).${method}(${takes})]`, ...LISTS_AND]; // prettier-ignore
const oneOfBytes = (method, takes) => [`TypedArray.prototype.${method}`, `Uint8Array.from(x).${method}(${takes})`, ...LISTS_AND]; // prettier-ignore
const typed = [
  ...TYPED.map((name) => [name, `new ${name}(x)[y]`, ...MANY]),
  ...['BigInt64Array', 'BigUint64Array'].map((name) => [
    name,
    `Number(new ${name}([BigInt(x)])[0])`,
    [5],
    [-6],
    [7],
    [-8],
  ]),
  ['TypedArray.from', 'Uint8Array.from(x)[y]', ...MANY],
  ['TypedArray.of', 'Uint8Array.of(x, y)[0]', [300, 1], [5, 2], [-1, 3], [77, 4]],
  ...['reverse', 'sort', 'toReversed', 'toSorted'].map((name) => bytes(name, '')),
  ...['fill', 'slice', 'subarray'].map((name) => bytes(name, 'y % 4')),
  ...['filter', 'map'].map((name) => bytes(name, '(one) => one > y')),
  bytes('with', '1, y'),
  bytes('copyWithin', '0, y % 4'),
  ...['at', 'includes', 'indexOf', 'lastIndexOf', 'join'].map((name) => oneOfBytes(name, 'y')),
  ...['every', 'some', 'find', 'findIndex', 'findLast', 'findLastIndex'].map((name) =>
    oneOfBytes(name, '(one) => one > y'),
  ),
  ...['reduce', 'reduceRight'].map((name) => oneOfBytes(name, '(sum, one) => sum * 3 + one, y')),
  ['TypedArray.prototype.forEach', '((sum) => (Uint8Array.from(x).forEach((one) => (sum += one * y)), sum))(0)', ...LISTS_AND], // prettier-ignore
  ['TypedArray.prototype.set', '((to) => (to.set(x, 1), to[y % 4]))(new Uint8Array(5))', ...LISTS_AND],
  ['TypedArray.prototype.entries', 'Uint8Array.from(x).entries().next().value[1]', ...LISTS],
  ['TypedArray.prototype.keys', '[...Uint8Array.from(x).keys()].length', [[1, 2]], [[3]], [[4, 5, 6]], [[]]],
  ['TypedArray.prototype.values', 'Uint8Array.from(x).values().next().value', ...LISTS],
  ['get TypedArray.prototype.length', 'new Uint16Array(x).length', [3], [4], [5], [0]],
  ['get TypedArray.prototype.byteLength', 'new Uint16Array(x).byteLength', [3], [4], [5], [0]],
  ['get TypedArray.prototype.byteOffset', 'new Uint16Array(new ArrayBuffer(16), x * 2).byteOffset', [3], [4], [5], [0]],
  ['get TypedArray.prototype.buffer', 'new Uint16Array(x).buffer.byteLength', [3], [4], [5], [0]],
  ['ArrayBuffer', 'new ArrayBuffer(x).byteLength', [3], [4], [5], [0]],
  ['ArrayBuffer.isView', 'ArrayBuffer.isView(x ? new Uint8Array(1) : x)', [1], [0], [2], [0]],
  ['ArrayBuffer.prototype.slice', 'new ArrayBuffer(x).slice(y).byteLength', [8, 1], [9, 3], [10, 2], [4, 4]],
];

const VIEWED = { Int8: 1, Uint8: 1, Int16: 1, Uint16: 1, Int32: 1, Uint32: 1, Float16: 1, Float32: 1, Float64: 1 };
const view = 'new DataView(new ArrayBuffer(16))';
const dataView = [
  ['DataView', 'new DataView(new ArrayBuffer(16), x).byteLength', [3], [4], [5], [0]],
  ...Object.keys(VIEWED).flatMap((kind) => [
    [`DataView.prototype.get${kind}`, `((v) => (v.setUint32(0, x), v.setUint32(4, x), v.get${kind}(y)))(${view})`, ...NUMBERS], // prettier-ignore
    [`DataView.prototype.set${kind}`, `((v) => (v.set${kind}(1, x), v.getUint32(1)))(${view})`, ...NUMBERS],
  ]),
  ...['BigInt64', 'BigUint64'].flatMap((kind) => [
    [`DataView.prototype.get${kind}`, `((v) => (v.setUint32(4, x), Number(v.get${kind}(0))))(${view})`, ...NUMBERS],
    [`DataView.prototype.set${kind}`, `((v) => (v.set${kind}(0, BigInt(x)), v.getUint32(4)))(${view})`, ...NUMBERS],
  ]),
  ['get DataView.prototype.byteLength', 'new DataView(new ArrayBuffer(x)).byteLength', [3], [4], [5], [0]],
  ['get DataView.prototype.byteOffset', 'new DataView(new ArrayBuffer(16), x).byteOffset', [3], [4], [5], [0]],
  ['get DataView.prototype.buffer', 'new DataView(new ArrayBuffer(x)).buffer.byteLength', [3], [4], [5], [0]],
];

const OBJECTS = [[{ a: 1, b: 2 }, 'a'], [{ c: 3, d: 4 }, 'd'], [{ a: 5, e: 6 }, 'e'], [{ f: 7 }, 'g']]; // prettier-ignore
const object = [
  ['Object', 'Object(x) === x', [1], ['a'], [[2]], [{}]],
  ...['keys', 'values', 'entries', 'getOwnPropertyNames'].map((name) => [`Object.${name}`, `Object.${name}(x)`, ...OBJECTS]), // prettier-ignore
  ['Object.assign', 'Object.assign({ z: 0 }, x)', ...OBJECTS],
  ['Object.create', 'Object.create(x)[y]', ...OBJECTS],
  ['Object.defineProperty', 'Object.defineProperty({}, y, { value: x })[y]', [1, 'a'], [2, 'b'], [3, 'c'], [4, 'd']],
  ['Object.defineProperties', 'Object.defineProperties({}, { k: { value: x } }).k', [1], [2], [3], ['d']],
  ['Object.freeze', 'Object.isFrozen(y ? Object.freeze(x) : x)', [{ a: 1 }, 1], [{ b: 1 }, 0], [{ c: 1 }, 0], [{ d: 1 }, 1]], // prettier-ignore
  ['Object.isFrozen', 'Object.isFrozen(x)', [{ a: 1 }], [1], [2], [{ b: 1 }]],
  [
    'Object.seal',
    'Object.isSealed(y ? Object.seal(x) : x)',
    [{ a: 1 }, 1],
    [{ b: 1 }, 0],
    [{ c: 1 }, 0],
    [{ d: 1 }, 1],
  ],
  ['Object.isSealed', 'Object.isSealed(x)', [{ a: 1 }], [1], [2], [{ b: 1 }]],
  ['Object.preventExtensions', 'Object.isExtensible(y ? Object.preventExtensions(x) : x)', [{ a: 1 }, 1], [{ b: 1 }, 0], [{ c: 1 }, 0], [{ d: 1 }, 1]], // prettier-ignore
  ['Object.isExtensible', 'Object.isExtensible(x)', [{ a: 1 }], [1], [2], [{ b: 1 }]],
  ['Object.fromEntries', 'Object.fromEntries(x)[y]', ...PAIRS],
  ['Object.getOwnPropertyDescriptor', 'Object.getOwnPropertyDescriptor(x, y)?.value', ...OBJECTS],
  ['Object.getOwnPropertyDescriptors', 'Object.getOwnPropertyDescriptors(x)[y]?.value', ...OBJECTS],
  ['Object.getOwnPropertySymbols', 'Object.getOwnPropertySymbols(x ? { [Symbol.iterator]: 1 } : {}).length', [1], [0], [2], [0]], // prettier-ignore
  ['Object.getPrototypeOf', 'Object.getPrototypeOf(x) === Array.prototype', [[1]], [2], [[]], ['3']],
  ['Object.setPrototypeOf', 'Object.setPrototypeOf({}, x)[y]', ...OBJECTS],
  ['Object.groupBy', 'Object.groupBy(x, (one) => (one > y ? "more" : "less")).more?.length', ...LISTS_AND],
  ['Object.hasOwn', 'Object.hasOwn(x, y)', ...OBJECTS],
  ['Object.is', 'Object.is(x, y)', [1, 2], [3, 3], ['a', 'b'], ['c', 'c']],
  ['Object.prototype.hasOwnProperty', 'x.hasOwnProperty(y)', ...OBJECTS],
  ['Object.prototype.isPrototypeOf', 'Array.prototype.isPrototypeOf(x)', [[1]], [2], [[]], ['3']],
  ['Object.prototype.propertyIsEnumerable', 'x.propertyIsEnumerable(y)', ...OBJECTS],
  ['Object.prototype.toString', 'Object.prototype.toString.call(x)', [[1]], [2], [{}], ['3']],
  ['Object.prototype.toLocaleString', 'Object.prototype.toLocaleString.call(x)', ['a'], ['b'], ['cd'], ['e']],
  ['Object.prototype.valueOf', 'x.valueOf()[y]', ...OBJECTS],
  ['Reflect.apply', 'Reflect.apply(Math.max, null, x)', ...LISTS],
  ['Reflect.construct', 'Reflect.construct(Array, x)', ...LISTS],
  ['Reflect.defineProperty', 'Reflect.defineProperty(x, "n", { value: y }) && x.n', ...OBJECTS],
  ['Reflect.deleteProperty', '(Reflect.deleteProperty(x, y), Object.keys(x))', ...OBJECTS],
  ['Reflect.get', 'Reflect.get(x, y)', ...OBJECTS],
  ['Reflect.getOwnPropertyDescriptor', 'Reflect.getOwnPropertyDescriptor(x, y)?.value', ...OBJECTS],
  ['Reflect.getPrototypeOf', 'Reflect.getPrototypeOf(y ? [] : {}) === Array.prototype', [0, 1], [0, 0], [0, 2], [1, 0]],
  ['Reflect.has', 'Reflect.has(x, y)', ...OBJECTS],
  ['Reflect.isExtensible', 'Reflect.isExtensible(y ? {} : Object.freeze({}))', [0, 1], [0, 0], [0, 2], [1, 0]],
  ['Reflect.ownKeys', 'Reflect.ownKeys(x)', ...OBJECTS],
  ['Reflect.preventExtensions', '(y && Reflect.preventExtensions(x), Object.isExtensible(x))', [{ a: 1 }, 1], [{ b: 1 }, 0], [{ c: 1 }, 0], [{ d: 1 }, 1]], // prettier-ignore
  ['Reflect.set', '(Reflect.set(x, "n", y), x.n)', ...OBJECTS],
  ['Reflect.setPrototypeOf', '((o) => (Reflect.setPrototypeOf(o, x), o[y]))({})', ...OBJECTS],
];

const NUMBERS_OF = PAIRS.map(([pairs]) => [pairs.map(([, n]) => n), pairs[1][1]]);
const collections = [
  ['Map', 'new Map(x).size', ...PAIRS.map(([pairs], n) => [pairs.slice(n % 2)])],
  ['Map.groupBy', 'Map.groupBy(x, (one) => one > y).get(true)?.length', ...LISTS_AND],
  ...['get', 'has', 'delete'].map((name) => [`Map.prototype.${name}`, `new Map(x).${name}(y)`, ...PAIRS.slice(0, 3), [[['a', 1]], 'z']]), // prettier-ignore
  ['Map.prototype.set', 'new Map(x).set(y, z).get(y)', [[['a', 1]], 'a', 2], [[['b', 1]], 'c', 3], [[], 'd', 4], [[['e', 1]], 'e', 5]], // prettier-ignore
  ['Map.prototype.clear', '((m) => (y > 4 && m.clear(), m.size))(new Map(x))', ...PAIRS.map(([p], n) => [p, n * 3])],
  ['Map.prototype.entries', 'new Map(x).entries().next().value[1]', ...PAIRS],
  ['Map.prototype.keys', '[...new Map(x).keys()]', ...PAIRS],
  ['Map.prototype.values', '[...new Map(x).values()]', ...PAIRS],
  ['Map.prototype.forEach', '((out) => (new Map(x).forEach((v, k) => out.push(k, v)), out))([])', ...PAIRS],
  [
    'get Map.prototype.size',
    'new Map(x).set(y, 0).size',
    [[['a', 1]], 'a'],
    [[['b', 1]], 'c'],
    [[], 'd'],
    [[['e', 1]], 'g'],
  ],
  ['Set', 'new Set(x).size', ...LISTS],
  ...['has', 'delete'].map((name) => [
    `Set.prototype.${name}`,
    `new Set(x).${name}(y)`,
    ...LISTS_AND.slice(0, 3),
    [[1], 2],
  ]),
  ['Set.prototype.add', '[...new Set(x).add(y)]', ...LISTS_AND.map(([list, n]) => [list, n + 1])],
  ['Set.prototype.clear', '((s) => (y > 2 && s.clear(), s.size))(new Set(x))', ...LISTS_AND],
  ['Set.prototype.entries', 'new Set(x).entries().next().value[1]', ...LISTS],
  ['Set.prototype.values', '[...new Set(x).values()]', ...LISTS],
  ['Set.prototype.forEach', '((sum) => (new Set(x).forEach((one) => (sum = sum * 3 + one)), sum))(0)', ...LISTS],
  ['get Set.prototype.size', 'new Set(x).add(y).size', ...LISTS_AND.slice(0, 3), [[1], 2]],
  ...['union', 'intersection', 'difference', 'symmetricDifference'].map((name) => [`Set.prototype.${name}`, `[...new Set(x).${name}(new Set([y, 5]))]`, ...NUMBERS_OF]), // prettier-ignore
  ...['isSubsetOf', 'isSupersetOf', 'isDisjointFrom'].map((name) => [`Set.prototype.${name}`, `new Set(x).${name}(new Set(y))`, [[1, 2], [1, 2, 3]], [[1, 2, 3], [1]], [[4], [5]], [[1], [1]]]), // prettier-ignore
  ['JSON.stringify', 'JSON.stringify({ x, y })', ['a"b', [1]], ['c', { d: 2 }], [null, 'é'], [1.5, true]],
  ['JSON.parse', 'JSON.parse(x)', ['[1,2]'], ['[3,4]'], ['{"a":5}'], ['"text"']],
];

const DIGITS = [[12.345, 2], [6.789, 1], [1234.5, 3], [0.05, 4]]; // prettier-ignore
const TIMES = [[1e12], [1.5e12], [86400000 * 40], [951782400000]]; // prettier-ignore
const PARTS = [[2024, 1], [2023, 5], [2001, 11], [1999, 0]]; // prettier-ignore
const DATE_PARTS = ['Date', 'Day', 'FullYear', 'Hours', 'Milliseconds', 'Minutes', 'Month', 'Seconds'];
const others = [
  ['Number', 'Number(x)', ['12'], ['3.5'], ['0x1f'], ['a']],
  ...same(['Number.isFinite', 'Number.isInteger', 'Number.isSafeInteger'], (name) => `${name}(x)`, [[1], [2], [2 ** 53 + 0.5], ['3'], [0.5]]), // prettier-ignore
  ['Number.isNaN', 'Number.isNaN(x / y)', [1, 2], [3, 4], [0, 0], [5, 0]],
  ...same(['Number.prototype.toFixed', 'Number.prototype.toExponential'], (name) => `x.${last(name)}(y)`, DIGITS),
  ['Number.prototype.toPrecision', 'x.toPrecision(y)', ...DIGITS],
  ['Number.prototype.toString', 'x.toString(y)', [255, 16], [77, 2], [12345, 36], [8, 10]],
  ['Number.prototype.valueOf', 'x.valueOf()', [1], [2], [3], [4]],
  ['parseFloat', 'parseFloat(x)', ['1.5a'], ['2.25'], ['3e2'], ['b']],
  ['parseInt', 'parseInt(x, y)', ['ff', 16], ['77', 8], ['101', 2], ['12x', 10]],
  ['isFinite', 'isFinite(x)', [1], [2], ['a'], ['3']],
  ['isNaN', 'isNaN(x)', [1], [2], ['a'], ['3']],
  ['Boolean', 'Boolean(x)', [1], [2], [0], ['a']],
  ['Symbol.for', 'Symbol.keyFor(Symbol.for(x))', ['a'], ['b'], ['c'], ['d']],
  ['get Symbol.prototype.description', 'Symbol(x).description', ['a'], ['b'], ['c'], ['d']],
  ['BigInt', 'String(BigInt(x) * 3n)', [5], [6], ['12345678901234567890'], [7]],
  ...same(['BigInt.asIntN', 'BigInt.asUintN'], (name) => `Number(${name}(y, BigInt(x)))`, [[300, 8], [77, 4], [-5, 16], [65535, 12]]), // prettier-ignore
  ['BigInt.prototype.toString', 'BigInt(x).toString(y)', [255, 16], [77, 2], [12345, 36], [8, 10]],
  ...same(['encodeURIComponent', 'encodeURI', 'escape'], (name) => `${name}(x)`, [['a b&c'], ['é/ü'], ['1+1=2'], ['plain']]), // prettier-ignore
  ...same(['decodeURIComponent', 'decodeURI', 'unescape'], (name) => `${name}(x)`, [['a%20b'], ['%41%42'], ['c%2Fd'], ['plain']]), // prettier-ignore
  ['Function', 'new Function("a", "return a * 2")(x)', [1], [2], [3], [4]],
  ['Function.prototype.apply', '((a, b) => a - b).apply(null, x)', [[5, 3]], [[8, 2]], [[1, 6]], [[4, 0]]],
  ['Function.prototype.call', '((a, b) => a - b).call(null, x, y)', [5, 3], [8, 2], [1, 6], [4, 0]],
  ['Function.prototype.bind', '((a, b) => a - b).bind(null, x)(y)', [5, 3], [8, 2], [1, 6], [4, 0]],
  ['Function.prototype.toString', '((a) => a).toString().length + x', [1], [2], [3], [4]],
  ['RegExp', 'new RegExp(x).test(y)', ['a+', 'baa'], ['c', 'd'], ['^e', 'fe'], ['g$', 'hg']],
  ['RegExp.prototype.exec', '/(\\d+)-(\\d+)/.exec(x)?.[2]', ['1-23'], ['4-56'], ['a789-0'], ['b']],
  ['RegExp.prototype.test', '/^[a-f]+$/.test(x)', ['abc'], ['fed'], ['xyz'], ['ab1']],
  ['Date', 'new Date(x).getTime() + 1', ...TIMES],
  ['Date.parse', 'Date.parse(x)', ['2024-01-02T03:04:05Z'], ['2023-05-06'], ['1999-12-31T23:59:59Z'], ['no date']],
  ['Date.UTC', 'Date.UTC(x, y)', ...PARTS],
  ['Date.prototype.toISOString', 'new Date(x).toISOString()', ...TIMES],
  ['Date.prototype.toUTCString', 'new Date(x).toUTCString()', ...TIMES],
  ['Date.prototype.getTime', 'new Date(x).getTime()', ...TIMES],
  ...DATE_PARTS.map((part) => [`Date.prototype.getUTC${part}`, `new Date(x * 1.000123).getUTC${part}()`, ...TIMES]),
];

// The clock of the computer that answers must not matter, so what is local is asked for at noon and compared as a time.
const LOCAL = 'new Date(2024, 0, 15 + (x % 9), 12, 30, 15, 250)';
const SMALL = [[1], [2], [5], [7]];
const localParts = 'Date Day FullYear Hours Milliseconds Minutes Month Seconds'.split(' ');
const setters = 'Date FullYear Hours Milliseconds Minutes Month Seconds'.split(' ');
const dates = [
  ...localParts.map((part) => [`Date.prototype.get${part}`, `${LOCAL}.get${part}() * 10 + x`, ...SMALL]),
  ...setters.map((part) => [`Date.prototype.set${part}`, `new Date(${LOCAL}.set${part}(x)).get${part}()`, ...SMALL]),
  ...setters.map((part) => [`Date.prototype.setUTC${part}`, `new Date(86400000 * 365).setUTC${part}(x)`, ...SMALL]),
  ['Date.prototype.setTime', 'new Date(0).setTime(x)', ...TIMES],
  ['Date.prototype.valueOf', 'new Date(x).valueOf()', ...TIMES],
  ['Date.prototype.toJSON', 'new Date(x).toJSON()', ...TIMES],
  ['Date.prototype.getYear', `${LOCAL}.getYear() + x`, ...SMALL],
  ['Date.prototype.setYear', `new Date(${LOCAL}.setYear(90 + x)).getFullYear()`, ...SMALL],
  ['Date.prototype.getTimezoneOffset', 'new Date(x).getTimezoneOffset() * 0 + x', ...TIMES],
  ...same(['toString', 'toDateString', 'toTimeString', 'toLocaleString', 'toLocaleDateString', 'toLocaleTimeString'].map((name) => `Date.prototype.${name}`), (name) => `new Date(x).${last(name)}()`, TIMES), // prettier-ignore
  ['Date.prototype[Symbol.toPrimitive]', "new Date(x)[Symbol.toPrimitive]('number')", ...TIMES],
  ['Date.now', 'Date.now() > x ? y : 0', [1, 2], [2, 3], [3, 4], [4, 5]],
];

const FLAGGED = [['g'], ['i'], ['gimsuyd'], ['v']];
const flagOf = { dotAll: 's', global: 'g', hasIndices: 'd', ignoreCase: 'i', multiline: 'm', sticky: 'y', unicode: 'u', unicodeSets: 'v' }; // prettier-ignore
const CUT = [['a1b22c'], ['3de45'], ['f6g7h'], ['ij']];
// What the last match left behind, under both of its names. The names with a sign can only be read with brackets.
const LEFT = { input: '$_', lastMatch: '$&', lastParen: '$+', leftContext: '$`', rightContext: "$'" };
const leftBy = (name) => `(/([a-z])(\\d)/.exec(x), RegExp[${JSON.stringify(name)}])`;
const MATCHED = [['--a1+'], ['b2 '], ['..c3..'], ['d4e5']];
const nine = '/(.)(.)(.)(.)(.)(.)(.)(.)(.)/';
const expressions = [
  ...Object.entries(flagOf).map(([name, flag]) => [`get RegExp.prototype.${name}`, `new RegExp('a', x).${name}`, [flag], [flag === 'g' ? 'gi' : `${flag}g`], [''], [flag]]), // prettier-ignore
  ['get RegExp.prototype.flags', "new RegExp('a', x).flags", ...FLAGGED],
  ['get RegExp.prototype.source', 'new RegExp(x).source', ['a+'], ['b/c'], ['[d]'], ['']],
  ['RegExp.prototype.toString', "new RegExp(x, 'g').toString()", ['a+'], ['b/c'], ['[d]'], ['e']],
  ['RegExp.prototype.compile', '/z/.compile(x).test(y)', ['a+', 'baa'], ['c', 'd'], ['^e', 'fe'], ['g$', 'hg']],
  ['RegExp.prototype[Symbol.match]', '/\\d/g[Symbol.match](x)', ...CUT],
  ['RegExp.prototype[Symbol.matchAll]', '[.../\\d/g[Symbol.matchAll](x)].length', ...CUT],
  ['RegExp.prototype[Symbol.replace]', "/\\d/g[Symbol.replace](x, '-')", ...CUT],
  ['RegExp.prototype[Symbol.search]', '/\\d/[Symbol.search](x)', ...CUT],
  ['RegExp.prototype[Symbol.split]', '/\\d+/[Symbol.split](x)', ...CUT],
  ['RegExpStringIterator.prototype.next', 'x.matchAll(/\\d/g).next().done', ...CUT],
  ['RegExp.escape', 'RegExp.escape(x)', ['a.b'], ['(c)'], ['d+e'], ['f']],
  ['get RegExp[Symbol.species]', '(RegExp[Symbol.species] === RegExp) + x', ...SMALL],
  ...Object.entries(LEFT)
    .flat()
    .map((name) => [`get RegExp.${name}`, leftBy(name), ...MATCHED]),
  ...Array.from({ length: 9 }, (_, k) => [`get RegExp.$${k + 1}`, `(${nine}.exec(x), RegExp.$${k + 1})`, ['abcdefghi'], ['123456789'], ['jklmnopqr'], ['ABCDEFGHI']]), // prettier-ignore
];

const TAGS = 'big blink bold fixed italics small strike sub sup'.split(' ');
const markup = [
  ...TAGS.map((name) => [`String.prototype.${name}`, `x.${name}()`, ['a'], ['b'], ['c'], ['<d>']]),
  ...['anchor', 'fontcolor', 'fontsize', 'link'].map((name) => [`String.prototype.${name}`, `x.${name}(y)`, ['a', 'b'], ['c', 'd'], ['e', '"'], ['f', '1']]), // prettier-ignore
];

const RUN = [[[1, 2, 3, 4]], [[5, 6, 7]], [[8, 9, 10, 11, 12]], [[2, 4]]];
const stepped = (code) => `(() => { ${code} })()`;
const iterators = [
  ...['map((a) => a * 2)', 'filter((a) => a % 2)', 'take(2)', 'drop(1)', 'flatMap((a) => [a, a])'].map((call) => [`Iterator.prototype.${call.split('(')[0]}`, `[...x.values().${call}]`, ...RUN]), // prettier-ignore
  ['Iterator.prototype.toArray', 'x.values().toArray()', ...RUN],
  ['Iterator.prototype.reduce', 'x.values().reduce((a, b) => a * 3 + b)', ...RUN],
  ['Iterator.prototype.forEach', stepped('let n = 0; x.values().forEach((a) => (n = n * 3 + a)); return n;'), ...RUN],
  ['Iterator.prototype.some', 'x.values().some((a) => a > 8)', ...RUN],
  ['Iterator.prototype.every', 'x.values().every((a) => a < 8)', ...RUN],
  ['Iterator.prototype.find', 'x.values().find((a) => a > 1)', ...RUN],
  ['Iterator.prototype[Symbol.iterator]', '[...x.values()[Symbol.iterator]()]', ...RUN],
  ['Iterator.from', '[...Iterator.from(x)]', ...RUN],
  ['ArrayIterator.prototype.next', 'x.values().next().value', ...RUN],
  ['StringIterator.prototype.next', 'x[Symbol.iterator]().next().value', ['ab'], ['cd'], ['ef'], ['g']],
  ['MapIterator.prototype.next', 'new Map([[x, y]]).entries().next().value', ['a', 1], ['b', 2], ['c', 3], ['d', 4]],
  ['SetIterator.prototype.next', 'new Set([x]).values().next().value', ...SMALL],
  ['IteratorHelper.prototype.next', 'x.values().map((a) => a + 1).next().value', ...RUN],
  ['IteratorHelper.prototype.return', stepped('const i = x.values().map((a) => a + 1); const { value } = i.next(); i.return(); return [value, i.next().done];'), ...RUN], // prettier-ignore
  ['Generator.prototype.next', stepped('function* g() { const a = yield x; yield a * 2; } const i = g(); return [i.next().value, i.next(y).value];'), [1, 5], [2, 6], [3, 7], [4, 8]], // prettier-ignore
  ['Generator.prototype.return', stepped('function* g() { try { yield x; } finally { yield y; } } const i = g(); i.next(); return [i.return(3).value, i.next().value];'), [1, 5], [2, 6], [3, 7], [4, 8]], // prettier-ignore
  ['Generator.prototype.throw', stepped('function* g() { try { yield x; } catch (e) { yield e + y; } } const i = g(); i.next(); return i.throw(10).value;'), [1, 5], [2, 6], [3, 7], [4, 8]], // prettier-ignore
];

const FAULTS = 'Error EvalError RangeError ReferenceError SyntaxError TypeError URIError'.split(' ');
const TEXTS = [['a'], ['b'], ['c'], ['']];
const faults = [
  ...FAULTS.map((name) => [name, `String(new ${name}(x))`, ...TEXTS]),
  ['AggregateError', 'new AggregateError([x, 1], "m").errors', ...SMALL],
  ['SuppressedError', 'new SuppressedError(x, y, "m").suppressed', [1, 2], [3, 4], [5, 6], [7, 8]],
  ['Error.prototype.toString', 'Error.prototype.toString.call({ name: x, message: y })', ['a', 'b'], ['c', 'd'], ['e', ''], ['', 'f']], // prettier-ignore
  ['Error.isError', 'Error.isError(x > 4 ? new Error("m") : x)', [5], [6], [1], [7]],
  ['Error.captureStackTrace', stepped('const o = { x }; Error.captureStackTrace(o); return typeof o.stack + o.x;'), ...SMALL], // prettier-ignore
];

const KEYED = [[{ a: 1, b: 2 }, 'a'], [{ a: 3, b: 4 }, 'b'], [{ a: 5, b: 6 }, 'a'], [{ a: 7, b: 8 }, 'c']]; // prettier-ignore
const objects = [
  ['Proxy', 'new Proxy(x, { get: (o, k) => `${k}${o[k]}` })[y]', ...KEYED],
  ['Proxy.revocable', stepped('const { proxy, revoke } = Proxy.revocable(x, {}); const a = proxy[y]; revoke(); try { return proxy[y]; } catch (e) { return [a ?? 0, e.name]; }'), ...KEYED], // prettier-ignore
  ['WeakMap', 'new WeakMap([[x, y]]).get(x)', ...KEYED],
  ['WeakMap.prototype.get', 'new WeakMap([[x, y]]).get(x)', ...KEYED],
  ['WeakMap.prototype.set', 'new WeakMap().set(x, y).get(x)', ...KEYED],
  ['WeakMap.prototype.has', 'new WeakMap([[x, 1]]).has(y === "c" ? {} : x)', ...KEYED],
  [
    'WeakMap.prototype.delete',
    stepped('const m = new WeakMap([[x, y]]); return [m.delete(x), m.has(x), y];'),
    ...KEYED,
  ],
  ['WeakSet', 'new WeakSet([x]).has(y === "c" ? {} : x)', ...KEYED],
  ['WeakSet.prototype.has', 'new WeakSet([x]).has(y === "c" ? {} : x)', ...KEYED],
  ['WeakSet.prototype.add', 'new WeakSet().add(x).has(y === "c" ? {} : x)', ...KEYED],
  ['WeakSet.prototype.delete', stepped('const m = new WeakSet([x]); return [m.delete(x), m.has(x), y];'), ...KEYED],
  ['WeakRef', 'new WeakRef(x).deref()[y] ?? 0', ...KEYED],
  ['WeakRef.prototype.deref', 'new WeakRef(x).deref()[y] ?? 0', ...KEYED],
  ['Object.prototype.__defineGetter__', stepped('const o = {}; o.__defineGetter__(x, () => y); return o[x];'), ['a', 1], ['b', 2], ['c', 3], ['d', 4]], // prettier-ignore
  ['Object.prototype.__defineSetter__', stepped('let n = 0; const o = {}; o.__defineSetter__(x, (v) => (n = v * 2)); o[x] = y; return n;'), ['a', 1], ['b', 2], ['c', 3], ['d', 4]], // prettier-ignore
  ['Object.prototype.__lookupGetter__', '({ get a() { return y; } }).__lookupGetter__("a")() + x', [1, 5], [2, 6], [3, 7], [4, 8]], // prettier-ignore
  ['Object.prototype.__lookupSetter__', 'typeof ({ set a(v) {} }).__lookupSetter__(x)', ['a'], ['b'], ['c'], ['a']],
  ['get Object.prototype.__proto__', 'Object.create(x).__proto__[y] ?? 0', ...KEYED],
  ['set Object.prototype.__proto__', stepped('const o = {}; o.__proto__ = x; return o[y] ?? 0;'), ...KEYED],
  ['Function.prototype[Symbol.hasInstance]', 'Array[Symbol.hasInstance](x)', [[1]], [2], [{}], [[3]]],
  ['Symbol', 'typeof Symbol(x) + x', ...TEXTS],
  ['Symbol.keyFor', 'Symbol.keyFor(Symbol.for(x))', ...TEXTS],
  ['Symbol.prototype.toString', 'Symbol(x).toString()', ...TEXTS],
  ['Symbol.prototype.valueOf', 'Symbol(x).valueOf().description', ...TEXTS],
  ['Symbol.prototype[Symbol.toPrimitive]', 'Symbol(x)[Symbol.toPrimitive]().description', ...TEXTS],
  ['Boolean.prototype.toString', '(x > 4).toString()', [5], [6], [1], [7]],
  ['Boolean.prototype.valueOf', '(x > 4).valueOf()', [5], [6], [1], [7]],
  ['BigInt.prototype.valueOf', 'Number(BigInt(x).valueOf())', ...SMALL],
  ['eval', 'eval(x)', ['1+2'], ['3*4'], ['5-6'], ['7']],
  ['GeneratorFunction', '[...new (function* () {}).constructor("a", "yield a; yield a * 2")(x)]', ...SMALL],
];

const buffers = [
  ['get ArrayBuffer.prototype.byteLength', 'new ArrayBuffer(x).byteLength', ...SMALL],
  ['get ArrayBuffer.prototype.maxByteLength', 'new ArrayBuffer(1, { maxByteLength: x + 8 }).maxByteLength', ...SMALL],
  ['get ArrayBuffer.prototype.resizable', 'new ArrayBuffer(1, x > 4 ? { maxByteLength: 9 } : {}).resizable', [5], [6], [1], [7]], // prettier-ignore
  ['ArrayBuffer.prototype.resize', stepped('const b = new ArrayBuffer(1, { maxByteLength: 9 }); b.resize(x); return b.byteLength;'), ...SMALL], // prettier-ignore
  ['ArrayBuffer.prototype.transfer', '[...new Uint8Array(new Uint8Array(x).buffer.transfer())]', ...RUN],
  ['ArrayBuffer.prototype.transferToFixedLength', '[...new Uint8Array(new Uint8Array(x).buffer.transferToFixedLength())]', ...RUN], // prettier-ignore
  ['get ArrayBuffer.prototype.detached', stepped('const b = new ArrayBuffer(4); if (x > 4) b.transfer(); return b.detached;'), [5], [6], [1], [7]], // prettier-ignore
  ['Uint8Array.prototype.toHex', 'new Uint8Array(x).toHex()', ...RUN],
  ['Uint8Array.prototype.toBase64', 'new Uint8Array(x).toBase64()', ...RUN],
  ['Uint8Array.fromHex', '[...Uint8Array.fromHex(x)]', ['0102'], ['a0ff'], ['7f'], ['00c1d2']],
  ['Uint8Array.fromBase64', '[...Uint8Array.fromBase64(x)]', ['AQI='], ['oP8='], ['fw=='], ['AMHS']],
  ['Uint8Array.prototype.setFromHex', stepped('const b = new Uint8Array(4); b.setFromHex(x); return [...b];'), ['0102'], ['a0ff'], ['7f'], ['00c1d2']], // prettier-ignore
  ['Uint8Array.prototype.setFromBase64', stepped('const b = new Uint8Array(4); b.setFromBase64(x); return [...b];'), ['AQI='], ['oP8='], ['fw=='], ['AMHS']], // prettier-ignore
  ['get TypedArray.prototype[Symbol.toStringTag]', 'new Uint8Array(x)[Symbol.toStringTag] + x', ...SMALL],
  ['SharedArrayBuffer', 'new SharedArrayBuffer(x).byteLength', ...SMALL],
  ['get SharedArrayBuffer.prototype.byteLength', 'new SharedArrayBuffer(x).byteLength', ...SMALL],
  ['SharedArrayBuffer.prototype.slice', 'new SharedArrayBuffer(9).slice(x).byteLength', ...SMALL],
];
const COUNTED = [[12, 5], [9, 3], [255, 16], [7, 7]]; // prettier-ignore
const atomics = [
  ...['add', 'sub', 'and', 'or', 'xor', 'exchange', 'store'].map((name) => [`Atomics.${name}`, stepped(`const l = new Int32Array([x]); return [Atomics.${name}(l, 0, y), l[0]];`), ...COUNTED]), // prettier-ignore
  ['Atomics.load', 'Atomics.load(new Int32Array([x, y]), 1)', ...COUNTED],
  ['Atomics.compareExchange', stepped('const l = new Int32Array([x]); return [Atomics.compareExchange(l, 0, y, 1), l[0]];'), ...COUNTED], // prettier-ignore
  ['Atomics.isLockFree', 'Atomics.isLockFree(x)', [1], [4], [3], [8]],
  ['Atomics.notify', 'Atomics.notify(new Int32Array(new SharedArrayBuffer(8)), 0, x) + y', ...COUNTED],
];

// Each gives a promise. What it became is compared, see settled() in host.js.
const PAIR = [[1, 5], [2, 6], [3, 7], [4, 8]]; // prettier-ignore
const later = (code) => `(async () => { ${code} })()`;
const promises = [
  ['Promise', 'new Promise((ok) => ok(x + y))', ...PAIR],
  ['Promise.resolve', 'Promise.resolve(x)', ...SMALL],
  ['Promise.reject', later('try { await Promise.reject(x); } catch (e) { return e + y; }'), ...PAIR],
  ['Promise.prototype.then', 'Promise.resolve(x).then((a) => a * y)', ...PAIR],
  ['Promise.prototype.catch', 'Promise.reject(x).catch((a) => a * y)', ...PAIR],
  ['Promise.prototype.finally', later('let n = 0; const a = await Promise.resolve(x).finally(() => (n = y)); return [a, n];'), ...PAIR], // prettier-ignore
  ['Promise.all', 'Promise.all([x, Promise.resolve(y)])', ...PAIR],
  ['Promise.allSettled', later('const l = await Promise.allSettled([x, Promise.reject(y)]); return l.map((o) => o.value ?? o.reason);'), ...PAIR], // prettier-ignore
  ['Promise.any', 'Promise.any([Promise.reject(x), Promise.resolve(y)])', ...PAIR],
  ['Promise.race', 'Promise.race([Promise.resolve(x), new Promise(() => {})])', ...SMALL],
  ['Promise.withResolvers', stepped('const { promise, resolve } = Promise.withResolvers(); resolve(x * 2); return promise;'), ...SMALL], // prettier-ignore
  ['Promise.try', 'Promise.try((a) => a + 1, x)', ...SMALL],
  ['Array.fromAsync', 'Array.fromAsync(x, async (a) => a * 2)', ...RUN],
  ['AsyncFunction', 'new (async () => {}).constructor("a", "return (await a) * 2")(x)', ...SMALL],
  ['AsyncGenerator.prototype.next', later('async function* g() { yield x; yield y; } const l = []; for await (const a of g()) l.push(a); return l;'), ...PAIR], // prettier-ignore
  ['AsyncGenerator.prototype.return', later('async function* g() { yield x; yield 9; } const i = g(); const { value } = await i.next(); return [value, (await i.return(y)).value];'), ...PAIR], // prettier-ignore
  ['AsyncGenerator.prototype.throw', later('async function* g() { try { yield x; } catch (e) { yield e * 2; } } const i = g(); await i.next(); return (await i.throw(y)).value;'), ...PAIR], // prettier-ignore
];

const SET = "lastMatch $& lastParen $+ leftContext $` rightContext $'".split(' ');
const setBy = (name) => `RegExp[${JSON.stringify(name)}]`;
// Node has no Iterator.zip, Iterator.zipKeyed, Iterator.prototype.join, Iterator.prototype.includes and Math.sumPrecise
// yet. The decompiled program runs there, so these stay without an example.
const rare = [
  ...['input', '$_'].map((name) => [`set RegExp.${name}`, stepped(`${setBy(name)} = x; return ${setBy(name)};`), ...TEXTS]), // prettier-ignore
  ...[...SET, ...Array.from({ length: 9 }, (_, k) => `$${k + 1}`)].map((name) => [`set RegExp.${name}`, stepped(`/(.)(.)/.exec(x); ${setBy(name)} = 1; return [${setBy(name)}, x];`), ...MATCHED]), // prettier-ignore
  ...['Array', 'Promise', 'ArrayBuffer', 'Map', 'Set', 'SharedArrayBuffer'].map((name) => [`get ${name}[Symbol.species]`, `(${name}[Symbol.species] === ${name}) + x`, ...SMALL]), // prettier-ignore
  ['get TypedArray[Symbol.species]', '(Uint8Array[Symbol.species] === Uint8Array) + x', ...SMALL],
  ['TypedArray', stepped('try { new (Object.getPrototypeOf(Uint8Array))(); } catch (e) { return e.name + x; }'), ...SMALL], // prettier-ignore
  ['TypedArray.prototype.toLocaleString', 'new Uint16Array([x, y]).toLocaleString("en")', ...NUMBERS],
  ['Number.prototype.toLocaleString', 'x.toLocaleString("en")', [1234.5], [98765], [0.25], [-1e6]],
  ['BigInt.prototype.toLocaleString', 'BigInt(x).toLocaleString("en")', [12345], [9876], [5], [-1e6]],
  [
    'Date.prototype.toTemporalInstant',
    'new Date(x).toTemporalInstant().epochMilliseconds',
    [1234],
    [98765],
    [5],
    [1e12],
  ],
  ['Iterator', '(Reflect.construct(Iterator, [], Array) instanceof Iterator) + x', ...SMALL],
  ['Iterator.concat', '[...Iterator.concat(x, [1])]', ...RUN],
  ['get Iterator.prototype[Symbol.toStringTag]', 'Iterator.prototype[Symbol.toStringTag] + x', ...SMALL],
  ['set Iterator.prototype[Symbol.toStringTag]', stepped('const o = Object.create(Iterator.prototype); o[Symbol.toStringTag] = x; return String(o);'), ...TEXTS], // prettier-ignore
  ['Iterator.prototype[Symbol.dispose]', stepped('const i = Iterator.from({ next: () => ({ value: x }), return: () => ({ value: y }) }); i[Symbol.dispose](); return i.next().value;'), [1, 5], [2, 6], [3, 7], [4, 8]], // prettier-ignore
  ['WrapForValidIterator.prototype.next', 'Iterator.from({ next: () => ({ value: x }) }).next().value', ...SMALL],
  ['WrapForValidIterator.prototype.return', 'Iterator.from({ next() {}, return: () => ({ value: x }) }).return().value', ...SMALL], // prettier-ignore
  ['Map.prototype.getOrInsert', '[new Map([[1, y]]).getOrInsert(x, 3)]', [1, 5], [2, 6], [3, 7], [1, 8]],
  ['Map.prototype.getOrInsertComputed', '[new Map([[1, y]]).getOrInsertComputed(x, (k) => k * 2)]', [1, 5], [2, 6], [3, 7], [1, 8]], // prettier-ignore
  ['WeakMap.prototype.getOrInsert', 'new WeakMap().getOrInsert(x, y)', ...KEYED],
  ['WeakMap.prototype.getOrInsertComputed', 'new WeakMap().getOrInsertComputed(x, (o) => o[y] ?? 0)', ...KEYED],
  ['JSON.rawJSON', 'JSON.stringify([JSON.rawJSON(x)])', ['1'], ['"a"'], ['true'], ['1e3']],
  ['JSON.isRawJSON', 'JSON.isRawJSON(x > 4 ? JSON.rawJSON("1") : x)', [5], [6], [1], [7]],
  ['Function.prototype', '[Function.prototype(x) ?? x]', ...SMALL],
  ['get Function.prototype.arguments', stepped('function f() { return f.arguments[0]; } return f(x);'), ...SMALL],
  ['set Function.prototype.arguments', stepped('function f() { f.arguments = 1; return f.arguments[0]; } return f(x);'), ...SMALL], // prettier-ignore
  ['get Function.prototype.caller', stepped('function f() { return f.caller; } function g() { return f() === g; } return g() + x;'), ...SMALL], // prettier-ignore
  ['set Function.prototype.caller', stepped('function f() { f.caller = 1; return f.caller; } function g() { return f() === g; } return g() + x;'), ...SMALL], // prettier-ignore
  ['AsyncGeneratorFunction', later('const G = (async function* () {}).constructor; const l = []; for await (const a of new G("a", "yield a; yield a * 2")(x)) l.push(a); return l;'), ...SMALL], // prettier-ignore
  ['FinalizationRegistry', '(new FinalizationRegistry(() => {}) instanceof FinalizationRegistry) + x', ...SMALL],
  ['FinalizationRegistry.prototype.register', '[new FinalizationRegistry(() => {}).register(x, y) ?? y]', ...KEYED],
  ['FinalizationRegistry.prototype.unregister', stepped('const r = new FinalizationRegistry(() => {}); r.register({}, 1, x); return r.unregister(y === "c" ? {} : x);'), ...KEYED], // prettier-ignore
  ['get SharedArrayBuffer.prototype.maxByteLength', 'new SharedArrayBuffer(1, { maxByteLength: x + 8 }).maxByteLength', ...SMALL], // prettier-ignore
  ['get SharedArrayBuffer.prototype.growable', 'new SharedArrayBuffer(1, x > 4 ? { maxByteLength: 9 } : {}).growable', [5], [6], [1], [7]], // prettier-ignore
  ['SharedArrayBuffer.prototype.grow', stepped('const b = new SharedArrayBuffer(1, { maxByteLength: 9999 }); b.grow(x + 1); return b.byteLength;'), ...SMALL], // prettier-ignore
  ['Atomics.wait', 'Atomics.wait(new Int32Array(new SharedArrayBuffer(8)), 0, x, 0) + y', [1, 5], [2, 6], [0, 7], [4, 8]], // prettier-ignore
  ['Atomics.waitAsync', 'Atomics.waitAsync(new Int32Array(new SharedArrayBuffer(8)), 0, x, 0).value + y', [1, 5], [2, 6], [0, 7], [4, 8]], // prettier-ignore
  ['Atomics.pause', '[Atomics.pause() ?? x]', ...SMALL],
];

// Two values that are given back at the end of a block, the last one first.
const stack = 'const l = [], s = new DisposableStack();';
const asyncStack = 'const l = [], s = new AsyncDisposableStack();';
const disposal = [
  ['DisposableStack', stepped(`${stack} s.defer(() => l.push(x)); s.defer(() => l.push(y)); s.dispose(); return l;`)],
  ['DisposableStack.prototype.use', stepped(`${stack} s.use({ [Symbol.dispose]: () => l.push(x) }); s.dispose(); return [l[0], y];`)], // prettier-ignore
  ['DisposableStack.prototype.dispose', stepped(`${stack} s.defer(() => l.push(x)); s.dispose(); s.dispose(); return [...l, y];`)], // prettier-ignore
  ['DisposableStack.prototype.adopt', stepped(`${stack} s.adopt(x, (a) => l.push(a * y)); s.dispose(); return l;`)],
  ['DisposableStack.prototype.defer', stepped(`${stack} s.defer(() => l.push(x + y)); s.dispose(); return l;`)],
  ['DisposableStack.prototype.move', stepped(`${stack} s.defer(() => l.push(x)); const t = s.move(); s.dispose(); l.push(y); t.dispose(); return l;`)], // prettier-ignore
  ['get DisposableStack.prototype.disposed', stepped(`${stack} l.push(s.disposed, x); s.dispose(); l.push(s.disposed, y); return l;`)], // prettier-ignore
  ['AsyncDisposableStack', later(`${asyncStack} s.defer(async () => l.push(x)); s.defer(() => l.push(y)); await s.disposeAsync(); return l;`)], // prettier-ignore
  ['AsyncDisposableStack.prototype.use', later(`${asyncStack} s.use({ [Symbol.asyncDispose]: async () => l.push(x) }); await s.disposeAsync(); return [l[0], y];`)], // prettier-ignore
  ['AsyncDisposableStack.prototype.disposeAsync', later(`${asyncStack} s.defer(() => l.push(x)); await s.disposeAsync(); await s.disposeAsync(); return [...l, y];`)], // prettier-ignore
  ['AsyncDisposableStack.prototype.adopt', later(`${asyncStack} s.adopt(x, async (a) => l.push(a * y)); await s.disposeAsync(); return l;`)], // prettier-ignore
  ['AsyncDisposableStack.prototype.defer', later(`${asyncStack} s.defer(async () => l.push(x + y)); await s.disposeAsync(); return l;`)], // prettier-ignore
  ['AsyncDisposableStack.prototype.move', later(`${asyncStack} s.defer(() => l.push(x)); const t = s.move(); await s.disposeAsync(); l.push(y); await t.disposeAsync(); return l;`)], // prettier-ignore
  ['get AsyncDisposableStack.prototype.disposed', later(`${asyncStack} l.push(s.disposed, x); await s.disposeAsync(); l.push(s.disposed, y); return l;`)], // prettier-ignore
].map((one) => [...one, ...PAIR]);

const HEAD = '0, 97, 115, 109, 1, 0, 0, 0';
// f(a, b) = a + b
const ADDS = `new Uint8Array([${HEAD}, 1, 7, 1, 96, 2, 127, 127, 1, 127, 3, 2, 1, 0, 7, 5, 1, 1, 102, 0, 0, 10, 9, 1, 7, 0, 32, 0, 32, 1, 106, 11])`; // prettier-ignore
// Wants a function m.f
const WANTS = `new Uint8Array([${HEAD}, 1, 4, 1, 96, 0, 0, 2, 7, 1, 1, 109, 1, 102, 0, 0])`;
// One byte that its section "a" holds
const HOLDS = `new Uint8Array([${HEAD}, 0, 3, 1, 97, x])`;
const [added, table, memory, global, tag] = [
  `const { exports } = new WebAssembly.Instance(new WebAssembly.Module(${ADDS}));`,
  'const t = new WebAssembly.Table({ element: "externref", initial: 3 });',
  'const m = new WebAssembly.Memory({ initial: 1, maximum: 20 });',
  'const g = new WebAssembly.Global({ value: "i32", mutable: true }, x);',
  'const t = new WebAssembly.Tag({ parameters: ["i32"] });',
];
const wasm = [
  ['WebAssembly.compile', later(`return WebAssembly.Module.exports(await WebAssembly.compile(${ADDS}))[0].name + x;`), ...SMALL], // prettier-ignore
  ['WebAssembly.validate', `WebAssembly.validate(new Uint8Array(x > 4 ? [${HEAD}] : [x]))`, [5], [6], [1], [7]],
  ['WebAssembly.instantiate', later(`return (await WebAssembly.instantiate(${ADDS})).instance.exports.f(x, y);`), ...PAIR], // prettier-ignore
  ['WebAssembly.Module', `WebAssembly.Module.exports(new WebAssembly.Module(${ADDS})).length + x`, ...SMALL],
  ['WebAssembly.Module.exports', `WebAssembly.Module.exports(new WebAssembly.Module(${ADDS}))[0].kind + x`, ...SMALL],
  ['WebAssembly.Module.imports', `WebAssembly.Module.imports(new WebAssembly.Module(${WANTS}))[0].module + x`, ...SMALL], // prettier-ignore
  ['WebAssembly.Module.customSections', `new Uint8Array(WebAssembly.Module.customSections(new WebAssembly.Module(${HOLDS}), "a")[0])[0]`, ...SMALL], // prettier-ignore
  ['WebAssembly.Instance', stepped(`${added} return exports.f(x, y);`), ...PAIR],
  ['get WebAssembly.Instance.prototype.exports', stepped(`${added} return Object.keys(exports)[0] + exports.f(x, y);`), ...PAIR], // prettier-ignore
  ['WebAssembly.Table', 'new WebAssembly.Table({ element: "externref", initial: x }).length', ...SMALL],
  ['get WebAssembly.Table.prototype.length', stepped(`${table} t.grow(x); return t.length;`), ...SMALL],
  ['WebAssembly.Table.prototype.grow', stepped(`${table} return [t.grow(x), t.grow(y)];`), ...PAIR],
  ['WebAssembly.Table.prototype.set', stepped(`${table} t.set(0, x); return t.get(0);`), ...SMALL],
  ['WebAssembly.Table.prototype.get', stepped(`${table} t.set(2, x); return [t.get(2), t.get(1) ?? y];`), ...PAIR],
  ['WebAssembly.Memory', 'new WebAssembly.Memory({ initial: x }).buffer.byteLength', ...SMALL],
  ['WebAssembly.Memory.prototype.grow', stepped(`${memory} return [m.grow(x), m.grow(y)];`), ...PAIR],
  ['get WebAssembly.Memory.prototype.buffer', stepped(`${memory} new Uint8Array(m.buffer)[y] = x; return new Uint8Array(m.buffer)[y];`), ...PAIR], // prettier-ignore
  ['WebAssembly.Memory.prototype.toFixedLengthBuffer', stepped(`${memory} m.grow(x); return [m.toFixedLengthBuffer().byteLength, m.buffer.resizable];`), ...SMALL], // prettier-ignore
  ['WebAssembly.Memory.prototype.toResizableBuffer', stepped(`${memory} m.grow(x); return [m.toResizableBuffer().byteLength, m.buffer.resizable];`), ...SMALL], // prettier-ignore
  ['WebAssembly.Global', 'new WebAssembly.Global({ value: "f64" }, x).value', ...FRACTIONS],
  ['WebAssembly.Global.prototype.valueOf', stepped(`${global} return g.valueOf();`), ...SMALL],
  ['get WebAssembly.Global.prototype.value', stepped(`${global} return g.value + 1;`), ...SMALL],
  ['set WebAssembly.Global.prototype.value', stepped(`${global} g.value = y; return g.value;`), ...PAIR],
  ['WebAssembly.Tag', stepped(`${tag} return (t instanceof WebAssembly.Tag) + x;`), ...SMALL],
  ['WebAssembly.Exception', stepped(`${tag} return new WebAssembly.Exception(t, [x]).getArg(t, 0);`), ...SMALL],
  ['WebAssembly.Exception.prototype.getArg', stepped(`${tag} return new WebAssembly.Exception(t, [x]).getArg(t, 0) * y;`), ...PAIR], // prettier-ignore
  ['WebAssembly.Exception.prototype.is', stepped(`${tag} return new WebAssembly.Exception(t, [x]).is(x > 4 ? t : new WebAssembly.Tag({ parameters: [] }));`), [5], [6], [1], [7]], // prettier-ignore
  ['get WebAssembly.Exception.prototype.stack', stepped(`${tag} return typeof new WebAssembly.Exception(t, [x], { traceStack: x > 4 }).stack;`), [5], [6], [1], [7]], // prettier-ignore
  ...['CompileError', 'LinkError', 'RuntimeError', 'SuspendError'].map((name) => [`WebAssembly.${name}`, `String(new WebAssembly.${name}(x))`, ...TEXTS]), // prettier-ignore
  ['WebAssembly.Suspending', '(new WebAssembly.Suspending(() => x) instanceof WebAssembly.Suspending) + x', ...SMALL],
  ['WebAssembly.promising', later(`${added} return (await WebAssembly.promising(exports.f)(x, y)) * 2;`), ...PAIR],
];

// They give nothing back, so what stands beside them shows that the program goes on with the right value.
const told = [
  ...'debug error info log warn dir dirxml table trace count countReset profile profileEnd time timeLog timeEnd timeStamp context'
    .split(' ')
    .map((name) => [`console.${name}`, `[typeof console.${name}(x), x]`, ...TEXTS]),
  ...['groupEnd', 'clear'].map((name) => [`console.${name}`, `[typeof console.${name}(), x]`, ...TEXTS]),
  ...['group', 'groupCollapsed'].map((name) => [`console.${name}`, `[typeof console.${name}(x), console.groupEnd() ?? x]`, ...TEXTS]), // prettier-ignore
  ['console.assert', '[typeof console.assert(x > 0, x), x]', ...SMALL],
];

export const FUNCTIONS = [
  ...math,
  ...string,
  ...array,
  ...typed,
  ...dataView,
  ...object,
  ...collections,
  ...others,
  ...dates,
  ...expressions,
  ...markup,
  ...iterators,
  ...faults,
  ...objects,
  ...buffers,
  ...atomics,
  ...promises,
  ...rare,
  ...disposal,
  ...wasm,
  ...told,
  ...INTERNATIONAL,
];
