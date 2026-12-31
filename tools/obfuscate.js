// Protects a script with js-confuser or javascript-obfuscator, to make test programs for bench/others. The tools are
// somebody else's code, so they only run inside the V8 test program, which has no files and no network: they go in as
// texts and one text comes out. The same seed gives the same result.
//
//   node tools/obfuscate.js FOLDER_WITH_NODE_MODULES SCRIPT.js OUT.js [low|medium|high] [seed]
//   node tools/obfuscate.js FOLDER/javascript-obfuscator/dist/index.browser.js SCRIPT.js OUT.js [seed] [OPTIONS]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'acorn';
import { commandFor } from '../src/run-script.js';

const MEGABYTES = 2000; // Of memory, for an obfuscator
const LIBRARIES = `@babel/code-frame @babel/generator @babel/helper-globals @babel/helper-string-parser
  @babel/helper-validator-identifier @babel/parser @babel/template @babel/traverse @babel/types
  @jridgewell/gen-mapping @jridgewell/resolve-uri @jridgewell/sourcemap-codec @jridgewell/trace-mapping debug ms
  js-tokens jsesc picocolors`.split(/\s+/);
// Left out of js-confuser-vm: they start programs or read files. The first is only needed for its option `minify`.
const ABSENT = ['google-closure-compiler', 'module'];

/**
 * A module that uses `import` and `export`, for the small loader below. Modules import each other in circles, so a name
 * is looked up when it is used and not when the module begins: `with` around the module does that.
 */
function asCommonJs(text) {
  const imported = [];
  const files = new Set();
  const exported = [];
  const out = [];
  let from = 0;
  const instead = (node, code) => {
    out.push(text.slice(from, node.start), code);
    from = node.end;
  };
  const required = ({ value }) => {
    files.add(value);
    return `require(${JSON.stringify(value)})`;
  };
  const getter = (name, value) => `get ${name}() { return ${value}; }`;
  for (const node of parse(text, { ecmaVersion: 'latest', sourceType: 'module' }).body) {
    if (node.type === 'ImportDeclaration') {
      const file = required(node.source);
      for (const { type, imported: theirs, local } of node.specifiers) {
        const whole = type === 'ImportNamespaceSpecifier';
        const value = whole ? file : theirs ? `${file}.${theirs.name}` : `$default(${file})`;
        imported.push(getter(local.name, value));
      }
      instead(node, '');
    } else if (node.type === 'ExportNamedDeclaration' && node.declaration) {
      const { declaration } = node;
      const names = declaration.id ? [declaration.id.name] : declaration.declarations.map(({ id }) => id.name);
      names.forEach((name) => exported.push(getter(name, name)));
      instead({ start: node.start, end: declaration.start }, '');
    } else if (node.type === 'ExportNamedDeclaration') {
      const own = node.source ? `${required(node.source)}.` : '';
      for (const { local, exported: name } of node.specifiers) exported.push(getter(name.name, own + local.name));
      instead(node, '');
    } else if (node.type === 'ExportDefaultDeclaration') {
      exported.push(getter('default', '$own'));
      instead({ start: node.start, end: node.declaration.start }, 'const $own = ');
    } else if (node.type.startsWith('Export')) throw new Error(`Not translated: ${node.type}`);
  }
  return `const $default = (m) => (m && m.__esModule ? m.default : m);
    with ({ ${imported.join(', ')} }) {
      Object.defineProperties(exports, Object.getOwnPropertyDescriptors({ __esModule: true, ${exported.join(', ')} }));
      ${[...files].map((file) => `require(${JSON.stringify(file)});`).join(' ')}
      ${out.join('')}${text.slice(from)}
    }`;
}

// All modules of the packages: path -> text, and the file that each package begins with.
function modulesOf(folder, packages) {
  const files = {};
  const mains = {};
  const pick = (x) => {
    if (typeof x === 'string' || !x) return x;
    if (Array.isArray(x)) return pick(x.find((y) => typeof y === 'object') ?? x[0]);
    return pick(x.require) ?? pick(x.default);
  };
  for (const name of packages) {
    for (const file of fs.readdirSync(path.join(folder, name), { recursive: true })) {
      const isModule = /\.(c?js|json)$/.test(file) && !/node_modules|\.min\./.test(file);
      const at = path.join(folder, name, file);
      if (isModule && fs.statSync(at).isFile())
        files[`${name}/${file.replaceAll('\\', '/')}`] = fs.readFileSync(at, 'utf8');
    }
    const about = JSON.parse(files[`${name}/package.json`]);
    if (about.type === 'module') {
      const own = Object.keys(files).filter((file) => file.startsWith(`${name}/`) && file.endsWith('.js'));
      for (const file of own) files[file] = asCommonJs(files[file]);
    }
    mains[name] = path.posix.join(name, pick(about.exports?.['.']) ?? about.main ?? 'index.js');
  }
  return { files, mains };
}

