// Packed code laid out in lines: still the same program, every line knows its place in the file.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as acorn from 'acorn';
import { CONTINUED, layoutOf, lineAt, piecesOf, textOf, textOfLine } from '../src/code-layout.js';
import { Places } from '../src/places.js';
import { KIND, tokenize } from '../src/tokens.js';

const plugin = (name) =>
  fs.readFileSync(new URL(`../node_modules/prettier/plugins/${name}.js`, import.meta.url), 'utf8');
const pretty = (text) => textOf(text, layoutOf(text));
const same = (code, type) => {
  const [a, b] = [meaning(pretty(code), type), meaning(code, type)];
  const at = [...a].findIndex((c, n) => c !== b[n]);
  assert.ok(a === b, `${code.slice(0, 200)}: ${a.slice(Math.max(0, at - 100), at + 100)}`);
};
// What the code means, without where it stands.
const meaning = (text, sourceType = 'script') =>
  JSON.stringify(acorn.parse(text, { ecmaVersion: 'latest', sourceType }), (key, v) => {
    if (key === 'start' || key === 'end') return undefined;
    return typeof v === 'bigint' ? `${v}n` : v;
  });

test('packed code gets lines, indents and spaces', () => {
  const code =
    'function f(a,b){var c=0;for(;a<b;a++){if(a%2)continue;c+=a}return c?-c:"none"}switch(x){case 1:f();break;default:g({a:1,"b":[]})}';
  assert.equal(
    pretty(code),
    `function f(a, b) {
  var c = 0;
  for (; a < b; a++) {
    if (a % 2) continue;
    c += a
  }
  return c ? -c : "none"
}
switch (x) {
  case 1:
    f();
    break;
  default:
    g({ a: 1, "b": [] })
}`,
  );
});

test('it stays the same program where a slash, a brace or a line end can mean two things', () => {
  const programs = [
    'a=b/c/d;if(a)/x/.test(b);({}/2);x=function(){}/1;for(;;)/[/]/g;a++/2;`${a}`/2',
    'a:{b:1}\n({a:{b:1},get c(){return{}},*d(){},async e(){},[f]:1,"g"(){},if:1,delete(){}}).if',
    'class A extends(B){static #n=1;static{this.x={}}static async*m(){yield*a}get if(){}k={a:1}\nj(){}};class B{}',
    'let a=1\nlet b=2\n++b\nc\n(d)\nreturn_\n;[1].map(x=>({y:x})),y=>{},async z=>{}',
    'function f(){return\na}function g(){return a\n+b}do x--;while(x)y;do{}while(0)z',
    'a- -b;a+ +b;a- --b;a-->b;+-+a;- -a;!--a;1..x;1 .x;1.5.x;0x1f.x;a?.5:b;a?.b?.[c]?.(d);a??b;x=a< !--b\n<!-- c\n--> d',
    '`a${b}c${`d${{e:1}.e}`}f\n  g`;t`a\\`${b}`;"\\\n x";/\\/[/\\]]/u',
    'if(a)b;else if(c)d;else{e}try{}catch{}finally{}lbl:for(a of b)for(c in d)continue lbl',
    '// one\na/* two */;/* three\n four */b//five\nvar ünï=1,\\u0061b=2',
    '"use strict";function N(){new.target};typeof(a);void 0;a in b;a instanceof b;[..."x"];f(...a,...b);(a,b);async()=>{for await(x of y);}',
  ];
  for (const code of programs) same(code);
  same('import a,{b as c}from"x";export default function(){}export{c}', 'module');
});

