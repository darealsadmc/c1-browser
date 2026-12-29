// Two hook test programs (scripts/build-v8-hook.js) on the same scripts: the same trace, and in which time?
// Run it after every change to engine/v8 that must not change what is written.
//   node scripts/compare-hooks.js <folder before> <folder after> [script.js ...]
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { caseNamed } from '../bench/benchmark/cases.js';
import { readRecording } from '../src/recording.js';

const ROUNDS = Number(process.env.C1_ROUNDS ?? 5);
const LIMIT = 60_000; // For one run
const [before, after, ...files] = process.argv.slice(2);
if (!after) throw new Error('compare-hooks.js <folder before> <folder after> [script.js ...]');

const vm = caseNamed('confuser-vm-strong/gcd');
const SCRIPTS = {
  'a VM of js-confuser': vm.script(vm.seen),
  'a plain VM loop': `(() => {
    const code = [1, 5, 2, 7, 3, 1, 4, 0], memory = { a: 1, b: 2 };
    const mix = (x) => (x * 31 + 7) & 65535;
    let at = 0, sum = 0;
    for (let i = 0; i < 200000; i++) {
      const op = code[at++ & 7];
      switch (op) {
        case 1: sum = (sum + memory.a) | 0; break;
        case 2: sum ^= memory.b << 3; break;
        case 3: sum = mix(sum); break;
        case 4: memory.a = sum & 255; break;
        default: sum = (sum >>> 1) + op;
      }
    }
    return sum;
  })()`,
  'code made with eval': `(() => {
    let sum = 0;
    for (let i = 0; i < 300; i++) {
      const made = eval('(function (x) { const y = x + ' + i + '; return y ^ (y >>> 3); })');
      const other = new Function('x', 'return [x, ' + (i % 7) + '].map((v) => v * 2)');
      for (let n = 0; n < 20; n++) sum = (sum + made(n) + other(n)[1]) | 0;
    }
    return sum;
  })()`,
  'functions that V8 moves': `(() => {
    let sum = 0;
    for (let i = 0; i < 20000; i++) {
      const f = [(x) => x + 1, (x) => x * 2, (x) => x ^ 3, (x) => x - 4][i % 4];
      sum = f(sum) % 1000 + new Array(200).fill(i).length;
    }
    return sum;
  })()`,
  'errors, generators and objects': `(() => {
    const seen = [];
    function* numbers() { try { for (let i = 0; ; i++) yield { i }; } finally { seen.push('end'); } }
    for (let round = 0; round < 500; round++) {
      for (const { i } of numbers()) if (i > 5) break;
      try { null.x; } catch (e) { seen.push(e.message.length); }
      class Point { #x = round; get x() { return this.#x; } }
      seen.push(new Point().x, 'text ' + round, round / 3, -0, NaN);
    }
    return seen.length;
  })()`,
};
for (const file of files) SCRIPTS[path.basename(file)] = fs.readFileSync(file, 'utf8');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-compare-'));
process.on('exit', () => fs.rmSync(dir, { recursive: true, force: true }));

function run(home, script, args) {
  const out = path.join(dir, 'o.c1rec');
  const began = performance.now();
  const all = [
    path.join(home, 'snapshot_blob.bin'),
    script,
    ...(args ? [`--trace=${out}`, '--max=900000000', ...args] : []),
  ];
  const { status, stdout, stderr } = spawnSync(path.join(home, 'run.exe'), all, {
    cwd: home,
    encoding: 'utf8',
    timeout: LIMIT,
  });
  const ms = performance.now() - began;
  if (status !== 0) throw new Error(`${home} ended with ${status}: ${stdout}${stderr}`);
  return { ms, said: stdout, file: args && fs.readFileSync(out) };
}
// Everything that was written, byte for byte. Only the name of the build may be new.
function hashOf({ said, file }) {
  const hash = createHash('sha256').update(said);
  for (const { kind, fields } of readRecording(file).records) {
    if (kind === 'Build' || kind === 77) continue;
    hash.update(`\n${kind}`);
    for (const [name, v] of Object.entries(fields))
      hash.update(` ${name}=`).update(v instanceof Uint8Array ? v : String(v));
  }
  return hash.digest('hex');
}

let differ = 0;
for (const [name, source] of Object.entries(SCRIPTS)) {
  const script = path.join(dir, 's.js');
  fs.writeFileSync(script, source);
  for (const args of [['--steps'], ['--steps=all'], ['--calls=all'], []]) {
    const best = { plain: Infinity, before: Infinity, after: Infinity };
    const last = {};
    for (let i = 0; i < ROUNDS; i++) {
      for (const [who, home, how] of [
        ['plain', before, null],
        ['before', before, args],
        ['after', after, args],
      ]) {
        last[who] = run(home, script, how);
        best[who] = Math.min(best[who], last[who].ms);
      }
    }
    const isSame = hashOf(last.before) === hashOf(last.after);
    if (!isSame) differ++;
    const times = Object.entries(best).map(([who, ms]) => `${who} ${Math.round(ms)} ms`);
    const size = (last.after.file.length / 1e6).toFixed(1);
    console.log(
      `${isSame ? 'same  ' : 'DIFFER'} ${name}, ${args[0] ?? 'reads and writes'}: ${times.join(', ')}, ${size} MB`,
    );
  }
}
console.log(differ ? `${differ} traces differ` : 'Every trace is the same');
process.exitCode = differ ? 1 : 0;
