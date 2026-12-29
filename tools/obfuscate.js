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

const HOME = process.env.C1_HOOK ?? 'C:/src/c1/hook-test';
const PACKAGES = `js-confuser @babel/code-frame @babel/generator @babel/helper-globals @babel/helper-string-parser
  @babel/helper-validator-identifier @babel/parser @babel/template @babel/traverse @babel/types
  @jridgewell/gen-mapping @jridgewell/resolve-uri @jridgewell/sourcemap-codec @jridgewell/trace-mapping debug ms
  js-tokens jsesc picocolors`.split(/\s+/);

// All modules of the packages: path -> text, and the file that each package begins with.
function modulesOf(folder) {
  const files = {};
  const mains = {};
  const pick = (x) => {
    if (typeof x === 'string' || !x) return x;
    if (Array.isArray(x)) return pick(x.find((y) => typeof y === 'object') ?? x[0]);
    return pick(x.require) ?? pick(x.default);
  };
  for (const name of PACKAGES) {
    for (const file of fs.readdirSync(path.join(folder, name), { recursive: true })) {
      const isModule = /\.(c?js|json)$/.test(file) && !/node_modules|\.min\./.test(file);
      const at = path.join(folder, name, file);
      if (isModule && fs.statSync(at).isFile())
        files[`${name}/${file.replaceAll('\\', '/')}`] = fs.readFileSync(at, 'utf8');
    }
    const about = JSON.parse(files[`${name}/package.json`]);
    mains[name] = path.posix.join(name, pick(about.exports?.['.']) ?? about.main ?? 'index.js');
  }
  return { files, mains };
}

// Runs inside the test program: the little of Node that the packages ask for, and a loader for their modules.
function inside({ files, mains }, seed, code, options) {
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
  globalThis.Buffer = { from: bytes };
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
    const begin = new Function('require', 'module', 'exports', files[file]);
    begin((name) => find(name, folder), module, module.exports);
    return module.exports;
  };
  const find = (name, folder) => {
    if (node[name]) return node[name];
    const at = name.startsWith('.') ? join(folder, name) : (mains[name] ?? name);
    const file = [at, `${at}.js`, `${at}.json`, `${at}/index.js`].find((f) => files[f] !== undefined);
    if (file) return load(file);
    throw Object.assign(new Error(`Cannot find module ${name}`), { code: 'MODULE_NOT_FOUND' });
  };
  let result = 'it did not end';
  Promise.resolve()
    .then(() => find('js-confuser', '').obfuscate(code, options))
    .then(
      (made) => (result = `made ${encodeURIComponent(made.code)}`),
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
  const modules = modulesOf(path.join(folder, 'node_modules'));
  const options = { target: 'browser', preset, ...more };
  return runInside(`(${inside})(${[modules, seed, code, options].map((x) => JSON.stringify(x)).join()})`);
}
function runInside(script) {
  const own = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-obfuscate-'));
  try {
    const file = path.join(own, 'script.js');
    fs.writeFileSync(file, script);
    const args = [path.join(HOME, 'snapshot_blob.bin'), file];
    const out = execFileSync(path.join(HOME, 'run.exe'), args, { cwd: HOME, maxBuffer: 2 ** 28, encoding: 'utf8' });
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