test('rare places where a slash begins a regular expression, or a line ends a statement', () => {
  const programs = [
    'for(const a of/x/g);for(const{a}of/x/g);for(of of/x/g);for(x.of of[1]);for(var of=1;of/2/g;);',
    'async()=>{for await(const a of/x/g);for await(a of b)/x/g.test(a)}',
    'a=>{}\n/x/g;a=>{}\n(b);a=>{}\n[b];a=>{}\n+b;a=>{}\n`b`;x=a=>{}\n/x/g',
    'c?a=>{}\n:b;[a=>{}\n,b];(a=>{}\n);x={a:a=>{}\n}',
    'function*g(){yield\n/x/}function*h(){yield\n(a);yield/x/;yield\n+a;yield\n,a;(yield\n)}',
    'function*g(){function f(){return yield/2/a}yield/x/}var yield=8;yield/2/a;yield\n/2/a;yield\n+1',
    'function f(){return\n(a)}function g(){return\n[a]}function h(){return\n-a}function i(){return/*\n*/a}',
    'a\n--> c\nb;/*\n*/--> d\ne/*\n*/f',
    '--> at the beginning\na',
    'a\n/* one */--> c\nb',
    '{}/x/g;if(a){}/x/g;(function(){}/2);x={}/2/a',
  ];
  for (const code of programs) same(code);
  // The parser of this test does not know them in a method, V8 does.
  const inMethods = 'x={*g(){yield/x/;if(a){yield\n/x/g}},f(){return yield/2/a}};x={*[a](){yield/x/},*"b"(){yield/x/}}';
  for (const code of [inMethods, pretty(inMethods)]) {
    const { kinds, size } = tokenize(code);
    assert.ok(new vm.Script(code));
    assert.equal(kinds.slice(0, size).filter((kind) => kind === KIND.regexp).length, 4);
  }
});

test('a line end that ends a statement stays, and a regular expression is none that divides', () => {
  const programs = [
    'for(const a of/x/g);for(of of/x/g);for(of=1;of/2/3;);async()=>{for await(a of/x/g)/y/.test(z)}',
    'a=>{}\n/x/g',
    'f=a=>b=>/*x*/{}\n/x/g.exec(c)\nf=a=>{}\n(1)\nf=async a=>{}\n[1].map(b)\nf=a=>{}\n+1\ng(a=>{}\n,b);x=k?a=>{}\n:b',
    'function*g(){yield\n/x/}function*h(){yield\n[1]}function*i(){const a=yield\nb;yield\n(1);yield\n}',
    'function f(){return\n[1]}function g(){return\n(1)}function h(){return/*\n*/1}function i(){return\n-1}',
    'a\n--> c\nb/*\n*/--> c\nx=a\n/*b*/-->c\n/b/g',
    'class A{x=a=>{}\n[b]=1;y=a=>{}\n*g(){}static async\n*h(){}}',
  ];
  for (const code of programs) same(code);
});

// A name in a classic script, where the line end behind it ends the statement, and a word of the language in a module.
test('a line end behind await stays, so the text means the same as a script and as a module', () => {
  const both = [
    ...['await\n++x', 'await\n--x;y', 'await ++\nx', 'x=await\n+1', 'await/*\n*/++x', 'await//\n++x', 'await\n/**/++x'],
    ...['await\n(x)', 'await\n[x]', 'y={await:1}\n++x', 'y.await\n++x'],
  ];
  for (const code of both) {
    same(code, 'script');
    same(code, 'module');
  }
  for (const code of ['var await=1;await\nx', 'await++\nx', 'await\nfunction f(){}', 'for(await\n;;)break'])
    same(code, 'script');
  same('for await\n(x of y);async()=>{await\nx}', 'module');
});
test('a comment between its words takes no function its name', () => {
  const code = 'a=/*1*/function/*2*/(){};b/*3*/=async/*4*/x/*5*/=>/*6*/{};/*7*/function/*8*/*/*9*/c/*0*/(){}';
  const { functions } = tokenize(code);
  assert.deepEqual(functions.map((f) => [f.name, f.at]), [['a', 7], ['b', 32], ['c', 63]]); // prettier-ignore
});

test('large packed programs of others stay the same, and are laid out quickly', () => {
  for (const name of ['babel', 'typescript', 'postcss']) {
    const code = plugin(name);
    const begun = performance.now();
    const layout = layoutOf(code);
    assert.ok(performance.now() - begun < 3000, name);
    assert.equal(layout.tokens.broken, undefined);
    assert.equal(layout.packed, true);
    assert.ok(layout.pretty.size > code.length / 100, `${name}: ${layout.pretty.size} lines`);
    same(code);
  }
});

