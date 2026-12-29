// An object of getters that only gives names of the page to a function is taken away, if nothing else is done with it.
import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { deobfuscate } from '../src/deobfuscate.js';

function run(code) {
  const said = [];
  const context = vm.createContext({ seen: (...x) => said.push(...x), page: 'page', give: () => 'given' });
  vm.runInContext("function who() { return this && this.page ? 'the page' : 'an object'; }", context);
  try {
    vm.runInContext(code, context);
  } catch (error) {
    said.push(error.name);
  }
  said.push(vm.runInContext('typeof page + page', context));
  return said;
}
const around = (body, name = '') =>
  `(function ${name}(g) { ${body} })({ get a() { return page; }, get b() { return who; }, get c() { return gone; }, get d() { return Math; } });`;

for (const [body, name] of [
  ['g.a = 4; seen(g.a);'],
  ['g.a += 4; seen(g.a);'],
  ['[g.a] = [1]; seen(g.a);'],
  ['({ x: g.a } = { x: 1 }); seen(g.a);'],
  ['({ x: g.a = 5 } = {}); seen(g.a);'],
  ['for (g.a of [1, 2]); seen(g.a);'],
  ['delete g.a; seen(g.a);'],
  ['seen(g.b());'],
  ['seen(g.b``);'],
  ['seen(typeof g.c);'],
  ['seen(arguments.length, g.a);'],
  ['seen(g.a); if (g.a) me({ a: 0 });', 'me'],
])
  test(`the object stays for ${body}`, async () => {
    const source = around(body, name);
    const { code, notes } = await deobfuscate(source);
    assert.deepEqual(run(code), run(source), code);
    assert.match(code, /get a\(\)/);
    assert.deepEqual(notes, []);
  });

for (const body of [
  'seen(g.a);',
  "seen(g['a']);",
  "seen(g['a'], g.a);",
  'seen(typeof g.d);',
  'seen({ x: g.a }.x, [g.a][0], -g.a);',
  'seen(g.b.name);',
])
  test(`the names stand for ${body}`, async () => {
    const source = around(body);
    const { code, notes } = await deobfuscate(source);
    assert.deepEqual(run(code), run(source), code);
    assert.doesNotMatch(code, /get a\(\)|\bg\b/);
    assert.deepEqual(notes, []);
  });

test('a flattened loop in such a function is opened too', async () => {
  const source = around(`var s = 1; while (s !== 9) { switch (s) {
    case 1: g.a = 5; s = 4; break;
    case 4: g.a = g.a + 1; seen(g.a); s = 9; break;
    case 6: s = 1; break;
  } }`);
  const { code, counts, notes } = await deobfuscate(source);
  assert.deepEqual(run(code), run(source), code);
  assert.equal(counts.unflattened, 1, code);
  assert.deepEqual(notes.filter((n) => n.startsWith('the step ')), []); // prettier-ignore
});
