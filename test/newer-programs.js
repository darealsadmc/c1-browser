// Random programs of newer parts of the language, made of small shapes: patterns, block scopes, directives, classes,
// private names, generators, async functions, labels, optional chains, tagged templates. test/plain-programs.js makes
// those with older code. The same seed gives the same program.
//
// In a shape `@a` is a new name (the same one everywhere in the shape), `@V` a variable or a constant, `@L` a constant,
// and `«x¦y¦z»` one of these. `@kept` names can be read by what comes after the shape.
import { Random } from './flat-programs.js';

const CONSTANTS = [
  ...['1', '0', '7', "'ab'", "'x'", "''", 'true', 'null', 'undefined', '0x10', '3 + 4', "'a' + 'b'", '!0', '2 ** 3'],
  ...['`t${1}`', '-1', '!1', 'void 0', "'\\x61b'", '1 / 0', '5n', '[]', '({})'],
];
const HOLDER = "var @o = { k: 'mine', f() { return this && this.k; }, n: null };";

const SHAPES = {
  // Patterns
  pattern: 'const { p: @kept1 = @V, q: [@b, ...@c] = [@V, 2, 3] } = { p: «undefined¦5¦page» }; say(@b); say(@c);',
  listPattern: "let [@kept1 = say('d'), @b = @V, @c] = [@L, , @V]; say(@b); say(@c);",
  swap: 'var @kept1 = @V, @kept2 = @V, @c = 0; [@kept1, @kept2] = [@kept2, @kept1]; ({ z: @c = 9 } = {}); say(@c);',
  unreadPattern:
    "«var¦let¦const» «[@a] = [say(1)]¦{ @a = say('z') } = {}¦{ [say('k')]: @a } = {}¦[, ...@a] = [say(2), 3]¦{ a: { @a } } = { a: { get @a() { return say('g'); } } }¦[] = [say(4)]¦{} = say({})»;",
  unreadThrows:
    "try { «var¦let¦const» «{ @a } = null¦[@a] = {}¦{ a: { @a } } = {}¦[@a] = say(undefined)»; say('on'); } catch (e) { say(e.name); }",
  paramPattern:
    "function @f({ @a = say('a'), b: [@b] = [@V] } = {}, ...[@c]) { «say(@a);¦¦return @b;¦say(@c);» } say(@f()); say(@f({ @a: @V }, 5)); say(@f.length);",
  emptyBody:
    "function @f(«@a = say(1)¦{ @a }¦[@a] = [say(2)]¦@a, @b = @a¦...@a») {} try { @f(«¦5¦[6]¦undefined, say('b')»); say('on'); } catch (e) { say(e.name); }",
  defaultSeesParam:
    'var @a = @V; function @f(@b = @a, @c = () => @b) { var @b; say(@b); @b = 3; return @c(); } say(@f()); say(@f(@V));',
  loopPattern:
    "for («const¦let¦var» [@a, { @b = say('b') }] of [[1, {}], [@V, { @b: 2 }]]) «say(@a);¦say(@b);¦;¦{ if (@a === 1) continue; say(@b); }»",
  assignPattern:
    "var @o = {}, @l = [1, 2]; [@o.a, @l[0] = say('d')] = [@V]; ({ a: @l[1], ...@o.r } = { a: 5, z: 6 }); say(@o); say(@l);",
  catchPattern:
    "try { throw { a: 1, b: [2] }; } catch ({ a: @a, b: [@c, @d = say('d')] }) { say(@a + @c); «say(@d);¦» }",

  // Scopes
  shadow:
    'let @kept1 = @V; { let @kept1 = @L; say(@kept1); { const @kept1 = 2; say(@kept1 + 1); } @kept1 = 4; say(@kept1); } say(@kept1);',
  early: 'try { say(«@a¦typeof @a»); «let @a = 1;¦const @a = 1;¦class @a {}» } catch (e) { say(e.name); }',
  constWrite:
    'try { const @a = 1; «@a = 2¦@a++¦[@a] = [3]¦({ a: @a } = { a: 4 })»; say(@a); } catch (e) { say(e.name); }',
  caughtVar:
    'function @f() { try { throw 2; } catch (@e) { «var @e = 3;¦var @e;¦{ var @e = @V; }¦for (var @e = 5; @e < 7; @e++) say(@e);¦(function () { say(@e); var @e = 4; say(@e); })();» say(@e); } «say(@e);¦¦return @e;» } say(@f());',
  caughtTop: 'var @e = 1; try { throw 2; } catch (@e) { var @e = 3; say(@e); } say(@e);',
  caughtTwice:
    'function @f() { try { throw 1; } catch (@e) { try { throw 2; } catch (@e) { «var @e = 3;¦@e = 3;¦» say(@e); } say(@e); } } @f();',
  blockFunction: "say(typeof @f); «if (page) ¦»{ say(@f()); function @f() { return 'bf'; } } say(typeof @f);",
  hoisted: 'say(@f()); function @f() { return 1; } say(@f()); function @f() { return 2; }',
  ownName:
    'var @f = function @g(k) { «¦@g = 3;¦var @g = 1; return @g;» return k ? k + @g(k - 1) : 0; }; say(@f(3)); say(typeof @g);',
  closureLoop:
    'var @l = []; for (let i = 0, j = @L; i < 3; i++) { @l.push(() => i++ + String(j)); «¦if (i === 1) continue;¦i += 0;» say(i); } say(@l.map((f) => f() + f()).join());',
  varLoop:
    'var @l = []; for (var @i = 0; @i < 3; @i++) { «let¦var» @a = @i * 2; @l.push(() => @a + @i); } say(@l.map((f) => f()).join());',
  outerWrite:
    'var @a = 1; function @f() { «@a = 2;¦@a++;¦[@a] = [@V];¦var @a = 5;¦» return @a; } say(@a); say(@f()); say(@a);',
  evalSees:
    "function @f() { var @a = 1; «eval('@a = 2');¦(0, eval)('var @a = 3');¦eval('var @a = 4');¦» return @a; } say(@f()); say(typeof @a);",

  // Directives, `this` and references
  directive:
    "function @f() { «('use strict');¦'use' + ' strict';¦('use strict', 0);¦'\\x75se strict';¦'use strict';¦0; 'use strict';¦var @a; 'use strict';¦'\\x61'; 'use strict';¦true ? 'use strict' : 0;¦`use strict`;» try { @z = 1; } catch (e) { say(e.name); } return this === undefined; } say(@f());",
  reference: `${HOLDER} say(@R()); say((@R)());`,
  taggedReference: `${HOLDER} say(«(true ? @o.f : 0)¦(0, @o.f)¦@o.f¦(!0 && @o.f)»\`x\`);`,
  referenceAsked: `${HOLDER} say(delete «(true ? @o.f : 0)¦(0, @o.f)¦@o.f¦(@o.f)¦(!1 || @o.f)»); say(typeof @o.f);`,
  typeofUnknown:
    'try { say(typeof «nobody¦(true ? nobody : 0)¦(0, nobody)¦(nobody)¦(!0 && nobody)»); } catch (e) { say(e.name); }',
  arrowThis:
    'var @o = { a: @L, f() { return [1].map(() => this.a)[0]; }, g: () => typeof this, h() { return (() => arguments.length)(); } }; say(@o.f()); say(@o.g()); say(@o.h(1, 2));',
  newTarget:
    'function @f() { «if (!new.target) return new @f();¦» this.a = @V; «return { a: 5 };¦return 5;¦» } say(new @f().a); say(@f.call({}) === undefined);',
  boundCall:
    'function @f(a) { return [this && this.k, a]; } say(@f.call({ k: 1 }, @V)); say(@f.apply({ k: 2 }, [@V])); say(@f.bind({ k: 3 }, 4)());',

  // Functions and their arguments
  rest: 'function @f(a, b = a, ...c) { say(arguments.length); say(c.length); return [a, b, c]; } say(@f(«¦1¦1, undefined, 3¦...[@V, 2, 3, 4]»)); say(@f.length);',
  sharedArguments:
    "function @f(a) { «'use strict';¦» arguments[0] = 'z'; say(a); a = 5; say(arguments[0]); return a; } say(@f(«1¦¦page»));",
  wrapper:
    'var @a = 1; function @f(x, y) { return «y - x¦x + y + x¦(x, @a)¦[y, x].join()¦x && y¦y¦x ?? y¦`${y}${x}`»; } say(@f(@a++, «@a¦(@a = 5)¦say(@a)»)); say(@a);',
  curried:
    'const @f = (a) => (b) => a - b; say(@f(5)(@L === 5n ? 1 : 2)); const @g = () => ({ a: 1 }); say(@g().a); const @h = (x) => { x; }; say(@h(1));',
  returnsMember: `${HOLDER} function @w(a) { return a.f; } say(@w(@o)()); say([@o.f][0]()); var { f: @g } = @o; say(@g());`,
  spreadCall:
    "function @f(...a) { return a.join(); } say(@f(...'ab', ...[1, @V], ...new Set([2]))); say(Math.max(...[1, 5]));",
  earlyReturn:
    "function @f(x) { «if (x) return; say('on');¦if (!x) { return say('no'); } else { return 1; } say('never'); var @z = 1;¦return\n@V;¦{ return x; } function @g() {}» } say(@f(1)); say(@f(0));",

  // Classes
  privateParts:
    "var @t = @L; class @C { #p = @t; static #n = 0; #m(x) { return «[x, this.#p]¦this.#p¦#p in x»; } get #g() { return say('g'); } static made() { return ++@C.#n; } get p() { return this.#p; } set p(v) { say('set'); this.#p = v; } f() { this.#p = @V; return «this.#m(this)¦this.#g¦[this.#g, this.#m(this)]¦this?.#p»; } } @t = 9; say(new @C().f()); say(@C.made()); var @i = new @C(); @i.p = 3; say(@i.p);",
  privateFails:
    'class @C { #p; static f(o) { try { return o.#p; } catch (e) { return e.name; } } static g(o) { return #p in o; } } say(@C.f({})); say(@C.g(new @C())); say(@C.g({}));',
  classOrder:
    "class @C { static [say('k')] = say('v'); [say('f')] = say('field'); static { say('block'); var @a = 1; } constructor() { say('made'); } } «new @C();¦» say(Object.keys(@C).length);",
  unreadClass:
    "function @f() { «class @C { static { say('s'); } }¦var @c = class { static a = say(1); };¦class @C extends say(Object) {}¦const @c = class { [say('m')]() {} };» } @f();",
  extended:
    "class @A { constructor(a = @V) { this.a = a; say(new.target === @A); } m() { return [this.a]; } get g() { return 'A'; } static s() { return this.name.length > 0; } } class @B extends @A { b = this.a; «constructor() { super(4); }¦» m() { return super.m().concat(super.g, this.b); } } say(new @B(7).m()); say(@B.s()); try { @A(); } catch (e) { say(e.name); }",
  className: 'var @a = class @C { static f() { return typeof @C; } }; say(@a.f()); say(typeof @C);',
  accessorPair:
    "var @o = { get a() { say('get'); return this.v; }, set a(x) { say('set'); this.v = x; }, v: @V }; @o.a = @V; say(@o.a); «@o.a;¦@o.a += 1;¦@o.a ||= 1;¦@o.a++;¦void @o.a;¦» delete @o.a; say(@o.a);",
  staticGetter:
    "class @C { static get g() { return say('got'); } get g() { return 5; } } @C.g; say(@C.g); say(new @C().g); say(@C['g']);",

  // Generators and async
  generator:
    "function* @g(a) { var i = yield a; say(i); try { yield i + 1; } finally { say('fin'); } return 5; } var @i = @g(@L === 5n ? 1 : @V); say(@i.next('no').value); say(@i.next(3).value); say(@i.return(8).value); say([...@g(1)].length);",
  lateGenerator:
    "var @t = 1; function* @g() { say('begins'); @t = 2; yield 1; } «@g();¦var @q = @g(); say(@t); @q.next();¦for (const x of @g()) break;» say(@t);",
  delegated:
    "function* @g() { const r = yield* @h(); say(r); yield* [3, 4]; } function* @h() { yield 1; return «'r'¦@V»; } say([...@g()]);",
  generatorMethod:
    "var @o = { *a() { yield this.b; }, b: @V, *[Symbol.iterator]() { try { yield 1; yield 2; } finally { say('closed'); } } }; say([...@o.a()]); for (const x of @o) { say(x); «break;¦¦continue;» } var [@a] = @o; say(@a);",
  asyncOrder:
    "var @a = 1; async function @f(x) { say('in'); @a = await x; say(@a); if (x === 3) throw new TypeError('t'); return @a; } @f(«3¦2¦page»).then((r) => say(r), (e) => say(e.name)); say(@a);",
  asyncTry:
    "(async () => { try { await «Promise.reject(1)¦2¦nobody»; say('on'); } catch { say('caught'); } finally { await 0; say('fin'); } return 4; })().then(say); say('first');",
  asyncLoop:
    'async function* @g() { yield 1; yield Promise.resolve(2); } (async () => { for await (const x of @g()) { «if (x === 1) continue;¦» say(x); } for await (const [a] of [[@V]]) say(a); })();',
  asyncUnread:
    "async function @f() { say('ran'); «throw 1;¦await 0;¦» } «@f().catch(() => say('bad'));¦(async () => { await @f().catch(() => {}); })();» async function @e(a = say('d')) {} @e(); say(typeof @e());",

  // Ways through the code
  labels:
    "@l: for (var @i = 0; @i < 3; @i++) { for (;;) { «if (@i === 1) continue @l;¦if (@i === 1) break @l;¦» say(@i); break; } say('t'); }",
  labelBlock:
    "@l: { say(1); «if (page) break @l;¦try { break @l; } finally { say('f'); }¦switch (1) { case 1: break @l; }¦@m: { break @m; }» say(2); } say(3);",
  switchScope:
    "switch («1¦2¦3¦page») { case say('c'): case 1: let @a = 1; say(@a); case 2: try { @a = 5; say(@a); } catch (e) { say(e.name); } break; default: say('d'); }",
  switchDefault: "switch («1¦2¦9¦'1'») { default: say('d'); case 1: say('one'); «break;¦» case 2: say('two'); }",
  switchInLoop:
    "for (var @i = 0; @i < 4; @i++) { switch (@i) { case 0: continue; case 2: break; default: say(@i); } say('t' + @i); }",
  finallyWins:
    "function @f(x) { «try { return say(x); } finally { x = 9; say(x); }¦try { throw x; } catch { return 1; } finally { return 2; }¦for (;;) { try { return 1; } finally { break; } } return 3;¦try { return x; } finally { if (x) return 'over'; }» } say(@f(«0¦1»));",
  doWhile:
    'var @i = 0; do { @i++; «if (@i === 2) continue;¦if (@i === 2) break;¦» say(@i); } while (@i < 3); while (@i --> 0) say(@i);',
  forIn:
    "for (var @k in { a: 1, ['b']: 2, 0: 3 }) «say(@k);¦{ let @k = 5; say(@k); }¦;» say(@k); for (const c of 'ab') say(c);",
  dangling:
    'var @a = @V; if (@a) if (!@a) say(1); else say(2); if (@a) { if (!@a) say(1); } else say(3); say(@a ? 1 : @a === 0 ? 2 : 3); say(!(@a, 0));',
  neverRuns:
    "if («!1¦0¦''¦null») { say('no'); var @a = 1; function @f() {} } «else { say('yes'); }¦» say(typeof @a); say(typeof @f); while (!1) { var @b; } say(@b);",

  // Chains, templates and operators
  optional: `${HOLDER} say(@o?.k); say(@o.n?.x.y.z); say(@o.f?.()); say(@o.g?.(say('not'))); say(@o?.['k']); say(@o.n?.[say('no')]); say(delete @o?.k); say(@o.n?.a ?? 'none');`,
  optionalEnds:
    "var @o = «null¦undefined¦{ a: null }»; try { say((@o?.a).b); } catch (e) { say(e.name); } say(@o?.a?.b.c(say('no')));",
  logicalAssign:
    "var @o = { a: null, b: 0, c: 1, get d() { return say('d'); } }; @o.a ??= @V; @o.b ||= say('or'); @o.c &&= 5; @o.c **= 2; @o.d ??= say('not'); say(@o.a); say(@o.b); say(@o.c); say(@o.e ?? 'none');",
  tagged:
    "var @a = @V; function @f(s, ...v) { return s.raw.join('|') + v.length + String(s[0]); } say(@f`a\\n${@a}b${1 + 1}`); say(`${typeof @a}${'q'}\\``);",
  sameTag: 'function @f(s) { return s; } function @g() { return @f`x`; } say(@g() === @g());',
  template: 'say(`a${!0}b${1 + 1}$${"c"}\\${x}${`n${@L === 5n}`}`); say(`\\u0061\n`);',
  minified:
    'function @f(x){if(x==1)return!0;if(x)throw!1;return void 0} say(@f(1)); try{@f(2)}catch(e){say(e)} say(typeof!0);say(@f(0)in{undefined:1});',
  signs:
    "say(-(-1)); say(+ +'5'); say(- -1); say(2 - -1); say((-2) ** 2); say(1 / 2 / 4); say(/[/]\\//.source); say((5).toString()); say(-0 === 0 && 1 / -0);",
  bigint:
    'var @a = 5n; say(@a * 2n); say(typeof @a); say(1n == 1); say(1n === 1); try { say(@a + 1); } catch (e) { say(e.name); } say(-(2n ** 3n)); say(0n ? 1 : 2);',
  converted:
    "var @o = { valueOf() { return say('vo'), 1; }, toString() { say('ts'); return 'T'; }«, [Symbol.toPrimitive](h) { say(h); return 2; }¦» }; say(@o + 1); say(`${@o}`); @o + 0; say('' + @o); say(@o == 1);",
  throwing:
    "try { «null.x¦nobody¦undefined.f()¦new (void 0)()¦1 in 'x'¦[] instanceof 5¦5n + 1¦Symbol() + ''¦null[say('k')]¦(void 0)?.a.b.c, nobody¦'x'.a.b¦-Symbol()¦[...5]¦({ ...null }), nobody»; say('on'); } catch (e) { say(e.name); }",
  voids:
    "function @f() { say('called'); } say(void @f()); !@f(); say(typeof @f()); say([@f(), @f()].length); say(((a, b) => a)(1, @f()));",

  // Objects and lists
  short:
    "var @kept1 = @V; const @b = { @kept1, [`k${1}`]: 4, 'x-y': 2, async: 1, get: 2, m() { return this['x-y']; } }; say(Object.keys(@b).length); say(@b.k1); say(@b['x-y']); say(@b.m()); say(@b.get);",
  spreadTable:
    "var @o = { a: 1, b: 3 }; var @c = { ...@o, b: 4 }; «@o.a = 8;¦@c.a = 8;¦delete @o.a;¦» say(@o.a); say(@c.a); say(@c.b); say('a' in @o); say(Object.keys(@o).join());",
  aliasTable:
    "const @o = { a: 1, f: function (x) { return x + 1; } }; const @c = @o; «@c.a = 2;¦(() => @c)().a = 2;¦[@o][0].a++;¦for (@o.a of [5, 6]);¦({ x: @o.a } = { x: 7 });¦[@o.a] = [7];¦Object.assign(@o, { a: 9 });¦@o.f = @V;¦» say(@o.a); say(typeof @o.f); say(@c['a']);",
  listWrites:
    "var @o = ['p', 'q', 'r']; «@o.length = 1;¦[@o[1]] = ['w'];¦@o.reverse();¦for (@o[0] in { zz: 1 });¦@o[1] += '!';¦delete @o[1];¦@o.push(@o.shift());¦¦@o[3] = 1;» say(@o[0]); say(@o[1]); say(@o[2]); say(@o.length);",
  frozenTable:
    "function @f() { «'use strict';¦» const @o = Object.freeze({ a: 1 }); try { @o.a = 2; } catch (e) { say(e.name); } return @o.a; } say(@f());",
  freshObjects: 'function @f() { return «{}¦[]¦/x/¦() => 1¦`${1}`¦class {}»; } say(@f() === @f());',
  sideKeys:
    "var @o = { [say('k1')]: say('v1'), get g() { return say('got'); }, ['k' + 2]: 2 }; say(@o.k1); @o.g; «void @o.g;¦@o.g, 1;¦typeof @o.g;¦[@o.g];¦({ a: @o.g });»",
  prototypes:
    "var @o = { __proto__: { inh: 1 }, own: 2 }; say(@o.inh); say(Object.keys(@o).join()); var @b = { 'constructor': 5, ['__proto__']: 6 }; say(@b.constructor); say(Object.keys(@b).join()); say(typeof @o.toString); say({}.nothing);",
  globals: '@a = 1; say(delete @a); say(typeof @a); globalThis.@b = 2; say(@b); this.@b = 3; say(typeof @b);',
  regex:
    "var @r = /a/g; say(@r.test('aa')); say(@r.lastIndex); say(@r.test('ab')); say('a-b'.replace(/(?<x>a)/, '$<x>c')); say(/x/y.sticky);",
  sequences:
    "var @a = 0; say((@a++, @a++, @a)); for (@a = 0, say('i'); @a < 2; @a++, say('u')); if (@a++, @a > 2) say('big'); else say('small');",
};
// Ways to take a method out of its object, or not
const REFERENCES = [
  ...[
    '(true ? @o.f : 0)',
    '(0, @o.f)',
    '@o.f',
    '(@o.f)',
    "@o['f']",
    '(!0 && @o.f)',
    '(null ?? @o.f)',
    '(@o.n || @o.f)',
  ],
  ...['(page && @o.f)', '(!1 ? 0 : (0 || @o.f))', '(@o.g = @o.f)', '@o?.f', '(@o?.f)', '(() => @o.f)()'],
];
const WRAPS = [
  (s) => s,
  (s) => s,
  (s) => `(function () { ${s} })();`,
  (s) => `(() => { ${s} })();`,
  (s, f) => `function ${f}() { ${s} } ${f}();`,
  (s, f) => `function ${f}() { ${s} } ${f}(); ${f}();`,
  (s) => `if (page) { ${s} }`,
  (s) => `{ ${s} }`,
  (s) => `try { ${s} } finally { say('end'); }`,
  (s) => `(function () { 'use strict'; ${s} })();`,
];
export const KINDS = Object.keys(SHAPES);

