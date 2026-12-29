// Functions of the language with a small example of each:
// [name, code, input that is recorded, that of the second recording, others…]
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
  ['Math.random', 'Math.random() < 2 ? x : y', [1, 0], [2, 0], [3, 0], [4, 0]],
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
  ['Array.prototype.splice', '[x.splice(y, z), x]', [[1, 2, 3, 4], 1, 2], [[5, 6, 7, 8], 0, 2], [[9, 10], 1, 1], [[1, 2, 3], 0, 1]], // prettier-ignore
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

export const FUNCTIONS = [...math, ...string, ...array, ...typed, ...dataView, ...object, ...collections, ...others];
