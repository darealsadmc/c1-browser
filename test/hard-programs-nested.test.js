import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compile } from '../bench/compile.js';
import { programs } from '../bench/programs.js';
import { scriptOf } from '../src/peel.js';
import { check, codeOf } from './hard-programs.js';
import { skip } from './hook.js';

for (const [name, options] of [
  ['sort', { nested: 1 }],
  ['murmur3', { nested: 1, merged: true, junk: true }],
]) {
  test(`a VM inside a VM comes out layer by layer: ${name}`, { skip }, async () => {
    const vm = compile(programs[name].code, options);
    const outer = await codeOf(vm.source(programs[name].seen));
    const { source, unknown } = scriptOf(outer.made, outer.globals);
    assert.deepEqual(unknown, []);
    const inner = await codeOf(source);
    assert.equal(inner.result, String(vm.expected(programs[name].seen)));
    check({ made: inner.made, name, vm, options });
  });
}
