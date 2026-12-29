// Makes the samples in bench/others: programs of ours, put into a VM by a tool of somebody else. The tools are not part
// of this repository; they run inside the V8 test program only (tools/obfuscate.js).
//
//   node tools/virtualize-samples.js js-confuser-vm|js-vm-guard|krakvm FOLDER_WITH_NODE_MODULES
import fs from 'node:fs';
import { guard, krak, virtualize } from './obfuscate.js';

const SEED = 1;
const PROGRAMS = {
  gcd: {
    code: 'function f(a, b) { while (b !== 0) { var t = a % b; a = b; b = t; } return a; }',
    names: ['a', 'b'],
    body: (out) => `while (b !== 0) { var t = a % b; a = b; b = t; } ${out} = a;`,
    inputs: [[1071, 462], [17, 5], [100, 75]], // prettier-ignore
  },
  fnv: {
    code: `function f(s) { var h = 0x811c9dc5; for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h >>> 0; }`,
    names: ['s'],
    // In simple statements, because the smaller tools know only a part of JavaScript.
    body: (out) => `var h = 0x811c9dc5; for (var i = 0; i < s.length; i++) { var c = s.charCodeAt(i); h = h ^ c;
      h = (h * 403 + (h << 24)) >>> 0; } ${out} = h >>> 0;`,
    inputs: [['hello'], ['c1'], ['a longer text']],
  },
  weigh: {
    code: `function weight(word) { var sum = 0; for (var i = 0; i < word.length; i++) {
      sum = (sum * 31 + word.charCodeAt(i)) % 65521; } return sum; }
      function f(words, limit) { var out = ''; var parts = words.split(','); for (var i = 0; i < parts.length; i++) {
      var one = weight(parts[i]); if (one > limit) { out += 'H'; } else if (one % 2 === 0) { out += 'e'; }
      else { out += one & 7; } } return out; }`,
    names: ['words', 'limit'],
    body: (out) => `var out = ''; var parts = words.split(','); for (var j = 0; j < parts.length; j++) {
      var word = parts[j]; var one = 0;
      for (var i = 0; i < word.length; i++) { one = (one * 31 + word.charCodeAt(i)) % 65521; } if (one > limit) { out = out + 'H'; } else { if (one % 2 === 0) { out = out + 'e'; }
      else { out = out + (one & 7); } } } ${out} = out;`,
    inputs: [
      ['Win32,1920 x 1080,de-DE,8', 30000],
      ['one,two,three', 0],
      ['Linux,800 x 600,fr,16,none', 90],
    ],
  },
};
const LIGHT = { randomizeOpcodes: true, shuffleOpcodes: true, encodeBytecode: true };
const MIDDLE = { ...LIGHT, macroOpcodes: true, specializedOpcodes: true, aliasedOpcodes: true, handlerTable: true };
const STRONG = {
  ...MIDDLE,
  concealConstants: true,
  stringConcealing: true,
  classObfuscation: true,
  selfModifying: true,
  dispatcher: true,
  controlFlowFlattening: true,
  antiInstrumentation: true,
};
const SETTINGS = { light: LIGHT, middle: MIDDLE, strong: STRONG };

// "// [27905, 5, 3, 4],    GET_PROP  reg[5] = reg[3][reg[4]]    1:91-1:99": one instruction, its number first.
const INSTRUCTION = /^\/\/ \[([^\]]+)\],\s+(\S+)\s*(.*?)\s*(?:\d+:\d+-\d+:\d+)?$/;

/** Takes the comments that give everything away out of the script: { code, instructions }. */
function apart(made) {
  const lines = made.split('\n');
  const end = lines.findIndex((line) => !line.startsWith('//'));
  const instructions = [];
  let at = 0;
  for (const line of lines.slice(0, end)) {
    const [, numbers, name, means] = INSTRUCTION.exec(line) ?? [];
    if (!numbers) continue;
    const [number, ...operands] = numbers.split(',').map(Number);
    instructions.push({ at, number, name, operands, means });
    at += operands.length + 1;
  }
  return { code: lines.slice(end).join('\n'), instructions };
}

