// What breaks first when a VM gets larger: its program, its opcodes or the number of steps. docs/BENCHMARK.md explains
// the table.
//
//   node bench/benchmark/sizes.js [FORM or VALUE …]     such as `text`, `length=20000` or `together=large`
//     --json FILE, --against FILE                       as for bench/benchmark/index.js
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { endsEarly } from '../../src/call-trace.js';
import { traceOf } from '../../src/step-traces.js';
import { vmOpener } from '../../src/vm-recording.js';
import { scoreLayer, scoreProgram } from './analyse.js';
import { runChild, watchMemory } from './child.js';
import { changesSince } from './numbers.js';
import { FORMS, sizedVm } from './size-vm.js';

const AT_ONCE = 2;
const LIMITS = { seconds: 60, megabytes: 1200, ready: '"stage":"score"' };
const HELD = 1500; // Megabytes with everything outside of V8's heap
const INPUTS = [
  [5, 9],
  [-3, 70000],
  [123456789, 1],
];

const SMALL = { length: 1000, opcodes: 20, steps: 10_000 };
const SIZES = {
  small: {},
  'length=20000': { length: 20_000 },
  'length=300000': { length: 300_000 },
  'opcodes=100': { opcodes: 100 },
  'opcodes=250': { opcodes: 250 },
  'steps=1M': { steps: 1_000_000 },
  'steps=20M': { steps: 20_000_000 },
  'together=middle': { length: 20_000, opcodes: 100, steps: 1_000_000 },
  'together=large': { length: 300_000, opcodes: 250, steps: 20_000_000 },
};
export const sizeCases = Object.entries(SIZES).flatMap(([size, more]) =>
  FORMS.map((form) => ({ name: `${size}/${form}`, size, form, ...SMALL, ...more })),
);

// ---- In the child: one line of JSON after each stage, so the last one tells where it ended

async function measure(name) {
  watchMemory(HELD);
  const say = (about) => fs.writeSync(1, `${JSON.stringify(about)}\n`);
  const made = sizedVm(sizeCases.find((one) => one.name === name));
  const test = { ...made, seen: INPUTS[0], given: (args) => args };
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-size-'));
  const file = path.join(folder, 'script.js');
  const began = performance.now();
  const seconds = () => Number(((performance.now() - began) / 1000).toFixed(2));
  try {
    const source = made.script(INPUTS[0]);
    fs.writeFileSync(file, source);
    say({ stage: 'trace' });
    const [records] = await traceOf(source);
    const bytes = records.reduce((sum, r) => sum + (r.kind === 'Steps' ? r.fields.value.length : 0), 0);
    say({
      stage: 'lift',
      trace: Number((bytes / 1e6).toFixed(1)),
      isCut: Boolean(endsEarly(records)),
      seconds: seconds(),
    });
    const vm = await vmOpener(null)(file);
    say({ stage: 'code', seconds: seconds() });
    const code = vm.code(1);
    say({ stage: 'score', seconds: seconds(), megabytes: Math.round(process.resourceUsage().maxRSS / 1024) });
    say({ stage: 'done', layer: scoreLayer(made.layer, [INPUTS[0]], vm.lifted, code), program: scoreProgram(code, vm.lifted.globals, test, INPUTS) }); // prettier-ignore
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

// ---- In the parent

const STAGES = { trace: 'writing the trace', lift: 'finding and lifting', code: 'decompiling', score: 'scoring' };

/** What broke first, in the order in which an analysis goes. */
export function firstBreak({ failed, stage, isCut, layer, program }) {
  if (isCut) return 'trace size: it was cut short';
  if (failed === 'time' || /too long/.test(failed)) return `time: ${STAGES[stage]}`;
  if (failed === 'memory') return `memory: ${STAGES[stage]}`;
  if (failed) return `analysis: ${failed.replace(/^\w*Error: /, '')}`;
  if (layer.dispatcher !== 'right') return `analysis: dispatcher ${layer.dispatcher}`;
  if (layer.missed || layer.formulas.wrong) return `analysis: ${layer.missed} instructions not known, ${layer.formulas.wrong} wrong`; // prettier-ignore
  if (program.broken) return `analysis: ${program.broken} answers did not come, the program does not run`;
  if (program.wrong || program.unknown) return `analysis: answers ${program.wrong} wrong, ${program.unknown} not known`;
  return null;
}

async function run({ name }) {
  const { lines, failed } = await runChild([import.meta.filename, '--measure', name], LIMITS);
  return { name, failed, ...Object.assign({}, ...lines.map((line) => JSON.parse(line))) };
}

const WIDTHS = [24, 9, 7, 9, 12, 9, 7, 6];
const row = (cells) => cells.map((cell, n) => String(cell ?? '-').padEnd(WIDTHS[n] ?? 0)).join(' ').trimEnd(); // prettier-ignore

function print(result) {
  const { layer, program } = result;
  const known = layer && `${layer.ran - layer.missed}/${layer.ran}`;
  const answers =
    program && `${program.right}/${program.right + program.wrong + (program.broken ?? 0) + program.unknown}`;
  const cells = [result.name, result.trace, layer?.dispatcher, known, answers, result.seconds, result.megabytes, '']; // prettier-ignore
  console.log(`${row(cells)}  ${firstBreak(result) ?? 'nothing'}`);
}

function numbersOf(results) {
  const numbers = {};
  for (const result of results) {
    const put = (what, value) => (numbers[`size ${result.name} ${what}`] = value);
    put('failed', firstBreak(result) ? 1 : 0);
    put('answers right', result.program?.right ?? 0);
    put('answers wrong', result.program?.wrong ?? 0);
    put('formulas right', result.layer?.formulas.right ?? 0);
    put('formulas wrong', result.layer?.formulas.wrong ?? 0);
    if (result.stage !== 'done') continue;
    put('seconds', result.seconds);
    put('megabytes', result.megabytes);
  }
  return numbers;
}

async function runAll(cases) {
  const results = [];
  const waiting = [...cases];
  console.log(row(['VM', 'trace MB', 'dispatcher', 'known', 'answers', 's', 'MB', '']) + '  breaks first');
  const work = async () => {
    for (let one = waiting.shift(); one; one = waiting.shift()) {
      const result = await run(one);
      results.push(result);
      print(result);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  return results;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { json: { type: 'string' }, against: { type: 'string' }, measure: { type: 'string' } },
  });
  if (values.measure) return measure(values.measure);
  const cases = sizeCases.filter(
    ({ name, size, form }) => !positionals.length || positionals.some((word) => [name, size, form].includes(word)),
  );
  if (!cases.length) throw new Error(`Nothing is called ${positionals.join(' or ')}`);
  const numbers = numbersOf(await runAll(cases));
  if (values.json) fs.writeFileSync(values.json, `${JSON.stringify(numbers, null, 2)}\n`);
  if (!values.against) return;
  const { lines, worse } = changesSince(JSON.parse(fs.readFileSync(values.against, 'utf8')), numbers);
  console.log(`\n${lines.join('\n') || 'No number changed'}`);
  process.exitCode = worse ? 1 : 0;
}

if (import.meta.main) await main();
