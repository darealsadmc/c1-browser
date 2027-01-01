// Writes scripts by the grammar of JavaScript, for test/core-source.test.js. Names and forms that are allowed only at
// some places come more often than in real scripts: `yield` as a name, `(a) = b`, `let` behind `if`. About every third
// script is right.
const DEEPEST = 7;
const words = (text) => text.trim().split(/\s+/);
const lines = (text) => text.trim().split(/\n\s*/);

const ODD_NAMES = words(String.raw`yield await async let static get set of using arguments eval as from target
  interface \u0061 l\u0065t asy\u006ec constructor prototype __proto__ accessor ünï 𠮷`);
const RESERVED = words('if class new default in null delete');
const LITERALS = [
  ...words(String.raw`0 1.5e3 .5 5. 0x1F 0b11 0o17 017 019 019.5 1_000 10n 0xFn 0n 1e400 "s" '\n\x41\u{1F600}' '\07' '\8'
    /a[/]b/g /=x/ null true this ${'`t`'} "" 'use\x20strict'`),
  "'a\\\nb'",
  "'use strict'",
  '`a${b}c`',
  '`\\u{41}\\\n`',
];
const SIGNS = [...words('+ - * / % ** && || ?? | & ^ == !== < >> >>> ** ??'), ' in ', ' instanceof '];
const GIVES = words('= = = += &&= ??= **= >>>=');
const BEFORE = [...words('- + ! ~ ++ --'), ...lines('typeof \nvoid \ndelete \nawait \nyield \nyield* \nnew \nnew')];
const MEMBERS = lines(String.raw`
  ;
  get;
  static;
  static = 1;
  get = 1;
  constructor(){ super(); }
  constructor(){ () => super() }
  x = () => arguments;
  accessor x = 1;
  "constructor"(){}
  static prototype(){}
  static static(){}
  static async *#p(){}
  get #a(){}
  set #a(b){}
  static set #a(b){}
  #a = 1;`);
const MEMBERS_IN_LINES = ['async\nx(){}', 'get\n*a(){}'];
const STATEMENTS = [';', 'debugger;', "'use strict';", 'let [a] = b', 'let', 'let\nx', 'async\nfunction f(){}'];
const COMMENTS = ['<!-- x\n', '\n--> x\n'];
const IMPORTED = ['a', '* as a', '{ a, b as c, "x" as y }', 'a, { b }', 'a, * as b', '{ yield }', '{}'];
const FROM = ['"m"', '"m" with { type: "json" }', '"m" with { a: "b", "a": "c" }'];
const DIRECTIVES = [
  "'use strict';",
  "'x'; 'use strict'\n",
  '"use strict"\n + 1;',
  "'use\\x20strict';",
  ...['', '', ''],
];

