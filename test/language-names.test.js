// The core has a list of the functions of the language that give the same for the same. Here V8 itself is asked which
// ones there are: a newer engine that brings a new one fails this.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const LISTS = [[].values(), new Map().values(), new Set().values(), 'a'.matchAll(/a/g)].map(Object.getPrototypeOf);
const TYPED = Object.getPrototypeOf(Uint8Array);
const CLASSES = [
  Object,
  Function,
  Array,
  String,
  Number,
  Boolean,
  Symbol,
  BigInt,
  RegExp,
  Error,
  Proxy,
  Promise,
].concat([Map, Set, WeakMap, WeakSet, ArrayBuffer, DataView, TYPED]);
const HOLDERS = [...CLASSES, ...CLASSES.map((one) => one.prototype), ...LISTS, Math, JSON, Reflect].filter(Boolean);
const GLOBAL =
  'eval parseInt parseFloat isNaN isFinite escape unescape encodeURI decodeURI encodeURIComponent decodeURIComponent';
const NAMES = new Set([
  ...HOLDERS.flatMap((one) => Object.getOwnPropertyNames(one)),
  ...CLASSES.map((one) => one.name),
  ...GLOBAL.split(' '),
]);
const DIFFERS = /^(random|toLocale\w+|localeCompare)$/;

test('the core knows the functions of the language that V8 has', () => {
  const file = path.join(import.meta.dirname, '../core/src/formula/builtin.rs');
  const [, list] = /const LANGUAGE: &str = "([^"]*)"/.exec(fs.readFileSync(file, 'utf8'));
  const names = new Set(list.replaceAll('\\', ' ').split(/\s+/).filter(Boolean));
  assert.deepEqual([...names].filter((name) => !NAMES.has(name) || DIFFERS.test(name)), []); // prettier-ignore
  const ofObjects = [Math, JSON, Reflect, String.prototype, Array.prototype, Map.prototype].flatMap((one) =>
    Object.getOwnPropertyNames(one),
  );
  assert.deepEqual(ofObjects.filter((name) => !DIFFERS.test(name) && !names.has(name)), []); // prettier-ignore
});
