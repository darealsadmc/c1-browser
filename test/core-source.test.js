// The parser in Rust gives the same tree and the same variables as the one that C1 has today, on our own scripts, on
// what V8 tests itself with (C1_SCRIPTS=<folder>) and on random ones, right and wrong. C1_COUNT=<n> makes so many,
// C1_SEED=<n> others.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { parse as acorn } from 'acorn';
import { parse } from '../src/scopes.js';
import { answersOf, skip } from './built-core.js';
import { edges } from './edges-of-syntax.js';
import { randomScript } from './random-scripts.js';
import { numberOf, written, writtenScopes } from './written-trees.js';

const COUNT = Number(process.env.C1_COUNT ?? 12000);
const SEED = Number(process.env.C1_SEED ?? 1);
const FOLDER = process.env.C1_SCRIPTS;
const HERE = fileURLToPath(new URL('..', import.meta.url));
const OWN = ['src', 'test', 'bench', 'tools', 'interface', 'scripts'];

// The same that prettier asks of acorn, but with nodes for brackets
const HOW = {
  ecmaVersion: 'latest',
  allowReserved: true,
  allowReturnOutsideFunction: true,
  allowSuperOutsideMethod: true,
  checkPrivateFields: false,
  preserveParens: true,
};
const treeOf = (kind, text) => acorn(text, { ...HOW, sourceType: kind === 'module' ? 'module' : 'commonjs' });
const quietly = (make) => {
  try {
    return make();
  } catch {
    return null;
  }
};
const isWrong = (said) => said.startsWith('wrong');

function filesOf(folder) {
  const all = fs.readdirSync(folder, { recursive: true }).filter((name) => /\.m?js$/.test(name));
  return all.filter((name) => !name.includes('node_modules')).map((name) => path.join(folder, name));
}
// What is left out is syntax that only V8 has, with a switch, and `import … with { type }`, where `type` is no variable
// and today's code takes it for one.
const NATIVE = /%(?=[A-Z]\w*\()/g;
const ATTRIBUTES = /\bwith\s*\{\s*["'\w]+\s*:/;

test('our own scripts have the same trees and variables', { skip }, () => {
  const files = FOLDER ? filesOf(FOLDER) : OWN.flatMap((folder) => filesOf(path.join(HERE, folder)));
  const texts = files.map((file) => fs.readFileSync(file, 'utf8').replace(NATIVE, ' '));
  const lines = texts.map((text) => ['', text]);
  const [trees, scopes] = [answersOf('trees', lines), answersOf('scopes', lines)];
  const wrong = [];
  let compared = 0;
  texts.forEach((text, n) => {
    const tree = quietly(() => treeOf('classic', text)) ?? quietly(() => treeOf('module', text));
    if (!tree !== isWrong(trees[n])) wrong.push(`${files[n]}: ${trees[n]}`);
    if (!tree || isWrong(trees[n])) return;
    compared++;
    if (numberOf(written(tree)) !== trees[n]) wrong.push(`${files[n]}: its tree`);
    if (!ATTRIBUTES.test(text) && numberOf(writtenScopes(parse(text))) !== scopes[n]) wrong.push(`${files[n]}: scopes`);
  });
  assert.deepEqual(wrong, []);
  assert.ok(compared > 500, `only ${compared} were compared`);
});

// What is not the same for these lines, [kind, text, what], and how many of them are right and wrong
function differencesOf(lines) {
  const said = answersOf('trees', lines);
  const variables = answersOf('scopes', lines);
  const wrong = [];
  const count = { right: 0, wrong: 0 };
  lines.forEach(([kind, text], n) => {
    const tree = quietly(() => treeOf(kind, text));
    count[tree ? 'right' : 'wrong']++;
    if (!tree !== isWrong(said[n])) {
      // V8 decides, and reads a module as a strict script here. There acorn allows a variable `await`, which no module
      // can have.
      const isStrict = kind === 'module' ? '"use strict";' : '';
      const isOfV8 = !quietly(() => new vm.Script(isStrict + text)) === isWrong(said[n]);
      const isAwait = kind === 'module' && /no variable can have this name/.test(said[n]) && /await/.test(text);
      if (!isOfV8 && !isAwait) wrong.push([kind, text, said[n]]);
    } else if (tree && numberOf(written(tree)) !== said[n]) wrong.push([kind, text, 'its tree']);
    else if (tree && !ATTRIBUTES.test(text)) {
      const own = quietly(() => parse(text));
      if (own && kind === 'classic' && numberOf(writtenScopes(own)) !== variables[n])
        wrong.push([kind, text, 'its variables']);
    }
  });
  return { wrong, count };
}

test('random scripts are taken, refused and read in the same way', { skip }, () => {
  let state = SEED;
  const random = (n) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return Math.floor((state / 2 ** 32) * n);
  };
  const lines = Array.from({ length: COUNT }, () => {
    const kind = random(3) ? 'classic' : 'module';
    return [kind, randomScript(random, kind === 'module')];
  });
  const { wrong, count } = differencesOf(lines);
  assert.deepEqual(wrong.slice(0, 5), []);
  assert.ok(count.right > COUNT / 5 && count.wrong > COUNT / 5, JSON.stringify(count));
});

// What is written inside of a regular expression is read by core/src/regexp.rs, and only if something asks for it.
const isPattern = ([, text]) => /^\/\(\/$/m.test(text);
test('texts at the edges of the grammar are taken and refused in the same way', { skip }, () => {
  const { wrong, count } = differencesOf(edges().filter((line) => !isPattern(line)));
  assert.deepEqual(wrong.slice(0, 5), []);
  assert.ok(count.right > 500 && count.wrong > 1500, JSON.stringify(count));
});

const DEEP = 20000;
const [LEFT, RIGHT] = [(text) => text.repeat(DEEP), (text) => text.repeat(DEEP)];
const DEEP_ONES = {
  'a bracket in another': `${LEFT('(')}1${RIGHT(')')}`,
  'a list in another': `${LEFT('[')}${RIGHT(']')}`,
  'a function in another': `${LEFT('function f() {')}${RIGHT('}')}`,
  'a choice in another': `${LEFT('if (a) b; else ')}c`,
  'a long sum': `a${LEFT(' + a')}`,
  'a long chain': `a${LEFT('.b(1)')}`,
};
test('it reads what is nested deeper than any script', { skip }, () => {
  const said = answersOf('trees', Object.values(DEEP_ONES).map((text) => ['classic', text])); // prettier-ignore
  assert.deepEqual(said.filter(isWrong), []);
  const deeper = answersOf('trees', [['classic', '('.repeat(200_000)]]);
  assert.match(deeper[0], /^wrong \d+ too many/);
});

// Right in Rust, and not in the parser of today
test('it reads numbers, names and attributes as V8 does', { skip }, () => {
  const text = '0x1000000000000081';
  const [hex] = answersOf('trees', [['classic', text]]);
  const right = treeOf('classic', text);
  right.body[0].expression.value = Number(text);
  assert.equal(hex, numberOf(written(right)));
  const [type] = answersOf('scopes', [['module', 'import a from "b" with { type: "json" };']]);
  const [none] = answersOf('scopes', [['module', 'import a from "b" with { "ty": "json" };']]);
  assert.equal(type, none);
  const [strict, loose] = answersOf('trees', [['module', 'let await'], ['classic', 'let await']]); // prettier-ignore
  assert.ok(isWrong(strict) && !isWrong(loose));
});
