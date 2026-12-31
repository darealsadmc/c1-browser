// Small examples that make V8 use its bytecodes. [the bytecodes it is for, code, input that is recorded, that of the
// second recording, others…]. The test asks the trace whether these bytecodes really ran.
const TWO = [[7, 3], [9, 4], [12, 5], [-8, 3], [6.5, 2]]; // prettier-ignore
const ONE = [[7], [9], [-12], [6.5]];
const TRUTH = [[1, 'a', 'b'], [0, 'c', 'd'], [2, 'e', 'f'], [0, 'g', 'h'], ['', 'i', 'j'], [1, 'k', 'l']]; // prettier-ignore
const NOTHING = [[null, 'a', 'b'], [5, 'c', 'd'], [0, 'e', 'f'], [null, 'g', 'h'], ['', 'i', 'j']]; // prettier-ignore
const ENTRY = [[{ a: 1, b: 2 }, 'a'], [{ a: 3, b: 4 }, 'b'], [{ a: 5, b: 6 }, 'b'], [{ a: 7, b: 8 }, 'a']]; // prettier-ignore
const LIST = [[[5, 3, 9], 'l'], [[2, 8, 4], 'm'], [[6, 1], 'n'], [[4, 0, 3, 2], 'o']]; // prettier-ignore

const two = (name, sign, small = 3) => [
  [name, `x ${sign} y`, ...TWO],
  [`${name}Smi`, `x ${sign} ${small}`, ...ONE],
];
const inFunction = (body) => `(() => { ${body} })()`;
// So far apart that the length of the jump does not fit into a byte and becomes a constant.
const far = (letter) => Array.from({ length: 60 }, (_, n) => `n += ${n + 1000} * ${letter};`).join(' ');
const farValue = `(${Array.from({ length: 60 }, (_, n) => `n += ${n + 1000} * 3`).join(', ')})`;
const longJump = (test) => inFunction(`let n = 1; if (${test}) { ${far('n % 7')} } return n + x;`);

const calculations = [
  ...two('Add', '+'),
  ...two('Sub', '-'),
  ...two('Mul', '*'),
  ...two('Div', '/'),
  ...two('Mod', '%'),
  ...two('Exp', '**'),
  ...two('BitwiseOr', '|'),
  ...two('BitwiseXor', '^'),
  ...two('BitwiseAnd', '&'),
  ...two('ShiftLeft', '<<'),
  ...two('ShiftRight', '>>'),
  ...two('ShiftRightLogical', '>>>'),
  ['Inc', inFunction('let n = x; n++; return n;'), ...ONE],
  ['Dec', inFunction('let n = x; n--; return n;'), ...ONE],
  ['Negate', '-x', ...ONE],
  ['BitwiseNot', '~x', ...ONE],
  ['ToNumber', '+x', ['7'], ['9'], ['-12'], ['a']],
  ['ToNumeric', inFunction('let n = x; const old = n++; return [old, n];'), ...ONE],
  ['ToString', '`<${x}>`', ...ONE],
  ['ToBooleanLogicalNot', '!x', ...TRUTH],
  ['LogicalNot', '!(x === y)', [1, 2], [3, 4], [5, 5], [6, 7]],
  ['TypeOf', 'typeof x', [1], [2], ['a'], [{}]],
  ['TestTypeOf', 'typeof x === "string"', [1], [2], ['a'], [{}]],
];

const comparisons = [
  ['TestEqual', 'x == y', [1, 2], [3, 4], [5, '5'], [6, 7]],
  ['TestEqualStrict', 'x === y', [1, 2], [3, 4], ['a', 'a'], [6, 7]],
  ['TestLessThan', 'x < y', [1, 2], [3, 4], [6, 5], [7, 7]],
  ['TestGreaterThan', 'x > y', [1, 2], [3, 4], [6, 5], [7, 7]],
  ['TestLessThanOrEqual', 'x <= y', [1, 2], [3, 4], [6, 5], [7, 7]],
  ['TestGreaterThanOrEqual', 'x >= y', [1, 2], [3, 4], [6, 5], [7, 7]],
  ['TestInstanceOf', 'x instanceof Array', [1], [2], [[3]], [{}]],
  ['TestIn', 'y in x', ...ENTRY.slice(0, 3), [{ a: 7 }, 'b']],
  ['TestNull', 'x === null', ...NOTHING],
  ['TestUndefined', 'x.a === undefined', [{ a: 1 }], [{ a: 2 }], [{ b: 1 }], [{ a: 3 }]],
  ['TestUndetectable', 'x == null', ...NOTHING],
];

