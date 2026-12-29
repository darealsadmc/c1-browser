// A state as js-confuser keeps it: a list of numbers whose sum says which block is next. test/random-flattened.test.js
// makes many such programs; here is what the opened code looks like, and what has to stay.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { deobfuscate } from '../src/deobfuscate.js';

const HELPERS = `var shared = [5, -20, 7, 40];
function part(from, to) { return shared.slice(from, to); }
function sum(list) { for (var all = 0, i = 0; i < list['length']; i++) all += list[i]; return all; }`;
const BLOCKS = `while (sum(s) !== 99) { switch (sum(s)) {
      case s[3] - 10: out += 'a'; s[1] += s[0] + 5; break;
      case 40: if (x > 2) { out += 'b'; s[1] += 5; break; } s[1] += 15; break;
      case 45: out += 'c'; s[1] += s[2] + 3; break;
      case 55: return out + s[2];
    } }`;
const run = (code) => vm.runInNewContext(code, {}, { timeout: 30_000 });
const same = (code, source) => assert.equal(run(code), run(source), code);

test('a list whose sum is the state', async () => {
  const source = `${HELPERS}
function run(x) { function main(s, out = '') { ${BLOCKS} } return main([5, -22, ...part(2, 4)]); }
run(0) + run(3);`;
  assert.equal(run(source), 'a7abc7');
  const { code, counts } = await deobfuscate(source);
  same(code, source);
  assert.equal(counts.unflattened, 1);
  assert.doesNotMatch(code, /while|switch|sum\(s/);
  assert.match(code, /if \(x > 2\)/);
});

test('one function for several beginnings becomes one for each', async () => {
  const source = `${HELPERS}
function run(x) { function main(s, out = '') { ${BLOCKS} } return main([5, -22, ...part(2, 4)]) + main([5, -7, ...part(2, 4)]); }
run(0) + run(3);`;
  assert.equal(run(source), 'a7c7abc7c7');
  const { code, counts } = await deobfuscate(source);
  same(code, source);
  assert.equal(counts.copied, 1);
  assert.equal(counts.unflattened, 1);
  assert.doesNotMatch(code, /while|switch/);
});

test('a beginning that cannot be opened keeps the whole function, the others are opened', async () => {
  // From 60 on the next number depends on x in a way that nothing works out.
  const blocks = BLOCKS.replace('case 55:', "case 60: s[1] -= Math.round(20 + x / 100); out += 'd'; break; case 55:");
  const source = `${HELPERS}
function run(x) { function main(s, out = '') { ${blocks} } return main([5, -22, ...part(2, 4)]) + main([5, 8, ...part(2, 4)]); }
run(0) + run(3);`;
  assert.equal(run(source), 'a7d7abc7dbc7');
  const { code, counts } = await deobfuscate(source);
  same(code, source);
  assert.deepEqual([counts.unflattened, counts.copied], [1, 1]);
  assert.equal(code.match(/while \(/g).length, 1, code);
});

test('a function that calls itself with other beginnings', async () => {
  const blocks = BLOCKS.replace("out += 'c';", "out += x-- > 0 ? main([5, -7, ...part(2, 4)], 'r') : 'c';");
  const main = `function main(s, out = '') { ${blocks} }`;
  const first = 'main([5, -22, ...part(2, 4)])';
  // Whichever call stands first, the one inside has to find its own copy.
  for (const body of [`${main} return ${first};`, `var all = ${first}; ${main} return all;`]) {
    const source = `${HELPERS}\nfunction run(x) { ${body} }\nrun(0) + run(3);`;
    const { code, counts } = await deobfuscate(source);
    same(code, source);
    assert.deepEqual([counts.unflattened, counts.copied], [1, 1], code);
    assert.doesNotMatch(code, /while|switch/);
  }
});

// Each makes the list something that is not known for every call, or lets others see it.
const STAY = {
  'the function is also given away': 'var kept = main; return kept([5, -22, 7, 40]) + main([5, -7, 7, 40]);',
  'the list comes from elsewhere': 'var list = [5, -22, 7, 40]; return main(list) + list[1];',
  'a number of it is not known': 'return main([5, x < 9 ? -22 : 0, 7, 40]);',
};
for (const [name, calls] of Object.entries(STAY))
  test(`a list for a state stays when ${name}`, async () => {
    const source = `${HELPERS}
function run(x) { function main(s, out = '') { ${BLOCKS} } ${calls} }
run(0) + run(3);`;
    const { code, notes } = await deobfuscate(source);
    same(code, source);
    assert.match(code, /while/);
    assert.deepEqual(notes.filter((n) => n.startsWith('the step ')), []); // prettier-ignore
  });

test('a helper that keeps or changes the list is no reading', async () => {
  for (const change of ['last = list;', 'list[1] += 1;', 'list.reverse();', 'if (list === last) all++;']) {
    const source = `var last; ${HELPERS.replace('return all;', `${change} return all;`)}
function run(x) { function main(s, out = '') { ${BLOCKS} } return main([5, -22, 7, 40]); }
run(0) + run(3);`;
    const { code } = await deobfuscate(source);
    if (!/reverse|\+= 1/.test(change)) same(code, source); // With these the program itself never ends
    assert.match(code, /while \(sum/, change);
  }
});

test('texts that a function works out from numbers and one constant text', async () => {
  const source = `var held = 'Ifmmp-!xpsme';
function text(key, from, length) { for (var out = '', i = 0; i < length; i++) out += String.fromCharCode(held.charCodeAt(from + i) - key); return out; }
function late(n) { return changed.charAt(n); }
var changed = 'ab'; changed = 'cd';
[text(1, 0, 5), text(0 + 1, 7, 5), late(1)].join();`;
  const { code } = await deobfuscate(source);
  same(code, source);
  assert.match(code, /'Hello', 'world'/);
  assert.match(code, /late\(1\)/);
});