/** `random(n)` gives a number below n. `isModule`: also what only a module can have. */
export function randomScript(random, isModule) {
  let depth = 0;
  const one = (...list) => {
    const x = list[random(list.length)];
    return typeof x === 'function' ? x() : x;
  };
  const some = (make, most = 3, between = ', ') => Array.from({ length: random(most + 1) }, make).join(between);
  const maybe = (text, n = 2) => (random(n) ? '' : typeof text === 'function' ? text() : text);
  const deep = (make, otherwise) => () => {
    if (depth > DEEPEST) return otherwise();
    depth++;
    const made = one(...make);
    depth--;
    return made;
  };

  const name = () => (random(8) ? one('a', 'b', 'c', 'x', 'y') : one(...ODD_NAMES));
  const word = () => (random(3) ? name() : one(...RESERVED));
  const literal = () => one(...LITERALS);
  const key = () => one(word, word, literal, () => `[${value()}]`, '"__proto__"', '__proto__', '"constructor"', '#a');

  const pattern = deep(
    [
      ...[name, name, name],
      () => `[${some(withDefault)}${one('', ',', () => `, ...${pattern()}`)}]`,
      () => `{${some(patternEntry)}${one('', '', ', ', () => `, ...${name()}`)}}`,
      () => `[, ${withDefault()}]`,
    ],
    name,
  );
  const withDefault = () => one(pattern, pattern, () => `${pattern()} = ${value()}`);
  const patternEntry = () => one(name, () => `${name()} = ${value()}`, () => `${key()}: ${withDefault()}`); // prettier-ignore

  const params = () => `(${some(withDefault, 2)}${one('', '', '', ',', () => `, ...${pattern()}`)})`;
  const body = () => `{ ${one(...DIRECTIVES)} ${statements()} }`;
  const func = () => `${maybe('async ', 3)}function ${maybe('*', 3)}${maybe(name)}${params()} ${body()}`;
  const arrow = () =>
    one(
      () => `${maybe('async ')}${params()} => ${one(value, body)}`,
      () => `${name()} => ${one(value, body)}`,
      () => `async ${name()} => ${value()}`,
      () => `${maybe('async ')}(${some(value, 2)}) => ${value()}`,
      () => `(${params()}) => a`,
      () => `async\n(a) => ${value()}`,
      '(a)\n=> a',
    );
  const method = () => {
    const kind = one('', '', 'get ', 'set ', 'async ', '*', 'async *', 'get\n', 'async\n');
    return `${kind}${key()}${params()} ${body()}`;
  };
  const property = () =>
    one(
      ...[name, method, 'async', 'get', 'set(){}'],
      () => `${key()}: ${value()}`,
      () => `${key()}: ${value()}`,
      () => `...${value()}`,
      () => `${name()} = ${value()}`,
      () => `get ${key()}() ${body()}`,
      () => `set ${key()}(${withDefault()}) ${body()}`,
    );
  const member = () =>
    one(
      () => `${maybe('static ', 3)}${method()}`,
      () => `${maybe('static ')}${key()}${maybe(() => ` = ${value()}`)}${one(';', ';', '\n', ' ')}`,
      () => `static { ${statements()} }`,
      () => one(...MEMBERS),
      () => one(...MEMBERS, ...MEMBERS_IN_LINES),
    );
  const above = () => maybe(() => `extends ${one(value, 'a.b', '(a, b)')}`);
  const classOf = () => `class ${maybe(name)} ${above()} { ${some(member, 3, ' ')} }`;

  const sign = () => one(...SIGNS);
  const value = deep(
    [
      ...[name, name, literal, literal, func, arrow, arrow, classOf],
      ...['new.target', 'import.meta', 'super(1)', 'yield', 'async', 'async()', 'async\nfunction f(){}'],
      () => `(${values()})`,
      () => `(${values()})`,
      () => `[${some(value)}${one('', ',', () => `, ...${value()}${maybe(',')}`)}]`,
      () => `{${some(property)}${maybe(',')}}`,
      () => `({${some(property)}})`,
      () => `${value()} ${sign()} ${value()}`,
      () => `${value()} ${sign()} ${value()}`,
      () => `${value()} ${sign()} ${value()} ${sign()} ${value()}`,
      () => `#a in ${value()}`,
      () => `${one(...BEFORE)} ${value()}`,
      () => `${value()}${one('++', '--', '\n++\n')}`,
      () => `${value()} ? ${value()} : ${value()}`,
      () => `${value()}${one('.', '?.', '.', '\n.')}${one(word, '#a')}`,
      () => `${value()}${maybe('?.')}[${values()}]`,
      () => `${value()}${maybe('?.')}(${some(value)})`,
      () => `${value()}(...${value()},)`,
      () => `${value()}\`x\\unicode\${${values()}}\``,
      () => `new ${value()}(${some(value)})`,
      () => `import(${maybe('a, ')}${value()}${maybe(',')})`,
      () => `super${one(() => `.${word()}`, () => `[${value()}]`)}`, // prettier-ignore
      () => `${pattern()} = ${value()}`,
      () => `${one(name, value)} ${one(...GIVES)} ${value()}`,
      () => `(${pattern()}) = ${value()}`,
      () => `[${value()}] = ${value()}`,
      () => `({${some(property)}} = ${value()})`,
      () => `/* c */ ${value()} // d\n`,
    ],
    () => one(name, literal),
  );
  const values = () => (random(6) ? value() : `${value()}, ${value()}`);

  const declaration = () => {
    const kind = one('var', 'var', 'let', 'let', 'const', 'using', 'await using');
    const more = one('', () => ` = ${value()}`, () => ` = ${value()}`, () => ` = ${value()}, ${pattern()} = ${value()}`); // prettier-ignore
    return `${kind} ${one(pattern, name)}${more}`;
  };
  const end = () => one(';', ';', ';', '\n', ' ', '');
  const each = () => {
    const kind = one('var ', 'let ', 'const ', 'using ', 'await using ', '');
    return `for${maybe(' await', 3)} (${kind}${one(pattern, name, value)} ${one('of', 'in')} ${values()})`;
  };
  const caught = () => one(`catch { ${statements()} }`, `catch (${pattern()}) { ${statements()} }`, '');
  const choice = () => one(`case ${values()}: ${statements()}`, `default: ${statements()}`);
  const ofValues = () => `${values()}${end()}`;
  const ofVariables = () => `${declaration()}${end()}`;
  const statement = deep(
    [
      ...[ofValues, ofValues, ofValues, ofVariables, ofVariables, func, classOf, ...STATEMENTS, ...COMMENTS],
      () => `{ ${statements()} }`,
      () => `if (${values()}) ${statement()} ${maybe(() => `else ${statement()}`)}`,
      () => `for (${one('', declaration, values)}; ${maybe(values)}; ${maybe(values)}) ${statement()}`,
      () => `${each()} ${statement()}`,
      () => `while (${values()}) ${statement()}`,
      () => `do ${statement()} while (${values()})${end()}`,
      () => `for (;;) ${one('break;', 'continue;', '{ x; break }')}`,
      () => `${one('break', 'continue')}${one('', ' a', ' x', '\na')}${end()}`,
      () => `${one('a', 'x', 'a: x', name)}: ${statement()}`,
      () => `return ${maybe(values)}${end()}`,
      () => `throw ${maybe('\n')}${values()}${end()}`,
      () => `try { ${statements()} } ${caught()} ${maybe('finally {}')}`,
      () => `switch (${values()}) { ${some(choice, 3, ' ')} }`,
      () => `with (${values()}) ${statement()}`,
      () => `var a; let ${name()};`,
      () => `function ${name()}(){} function ${name()}(){}`,
    ],
    () => `${name()};`,
  );
  const statements = () => some(statement, 2, ' ');
  const exported = () => one(name, () => `${name()} as ${word()}`, 'a as "x"', 'a');
  const ofModule = () =>
    one(
      'import "m";',
      () => `import ${one(...IMPORTED)} from ${one(...FROM)};`,
      () => `export ${one(declaration, func, classOf)}${end()}`,
      () => `export default ${one(value, func, classOf)}${end()}`,
      () => `export { ${some(exported, 2)} }${maybe(' from "m"', 3)};`,
      () => `export * ${maybe(() => `as ${word()}`)} from "m";`,
    );

  const top = () => (isModule && random(2) ? ofModule() : statement());
  const text = Array.from({ length: 1 + random(2) }, top).join(' ');
  return random(3) ? text : `async function* q() { ${text} }`;
}
