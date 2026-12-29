// Two versions of a script, each with names of its own. What belongs together is known, because the test makes both.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { carryNames, compareCode, readCode, sameVariables } from '../src/code-compare.js';
import { NameBook } from '../src/name-book.js';
import { Rewrite } from '../src/rewrite.js';
import { SameFunctions } from '../src/same-function.js';
import { parse, scopesOf } from '../src/scopes.js';
import { render } from '../src/untrusted.js';
import { versionVerbs } from '../src/version-verbs.js';

const read = (name) => fs.readFileSync(new URL(`../src/${name}`, import.meta.url), 'utf8');
// A program with everything in one file, so that it can run.
const PROGRAM = `${read('alignment.js').replace(/^export /gm, '')}
${read('pairing.js').replace(/^export /gm, '')}
const table = [3, 1, 4, 1, 5, 9, 2, 6];
function mix(text, salt = 7) {
  let hash = 0x811c9dc5 ^ salt;
  for (const letter of text) hash = Math.imul(hash ^ letter.charCodeAt(0), 16777619);
  return (hash ^ table[hash & 7]) >>> 0;
}
const describe = ({ name, size = 2, ...rest }) => \`\${name}:\${size}:\${Object.keys(rest).join()}\`;
class Counter {
  #count = 0;
  add(amount) { this.#count += amount; return this; }
  get total() { return this.#count; }
}
function report(words) {
  const counter = new Counter();
  const lines = words.map((word, place) => {
    counter.add(mix(word));
    return describe({ name: word, size: place, extra: 1 });
  });
  try { lines.push(piecesOf(words, 1).size); } catch (error) { lines.push(error.message); }
  return [lines.join('|'), counter.total, align([...words[0]], [...words[1]]).length].join(' ');
}
globalThis.result = report(['hello', 'yellow', 'help']);`;
const resultOf = (text) => new Function('globalThis', `${text}\nreturn globalThis.result;`)({});

// What a minifier does to names. `order` decides which one gets which, so two runs share nothing.
function shortNames(text, order) {
  const ast = parse(text);
  const scopes = scopesOf(ast);
  const rewrite = new Rewrite(text, scopes.parents);
  const { variables } = scopes;
  const names = variables.map((_, n) => {
    const k = (n * order + 5) % variables.length; // No two are the same, because `order` is a prime
    return `${'abcdefghijklmnopqrstuvwxyz'[k % 26]}${k >= 26 ? Math.floor(k / 26) : ''}`;
  });
  assert.equal(new Set(names).size, names.length);
  variables.forEach((v, n) => {
    for (const id of new Set([...v.refs, ...v.declared])) rewrite.set(id, () => names[n]);
  });
  return { text: rewrite.of(ast), originals: new Map(names.map((name, n) => [name, variables[n].name])) };
}

test('the same script after another run of a minifier: every function and every name', () => {
  const small = shortNames(PROGRAM, 1009);
  assert.equal(resultOf(small.text), resultOf(PROGRAM));
  const [a, b] = [readCode(PROGRAM), readCode(small.text)];
  const found = compareCode(a, b);
  assert.equal(found.pairs.length, a.functions.length);
  assert.ok(found.pairs.every((p) => p.from === p.to && p.state === 'same'), JSON.stringify(found.pairs.filter((p) => p.from !== p.to))); // prettier-ignore
  const variables = sameVariables(a, b, found);
  assert.equal(variables.size, b.scopes.variables.length);
  for (const [y, { of }] of variables) assert.equal(of.name, small.originals.get(y.name));
  const carried = carryNames(a, b, variables);
  assert.equal(carried.text, PROGRAM);
});

// What a new version of a site has: other constants, more code, one function gone, one new, and another order.
const edit = (text, from, to) => {
  assert.equal(text.split(from).length, 2, from);
  return text.replace(from, () => to);
};
function nextVersion() {
  let text = edit(PROGRAM, '0x811c9dc5 ^ salt', '0x9e3779b9 ^ salt');
  text = edit(text, 'counter.add(mix(word));', 'if (word.length > 100) return word;\n    counter.add(mix(word));');
  text = edit(text, 'add(amount) {', 'reset() { this.#count = 0; }\n  add(amount) {');
  const at = text.indexOf('function mix(');
  const end = text.indexOf('const describe');
  const moved = text.slice(at, end);
  return `${text.slice(0, at)}${text.slice(end)}\n${moved}`.replace(/globalThis\.result = .*;/, '') + "\nglobalThis.result = report(['hello', 'yellow', 'help']);"; // prettier-ignore
}