const ways = [
  ['JumpIfToBooleanFalse', 'x ? y : z', ...TRUTH],
  ['JumpIfToBooleanTrue', 'x || y', ...TRUTH],
  ['JumpIfFalse', 'x === 1 ? y : z', ...TRUTH],
  ['JumpIfTrue', 'x === 1 || y', ...TRUTH],
  ['JumpIfUndefinedOrNull', 'x?.length', ['ab'], ['cde'], ['f'], [null]],
  ['JumpIfNotNull', 'x === null ? y : z', ...NOTHING],
  ['JumpIfUndefinedOrNull', 'x ?? y', ...NOTHING],
  ['JumpIfNotUndefined', inFunction('const f = (one = y) => one; return f(x || undefined);'), ...TRUTH],
  ['JumpIfToBooleanFalseConstant', longJump('x'), [5], [6], [0], [7]],
  ['JumpIfFalseConstant', longJump('x > 5'), [6], [7], [5], [8]],
  ['JumpIfTrueConstant', longJump('!(x > 5)'), [6], [7], [5], [8]],
  ['JumpIfNotNullConstant', longJump('x === null'), [null], [7], [5], [null], [8]],
  ['JumpIfNullConstant', longJump('x !== null'), [6], [7], [null], [8]],
  ['JumpIfNotUndefinedConstant', longJump('x.a === undefined'), [{ a: 1 }], [{ a: 2 }], [{ b: 1 }], [{ a: 3 }]],
  ['JumpIfUndefinedConstant', longJump('x.a !== undefined'), [{ a: 1 }], [{ a: 2 }], [{ b: 1 }], [{ a: 3 }]],
  ['JumpIfUndefinedOrNullConstant', inFunction(`let n = 1; const f = (a) => a; x?.[f(${farValue})]; return n;`), [[1]], [[2]], [null], [[3]]], // prettier-ignore
  ['JumpIfToBooleanTrueConstant', inFunction(`let n = 1; return [x || ${farValue}, n];`), [5], [6], [0], [7]],
  ['JumpIfForInDoneConstant', inFunction(`let n = 1; for (const k in x) { ${far('x[k]')} } return n;`), ...ENTRY],
  ['JumpConstant', inFunction(`let n = 1; if (x) { ${far('2')} } else { ${far('3')} } return n;`), [1], [2], [0], [3]],
  [
    'JumpLoop',
    inFunction('let n = 1; for (let i = 0; i < x; i++) n = n * y + i; return n;'),
    [4, 3],
    [5, 7],
    [4, 9],
    [5, 2],
    [6, 2],
  ],
  ['SwitchOnSmiNoFeedback', inFunction('switch (x) { case 1: return y; case 2: return z; case 3: return y + z; case 4: return 4; case 5: return 5; case 6: return 6; case 7: return 7; } return 0;'), [1, 'a', 'b'], [2, 'c', 'd'], [1, 'e', 'f'], [2, 'g', 'h'], [3, 'e', 'f'], [9, 'g', 'h']], // prettier-ignore
];

const things = [
  ['GetNamedProperty', 'x.a', ...ENTRY],
  ['GetKeyedProperty', 'x[y]', ...ENTRY],
  ['SetNamedProperty', '((x.a = y), x)', ...ENTRY],
  ['SetKeyedProperty', '((x[y] = 9), x)', ...ENTRY],
  ['DefineNamedOwnPropertyInLiteral CreateObjectLiteral', '({ n: x, m: y })', ...TWO],
  ['DefineKeyedOwnPropertyInLiteral ToName', '({ [y]: x })', ...ENTRY],
  ['CreateEmptyObjectLiteral', inFunction('const o = {}; o.n = x; return o;'), ...ONE],
  ['CloneObject', '({ ...x })', ...ENTRY],
  ['CreateArrayLiteral StaInArrayLiteral', '[x, y]', ...TWO],
  ['CreateEmptyArrayLiteral', inFunction('const l = []; l.push(x); return l;'), ...ONE],
  ['CreateArrayFromIterable', '[...x]', ...LIST],
  ['StaInArrayLiteral GetIterator', '[y, ...x, 1]', ...LIST],
  ['CreateRegExpLiteral', '/a+/.exec(x)?.index', ['baa'], ['ccaa'], ['dddaa'], ['e']],
  ['GetTemplateObject', '((parts, one) => parts[0] + one)`<${x}`', ...ONE],
  ['DeletePropertySloppy', '(delete x[y], x)', ...ENTRY],
  ['DeletePropertyStrict', inFunction('"use strict"; delete x[y]; return x;'), ...ENTRY],
  ['ForInPrepare ForInEnumerate ForInNext ForInStep', inFunction('let t = ""; for (const k in x) t += k + x[k]; return t;'), ...ENTRY], // prettier-ignore
  ['GetIterator', inFunction('let t = 0; for (const one of x) t = t * 3 + one; return t;'), ...LIST],
  ['GetIterator', inFunction('const [a, b] = x; return [b, a];'), ...LIST],
  ['GetNamedProperty', inFunction('const { a, ...rest } = x; return [a, rest];'), ...ENTRY],
];

