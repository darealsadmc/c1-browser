// How well the analysis of VMs works, measured on VMs whose answers are known. docs/BENCHMARK.md says what is counted.
//
//   node bench/benchmark/index.js [PART or CASE …]   own, eval, forms, builds, random, others, known,
//                     blind; without one all
//     check             the quick cases against kept.json: what must never fall, in less than a minute
//     --json FILE       writes the numbers down
//     --against FILE    says which numbers got better or worse since that file, and ends with 1 if one got worse
//     --export FOLDER   writes the scripts and their known answers, to measure another tool with them
//     --wrong           shows examples of wrong answers
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { MOST_SECONDS, nothing, scoreFresh } from './analyse.js';
import { caseNamed, CASES, QUICK, UNSOLVED } from './cases.js';
import { runChild } from './child.js';
import { exportCases } from './export.js';
import { ANSWERS, brokenPrograms, changesSince, numbersOf, wrongWithoutDoubt } from './numbers.js';

const AT_ONCE = 2;
const PATIENCE = 5 * MOST_SECONDS; // On the clock. A case ends itself when it has computed for MOST_SECONDS
const MEMORY = 1200; // Megabytes for one analysis
const analyser = path.join(import.meta.dirname, 'analyse.js');

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    json: { type: 'string' },
    against: { type: 'string' },
    export: { type: 'string' },
    wrong: { type: 'boolean' },
  },
});

const KEPT = path.join(import.meta.dirname, 'kept.json');
const isCheck = positionals[0] === 'check';
const isAsked = ({ name, part }) =>
  !positionals.length || positionals.some((word) => word === part || word === name || name.startsWith(`${word}/`));

async function analyse({ name, part, level }) {
  const { lines, failed } = await runChild([analyser, name], { seconds: PATIENCE, megabytes: MEMORY });
  if (!failed) return JSON.parse(lines.at(-1));
  // What failed counts as not known, so that the totals do not get better by it.
  const test = caseNamed(name);
  const { layers, inputs } = test;
  const fresh = layers.length ? scoreFresh(null, null, test, layers.at(-1)) : undefined;
  const program = { right: 0, wrong: 0, broken: 0, unknown: inputs.length, examples: [] };
  return {
    name,
    part,
    level,
    failed: { time: `stopped after ${MOST_SECONDS} s`, memory: `more than ${MEMORY} MB` }[failed] ?? failed,
    layers: layers.map((layer) => nothing(layer, inputs.map(test.given))),
    program,
    fresh,
  };
}

const COLUMNS = [
  ['VM', 28],
  ['layer', 5],
  ['dispatcher', 10],
  ['program', 11],
  ['right', 6],
  ['partly', 6],
  ['wrong', 5],
  ['unknown (ran)', 13],
  ['not comp.', 9],
  ['decompiled', 33],
  ['new inputs: on known ways', 36],
  ['on others', 33],
  ['stay with 1/2/5 rec.', 20],
  ['s', 6],
  ['MB', 5],
];
const line = (cells) =>
  cells
    .map((cell, n) => String(cell ?? '').padEnd(COLUMNS[n][1]))
    .join(' ')
    .trimEnd();

const verdicts = ({ right, wrong, broken, unknown }) => `${right} right ${wrong} wrong ${broken} fail ${unknown} ?`;
// Inputs that nobody recorded, apart by whether they stay on ways that the one recording took.
function freshCells(fresh) {
  if (!fresh) return ['-', '-', '-'];
  const { stay, inputs } = fresh;
  return [verdicts(fresh.on), verdicts(fresh.off), `${stay[1]}/${stay[2]}/${stay[5]} of ${inputs}`];
}

function print(result) {
  if (result.failed) {
    const sizes = result.layers.map(({ instructions }) => `0/${instructions}`).join(' and ');
    console.log(`${line([result.name, 1, 'none', sizes])}  failed: ${result.failed}`);
    return;
  }
  const { program } = result;
  const answers = verdicts(program);
  const last = Math.max(1, result.layers.length) - 1;
  for (let n = 0; n <= last; n++) {
    const layer = result.layers[n];
    const scored = layer
      ? [
          layer.dispatcher,
          `${layer.found}/${layer.instructions}${layer.elsewhere ? ` +${layer.elsewhere}` : ''}`,
          layer.formulas.right,
          layer.formulas.partly,
          layer.formulas.wrong,
          `${layer.formulas.unknown} (${layer.missed})`,
          layer.formulas['not compared'],
        ]
      : ['-', '-', '-', '-', '-', '-', '-'];
    const end = n === last ? [answers, ...freshCells(result.fresh), result.seconds, result.megabytes] : [];
    console.log(line([n ? '' : result.name, n + 1, ...scored, ...end]));
  }
  for (const problem of result.problems) console.log(`    ${problem}`);
  if (!values.wrong) return;
  if ([program, result.fresh?.on, result.fresh?.off].some((score) => score?.wrong || score?.broken)) {
    for (const what of result.assumed) console.log(`    assumed: ${what}`);
  }
  for (const layer of result.layers)
    for (const one of layer.examples) console.log('   ', JSON.stringify(one).slice(0, 400));
  for (const one of program.examples) console.log('   ', JSON.stringify(one).slice(0, 300));
}

