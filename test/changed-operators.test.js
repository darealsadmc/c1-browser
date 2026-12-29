// "Strong" stands on a recorded calculation. Here every operator and every variable of every known algorithm is
// changed, one after the other. Such a change can leave some rounds right, and a few right rounds are not the original.
import assert from 'node:assert/strict';
import test from 'node:test';
import { md4 } from '../bench/hashes.js';
import { compareRun } from '../src/algorithm-runs.js';
import { below, parse } from '../src/scopes.js';
import { abc, certain, other, recorded, SAMPLES } from './algorithm-samples.js';

const OPERATORS = ['+', '-', '^', '|', '&', '<<', '>>', '>>>'];
// What is no part of the calculation, as `notCompared` names it: which letters are read, and what is given back.
const AROUND = [/^<i>( <|\))/, /^<s\.charCodeAt/, /^<h>* >>> 0>*; }/, /^<[ab]>( \+ ':'|; }$)/];
const isText = (node) => (node.type === 'Literal' ? typeof node.value === 'string' : below(node).some(isText));
const isCalculated = (node) => node.type === 'BinaryExpression' && OPERATORS.includes(node.operator) && !isText(node); // Texts are joined by it

/** All parts to change: { node, to: [the text of others] }. */
function changesOf(ast, source) {
  const textOf = (node) => source.slice(node.start, node.end);
  const changes = [];
  const names = new Set();
  const uses = [];
  const visit = (node) => {
    if (isCalculated(node)) {
      const [left, right] = [node.left, node.right].map(textOf);
      const others = OPERATORS.filter((o) => o !== node.operator);
      changes.push({ node, to: others.map((o) => `(${left}) ${o} (${right})`) });
    }
    const joins = node.type === 'AssignmentExpression' && node.operator.slice(0, -1);
    if (joins && !isText(node)) {
      const [left, right] = [node.left, node.right].map(textOf);
      changes.push({ node, to: OPERATORS.filter((o) => o !== joins).map((o) => `${left} = ${left} ${o} (${right})`) });
    }
    const children = below(node);
    for (const x of children) {
      const isWritten = node.type === 'AssignmentExpression' && node.left === x;
      const isNamed = /^(Update|VariableDeclarator|Function|RestElement)/.test(node.type) && node.init !== x;
      const isPart = node.type === 'MemberExpression' || (node.type === 'CallExpression' && node.callee === x);
      if (x.type !== 'Identifier' || isNamed || isPart) continue;
      names.add(x.name);
      if (!isWritten) uses.push(x);
    }
    children.forEach(visit);
  };
  visit(ast);
  for (const node of uses) changes.push({ node, to: [...names].filter((name) => name !== node.name) });
  return changes;
}

for (const [name, [source, all]] of Object.entries(SAMPLES)) {
  const inputs = name === 'XTEA' ? all.slice(0, 1) : all; // It takes the longest by far
  test(`${name}: only the original is certain, whichever operator or variable is changed`, () => {
    const ast = parse(source);
    const before = inputs.map((args) => recorded(ast, source, args));
    const wrong = new Set();
    // The part with < > around it and some text on both sides.
    const shown = ({ start, end }) =>
      `${source.slice(Math.max(0, start - 30), start)}<${source.slice(start, end)}>${source.slice(end, end + 12)}`;
    let changed = 0;
    for (const { node, to } of changesOf(ast, source)) {
      const place = `<${source.slice(node.start, node.end)}>${source.slice(node.end, node.end + 9)}`;
      if (AROUND.some((r) => r.test(place))) continue;
      for (const text of to) {
        inputs.forEach((args, k) => {
          let now;
          try {
            now = recorded(ast, source, args, { node, to: text });
          } catch {
            return; // It stops with an error or never
          }
          if (now.result === before[k].result) return; // Not another algorithm for this input
          changed++;
          if (certain(name, now.run)) wrong.add(`${shown(node)} -> ${text}`);
        });
      }
    }
    assert.ok(changed > 3, `${changed} changed programs`);
    assert.deepEqual([...wrong], []);
  });
}

// A text of two blocks: the second begins with the sums of the first.
const STARTS = ['1732584193', '4023233417', '2562383102', '271733878'];
const body = md4.slice(md4.indexOf('{') + 1, md4.lastIndexOf('}'));
const twoBlocks = `function f(m) {
  const step = (h, m, isSecond) => {
    ${STARTS.reduce((text, n, k) => text.replaceAll(n, `h[${k}]`), body)}
  };
  return step(step([${STARTS}], m[0], false), m[1], true);
}`;
test('MD4: every block of a text has to fit', () => {
  const blocks = [[abc(true), other]];
  const before = recorded(parse(twoBlocks), twoBlocks, blocks);
  assert.equal(compareRun('MD4', before.run).compared, '2 blocks of 48 steps');
  for (const [from, to] of [
    ['(b ^ c ^ d)', '(isSecond ? b ^ c ^ a : b ^ c ^ d)'],
    ['m[g]', '(isSecond && i === 47 ? m[g] ^ 1 : m[g])'],
    ['i < 48', 'i < (isSecond ? 32 : 48)'],
  ]) {
    assert.ok(twoBlocks.includes(from), from);
    const source = twoBlocks.replace(from, to);
    const now = recorded(parse(source), source, blocks);
    const isSame = now.result === before.result;
    assert.equal(Boolean(compareRun('MD4', now.run).compared), isSame, to);
  }
});