const functions = [
  ['CallUndefinedReceiver0', inFunction('const f = () => x; return f();'), ...ONE],
  ['CallUndefinedReceiver1', inFunction('const f = (a) => a * 2; return f(x);'), ...ONE],
  ['CallUndefinedReceiver2', inFunction('const f = (a, b) => a - b; return f(x, y);'), ...TWO],
  ['CallUndefinedReceiver', inFunction('const f = (a, b, c) => a - b * c; return f(x, y, 2);'), ...TWO],
  ['CallProperty0', '({ n: x, f() { return this.n; } }).f()', ...ONE],
  ['CallProperty1', '({ n: x, f(a) { return this.n - a; } }).f(y)', ...TWO],
  ['CallProperty2', '({ n: x, f(a, b) { return this.n - a * b; } }).f(y, 2)', ...TWO],
  ['CallProperty', '({ n: x, f(a, b, c) { return this.n - a * b * c; } }).f(y, 2, 3)', ...TWO],
  ['CallAnyReceiver', '(function () { with ({ f: (a) => a * 3 }) { return f(x); } })()', ...ONE],
  ['CallWithSpread', 'Math.max(...x)', ...LIST],
  ['CreateRestParameter', '((...all) => all.length * x)(x, y)', ...TWO],
  ['CreateMappedArguments', '(function (a) { a = 5; return arguments[0] + arguments.length + x; })(x, y)', ...TWO],
  ['CreateUnmappedArguments', '(function (a) { "use strict"; a = 5; return arguments[0]; })(x)', ...ONE],
  [
    'CreateClosure CreateFunctionContextWithCells',
    inFunction('const add = (a) => (b) => a + b; return add(x)(y);'),
    ...TWO,
  ],
  ['StaCurrentContextSlot', inFunction('let n = x; const more = () => (n += y); more(); more(); return n;'), ...TWO],
  [
    'LdaContextSlot StaContextSlot',
    inFunction(
      'let n = x; const f = () => { let m = 1; const g = () => { n += y; return m + n; }; return g() + g(); }; return f();',
    ),
    ...TWO,
  ],
  ['CreateBlockContext PushContext PopContext', inFunction('const l = []; for (let i = 0; i < 3; i++) l.push(() => i * x); return l.map((f) => f());'), ...ONE], // prettier-ignore
  ['CallJSRuntime', 'new Array(...x, 1)', ...LIST],
  ['Construct', 'new Array(x, y)', ...TWO],
  ['ConstructWithSpread', 'new Array(...x)', ...LIST],
  ['Construct', inFunction('function P(a) { this.a = a; } return new P(x).a;'), ...ONE],
  ['SuspendGenerator ResumeGenerator SwitchOnGeneratorState', inFunction('function* g() { yield x; yield y; } return [...g()];'), ...TWO], // prettier-ignore
];