const inWords = ([right, wrong, broken, unknown]) =>
  `${right} right, ${wrong} wrong, ${broken} do not run, ${unknown} not known`;

function printTotals(results) {
  const all = numbersOf(results);
  const sum = (part, name) =>
    Object.entries(all)
      .filter(([key]) => key.startsWith(`${part} `) && key.endsWith(` ${name}`))
      .reduce((total, [, value]) => total + value, 0);
  console.log();
  for (const part of [...new Set(results.map((result) => result.part))]) {
    const [instructions, right, partly, wrong] = ['instructions', 'formulas right', 'formulas partly', 'formulas wrong'].map((name) => sum(part, name)); // prettier-ignore
    const share = (n) => `${((100 * n) / instructions).toFixed(1)}%`;
    const programs = inWords(ANSWERS.map((verdict) => sum(part, `answers ${verdict}`)));
    console.log(
      `${part}: ${instructions} instructions, formulas ${share(right)} right, ${share(partly)} partly, ${share(wrong)} wrong; answers of decompiled programs: ${programs}`,
    );
    const inputs = sum(part, 'fresh inputs');
    if (!inputs) continue;
    const of = (where) => inWords(ANSWERS.map((verdict) => sum(part, `fresh ${where} ${verdict}`)));
    const stay = [1, 2, 5].map((count) => `${((100 * sum(part, `fresh stay${count}`)) / inputs).toFixed(0)}%`);
    console.log(
      `  ${inputs} new inputs: on known ways ${of('on')}; on others ${of('off')}; ${stay.join(', ')} stay on known ways with 1, 2, 5 recordings`,
    );
  }
}

// Both have to be 0. As long as one is not, every run says so and names where. Gives whether one is new.
function printFaults(what, { total, cases }) {
  console.log(`\n${what}, over all cases: ${total}${total ? ', and it has to be 0' : ''}`);
  for (const { name, count, known, ran } of cases) {
    const since = count > known ? `NEW, it was ${known}` : 'known';
    console.log(`  ${name.padEnd(28)} ${String(count).padEnd(4)} ${since}${ran ? '' : ', not run now'}`);
  }
  return cases.some(({ count, known }) => count > known);
}

async function runAll(cases) {
  const results = [];
  const waiting = [...cases.entries()];
  const finished = new Map();
  let shown = 0;
  console.log(line(COLUMNS.map(([name]) => name)));
  const work = async () => {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      const [n, one] = next;
      finished.set(n, await analyse(one));
      // Printed in the order of the list, as soon as all before it are there.
      for (; finished.has(shown); shown++) {
        results.push(finished.get(shown));
        print(finished.get(shown));
      }
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  return results;
}

const cases = CASES.filter(isCheck ? ({ name }) => [...QUICK, ...UNSOLVED].includes(name) : isAsked);
if (!cases.length) throw new Error(`Nothing is called ${positionals.join(' or ')}`);
if (values.export) exportCases(cases, values.export);
else {
  const results = await runAll(cases);
  printTotals(results);
  const numbers = numbersOf(results);
  if (values.json) fs.writeFileSync(values.json, `${JSON.stringify(numbers, null, 2)}\n`);
  const against = values.against ?? (isCheck && KEPT);
  if (against) {
    // A busy computer is slow without anybody's mistake, so the check does not judge time and memory.
    const before = JSON.parse(fs.readFileSync(against, 'utf8'));
    const { lines, worse: isLower } = changesSince(before, numbers, { isTimed: !isCheck });
    console.log(`\n${lines.join('\n') || 'No number changed'}`);
    const worse = printFaults('Wrong without doubt', wrongWithoutDoubt(before, numbers)) || isLower;
    // Deceives nobody, and what was right before and fails now is a number that fell.
    printFaults('Does not run', brokenPrograms(before, numbers));
    if (isCheck) console.log(worse ? 'A number fell.' : 'Nothing fell.');
    process.exitCode = worse ? 1 : 0;
  }
}
