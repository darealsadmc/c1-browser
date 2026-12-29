// The ways of more inputs in one program: `vm` with more_ways, see src/more-ways.js.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { vmOpener } from '../src/vm-recording.js';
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
  const { code, params } = vm.code(1);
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
  assert.equal(wider.lifted.runs[0].gave, alone.lifted.runs[0].gave, 'run 1 is the recorded one');
  assert.match(wider.notes.join(), /ran again with \d+ other inputs?, .* Run 1 of \d+ is the recorded one/);
  assert.equal(alone.notes.length, 0);
});

test('it says why there are no more ways', { skip }, async (t) => {
  const straight = `(function (x) { const c = [1, 3, 2, 1, 4, 3, 1, 9, 4]; let p = 0, h = 7;
    while (true) switch (c[p++]) { case 1: h = Math.imul(h, 31) + c[p++] | 0; break; case 2: h ^= x; break;
      case 3: h = h * 3 | 0; break; case 4: return h; } })(9)`;
  const vm = await opened(t, straight, { ways: true });
  assert.deepEqual(vm.notes, ['No more ways: no other input led it anywhere else']);
  assert.equal(vm.lifted.runs.length, 1);
});
