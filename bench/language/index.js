// The map of the language: what C1 understands of all that a VM can be built from, for the build that is here.
//
//   node bench/language/index.js [NAME …]    marks for these names or beginnings of names, without one for all
//     --keep     writes kept.json and the table of docs/BENCHMARK.md
//     --check    ends with 1 when a mark is lower than in kept.json
//
// A mark says where it was seen. So far there is one place, the interpreter: a trace of steps comes from nowhere else.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import * as build from './build.js';
import { BYTECODES, IN_MODULES } from './bytecodes.js';
import { FUNCTIONS } from './functions.js';
import { bytecodesOf, MARKS, measure } from './measure.js';

const KEPT = path.join(import.meta.dirname, 'kept.json');
const DOCS = path.join(import.meta.dirname, '../../docs/BENCHMARK.md');
const [BEGIN, END] = ['<!-- map of the language -->', '<!-- end of the map -->'];
const FLAGS = '--no-sparkplug --no-maglev --no-turbofan --no-flush-bytecode --no-enable-lazy-source-positions';
const NOT_TRIED = 'not tried';
const ALL_MARKS = [...MARKS, NOT_TRIED];
const PLACES = [
  'interpreter',
  'optimised',
  'after a deopt',
  'inside a builtin',
  'WASM bridge',
  'browser API',
  'worker',
];

export const operationsOf = (list) => list.map(([of, code, ...inputs]) => ({ of, code, inputs }));

const worst = (marks) => marks.reduce((a, b) => (MARKS.indexOf(b.mark) > MARKS.indexOf(a.mark) ? b : a));

// An example can be there for several names, and a name can have several examples. With `ranIn` it counts only for
// names that ran in it. What ran beside them, as every code has it, is known if one of these programs is exact.
async function marksFor(list, namesIn, isAsked, ranIn) {
  const operations = operationsOf(list)
    .map((one) => ({ ...one, names: namesIn(one.of) }))
    .filter(({ names }) => names.some(isAsked))
    .map((one, n) => ({ ...one, of: `${n}` }));
  const marks = await measure(operations);
  const [byName, beside] = [new Map(), new Map()];
  for (const { of, names } of operations) {
    const ran = await ranIn?.(operations[of]);
    for (const name of names) {
      if (ran && !ran.has(name)) console.log(`${name} does not run in its example ${operations[of].code}`);
      else byName.set(name, [...(byName.get(name) ?? []), marks.get(of)]);
    }
    if (marks.get(of).mark === MARKS[0]) for (const name of ran ?? []) beside.set(name, [marks.get(of)]);
  }
  return new Map([...beside, ...byName].map(([name, some]) => [name, worst(some)]));
}

// Whether the Node that runs this has a function of the build. The decompiled program runs in it.
function isInNode(name) {
  const [first, ...rest] = name.replace(/^[gs]et /, '').split(/\.(?!\w*\])|(?=\[)/);
  let holder = Object.getOwnPropertyDescriptor(globalThis, first)?.value;
  for (const part of rest) {
    const key = part.startsWith('[Symbol.') ? Symbol[part.slice(8, -1)] : part;
    const found = holder && Object.getOwnPropertyDescriptor(holder, key);
    if (!found) return false;
    holder = found.value ?? found.get ?? found.set;
  }
  return holder !== undefined;
}
const reasonFor = (name, kind) => {
  if (kind === 'bytecodes') return /ModuleVariable$/.test(name) ? 'this V8 test program runs no module' : undefined;
  return isInNode(name) ? undefined : `Node ${process.versions.node} does not have it, and the decompiled program runs there`; // prettier-ignore
};

