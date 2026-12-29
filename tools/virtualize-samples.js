// Makes bench/others/js-confuser-vm: programs of ours, put into a VM by js-confuser-vm. The tool is not part of this
// repository; it runs inside the V8 test program only (tools/obfuscate.js).
//
//   node tools/virtualize-samples.js FOLDER_WITH_NODE_MODULES
import fs from 'node:fs';
import { virtualize } from './obfuscate.js';

const SEED = 1;
const PROGRAMS = {
  gcd: {
    code: 'function f(a, b) { while (b !== 0) { var t = a % b; a = b; b = t; } return a; }',
    inputs: [[1071, 462], [17, 5], [100, 75]], // prettier-ignore
  },
  fnv: {
    code: `function f(s) { var h = 0x811c9dc5; for (var i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h >>> 0; }`,
    inputs: [['hello'], ['c1'], ['a longer text']],
  },
  weigh: {
    code: `function weight(word) { var sum = 0; for (var i = 0; i < word.length; i++) {
      sum = (sum * 31 + word.charCodeAt(i)) % 65521; } return sum; }
      function f(words, limit) { var out = ''; var parts = words.split(','); for (var i = 0; i < parts.length; i++) {
      var one = weight(parts[i]); if (one > limit) { out += 'H'; } else if (one % 2 === 0) { out += 'e'; }
      else { out += one & 7; } } return out; }`,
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

const [folder] = process.argv.slice(2);
if (!folder) throw new Error('node tools/virtualize-samples.js FOLDER_WITH_NODE_MODULES');
const to = new URL('../bench/others/js-confuser-vm/', import.meta.url);
for (const [name, { code, inputs }] of Object.entries(PROGRAMS)) {
  const whole = `${code}\nOUTPUT = f(${inputs[0].map((_, n) => `INPUT[${n}]`).join(', ')});`;
  for (const [strength, options] of Object.entries(SETTINGS)) {
    const made = apart(virtualize(folder, whole, { seed: SEED, ...options }));
    const about = { code, inputs, seed: SEED, options, instructions: made.instructions };
    fs.writeFileSync(new URL(`${name}.${strength}.js`, to), `${made.code}\n`);
    const rows = about.instructions.map((row) => `    ${JSON.stringify(row)}`).join(',\n');
    const head = JSON.stringify({ ...about, instructions: undefined }, null, 2).slice(0, -2);
    fs.writeFileSync(new URL(`${name}.${strength}.json`, to), `${head},\n  "instructions": [\n${rows}\n  ]\n}\n`);
    console.log(name, strength, made.code.length, made.instructions.length);
  }
}
