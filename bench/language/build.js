// What the build that is measured consists of: its versions, its bytecodes and the functions of its language. All of it
// is read from the build, so that a new one shows by itself what is new in it.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const SOURCES = process.env.C1_SRC ?? 'C:/src/c1/src';
const HOOK = process.env.C1_HOOK ?? 'C:/src/c1/hook-test-engine';
const read = (file) => fs.readFileSync(path.join(SOURCES, file), 'utf8');

export const isHere = fs.existsSync(path.join(HOOK, 'run.exe')) && fs.existsSync(path.join(SOURCES, 'v8'));

export function versions() {
  const chromium = [...read('chrome/VERSION').matchAll(/=(\d+)/g)].map(([, n]) => n).join('.');
  const v8 = [...read('v8/include/v8-version.h').matchAll(/#define V8_(?:MAJOR|MINOR|BUILD|PATCH)_\w+ (\d+)/g)];
  return { chromium, brave: JSON.parse(read('brave/package.json')).version, v8: v8.map(([, n]) => n).join('.') };
}

// Prefixes that make the operands of the next bytecode wider, the breakpoints of V8's debugger, and what only stands
// for a fault or counts for the coverage of the DevTools. No code of a page is made of these.
const APART = /^(Wide|ExtraWide|DebugBreak\w*|Abort|Illegal|IncBlockCounter)$/;
export const isReachable = (bytecode) => !APART.test(bytecode);

// What the code generator of V8 writes only with a flag. Whether that is an experiment, which nobody has switched on
// who did not ask for it, is read from the build.
const WITH_FLAG = {
  ArrayDestructure: 'array_destructure_bytecode',
  ForOfNext: 'for_of_optimization',
  GetPrivateField: 'private_field_bytecodes',
  SetPrivateField: 'private_field_bytecodes',
};
/** Names of the bytecodes that belong to an experiment of V8, which is off. */
export function experiments() {
  const flags = read('v8/src/flags/flag-definitions.h');
  const off = new Set([...flags.matchAll(/^DEFINE_EXPERIMENTAL_FEATURE\(\s*(\w+),/gm)].map(([, name]) => name));
  return new Set(Object.keys(WITH_FLAG).filter((name) => off.has(WITH_FLAG[name])));
}

/** Names of all bytecodes. */
export function bytecodes() {
  const text = read('v8/src/interpreter/bytecodes.h')
    .replace(/\/\*.*?\*\//gs, '')
    .replace(/\\\r?\n/g, ' ');
  return [...text.matchAll(/\bV(?:_TSA)?\((\w+),\s*ImplicitRegisterUse::k/g)].map(([, name]) => name);
}

// Objects of the language that no global name leads to, under the names that they have here.
export const HIDDEN = `((next) => ({
  TypedArray: next(Uint8Array),
  ArrayIterator: { prototype: next([].values()) },
  StringIterator: { prototype: next(''[Symbol.iterator]()) },
  MapIterator: { prototype: next(new Map().values()) },
  SetIterator: { prototype: next(new Set().values()) },
  RegExpStringIterator: { prototype: next('a'.matchAll(/a/g)) },
  IteratorHelper: { prototype: next([].values().map((one) => one)) },
  WrapForValidIterator: { prototype: next(Iterator.from({ next() {} })) },
  Generator: { prototype: next(next((function* () {})())) },
  GeneratorFunction: (function* () {}).constructor,
  AsyncFunction: (async () => {}).constructor,
  AsyncGenerator: { prototype: next(next((async function* () {})())) },
  AsyncGeneratorFunction: (async function* () {}).constructor,
}))(Object.getPrototypeOf)`;

// Runs in the engine that is measured. Goes through everything that can be reached from the global names, and from some
// objects that have no name. A function with several names is there once, with the first one.
const WALK = `(() => {
  const { getOwnPropertyDescriptor } = Object;
  const hidden = ${HIDDEN};
  const seen = new Set([globalThis]), names = [];
  const waiting = [['', globalThis]];
  const add = (name, value) => {
    if ((typeof value !== 'object' && typeof value !== 'function') || value === null || seen.has(value)) return;
    seen.add(value);
    if (typeof value === 'function') names.push(name);
    waiting.push([name, value]);
  };
  while (waiting.length) {
    const [name, value] = waiting.shift();
    for (const key of Reflect.ownKeys(value)) {
      const place = typeof key === 'symbol' ? name + '[' + key.description + ']' : name ? name + '.' + key : key;
      if (key === 'constructor') continue;
      const { get, set, value: held } = getOwnPropertyDescriptor(value, key);
      if (get) add('get ' + place, get);
      if (set) add('set ' + place, set);
      add(place, held);
    }
    // What has no name comes last, so that it does not take the place of what has one.
    if (!waiting.length) for (const one of Object.entries(hidden).splice(0)) (add(...one), delete hidden[one[0]]);
  }
  return names.join(' | ');
})()`;

/** Names of all functions of the language, without those of a browser. */
export function functions() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-language-'));
  try {
    const script = path.join(folder, 'walk.js');
    fs.writeFileSync(script, WALK);
    const out = execFileSync(path.join(HOOK, 'run.exe'), [path.join(HOOK, 'snapshot_blob.bin'), script], {
      encoding: 'utf8',
    });
    const [, text] = /^result (.*?)\r?$/m.exec(out) ?? [];
    if (!text) throw new Error(`The engine did not give its functions: ${out.slice(0, 200)}`);
    return text.split(' | ');
  } finally {
    fs.rmSync(folder, { recursive: true });
  }
}