const groupOf = (name) => name.replace(/^[gs]et /, '').split(/[.[]/)[0];

function tableOf({ build: about, bytecodes, functions, why }) {
  const row = (name, marks) => {
    const count = (mark) => marks.filter((one) => one === mark).length;
    return `| ${name} | ${marks.length} | ${ALL_MARKS.map(count).join(' | ')} |`;
  };
  const groups = Object.entries(Object.groupBy(Object.keys(functions), groupOf));
  const isTried = ([, names]) => names.some((name) => functions[name] !== NOT_TRIED);
  const rest = groups.filter((group) => !isTried(group)).flatMap(([, names]) => names);
  const { chromium, brave, v8, commit } = about;
  const written = Object.keys(bytecodes).filter(build.isReachable);
  const apart = Object.keys(bytecodes).length - written.length;
  const off = build.experiments();
  const reachable = written.filter((name) => !off.has(name));
  const untried = Object.entries({ ...bytecodes, ...functions }).filter(
    ([name, mark]) => mark === NOT_TRIED && why[name],
  );
  const reasons = Object.entries(Object.groupBy(untried, ([name]) => why[name]));
  return [
    `Chromium ${chromium}, Brave ${brave}, V8 ${v8}, C1 ${commit}, V8 flags \`${FLAGS}\`.`,
    `Seen in: ${PLACES[0]}. Nothing is known yet for: ${PLACES.slice(1).join(', ')}.`,
    `Not in the table: ${apart} bytecodes that are prefixes, breakpoints or faults, which no code of a page is made of.`,
    `Nor these, which belong to experiments of V8 that are off: ${[...off].join(', ')}.`,
    ...reasons.map(([reason, names]) => `Not tried, because ${reason}: ${names.map(([name]) => name).join(', ')}.`),
    '',
    `| In the ${PLACES[0]} | There | ${ALL_MARKS.map((mark) => mark[0].toUpperCase() + mark.slice(1)).join(' | ')} |`,
    `|---|---|${ALL_MARKS.map(() => '---|').join('')}`,
    row('Bytecodes that code of a page can reach', reachable.map((name) => bytecodes[name])), // prettier-ignore
    row('Functions', Object.values(functions)),
    ...groups.filter(isTried).map(([group, names]) => row(`${group}`, names.map((name) => functions[name]))), // prettier-ignore
    row('all other functions', rest.map((name) => functions[name])), // prettier-ignore
  ].join('\n');
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { keep: { type: 'boolean' }, check: { type: 'boolean' } },
});
if (!build.isHere) throw new Error('The build and its V8 test program are not here');
const [module] = operationsOf(IN_MODULES);
const runsModules = await bytecodesOf(module).then(
  () => true,
  () => false,
);
const isAsked = (name) => !positionals.length || positionals.some((one) => name.startsWith(one));
const commit = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim();
const found = { build: { ...build.versions(), flags: FLAGS, commit }, place: PLACES[0], why: {} };
for (const [kind, names, list, namesIn, ranIn] of [
  [
    'bytecodes',
    build.bytecodes(),
    runsModules ? [...BYTECODES, ...IN_MODULES] : BYTECODES,
    (of) => of.split(' '),
    bytecodesOf,
  ],
  ['functions', build.functions(), FUNCTIONS, (of) => [of]],
]) {
  const marks = await marksFor(list, namesIn, isAsked, ranIn);
  const unknown = [...marks.keys()].filter((name) => !names.includes(name));
  if (unknown.length) console.log(`examples for ${kind} that this build does not have: ${unknown.join(', ')}`);
  const asked = names.filter(isAsked);
  found[kind] = Object.fromEntries(asked.map((name) => [name, marks.get(name)?.mark ?? NOT_TRIED]));
  for (const name of asked) {
    const { mark, why } = marks.get(name) ?? { mark: NOT_TRIED, why: reasonFor(name, kind) };
    if (mark === MARKS[0] || (mark === NOT_TRIED && !why)) continue;
    found.why[name] = String(why).slice(0, 300);
    console.log(`${name}: ${mark}: ${found.why[name].slice(0, 200)}`);
  }
}
console.log(`\n${tableOf(found)}`);

if (values.keep) {
  fs.writeFileSync(KEPT, `${JSON.stringify(found, null, 2)}\n`);
  const text = fs.readFileSync(DOCS, 'utf8');
  const [before, after] = [text.indexOf(BEGIN) + BEGIN.length, text.indexOf(END)];
  if (before < BEGIN.length || after < before) throw new Error(`${DOCS} has no place for the table`);
  fs.writeFileSync(DOCS, `${text.slice(0, before)}\n\n${tableOf(found)}\n\n${text.slice(after)}`);
}
if (values.check) {
  const kept = JSON.parse(fs.readFileSync(KEPT, 'utf8'));
  let fell = 0;
  for (const kind of ['bytecodes', 'functions']) {
    for (const [name, before] of Object.entries(kept[kind]).filter(([name]) => isAsked(name))) {
      const now = found[kind][name];
      if (!now) console.log(`gone from this build: ${name}`);
      else if (ALL_MARKS.indexOf(now) > ALL_MARKS.indexOf(before)) {
        fell++;
        console.log(`FELL: ${name} was "${before}" and is "${now}"`);
      }
    }
    const added = Object.keys(found[kind]).filter((name) => !(name in kept[kind]));
    if (added.length) console.log(`new in this build: ${added.join(', ')}`);
  }
  process.exitCode = fell ? 1 : 0;
}
