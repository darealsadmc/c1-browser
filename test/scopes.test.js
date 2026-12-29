// The syntax tree of a script has to stand where the script does, whatever the parser made of it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { deobfuscate } from '../src/deobfuscate.js';
import { Rewrite } from '../src/rewrite.js';
import { below, parse, scopesOf } from '../src/scopes.js';

const written = (text) => {
  const ast = parse(text);
  return new Rewrite(text, scopesOf(ast).parents).of(ast);
};
// The groups as brackets around every operation, with the text that each has.
const groups = (node, text) => {
  if (node.type !== 'LogicalExpression') return text.slice(node.start, node.end);
  return `[${groups(node.left, text)}${node.operator}${groups(node.right, text)}]`;
};
const expression = (text) => parse(text).body[0].expression;

test('groups of the same operator stay as they are written', () => {
  const cases = {
    'a && (b && c)': '[a&&[b&&c]]',
    'a && b && c': '[[a&&b]&&c]',
    '(a && b) && c': '[[a&&b]&&c]',
    'a || (b || (c || d))': '[a||[b||[c||d]]]',
    '(a ?? (b ?? c)) ?? d': '[[a??[b??c]]??d]',
    'a && (b && c) && (d && e)': '[[a&&[b&&c]]&&[d&&e]]',
    '((a)) && ((b) && ((c && (d))))': '[a&&[b&&[c&&d]]]',
    '(p && q) && (r && s)': '[[p&&q]&&[r&&s]]',
    'a && (b && (c || (d || e)))': '[a&&[b&&[c||[d||e]]]]',
    'a /* ) */ && ( // (\n b && c /* ( */ )': '[a&&[b&&c]]',
    '(/* ( */ a) && (b && ")(")': '[a&&[b&&")("]]',
    'f(a && (b && c)) && (x, y && (z && 1))': '[f(a && (b && c))&&x, y && (z && 1)]',
  };
  for (const [text, expected] of Object.entries(cases)) assert.equal(groups(expression(text), text), expected);
});

test('every node has a place inside the one above, and parts of one node do not overlap', () => {
  const text = 'if (a && ( b && (c)) || ((d) || (e || f(g && (h && i))))) x = (1) && ((2) && (3));';
  for (const [node, parent] of scopesOf(parse(text)).parents) {
    assert.ok(node.start < node.end, node.type);
    if (parent) assert.ok(parent.start <= node.start && node.end <= parent.end, node.type);
    below(node).reduce((at, x) => (assert.ok(x.start >= at, node.type), x.end), node.start);
    const part = text.slice(node.start, node.end);
    assert.equal(part.split('(').length, part.split(')').length, part);
  }
});

test('code that nothing changes comes out as it was', () => {
  for (const text of ['var r = a && (b && c);', 'var r = a || (b || (c || d));', 'if (a ?? (b ?? c)) d();'])
    assert.equal(written(text), text);
  for (const name of fs.readdirSync(new URL('../src/', import.meta.url)).filter((n) => n.endsWith('.js'))) {
    const text = fs.readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8');
    assert.ok(written(text) === text, name);
  }
});

test('deobfuscate works with such groups', async () => {
  const code = `var f = (a, b, c) => { if (a && (b && c)) return 1 + 2; return 0; };
    var g = (a) => a || (false || (a === 0 || 7));
    globalThis.r = [f(1, 2, 3), f(1, 0, 3), g(0), g('')].join();`;
  const run = (text) => new Function('globalThis', `${text}\nreturn globalThis.r;`)({});
  const made = await deobfuscate(code, { tables: [] });
  assert.equal(run(made.code), run(code));
});
