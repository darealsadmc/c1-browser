// What the analysis says about recordings of real pages, held against what it said before. Nobody knows the right
// answers there, so a number that changed is a question and no proof: is it a repair or a mistake?
//
//   node bench/benchmark/saved.js [options] NAME …
//     NAME              what `c1 vm` takes: a trace with every step (c1 vm SESSION:SCRIPT --keep FILE), SESSION:SCRIPT,
//                       which is replayed in the browser, or a script. A folder stands for all traces in it
//     --json FILE       writes the numbers down. They name recordings, so the file belongs into data/, which is private
//     --against FILE    says which numbers got better or worse since that file, and ends with 1 if one got worse
//     --data FOLDER     where the sessions are, data/ without it
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { Store } from '../../src/store.js';
import { vmOpener } from '../../src/vm-recording.js';
import { runChild, watchMemory } from './child.js';
import { solved } from './inside.js';
import { changesSince, numbersOf } from './numbers.js';
import { saysOf, valuesOf } from './says.js';

const PART = 'saved';
const LIMITS = { seconds: 300, megabytes: 1200, held: 1500 };
const DATA = path.join(import.meta.dirname, '../../data');

/** A folder as the traces in it, everything else as it is. Two recordings of one name would be one in the numbers. */
export function namesOf(asked) {
  const all = asked.flatMap((name) => {
    if (!fs.existsSync(name) || !fs.statSync(name).isDirectory()) return [name];
    const inside = fs.readdirSync(name).filter((n) => n.endsWith('.c1rec'));
    return inside.sort().map((n) => path.join(name, n));
  });
  const twice = Map.groupBy(all, keyOf).entries().find(([, list]) => list.length > 1); // prettier-ignore
  if (twice) throw new Error(`${twice[1].join(' and ')} have the same name`);
  return all;
}
const keyOf = (name) => path.basename(name).replaceAll(/\s/g, '_');
// The same program gives the same number, so a change is seen that no count shows.
const digestOf = (text) => Number.parseInt(crypto.createHash('md5').update(text).digest('hex').slice(0, 12), 16);

/** One recording in this process: what numbersOf() takes. */
export async function readSaved(name, store = { dir: DATA }) {
  const start = performance.now();
  const open = vmOpener(store);
  const vm = await open(name);
  const made = solved(vm);
  const result = {
    name: keyOf(name),
    part: PART,
    says: [saysOf(vm, made)],
    values: valuesOf(vm.records),
    lines: made.code.split('\n').length,
    code: digestOf(made.code),
  };
  result.seconds = Number(((performance.now() - start) / 1000).toFixed(2));
  result.megabytes = Math.round(process.resourceUsage().maxRSS / 1024);
  return result;
}

async function measured(name, data) {
  const { lines, failed } = await runChild(
    [import.meta.filename, '--one', name, ...(data ? ['--data', data] : [])],
    LIMITS,
  );
  return failed ? { name: keyOf(name), part: PART, failed } : JSON.parse(lines.at(-1));
}

const COLUMNS = [['recording', 34], ['state', 8], ['steps explained', 17], ['opcodes', 9], ['instructions', 12], ['tried', 9], ['assumed', 7], ['odd', 9], ['s', 7], ['MB', 5]]; // prettier-ignore
const line = (cells) => cells.map((cell, n) => String(cell).padEnd(COLUMNS[n][1])).join(' ').trimEnd(); // prettier-ignore
function lineOf({ name, failed, says, values, seconds, megabytes }) {
  if (failed) return `${line([name])} failed: ${failed}`;
  const [{ word, steps, explained, opcodes, known, instructions, tried, same, assumed }] = says;
  const odd = `${values.odd}/${values.compared}`;
  return line([name, word, `${explained}/${steps}`, `${known}/${opcodes}`, instructions, `${same}/${tried}`, assumed, odd, seconds, megabytes]); // prettier-ignore
}

const UNSEEN =
  'odd: only values and jumps that the trace holds. A wrong calculation that shows in none of them is not seen.';
const casesOf = (numbers) => new Set(Object.keys(numbers).map((key) => key.split(' ')[1]));
/** { lines, worse }, with the recordings of `before` that were not read now. */
export function heldAgainst(before, now) {
  const { lines, worse } = changesSince(before, now, { isTimed: false });
  const left = casesOf(before).difference(casesOf(now));
  return { lines: [...lines, ...[...left].map((name) => `not run  ${name}`)], worse };
}

async function main() {
  const text = { type: 'string' };
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { json: text, against: text, data: text, one: text },
  });
  if (values.one) {
    watchMemory(LIMITS.held, LIMITS.seconds);
    const data = values.data ?? DATA;
    // A trace is a file, and nothing has to be made in the folder of the sessions for it.
    const store = /^\d+:\d+/.test(values.one) ? new Store(data) : { dir: data };
    console.log(JSON.stringify(await readSaved(values.one, store)));
    return;
  }
  const names = namesOf(positionals);
  if (!names.length) throw new Error('Give a trace, a folder of traces, SESSION:SCRIPT or a script');
  const results = [];
  console.log(line(COLUMNS.map(([name]) => name)));
  for (const name of names) {
    results.push(await measured(name, values.data));
    console.log(lineOf(results.at(-1)));
  }
  console.log(UNSEEN);
  const numbers = numbersOf(results);
  if (values.against) {
    const { lines, worse } = heldAgainst(JSON.parse(fs.readFileSync(values.against, 'utf8')), numbers);
    console.log(`\n${lines.join('\n') || 'No number changed'}`);
    console.log(worse ? 'A number fell.' : 'Nothing fell.');
    process.exitCode = worse ? 1 : 0;
  }
  if (values.json) fs.writeFileSync(values.json, `${JSON.stringify(numbers, null, 2)}\n`);
}
if (process.argv[1] && import.meta.filename === path.resolve(process.argv[1])) await main();
