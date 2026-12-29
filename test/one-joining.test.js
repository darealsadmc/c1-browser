// The clean-up puts made code beside code of the script, and two pieces that meet can become something else: `return`
// and `true`, `get` and `a`, `-` and `-1`. All of them go through Rewrite.joined() in src/rewrite.js. The first test
// looks in the source that nothing writes past it, the others try what can meet.
// The look at the source has a limit: it knows the forms that were wrong before, which are a cut piece put beside
// another with +, a template with a hole that touches a letter, a sign or another hole, and replace() on code that is
// already put together. Code joined in another way, such as with join('') or in a variable first, gets past it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { deobfuscate } from '../src/deobfuscate.js';
import { below, parse, walk } from '../src/scopes.js';

const SRC = new URL('../src/', import.meta.url);
// Texts with a hole that touches a letter, a sign or another hole, and may: names, and pieces that end or begin well.
const FINE = [
  "`${fn.async ? 'async ' : ''}function${fn.generator ? '*' : ''}`",
  '`${own.name}_${key}`',
  '`${own.name}_${n}`',
  '`${base}_${n}`',
  '`${v.name}_${n}`',
  '`${variable.name}_${k}`',
  "`${variable.name}_${key.replace(/[^\\w$]/g, '_')}`",
  "`${change.part(node.object)}${node.optional ? '?.' : '.'}${key}`", // part() gives brackets to all but simple forms
  "`(${isWhole ? '0, ' : ''}${change.of(taken)})`",
  "`(${isCallee ? '0, ' : ''}${rest.map((y) => change.of(y)).join(', ')})`",
  "`${keptOf(left, round)}${taken ? change.of(taken) : ''}`", // keptOf() ends with a semicolon
  "`${own.get(key)}${value ? ` = ${change.part(value)}` : ''}`",
  '`{\\n${names}${text}\\n}`', // `names` ends with a line end
  "`${isVar ? 'var ' : ''}${target.name} = (${text});`",
  // No code
  '`${kind}${(counts[kind] = (counts[kind] ?? 0) + 1)}`',
  '`${this.#placeKey(place)}| ${this.#keyOf(held)}`',
];
const TOUCHES = /[\w$\-+/<!*%&|=~^>.]/;
// The files that make code: those that use the changes of a round. Left out: the joining itself, the notes about steps
// that failed, and a file that makes words to compare.
const NO_CODE = new Set(['rewrite.js', 'steps.js', 'code-compare.js']);
function makers() {
  const names = fs.readdirSync(SRC).filter((f) => f.endsWith('.js') && !NO_CODE.has(f));
  return names
    .map((name) => ({ name, text: fs.readFileSync(new URL(name, SRC), 'utf8') }))
    .filter(({ text }) => /\bchange\.\w+\(|from '\.\/rewrite\.js'/.test(text));
}
const isCut = (text) => /\.(text|code)\.slice\(|\.piece\(/.test(text);

function pastTheJoining({ name, text }) {
  const found = [];
  const add = (node, what) =>
    found.push(`${name}:${text.slice(0, node.start).split('\n').length} ${what}: ${text.slice(node.start, node.end)}`);
  for (const node of walk(parse(text))) {
    const of = (x) => text.slice(x.start, x.end);
    const adds = node.type === 'BinaryExpression' ? node.operator === '+' : node.operator === '+=';
    if (adds && isCut(of(node)) && !below(node).some((x) => x.operator === '+'))
      add(node, 'puts a cut piece beside another');
    const called = node.type === 'CallExpression' && node.callee.type === 'MemberExpression' ? node.callee : null;
    if (
      /^(replace|replaceAll|slice)$/.test(called?.property.name) &&
      /^change\.(inside|of|part)\(/.test(of(called.object))
    )
      add(node, 'changes code that is already put together');
    if (node.type !== 'TemplateLiteral' || FINE.includes(of(node))) continue;
    const quasis = node.quasis.map((q) => q.value.cooked);
    const isTouched = node.expressions.some((_, n) => {
      const [before, after] = [quasis[n].at(-1), quasis[n + 1][0]];
      const isDouble = (!before && n > 0) || (!after && n < node.expressions.length - 1);
      return isDouble || TOUCHES.test(before ?? '') || TOUCHES.test(after ?? '');
    });
    if (isTouched && isCode(text, node)) add(node, 'has a hole that touches something');
  }
  return found;
}
// Messages, keys and paths are no code.
const isCode = (text, node) => !/(note|why|fault|Error)[\w.]*\W*$/.test(text.slice(0, node.start).slice(-40));

test('nothing in the clean-up writes past the one joining', () => {
  const files = makers();
  assert.ok(files.length >= 6, `${files.length} files`);
  assert.deepEqual(files.flatMap(pastTheJoining), []);
  const all = files.map((f) => f.text).join('\n');
  assert.deepEqual(FINE.filter((x) => !all.includes(x)), []); // prettier-ignore
});
test('the look at the source finds what was wrong before', () => {
  const lines = [
    "change.set(a, () => change.inside(node).replace(/x/, '$1'));",
    'out += round.text.slice(at, x.start) + text(x);',
    'change.set(a, () => `return${change.of(b)}`);',
    'change.set(a, () => `${change.of(b)}${change.of(c)}`);',
    'change.set(a, () => `-${change.of(b)}`);',
  ];
  for (const text of lines) assert.equal(pastTheJoining({ name: 'x', text }).length, 1, text);
});

function run(code) {
  const said = [];
  const say = (...x) => {
    said.push(x.map(String).join());
    return x[0];
  };
  try {
    vm.runInNewContext(code, { say }, { timeout: 2000 });
  } catch (e) {
    said.push(`ended by ${e.name}`);
  }
  return said;
}
// Every value in every place, hidden in every way. A function is asked what it gives and not for its text.
const VALUES = [
  ...['5', '-1', '-0', '0.5', '1e21', '5n', '-5n', '"a"', '"use strict"', '!0', 'void 0', 'null', '/x/g', '{k:1}'],
  ...['[1,2]', '`t`', 'NaN', '1/0', '-1/0'],
];
const PLACES = [
  ...['say(@.toString().length);', 'say(typeof @.constructor);', 'var z=3;say(z-@);', 'var z=3;say(z+@,+@);'],
  ...['say(-@);say(- -@);', 'var z=3;say(z-- -@,z);', 'var z=8;say(z/@);', 'say(typeof@);say(void@);'],
  ...['function q(){return@}say(typeof q());', '@;say(1);', '@.x;say(1);', 'var q=()=>@;say(typeof q());'],
  ...['try{say("k"in@)}catch(e){say(e.name)}', 'say((@)**2);', 'say(@?1:2);say(!@);', 'say(`x${@}y`.length);'],
  ...['for(var i in@)say(i);', 'switch(5){case@:say(1);break;default:say(2)}', 'try{new@}catch(e){say(e.name)}'],
  ...['try{say(@(1))}catch(e){say(e.name)}', 'function q(){@;return this===undefined}say(q());', 'say((@??1)||2);'],
  ...['say(Object.keys({[@]:1})[0]);', 'var z=1;say(z<!@);', 'if(0)say(1);else@;say(2);', 'say([4,5,6][@]);'],
  ...['function q(a=@){return typeof a}say(q());', 'function*q(){yield@}say(typeof q().next().value);'],
  ...['try{throw@}catch(e){say(typeof e)}', 'say(typeof@?.x);', 'try{say([...@].length)}catch(e){say(e.name)}'],
];
const HIDDEN = {
  'a choice': (v) => ['', `(!0?${v}:0)`],
  'a part': (v) => [`var p={a:${v},b:1};`, 'p.a'],
  'a list': (v) => [`var p=[${v},1];`, 'p[0]'],
  'a function': (v) => [`function p(){return ${v}}`, 'p()'],
  'a relay': (v) => ['var p={a:function(a,b){return a}};', `p.a(${v},1)`],
  'a calculation': (v) => ['var p={a:function(a,b){return a+b},b:function(a){return a}};', `p.b(${v})`],
};
for (const [name, hide] of Object.entries(HIDDEN))
  test(`${name} becomes what it stands for, wherever it stands`, async () => {
    for (const value of VALUES)
      for (const place of PLACES) {
        const [first, hidden] = hide(value);
        const code = `(function(){${first}${place.replace(/(\w)@/g, /^\w/.test(hidden) ? '$1 @' : '$1@').replaceAll('@', hidden)}})();`;
        const { code: made, notes } = await deobfuscate(code);
        assert.deepEqual(run(made), run(code), `${code}\nbecame ${made}`);
        assert.deepEqual(notes.filter((n) => /^the step/.test(n)), [], code); // prettier-ignore
      }
  });
test('a remark between the brackets of a key does no harm', async () => {
  for (const code of [
    'say({[/*[*/"a"]:1}.a);',
    'say({["a"/*]*/]:1}.a);',
    'say({[("a")]:1}.a);',
    'say({get["a"](){return 2}}.a);',
  ]) {
    const { code: made, notes } = await deobfuscate(code);
    assert.deepEqual(run(made), run(code), made);
    assert.deepEqual(notes.filter((n) => /^the step/.test(n)), [], code); // prettier-ignore
  }
});
