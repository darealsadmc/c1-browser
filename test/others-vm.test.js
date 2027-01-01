// VMs that others wrote, see bench/others/README.md. Nothing in the lifter knows about them.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { caseNamed } from '../bench/benchmark/cases.js';
import { traceOf } from '../src/step-traces.js';
import { programOf, Ref, vmOf } from './analysis.js';
import { run, skip } from './hook.js';

const folder = new URL('../bench/others/js-virtualizer/', import.meta.url);
const read = (name) => fs.readFileSync(new URL(name, folder), 'utf8');
const call = (args) => `f(${args.map((a) => JSON.stringify(a)).join()})`;

for (const name of ['fnv', 'gcd', 'branch']) {
  test(`every opcode of a VM made by js-virtualizer is explained: ${name}`, { skip }, async () => {
    const source = read(`${name}.js`);
    const { code, inputs } = JSON.parse(read(`${name}.json`));
    const { recording, result } = await run(`${source}\n${call(inputs[0])}`, true, null, ['--steps=all']);
    assert.equal(result, String(new Function(`${code}\nreturn ${call(inputs[0])}`)()));
    const vm = await vmOf(recording.records, { which: 1 });
    const { opcodes, explained: done, steps, stepsExplained } = vm.about.score;
    assert.deepEqual([done, stepsExplained], [opcodes, steps]);

    // The tool names its opcodes, so what we say can be checked against what they are.
    const names = /const opNames = \[([^\]]*)\]/.exec(source)[1].split(',').map((n) => n.trim().slice(1, -1)); // prettier-ignore
    const effects = new Map(vm.opcodes(1).map((o) => [names[o.opcode], o.does]));
    const list = String.raw`\w+\.registers`;
    const into = (does, length = 4) => `^${list}\\[\\w\\] = ${does}; -> pc\\+${length}$`;
    const entry = `${list}\\[\\w\\]`;
    const expected = {
      XOR: into(`${entry} \\^ ${entry}`),
      ADD: into(`${entry} \\+ ${entry}`),
      MODULO: into(`${entry} % ${entry}`),
      LESS_THAN: into(`${entry} < ${entry}`),
      GET_PROP: into(`${entry}\\[${entry}\\]`),
      INCREMENT: `^${entry} \\+= 1; -> pc\\+2$`,
      JUMP_UNCONDITIONAL: '^-> \\w$',
    };
    let checked = 0;
    for (const [opcode, pattern] of Object.entries(expected)) {
      if (!effects.has(opcode)) continue;
      checked++;
      assert.match(effects.get(opcode), new RegExp(pattern), opcode);
    }
    assert.ok(checked >= 2);
  });
}

// Inputs that were not recorded, after the one that was.
const PROGRAMS = {
  fnv: { recorded: ['hello'], others: [['c1'], ['a longer text, é'], ['zz']], has: [/\.charCodeAt\(/, /0x1000193/] },
  gcd: { recorded: [1071, 462], others: [[17, 5], [100, 75], [462, 1071], [8, 0]], has: [/ % /] },
  branch: { recorded: [[1, 3, 50, 7]], others: [[[11]], [[3, 3, 12, 0, -4]], [[10.5, 10]]], has: [/"big,"/, /"three,"/] },
}; // prettier-ignore

// `obfuscated`: the same VM after the tool's second stage, js-confuser: texts and names encoded, constants in a list,
// questions with only one answer, and variables renamed.
const FORMS = Object.entries(PROGRAMS).flatMap(([name, p]) => [{ name, file: name, ...p }, { name, file: `${name}.obfuscated`, ...p }]); // prettier-ignore

for (const { name, file, recorded, others, has } of FORMS) {
  test(`a function virtualized by js-virtualizer is decompiled: ${file}`, { skip }, async () => {
    const original = new Function(`${JSON.parse(read(`${name}.json`)).code}\nreturn f`)();
    const source = `${read(`${file}.js`)}\n${call(recorded)}`;
    const { recording } = await run(source, true, null, ['--steps=all']);
    const { code, params } = programOf(await vmOf(recording.records));
    // Nothing of the interpreter is left.
    assert.doesNotMatch(code, /stopped|registers|opcodes|\.has\(/, code);
    for (const pattern of has) assert.match(code, pattern);
    assert.ok(code.split('\n').length <= 20, code);

    const stopped = () => assert.fail('went somewhere new');
    const program = new Function('stopped', `return ${code}`)(stopped);
    // Which parameter is which: by the value it had in the recording. What is left is Math, which the VM is given.
    const order = params.map(({ value }) => {
      const isList = value instanceof Ref && value.what === 'Array';
      return isList ? 0 : recorded.findIndex((v) => Object.is(v, value));
    });
    for (const input of [recorded, ...others]) {
      const given = order.map((n) => (n < 0 ? Math : input[n]));
      assert.equal(program(...given), original(...input), `${JSON.stringify(input)}\n${code}`);
    }
  });
}

// Its handlers make closures: an object of a constructor, a function that stands for it, and the variables it captures
// in a loop over the operands.
for (const strength of ['light', 'middle'])
  test(`a program of functions that call each other: js-confuser-vm, ${strength}`, { skip }, async () => {
    const found = caseNamed(`confuser-vm-${strength}/weigh`);
    const [records] = await traceOf(found.script(found.seen));
    const vm = await vmOf(records);
    const { score } = vm.about;
    assert.deepEqual([score.explained, score.stepsExplained], [score.opcodes, score.steps]);
    const { code } = programOf(vm);
    assert.doesNotMatch(code, /unexplained\(/);
    const reading = vm.reading;
    assert.equal(reading.state, 'assumed', reading.why.join());
  });