// Runs inside the test program: the little of Node that the packages ask for, and a loader for their modules. `make`
// gets the loader and `given`, and what it gives is the result.
function inside({ files, mains }, absent, seed, make, given) {
  let state = seed;
  Math.random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  Date.now = () => 0;
  const stream = { isTTY: false, write() {} };
  globalThis.process = {
    env: {},
    argv: [],
    stdout: stream,
    stderr: stream,
    cwd: () => '/',
    platform: '',
    versions: {},
  };
  for (const name of ['log', 'warn', 'error', 'info']) console[name] = () => {};
  const bytes = (text) => Uint8Array.from(unescape(encodeURIComponent(text)), (c) => c.charCodeAt(0));
  const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const base64 = (list) => {
    let out = '';
    for (let n = 0; n < list.length; n += 3) {
      const three = (list[n] << 16) | ((list[n + 1] ?? 0) << 8) | (list[n + 2] ?? 0);
      const four = [18, 12, 6, 0].map((shift) => LETTERS[(three >> shift) & 63]);
      out += four.map((letter, at) => (at > list.length - n ? '=' : letter)).join('');
    }
    return out;
  };
  class Bytes extends Uint8Array {
    toString(kind) {
      return kind === 'base64' ? base64(this) : super.toString();
    }
  }
  globalThis.Buffer = {
    from: (held) => Bytes.from(typeof held === 'string' ? bytes(held) : held),
    byteLength: (text) => bytes(text).length,
  };
  globalThis.TextEncoder = class {
    encode = bytes;
  };
  globalThis.performance = { now: () => 0 };
  const assert = (is, why = 'an assertion failed') => {
    if (!is) throw new Error(why);
  };
  Object.assign(assert, { ok: assert, default: assert, strictEqual: (a, b, why) => assert(a === b, why) });
  const node = {
    assert,
    tty: { isatty: () => false },
    util: { deprecate: (f) => f, inspect: String, formatWithOptions: () => '' },
  };
  const join = (...parts) => {
    const out = [];
    for (const p of parts.join('/').split('/')) {
      if (p === '..') out.pop();
      else if (p && p !== '.') out.push(p);
    }
    return out.join('/');
  };
  const loaded = {};
  const load = (file) => {
    if (loaded[file]) return loaded[file].exports;
    const module = (loaded[file] = { exports: {} });
    if (file.endsWith('.json')) return (module.exports = JSON.parse(files[file]));
    const folder = file.split('/').slice(0, -1).join('/');
    const begin = new Function('require', 'module', 'exports', '__dirname', files[file]);
    const require = Object.assign((name) => find(name, folder), { resolve: (name) => join(folder, name) });
    begin(require, module, module.exports, folder);
    return module.exports;
  };
  // Files are only in memory: those of the packages, and what a tool writes.
  const fold = (text) => text.replaceAll('\\', '/');
  node.path = { join, resolve: join, dirname: (file) => fold(file).split('/').slice(0, -1).join('/') };
  node.fs = {
    existsSync: (file) => files[join(file)] !== undefined,
    mkdirSync() {},
    readFileSync(file) {
      if (files[join(file)] === undefined) throw new Error(`No file ${file}`);
      return files[join(file)];
    },
    unlinkSync: (file) => delete files[join(file)],
    writeFileSync: (file, text) => (files[join(file)] = text),
  };
  for (const name of absent) node[name] = {};
  const find = (name, folder) => {
    if (node[name]) return node[name];
    const at = name.startsWith('.') ? join(folder, name) : (mains[name] ?? name);
    const file = [at, `${at}.js`, `${at}.json`, `${at}/index.js`].find((f) => files[f] !== undefined);
    if (file) return load(file);
    throw Object.assign(new Error(`Cannot find module ${name}`), { code: 'MODULE_NOT_FOUND' });
  };
  let result = 'it did not end';
  Promise.resolve()
    .then(() => make((name) => find(name, ''), given))
    .then(
      (made) => (result = `made ${encodeURIComponent(JSON.stringify(made))}`),
      (e) => (result = `failed ${encodeURIComponent(e.stack)}`),
    );
  // It is read when everything that was promised is done.
  return { toString: () => result };
}

