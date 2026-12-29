// Modules that were written by hand often begin their data at address 0, where a number can be anything.
// Which functions read a table there, and what the comparison of two builds says when one byte
// of it is another one.
import assert from 'node:assert/strict';
import test from 'node:test';
import { compareModules } from '../src/wasm-compare.js';
import { readModule } from '../src/wasm-module.js';
import { buildModule } from './wasm-build.js';

const build = (code, at, bytes) =>
  readModule(buildModule({ memory: 1, functions: [{ params: 'i32', results: 'i32', code }], data: [[at, bytes]] }));
const TABLE = [0x41, 0x42, 0x43, 0x44];
const OTHER = [0x41, 0x99, 0x43, 0x44];
const states = (code, at = 64) => {
  const [first, second] = [TABLE, OTHER].map((bytes) => build(code, at, bytes));
  assert.equal(compareModules(first, first).pairs[0].state, 'same');
  const [{ state, data }] = compareModules(first, second).pairs;
  return [state, data];
};

for (const [name, code, at, state] of [
  ['the offset of a load', 'local.get 0; i32.load8_u offset=64', 64, 'unclear'],
  ['a number added right before a load', 'local.get 0; i32.const 512; i32.add; i32.load8_u', 512, 'unclear'],
  ['a number and an offset', 'local.get 0; i32.const 60; i32.add; i32.load8_u offset=4', 64, 'unclear'],
  ['the address itself', 'i32.const 64; i32.load', 64, 'changed'],
  ['the address itself with an offset', 'i32.const 60; i32.load offset=4', 64, 'changed'],
  ['address 0', 'i32.const 0; i32.load', 0, 'changed'],
  ['a place from 1024 on, as before', 'local.get 0; i32.load8_u offset=2048', 2048, 'changed'],
])
  test(`other bytes at ${name}: ${state}`, () => {
    assert.deepEqual(states(code, at), [state, [{ was: at, now: at, bytes: 1 }]]);
  });

for (const [name, code] of [
  ['a number that is only calculated with', 'local.get 0; i32.const 64; i32.add'],
  ['a pointer', 'local.get 0; i32.load8_u'],
  ['another place', 'local.get 0; i32.load8_u offset=100'],
])
  test(`other bytes are not told for ${name}`, () => {
    assert.deepEqual(states(code), ['same', []]);
  });