test('a new version: what changed is told, and the names stand where they belong', () => {
  const next = nextVersion();
  const small = shortNames(next, 2003);
  const [a, b] = [readCode(PROGRAM), readCode(small.text)];
  const found = compareCode(a, b);
  const plain = readCode(next); // The same functions in the same order, with their names
  const nameless = (n) => plain.functions[n].name ?? '';
  for (const { from, to } of found.pairs) assert.equal(a.functions[from].name ?? '', nameless(to));
  const state = (name) => found.pairs.find((p) => a.functions[p.from].name === name).state;
  assert.deepEqual(['mix', 'add', 'align', 'likeness', 'describe'].map(state), ['moved', 'same', 'same', 'same', 'same']); // prettier-ignore
  assert.deepEqual([found.removed, found.added.map(nameless)], [[], ['reset']]);
  const changed = found.pairs.filter((p) => p.state === 'changed').map((p) => p.from);
  assert.equal(changed.length, 2); // The callback in report, and the script itself, where the order is another one

  const variables = sameVariables(a, b, found);
  let right = 0;
  for (const [y, { of }] of variables) {
    if (of.name === small.originals.get(y.name)) right++;
    else assert.fail(`${of.name} for ${small.originals.get(y.name)}`);
  }
  assert.ok(right >= b.scopes.variables.length - 1, `${right} of ${b.scopes.variables.length}`);
  const carried = carryNames(a, b, variables);
  assert.equal(resultOf(carried.text), resultOf(next));
  assert.match(carried.text, /function mix\(text, salt = 7\)/);
});

test('a function that takes something else from outside is never the same, whatever the names are', () => {
  const { ast, scopes, functions, numbers } = readCode(PROGRAM);
  const a = readCode(PROGRAM);
  const inFunction = (node) => {
    for (let n = node; n; n = scopes.parents.get(n)) if (numbers.has(n)) return numbers.get(n);
    return 0;
  };
  const homeOf = (v) => numbers.get(v.scope.body.node);
  const all = scopes.variables;
  let count = 0;
  const wrong = [];
  for (const v of all) {
    // Others that can stand there: those with the same home.
    const others = all.filter((w) => w !== v && w.scope === v.scope && w.name !== v.name);
    for (const [k, id] of v.refs.entries()) {
      const n = inFunction(id);
      if (!others.length || homeOf(v) === n || scopes.parents.get(id).shorthand) continue;
      const other = others[(k * 5 + count) % others.length];
      const change = new Rewrite(PROGRAM, scopes.parents);
      change.set(id, () => other.name);
      const text = change.of(ast);
      count++;
      for (const b of [readCode(text), readCode(shortNames(text, 1009).text)]) {
        const pair = compareCode(a, b).pairs.find((p) => p.from === n);
        if (pair?.state === 'same') wrong.push(`${functions[n].name}: ${v.name} -> ${other.name}`);
      }
    }
  }
  assert.ok(count > 20, `${count}`);
  assert.deepEqual(wrong, []);
});

test('names never hide each other, whatever stands in the way', () => {
  const cases = [
    // Two names that changed places
    ['function f(first, second) { return first - second * 2 + first; } globalThis.result = f(9, 4);',
      'function f(second, first) { return second - first * 2 + second; } globalThis.result = f(9, 4);'],
    // The old name is a global in the new version
    ['function f(Math) { return Math + 1 + Math * 3 - 4; } globalThis.result = f(2);',
      'function f(a) { return a + 1 + a * 3 - 4 + Math.abs(-1); } globalThis.result = f(2);'],
    // The old name is taken by a new variable between the two
    ['const total = 5; function f(x) { return x * total + x - 1 + total; } globalThis.result = f(3);',
      'const q = 5; function f(x) { const total = 2; return x * q + x - 1 + q + total * 0; } globalThis.result = f(3);'],
    // Short properties and patterns with defaults
    ['function f({ size = 3, name }) { const made = { size, name }; return made.size + made.name + size; } globalThis.result = f({ name: 4 });',
      'function f({ size: s = 3, name: n }) { const m = { size: s, name: n }; return m.size + m.name + s; } globalThis.result = f({ name: 4 });'],
  ]; // prettier-ignore
  for (const [old, next] of cases) {
    const [a, b] = [readCode(old), readCode(next)];
    const carried = carryNames(a, b, sameVariables(a, b, compareCode(a, b)));
    assert.equal(resultOf(carried.text), resultOf(next), carried.text);
    assert.ok(carried.renamed.length > 0, carried.text);
  }
});

