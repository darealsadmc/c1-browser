// Two builds of a module whose functions differ only in what they call or in a large number.
import assert from 'node:assert/strict';
import test from 'node:test';
import { compareModules } from '../src/wasm-compare.js';
import { readModule } from '../src/wasm-module.js';
import { buildModule } from './wasm-build.js';

const one = (name, code) => ({ name, params: 'i32', results: 'i32', code });
const moduleOf = (middle) =>
  readModule(
    buildModule({
      imports: ['encrypt', 'log'].map((name) => ({ name, params: 'i32', results: 'i32' })),
      globals: [
        ['i32', '11'],
        ['i32', '22'],
      ],
      functions: [
        one('check', `local.get 0; i32.const 13; i32.mul; ${middle}; i32.const 5; i32.rotl; local.get 0; i32.add`),
        one(
          'first',
          'local.get 0; i32.const 3; i32.mul; i32.const 1; i32.add; i32.const 7; i32.xor; local.get 0; i32.add',
        ),
        one(
          'second',
          'local.get 0; i32.const 5; i32.shl; i32.const 9; i32.sub; i32.const 2; i32.or; local.get 0; i32.sub',
        ),
      ],
    }),
  );
const stateOf = (a, b) => compareModules(moduleOf(a), moduleOf(b)).pairs.find((p) => p.from === 2).state;

test('the same function is the same, and another small constant is a change', () => {
  assert.equal(stateOf('call 0', 'call 0'), 'same');
  assert.equal(stateOf('i32.const 99; i32.xor', 'i32.const 98; i32.xor'), 'changed');
});

const todo = 'Readable WASM functions';
for (const [name, a, b, not] of [
  ['another import is called', 'call 0', 'call 1', 'same'],
  ['another function of the module is called', 'call 3', 'call 4', 'same'],
  ['two calls change places', 'call 0; call 1', 'call 1; call 0', 'same'],
  ['another global is read', 'global.get 0; i32.xor', 'global.get 1; i32.xor', 'same'],
  ['a factor of a hash changes', 'i32.const -1640531527; i32.mul', 'i32.const -2048144789; i32.mul', 'moved'],
])
  test(`${name}: this is a change`, { todo }, () => assert.notEqual(stateOf(a, b), not));