const classes = [
  ['SetPrototypeProperties', inFunction('function P() {} P.prototype.a = function () { return x; }; P.prototype.b = function () { return y; }; return new P().b();'), ...TWO], // prettier-ignore
  ['CreateClosure', inFunction('class P { constructor(a) { this.a = a; } get two() { return this.a * 2; } } return new P(x).two;'), ...ONE], // prettier-ignore
  ['FindNonDefaultConstructorOrConstruct ThrowIfNotSuperConstructor', inFunction('class P { constructor(a) { this.a = a; } } class Q extends P { constructor(a) { super(a * 2); } } return new Q(x).a;'), ...ONE], // prettier-ignore
  ['FindNonDefaultConstructorOrConstruct', inFunction('class P { constructor() { this.a = x; } } class Q extends P { constructor() { super(); this.b = y; } } return new Q().a;'), ...TWO], // prettier-ignore
  ['ConstructForwardAllArgs', inFunction('class P { constructor(a) { this.a = a; } } class Q extends P {} class R extends Q {} return new R(x).a;'), ...ONE], // prettier-ignore
  ['GetNamedPropertyFromSuper', inFunction('class P { f() { return x; } } class Q extends P { f() { return super.f() * 2; } } return new Q().f();'), ...ONE], // prettier-ignore
  ['DefineNamedOwnProperty', inFunction('class P { a = x; } return new P().a;'), ...ONE],
  ['DefineKeyedOwnProperty', inFunction('class P { #a = x; more() { this.#a += y; return this.#a; } } return new P().more();'), ...TWO], // prettier-ignore
];

// What V8 throws by itself, and what the program does with it.
const LETTERS = [[1, 'l'], [2, 'm'], [3, 'n'], [4, 'o']]; // prettier-ignore
const failing = (names, code, back = 'e.name + y') => [names, inFunction(`try { return ${code}; } catch (e) { return ${back}; }`), ...LETTERS]; // prettier-ignore
const faults = [
  failing('GetKeyedProperty', 'null[x]'),
  failing('GetKeyedProperty', 'undefined[x]', 'e.message + y'),
  failing('GetKeyedProperty', 'null[x]', '[e instanceof TypeError, y]'),
  failing('GetNamedProperty', 'undefined.x'),
  failing('LdaGlobal', 'nobodyHasThis'),
  failing('CallUndefinedReceiver0', 'x()'),
  failing('CallProperty1', 'JSON.parse("{" + x)'),
  failing('Construct', 'new x()'),
  failing('Add', 'Symbol() + x'),
  failing('ToString', '`${Symbol()}${x}`'),
  failing('TestIn', 'x in y'),
  failing('TestInstanceOf', 'y instanceof x'),
];

const errors = [
  [
    'Throw CreateCatchContext',
    inFunction('try { if (x) throw { a: y }; return z; } catch (e) { return e.a; }'),
    ...TRUTH,
  ],
  ['ReThrow SetPendingMessage', inFunction('let n = 0; try { try { if (x) throw y; } finally { n = z; } } catch (e) { return [e, n]; } return n;'), ...TRUTH], // prettier-ignore
  ['ThrowReferenceErrorIfTdzHole LdaTheHole', inFunction('const f = () => later; if (x) { try { f(); } catch (e) { return e.name; } } const later = y; return f();'), ...TRUTH], // prettier-ignore
];

const names = [
  ['LdaGlobal', 'isFinite(x)', [7], [9], ['a'], [6.5]],
  ['StaGlobal LdaGlobal', '((globalThis.kept = 0), (kept = x), kept)', ...ONE],
  ['LdaGlobalInsideTypeof', 'typeof notThere + x', ...ONE],
  ['CreateWithContext LdaLookupSlot', '(function () { with (x) { return a; } })()', ...ENTRY],
  ['StaLookupSlot', '(function () { with (x) { a = y; } return x; })()', ...ENTRY],
  ['LdaLookupSlotInsideTypeof', '(function () { with (x) { return typeof a; } })()', [{ a: 1 }], [{ a: 2 }], [{ b: 1 }], [{ a: 's' }]], // prettier-ignore
  ['LdaLookupGlobalSlot', '(function (t) { eval(t); return Math.max(x, 1); })("var q = 1")', ...ONE],
  [
    'LdaLookupContextSlotNoCell',
    '(function (t) { let n = x; return (function () { eval(t); return n; })(); })("1")',
    ...ONE,
  ],
  ['CallRuntime', '(function (t) { return eval(t) + x; })("1 + 1")', ...ONE],
  [
    'CreateEvalContext',
    '(function (t) { return eval(t); })(`"use strict"; let a = ${x}; const f = () => a; f() * 2`)',
    ...ONE,
  ],
  ['LdaLookupContextSlotNoCellInsideTypeof', '(function (t) { let n = x; return (function () { eval(t); return typeof n; })(); })("1")', [1], ['a'], [{}], [2]], // prettier-ignore
  ['LdaLookupGlobalSlotInsideTypeof', '(function (t) { eval(t); return typeof notThere + x; })("1")', ...ONE],
  // V8 keeps cells only for a context of at most two variables, and eval() puts all of a function there.
  ['LdaLookupContextSlot', '((n) => ((n += y), (function () { eval("1"); return n; })()))(x)', ...TWO], // prettier-ignore
  ['Debugger', inFunction('debugger; return x;'), ...ONE],
];