test('names that somebody else can see stay', () => {
  const a = readCode('export function pack(body) { return body + 1 + body * 2 - 7; }');
  const b = readCode('export function p(a) { return a + 1 + a * 2 - 7; }');
  const carried = carryNames(a, b, sameVariables(a, b, compareCode(a, b)));
  assert.equal(carried.text, 'export function p(body) { return body + 1 + body * 2 - 7; }');
  const open = readCode('function p(a) { return eval("a") + 1 + a * 2 - 7; }');
  const left = carryNames(a, open, sameVariables(a, open, compareCode(a, open)));
  assert.equal(left.text, open.text);
  assert.match(left.why, /eval or with/);
});

test('scripts that have nothing in common are not paired by force', () => {
  const [a, b] = [readCode(read('reroll.js')), readCode(read('solver.js'))];
  const { pairs } = compareCode(a, b);
  const large = pairs.filter((p) => a.functions[p.from].size > 40 && p.from);
  assert.ok(large.length <= 1, JSON.stringify(large));
});

test('the verb says what changed, with places, and gives the code with the old names', (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-versions-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const next = nextVersion();
  const files = [PROGRAM, shortNames(next, 2003).text].map((text, n) => {
    fs.writeFileSync(path.join(folder, `${n}.js`), text);
    return path.join(folder, `${n}.js`);
  });
  const plain = () => ({});
  const { compare_code: verb } = versionVerbs(null, { str: plain, int: plain, hidden: () => [] });
  const ask = (more) => render(verb.run({ first: files[0], second: files[1], ...more }), true);
  const said = ask({});
  assert.deepEqual([said.constants, said.changed, said.removed, said.added], [1, 2, 0, 1]);
  assert.deepEqual([said.unclear, said.total, said.same + 4], [0, 4, said.functions[1]]);
  const [mix] = said.items.filter((x) => x.state === 'constants');
  assert.equal(mix.data.name, 'mix');
  assert.deepEqual(mix.data.values, [`${0x811c9dc5} -> ${0x9e3779b9}`]);
  const [line, column] = mix.first_at.split(':').map(Number);
  const there = PROGRAM.split('\n')[line - 1];
  assert.ok(there.slice(column - 1).startsWith('function mix'));
  const first = ask({ limit: 1 });
  assert.deepEqual([first.items.length, first.more], [1, 'after: 1']);
  assert.equal(ask({ show: 'all' }).total, said.functions[1]);
  const { code } = ask({ show: 'code', limit: 100000 });
  assert.equal(code.source, 'untrusted_script');
  assert.equal(resultOf(code.text), resultOf(next));
});