export function newerProgram(seed, kinds = KINDS) {
  const r = new Random(seed);
  const used = [];
  let count = 0x1a00;
  let names = ['page'];
  const fresh = () => `_0x${(count++).toString(16)}`;
  const value = () => (r.chance(60) ? r.of(names) : r.of(CONSTANTS));
  function shape() {
    const kind = r.of(kinds);
    used.push(kind);
    const own = new Map();
    const text = SHAPES[kind]
      .replace(/«([^»]*)»/g, (_, all) => r.of(all.split('¦')))
      .replace(/@R/g, () => r.of(REFERENCES))
      .replace(/@V/g, value)
      .replace(/@L/g, () => r.of(CONSTANTS))
      .replace(/@(\w+)/g, (_, name) => own.get(name) ?? own.set(name, fresh()).get(name));
    const kept = [...own].filter(([name]) => name.startsWith('kept')).map(([, name]) => name);
    return { text, kept };
  }
  const parts = [];
  for (let n = 2 + r.below(5); n; n--) {
    const { text, kept } = shape();
    const wrap = r.of(WRAPS);
    parts.push(wrap(text, fresh()));
    if (wrap === WRAPS[0] || wrap === WRAPS[1]) names = [...names, ...kept];
    if (r.chance(30)) parts.push(`say(${value()});`);
  }
  return { code: parts.join('\n'), used };
}
