// The opcode table of VMs that others wrote, held against what their tools call each opcode. Nothing in the table knows
// these names.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { caseNamed } from '../bench/benchmark/cases.js';
import { vmOpener } from '../src/vm-recording.js';
import { skip } from './hook.js';
import { folderOf } from './vm-loop.js';

const SIGNS = { ADD: '+', SUB: '-', MUL: '*', DIV: '/', MOD: '%', LT: '<', GT: '>', LTE: '<=', GTE: '>=', EQ: '===', NEQ: '===', SHL: '<<', SHR: '>>', USHR: '>>>', BXOR: '^', BAND: '&', BOR: '|', BIT_XOR: '^', BIT_AND: '&' }; // prettier-ignore
// Two values of the program with the sign between them: `s_[…] % s_[…]`, `s_[…] %= s_[…]`, `regs[…] % regs[…]`.
const isBetween = (sign) => {
  const plain = sign.replace(/[-+*/^|]/g, '\\$&');
  return new RegExp(`\\] ${plain}=? (s_|f7\\.r3|f7\\.<this>\\._regs)\\[`);
};
const DOES = {
  ...Object.fromEntries(Object.entries(SIGNS).map(([name, sign]) => [name, isBetween(sign)])),
  LOAD_CONST: /\.constants\[|\] = a;|\.push\(a\)/,
  LOAD_GLOBAL: /(= |push\()[^=;]*(globals\[|mem\d*\[a\])/,
  STORE_GLOBAL: /globals\[[^=]*\] = /,
  GET_PROP: /\]\[[^=;]*\];/,
  JUMP: /-> (a|\d+)$/,
  HALT: /return/,
};
const baseOf = (name) => name.replace(/^ALIAS_|(_\d+)+$/g, '');

test('every opcode of others is read, and does what its tool calls it', { skip }, async (t) => {
  for (const name of ['guard-plain/weigh', 'guard-packed/fnv', 'confuser-vm-light/weigh', 'confuser-vm-middle/gcd']) {
    const { script, seen } = caseNamed(name);
    const dir = folderOf(t);
    fs.writeFileSync(path.join(dir, 'vm.js'), script(seen));
    const vm = await vmOpener({ dir })(path.join(dir, 'vm.js'));
    const rows = vm.opcodes(1);
    assert.deepEqual(
      rows.filter((r) => !r.isRead).map((r) => `${r.opcode}: ${r.open}`),
      [],
      name,
    );
    const [, tool, strength, program] = /^(guard|confuser-vm)-(\w+)\/(\w+)$/.exec(name);
    const file = `../bench/others/js-${tool === 'guard' ? 'vm-guard' : tool}/${program}.${strength}.json`;
    const { instructions } = JSON.parse(fs.readFileSync(new URL(file, import.meta.url), 'utf8'));
    const called = new Map(instructions.map((i) => [String(i.number), i.name]));
    let checked = 0;
    for (const { opcode, does } of rows) {
      const own = called.get(String(opcode));
      assert.ok(own, `${name}: ${opcode} is no opcode of the tool`);
      for (const one of own
        .split(',')
        .map(baseOf)
        .filter((x) => DOES[x])) {
        assert.match(does, DOES[one], `${name}: ${opcode} is ${own}`);
        checked++;
      }
    }
    assert.ok(checked >= rows.length / 2, `${name}: only ${checked} of ${rows.length} were compared`);
  }
});