// The whole tool in one file. Everything it can do is on, unless `options` say otherwise.
function insideWhole(tool, code, options) {
  globalThis.self = globalThis;
  globalThis.window = globalThis;
  try {
    (0, eval)(tool);
    return `made ${encodeURIComponent(globalThis.JavaScriptObfuscator.obfuscate(code, options).getObfuscatedCode())}`;
  } catch (e) {
    return `failed ${encodeURIComponent(e.stack)}`;
  }
}
const ALL = {
  compact: false,
  stringArray: true,
  stringArrayThreshold: 1,
  stringArrayEncoding: ['rc4', 'base64'],
  stringArrayCallsTransform: true,
  splitStrings: true,
  splitStringsChunkLength: 5,
  controlFlowFlattening: true,
  controlFlowFlatteningThreshold: 1,
  deadCodeInjection: true,
  deadCodeInjectionThreshold: 1,
  numbersToExpressions: true,
};
export function obfuscateWhole(file, code, { seed = 1, ...options } = {}) {
  const given = [fs.readFileSync(file, 'utf8'), code, { ...ALL, seed, ...options }];
  return runInside(`(${insideWhole})(${given.map((x) => JSON.stringify(x)).join()})`);
}

export function obfuscate(folder, code, { preset = 'low', seed = 1, ...more } = {}) {
  return runTool(folder, ['js-confuser', ...LIBRARIES], seed, CONFUSE, {
    tool: 'js-confuser',
    code,
    options: { target: 'browser', preset, ...more },
  }).code;
}

/** js-confuser-vm. The result begins with comments that name every instruction, as long as `minify` stays off. */
export function virtualize(folder, code, { seed = 1, ...options } = {}) {
  return runTool(folder, ['js-confuser-vm', ...LIBRARIES], seed, CONFUSE, {
    tool: 'js-confuser-vm',
    code,
    options: { target: 'browser', ...options },
  }).code;
}

/**
 * js-vm-guard, a stack machine: { code, bytecode, opcodes }. The bytecode is a list of [opcode, operands…], and
 * `opcodes` has the number of each name.
 */
export function guard(folder, code, { seed = 1, level = 3 } = {}) {
  const name = '@lxandr1/js-vm-guard';
  return runTool(folder, [name, ...LIBRARIES], seed, GUARD, { name, code, seed, level });
}

/** KrakVM, registers and a program decoded byte by byte: { code, config }. `config` has the opcodes and keys. */
export function krak(folder, code, { seed = 1, isObfuscated = true } = {}) {
  return runTool(folder, ['krakvm', 'acorn', 'astring', 'estraverse', 'uglify-js'], seed, KRAK, { code, isObfuscated });
}

// What each tool is asked for. These run inside the test program and see nothing of this file.
const CONFUSE = async (find, { tool, code, options }) => {
  const { obfuscate } = find(tool).default ?? find(tool);
  return { code: (await obfuscate(code, options)).code };
};
const GUARD = async (find, { name, code, seed, level }) => {
  const { main, parseCode, transform } = find(name);
  const { bytecode, opcodeMap } = transform(parseCode(code), level, seed);
  const files = find('fs');
  files.writeFileSync('in.js', code);
  process.argv = ['node', name, 'in.js', '-o', 'out.js', '--level', String(level), '--seed', String(seed)];
  process.exit = (why) => {
    throw new Error(`It ended with ${why}`);
  };
  await main();
  return { code: files.readFileSync('out.js'), bytecode, opcodes: opcodeMap };
};
const KRAK = (find, { code, isObfuscated }) => {
  const files = find('fs');
  files.writeFileSync('in.js', code);
  const { config } = find('krakvm').build('in.js', 'out.js', isObfuscated);
  return { code: files.readFileSync('out.js'), config };
};

function runTool(folder, packages, seed, make, given) {
  const about = [modulesOf(path.join(folder, 'node_modules'), packages), ABSENT, seed].map((x) => JSON.stringify(x));
  return JSON.parse(runInside(`(${inside})(${about.join()}, ${make}, ${JSON.stringify(given)})`));
}
function runInside(script) {
  const own = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-obfuscate-'));
  try {
    const file = path.join(own, 'script.js');
    fs.writeFileSync(file, script);
    const { file: program, args, cwd } = commandFor(file, [], MEGABYTES);
    const out = execFileSync(program, args, { cwd, maxBuffer: 2 ** 28, encoding: 'utf8' });
    const [, how, text] = /^result (made|failed) (.*?)\r?$/m.exec(out) ?? [];
    if (how !== 'made') throw new Error(text ? decodeURIComponent(text) : out.slice(0, 2000));
    return decodeURIComponent(text);
  } finally {
    fs.rmSync(own, { recursive: true });
  }
}

if (import.meta.main) {
  const [folder, from, to, ...how] = process.argv.slice(2);
  if (!to) throw new Error('node tools/obfuscate.js FOLDER SCRIPT.js OUT.js [low|medium|high] [seed]');
  const code = fs.readFileSync(from, 'utf8');
  const [preset, seed = 1] = how;
  const made = folder.endsWith('.js')
    ? obfuscateWhole(folder, code, { seed: Number(how[0] ?? 1), ...JSON.parse(how[1] ?? '{}') })
    : obfuscate(folder, code, { preset, seed: Number(seed) });
  fs.writeFileSync(to, made);
}