const values = [
  ['LdaTrue LdaFalse', inFunction('let a = true; if (x > 0) a = false; return [a, x];'), ...ONE],
  ['LdaNull LdaUndefined', inFunction('let a = null; if (x > 0) a = undefined; return [a, x];'), ...ONE],
  ['LdaConstant', 'x + 1.25', ...ONE],
  ['Star13 Star14 Star15', inFunction(`${Array.from({ length: 18 }, (_, n) => `const v${n} = x * ${n + 2};`).join(' ')} return v13 + v14 - v15 + v17;`), ...ONE], // prettier-ignore
  ['ToBoolean', '!!x', ...TRUTH],
  ['Mov', inFunction('let a = x, b = y; [a, b] = [b, a]; return [a, b];'), ...TWO],
];

// What scripts of today are written with: destructuring, fields that nobody else can read, iterators that end early.
const modern = [
  ['GetSuperConstructor ThrowSuperNotCalledIfTdzHole ThrowSuperAlreadyCalledIfNotTdzHole', inFunction('class P {} class Q extends P { constructor() { const f = () => super(); f(); this.a = x; } } return new Q().a;'), ...ONE], // prettier-ignore
  ['GetEnumeratedKeyedProperty JumpIfForInDone', inFunction('let t = ""; for (const k in x) t += x[k]; return t;'), ...ENTRY], // prettier-ignore
  ['JumpIfJSReceiver', inFunction('function* g() { yield x; yield 1; } for (const a of g()) return a + y;'), ...TWO], // prettier-ignore
  ['JumpIfNull', 'x !== null ? y : z', ...NOTHING],
  ['JumpIfUndefined', inFunction('const v = x || undefined; return v !== undefined ? y : z;'), ...TRUTH],
  ['ToObject', '(function () { with (x) { return a; } })()', ...ENTRY],
  ['Add_StringConstant_Internalize', inFunction('const o = { ka: x, kb: y }; return o["k" + z];'), [1, 2, 'a'], [3, 4, 'b'], [5, 6, 'a'], [7, 8, 'b']], // prettier-ignore
  ['CallRuntimeForPair', '(function () { with ({ f(a) { return a * 3; } }) { return f(x); } })()', ...ONE],
  ['LdaLookupContextSlotInsideTypeof', '((n) => ((n = y), (function () { eval("1"); return typeof n; })()))(x)', [1, 2], ['a', 'b'], [1, {}], [2, 3]], // prettier-ignore
  ['LdaImmutableCurrentContextSlot LdaImmutableContextSlot', inFunction('const n = x; const f = () => { const g = () => n * 2; return g() + n; }; return f() + n;'), ...ONE], // prettier-ignore
  ['CreateFunctionContext', '(function (a) { eval(""); return (() => a)(); })(x)', ...ONE],
  ['TestReferenceEqual', 'x === true ? y : z', [true, 1, 2], [false, 3, 4], [true, 5, 6], [false, 7, 8]], // prettier-ignore
];

const inAsync = (code) => `(async () => { ${code} })()`;
const waiting = [
  ['SuspendGenerator ResumeGenerator SwitchOnGeneratorState', inAsync('const a = await x; const b = await y; return a - b;'), ...TWO], // prettier-ignore
  ['SuspendGenerator', inAsync('try { await Promise.reject(x); } catch (e) { return e * y; }'), ...TWO],
  ['GetIterator SuspendGenerator', inAsync('let t = 0; for (const a of x) t = t * 3 + (await a); return t;'), ...LIST],
];

export const BYTECODES = [
  ...calculations,
  ...comparisons,
  ...ways,
  ...things,
  ...functions,
  ...classes,
  ...errors,
  ...faults,
  ...names,
  ...values,
  ...modern,
  ...waiting,
];

// Only with the V8 test program of build 53, an older one runs no module.
export const IN_MODULES = [
  ['StaModuleVariable LdaModuleVariable', '(exported = x * y, exported + x)', ...TWO],
  ['LdaModuleVariable', inFunction('exported = x; const add = (n) => { exported += n; }; add(y); add(3); return exported;'), ...TWO], // prettier-ignore
];
