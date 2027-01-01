// The ways of more inputs in one program: `vm` with more_ways, see core/src/trial/more_ways.rs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { vmOpener } from '../src/vm-recording.js';
import { programOf } from './analysis.js';
import { skip } from './hook.js';

const FUNCTION = `function f(x) {
  const c = [1, 3, 5, 100, 12, 2, 3, 6, 5, 7, 12, 7, 6, 4];
  const regs = [x];
  let p = 0, h = 7, n = 0;
  while (true) switch (c[p++]) {
    case 1: h = Math.imul(h, 31) + c[p++] | 0; break;
    case 2: h = h ^ regs[0]; break;
    case 3: n++; h = h * 3 | 0; break;
    case 5: { const k = c[p++], t = c[p++]; if (regs[0] > k) p = t; break; }
    case 4: return h;
    case 6: h = h + 1 | 0; if (n < 3) p = 1; break;
    case 7: h = h * 7 | 0; break;
  }
}`;
async function opened(t, script, how) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-ways-'));
  t.after(() => fs.rmSync(folder, { recursive: true }));
  const file = path.join(folder, 'script.js');
  fs.writeFileSync(file, script);
  return vmOpener(null)(file, how);
}
function saysOf(vm, seen, x) {
  const { code, params } = programOf(vm);
  const stop = () => {
    throw new Error('stopped');
  };
  const program = new Function('stopped', `return ${code}`)(stop); // Made of our own script above
  const real = new Function(`${FUNCTION}\nreturn f`)();
  try {
    return program(...params.map(({ value }) => (value === seen ? x : value))) === real(x) ? 'right' : 'wrong';
  } catch {
    return 'stopped';
  }
}
const INPUTS = [9, 8, 7, 0, -4, -1000, 100, 101, 5000];

// An address that no step reached is in the program all the same if its opcode ran elsewhere. The one of 7 never did.
test('the program gets the ways of inputs that stopped in the trial', { skip }, async (t) => {
  const script = `${FUNCTION}\nf(9)`;
  const [alone, wider] = [await opened(t, script), await opened(t, script, { ways: true })];
  assert.ok(INPUTS.some((x) => saysOf(alone, 9, x) === 'stopped'));
  assert.deepEqual(new Set(INPUTS.map((x) => saysOf(wider, 9, x))), new Set(['right']), wider.code(1).code);
  assert.equal(wider.reading.state, 'checked');
  assert.equal(wider.reading.trial.left, 0);
  assert.equal(wider.about.runs[0].gave, alone.about.runs[0].gave, 'run 1 is the recorded one');
  assert.match(wider.notes.join(), /ran again with \d+ other inputs?, .* Run 1 of \d+ is the recorded one/);
  assert.equal(alone.notes.length, 0);
});

test('it says why there are no more ways', { skip }, async (t) => {
  const straight = `(function (x) { const c = [1, 3, 2, 1, 4, 3, 1, 9, 4]; let p = 0, h = 7;
    while (true) switch (c[p++]) { case 1: h = Math.imul(h, 31) + c[p++] | 0; break; case 2: h ^= x; break;
      case 3: h = h * 3 | 0; break; case 4: return h; } })(9)`;
  const vm = await opened(t, straight, { ways: true });
  assert.deepEqual(vm.notes, ['No more ways: no other input led it anywhere else']);
  assert.equal(vm.runs, 1);
});

// C1 puts a frame around the runs. Nothing of it may stand in the program or in what is said about it.
const isOurs = /gave|c1|stopped\("(?!never)/;
test('the program of several runs holds nothing but the VM', { skip }, async (t) => {
  for (const [name, script] of Object.entries({
    'called once': `${FUNCTION}\nf(9)`,
    'called for the second time': `${FUNCTION}\n[1].map(() => 0); f(9)`,
    'in a function': `(function () { ${FUNCTION}\nreturn f(9); })()`,
  })) {
    const [alone, wider] = [await opened(t, script), await opened(t, script, { ways: true })];
    const { code, params } = programOf(wider);
    assert.deepEqual(
      params.map((p) => p.value),
      programOf(alone).params.map((p) => p.value),
      `${name}:\n${code}`,
    );
    assert.doesNotMatch(code, isOurs, name);
    assert.ok(code.split('\n').length < alone.code(1).code.split('\n').length + 12, `${name}:\n${code}`);
    assert.doesNotMatch(wider.reading.why.join(), /something else in the end/, name);
    assert.deepEqual(new Set(INPUTS.map((x) => saysOf(wider, 9, x))), new Set(['right']), code);
  }
});

test('each run is held against what the script gave for its own input', { skip }, async (t) => {
  // For 9 the script does not give what its VM gave.
  const wider = await opened(t, `${FUNCTION}\n'the answer ' + f(9)`, { ways: true });
  assert.ok(wider.runs > 1);
  assert.match(wider.reading.why.join(), /something else in the end/);
  const all = wider.about.runs.map((run) => run.gave);
  assert.equal(new Set(all).size, all.length, 'every run has its own result');
});

test('a list that comes in is changed for each run', { skip }, async (t) => {
  const script = `${FUNCTION.replace('function f(x)', 'function f(list)').replace('[x]', '[list[1]]')}\nf([4, 9])`;
  const [alone, wider] = [await opened(t, script), await opened(t, script, { ways: true })];
  assert.match(wider.notes.join(), /ran again with \d+ other inputs?/);
  const { code, params } = programOf(wider);
  assert.doesNotMatch(code, isOurs);
  assert.equal(params.length, programOf(alone).params.length, code);
  assert.deepEqual(new Set(INPUTS.map((x) => saysOf(wider, 9, x))), new Set(['right']), code);
});