test('a function that somebody named is known again in a minified script', () => {
  const small = { source: shortNames(PROGRAM, 1009).text };
  const next = { source: shortNames(nextVersion(), 2003).text };
  const same = new SameFunctions();
  const { functions, scopes } = readCode(PROGRAM);
  // As a name is given: a method with its own name.
  const whole = (node, { parents }) => (parents.get(node)?.type === 'MethodDefinition' ? parents.get(node) : node);
  const textOf = (name) => {
    const { node } = functions.find((f) => f.name === name);
    return PROGRAM.slice(node.start, node.end);
  };
  const there = (text, script) => {
    const range = same.find(text, script);
    return range && script.source.slice(range.from, range.to);
  };
  // Each of them against what the test itself knows: the same number in the list of functions.
  const list = readCode(small.source);
  const missed = [];
  for (const [n, { node, size }] of functions.entries()) {
    if (!n) continue;
    const from = whole(node, scopes);
    const range = same.find(PROGRAM.slice(from.start, from.end), small);
    if (size < 20) assert.equal(range, undefined);
    if (!range) {
      if (size >= 20) missed.push(functions[n].name);
      continue;
    }
    const to = whole(list.functions[n].node, list.scopes);
    assert.deepEqual([range.from, range.to], [to.start, to.end]);
  }
  assert.deepEqual(missed, []);
  assert.match(there(textOf('align'), next), /^function \w+\(/);
  // One constant is another one, so it does not do the same.
  assert.equal(there(textOf('mix'), next), undefined);

  // Every way in which only the variables differ, or do not.
  const text =
    'function pack(a, b) { const c = JSON.stringify(a); return [c.length, b.size, a.size, c + b].join(tail) + b; }';
  const as = (source) => same.find(text, { source }) !== undefined;
  const other = text.replace('pack', 'q').replace('(a, b)', '(x, y)').replace('const c', 'const z').replace('(a)', '(x)').replace('[c.', '[z.').replace('b.size, a.size, c + b', 'y.size, x.size, z + y').replace('(tail) + b', '(t) + y'); // prettier-ignore
  assert.ok(as(`const t = 1; ${other}`));
  assert.ok(!as(`const t = 1; ${other.replace('y.size, x.size', 'x.size, y.size')}`), 'two variables changed places');
  assert.ok(!as(other), 'the name from outside is a global with another name');
  assert.ok(as(other.replace('(t)', '(tail)')));
  assert.ok(!as(`const t = 1; ${other} ${other.replace('q(', 'r(')}`), 'it is there twice');
  assert.ok(!as(`const J = 1, t = 1; ${other.replace('JSON', 'J')}`), 'JSON is no variable of a script');
  assert.ok(as(`const t = 1; const o = { ${other.replace('function q', 'm')}, k: 1 };`), 'a method does the same');
});

test('a name that goes over to another version is told as not proven, with what was not compared', () => {
  const same = new SameFunctions();
  assert.deepEqual(same.outsideOf('function f(a) { return key + a + Math.abs(send(a)); }'), ['key', 'send']);
  assert.deepEqual(same.outsideOf('m(a) { return a + JSON.stringify(a); }'), []);
  const entry = { number: 1, kind: 'function', state: 'stated', refs: [], checks: [], name: 'x', by: 'y' };
  const noteOf = (more) => NameBook.prototype.told({ ...entry, script: 'abcdef0123456789', ...more }).note;
  assert.equal(noteOf({}), undefined);
  assert.equal(
    noteOf({ carried: true, there: 'stated', outside: ['key', 'send'] }),
    'carried over from script abcdef01, where it is stated, not proven here: the code is the same. 2 names it takes from outside were not compared', // prettier-ignore
  );
  assert.match(noteOf({ carried: true, outside: [] }), /not proven here: .*takes nothing from outside$/);
});

test('functions that only a mark tells apart are not the same', () => {
  const pairs = [
    ['a?.b.c', 'a.b.c'],
    ['a?.(1)', 'a(1)'],
    ['a[b]', 'a.b'],
    ['++a', 'a++'],
    ['a && b', 'a || b'],
    ['a && (b && 1)', 'a && (b && 2)'],
    ['/a/g', '/a/i'],
    ['1n', '1'],
    ["'1'", '1'],
    ['`a${b}`', '`b${b}`'],
    ['async () => a', '() => a'],
    ['function* () { yield a; }', 'function* () { yield* a; }'],
    ['class { static x = 1 }', 'class { x = 1 }'],
    ['class { #x = 1; #y = 2; z() { return this.#x; } }', 'class { #x = 1; #y = 2; z() { return this.#y; } }'],
    ['({ get x() { return 1; } })', '({ x() { return 1; } })'],
    ['a[0]', 'a[1]'],
    ['[a, b]', '[b, a]'],
  ];
  // A function that another one holds is compared for itself, so it can also be one that is gone.
  const states = (x, y) => {
    const [a, b] = [x, y].map((e) => readCode(`function f(a, b) { return ${e}; }`));
    const { pairs: found, removed } = compareCode(a, b);
    return [...found.map((p) => p.state), ...removed.map(() => 'removed')];
  };
  for (const [x, y] of pairs) {
    assert.ok(
      states(x, y).some((s) => s !== 'same'),
      `${x} is not ${y}`,
    );
    assert.ok(
      states(x, x).every((s) => s === 'same'),
      x,
    );
  }
});