// js-vm-guard has a list for each instruction, and its address is the place of that list.
function guarded(folder, whole, options) {
  const { code, bytecode, opcodes } = guard(folder, whole, { seed: SEED, ...options });
  const names = Object.fromEntries(Object.entries(opcodes).map(([name, number]) => [number, name]));
  const instructions = bytecode.map(([number, ...operands], at) => ({ at, number, name: names[number], operands }));
  return { code, instructions };
}

// KrakVM: every byte is mixed with a key that changes from byte to byte.
function kraked(folder, whole, options) {
  const { code, config } = krak(folder, whole, { seed: SEED, ...options });
  const [, packed] = /"([A-Za-z0-9+/=]{100,})"/.exec(code);
  let key = config.initialKey;
  const bytes = [...Buffer.from(packed, 'base64')].map((byte) => {
    const plain = (byte ^ key) & 255;
    key = (key * config.lcgMul + config.lcgInc) & 255;
    return plain;
  });
  const names = Object.fromEntries(Object.entries(config.opcodes).map(([name, number]) => [number, name]));
  const instructions = [];
  for (let at = 0; at < bytes.length;) {
    const start = at;
    const number = bytes[at++];
    const name = names[number];
    const word = () => bytes[at++] | (bytes[at++] << 8) | (bytes[at++] << 16) | (bytes[at++] << 24);
    const text = () => {
      const size = word();
      return String.fromCharCode(...bytes.slice(at, (at += size)));
    };
    const read = { BYTE: () => bytes[at++], INT: word, STRING: text };
    const operands = (config.argLayouts[name] ?? []).map(({ type }) => read[type]());
    if (name === 'STR') operands.push(text());
    if (!name || at > bytes.length) throw new Error(`No instruction at ${start}`);
    instructions.push({ at: start, number, name, operands });
  }
  // The head names the day it was made.
  return { code: code.replace(/^\/\/.*\n/gm, ''), instructions, size: bytes.length };
}

// With a global name for each argument and for the result. Both tools below run the code of a whole script.
const asScript = ({ body, names }, world) =>
  `${names.map((name, n) => `var ${name} = ${world}INPUT[${n}];`).join(' ')} ${body(`${world}OUTPUT`)}`;
const TOOLS = {
  'js-confuser-vm': {
    settings: SETTINGS,
    make: (folder, { code, inputs }, options) => {
      const call = `OUTPUT = f(${inputs[0].map((_, n) => `INPUT[${n}]`).join(', ')});`;
      return apart(virtualize(folder, `${code}\n${call}`, { seed: SEED, ...options }));
    },
    // The others are large.
    isKept: (name, strength) => strength !== 'strong' || name === 'gcd',
  },
  'js-vm-guard': {
    // Level 5 of version 1.0.16 makes scripts that never end.
    settings: { plain: { level: 3 }, packed: { level: 4 } },
    make: (folder, program, options) => guarded(folder, asScript(program, 'globalThis.'), options),
  },
  krakvm: {
    // Not with isObfuscated: Windows Defender takes those scripts for malware and removes them.
    settings: { plain: { isObfuscated: false } },
    make: (folder, program, options) => kraked(folder, asScript(program, 'window.'), options),
  },
};

const [tool, folder] = process.argv.slice(2);
if (!folder || !TOOLS[tool])
  throw new Error(`node tools/virtualize-samples.js ${Object.keys(TOOLS).join('|')} FOLDER_WITH_NODE_MODULES`);
const { settings, make, isKept = () => true } = TOOLS[tool];
const to = new URL(`../bench/others/${tool}/`, import.meta.url);
fs.mkdirSync(to, { recursive: true });
for (const [name, program] of Object.entries(PROGRAMS)) {
  for (const [strength, options] of Object.entries(settings)) {
    if (!isKept(name, strength)) continue;
    const made = make(folder, program, options);
    const about = { code: program.code, inputs: program.inputs, seed: SEED, options, size: made.size };
    fs.writeFileSync(new URL(`${name}.${strength}.js`, to), `${made.code}\n`);
    const rows = made.instructions.map((row) => `    ${JSON.stringify(row)}`).join(',\n');
    const head = JSON.stringify(about, null, 2).slice(0, -2);
    fs.writeFileSync(new URL(`${name}.${strength}.json`, to), `${head},\n  "instructions": [\n${rows}\n  ]\n}\n`);
    console.log(name, strength, made.code.length, made.instructions.length);
  }
}