test('every piece on the screen is at its place in the file, folded or not', () => {
  const code = plugin('graphql');
  const layout = layoutOf(code);
  const { pretty: lines, raw } = layout;
  let last = -1;
  for (let n = 0; n < lines.size; n++) {
    assert.ok(lines.at[n] > last);
    last = lines.at[n];
    assert.equal(lineAt(lines, last), n);
    for (const p of piecesOf(code, layout, n)) if (!p.added) assert.ok(code.startsWith(p.text, p.at));
    // A fold ends at the line with the bracket that closes it.
    if (lines.fold[n]) {
      assert.ok(lines.fold[n] > n && lines.indent[lines.fold[n]] <= lines.indent[n] + 1);
      assert.match(textOfLine(code, layout, lines.fold[n]), /^ *[)}\]]/);
    }
  }
  const whole = Array.from({ length: raw.size }, (_, n) =>
    piecesOf(code, layout, n, { asIs: true })
      .map((p) => p.text)
      .join(''),
  );
  assert.equal(whole.join(''), code.replace(/[\r\n]/g, ''));
  assert.ok(raw.indent.includes(CONTINUED), 'long lines are cut');
});

test('functions are found with their names, from their first to their last character', () => {
  const code =
    'function a(){}b=function*(){};c={d(){},get e(){return 1},f:async(x)=>{},g:y=>{}};class H{i(){}static async j(){}};if(k){}while(l){}';
  const { functions, starts, ends } = tokenize(code);
  assert.deepEqual(
    functions.map((f) => [f.name, code.slice(f.at, ends[f.close])]),
    [
      ['a', 'function a(){}'],
      ['b', 'function*(){}'],
      ['d', 'd(){}'],
      ['e', 'e(){return 1}'],
      ['f', 'async(x)=>{}'],
      ['g', 'y=>{}'],
      ['i', 'i(){}'],
      ['j', 'async j(){}'],
    ],
  );
  assert.equal(code[starts[functions[0].open]], '{');
});

test('an arrow function without braces ends where its body does', () => {
  const code =
    'const a=(x)=>x+1,b=y=>z=>[y,z],c=k?p=>p?1:2:q=>q;f(async v=>({v}),w=>`${w}`)\nlet d=n=>n\nd=m=>\n(m,1);g=o=>o.r;h(s=>s';
  const { functions, ends } = tokenize(code);
  assert.deepEqual(
    functions.map((f) => [f.name, code.slice(f.at, ends[f.close]), f.isShort]),
    [
      ['a', '(x)=>x+1', true],
      ['b', 'y=>z=>[y,z]', true],
      ['', 'z=>[y,z]', true],
      ['', 'p=>p?1:2', true],
      ['', 'q=>q', true],
      ['', 'async v=>({v})', true],
      ['', 'w=>`${w}`', true],
      ['d', 'n=>n', true],
      ['d', 'm=>\n(m,1)', true],
      ['g', 'o=>o.r', true],
      ['', 's=>s', true],
    ],
  );
});

test('code that does not parse is laid out as far as it goes, and says where it broke', () => {
  assert.equal(pretty('{a(b;c}d'), '{\n  a(b; c\n}\nd');
  assert.equal(tokenize('a(b;c}d').broken, 5);
  for (const code of ['', ' ', '"abc', '`a${', '/*', '}}}', '((((', '#!x', '\\', '\u2028a'])
    assert.equal(pretty(code).replace(/\s/g, ''), code.replace(/\s/g, ''), JSON.stringify(code));
});

test('deep and long code does not run out of stack', () => {
  const deep = `${'['.repeat(30000)}${']'.repeat(30000)}`;
  assert.equal(pretty(deep), deep);
  const chain = `x=${'a?b:'.repeat(20000)}c`;
  assert.equal(pretty(chain).split('\n').length, 40001);
});

test('lines and columns of a script inside HTML count from the start of the file', () => {
  const places = new Places('ab\ncd\r\nef', { line: 6, column: 111 });
  assert.equal(places.offsetOf({ line: 7, column: 112 }), 0);
  assert.equal(places.offsetOf({ line: 7, column: 3 }), undefined);
  assert.equal(places.offsetOf({ line: 9, column: 2 }), 8);
  assert.deepEqual(
    [0, 1, 3, 8].map((at) => places.placeOf(at)),
    [
      [7, 112],
      [7, 113],
      [8, 1],
      [9, 2],
    ].map(([line, column]) => ({ line, column })),
  );
  assert.equal(places.offsetOf({ line: 12, column: 1 }), undefined);
});

test('kinds of tokens', () => {
  const { kinds, size } = tokenize('var a=/b/g,c="d"+`e`-1;//f');
  const names = Object.keys(KIND);
  assert.equal(
    Array.from({ length: size }, (_, n) => names[kinds[n]]).join(' '),
    'keyword name sign regexp sign name sign string sign template sign number sign comment',
  );
});
