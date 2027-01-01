// How much of the work on a VM survives its next version: the same program, protected again with other opcodes, another
// order of the handlers and other names. Somebody has named the opcodes and the lines of version A. How many of these
// names find their place in version B, and how many of them the right one?
//
// Two ways to carry a name over are measured: by the number of the opcode, as somebody would who does not know that
// there is a new version, and by the formula. Whether a name came to the right place is told by the known answers.
//
//   node bench/benchmark/versions.js [NAME …] [--json FILE] [--against FILE]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { align } from '../../src/alignment.js';
import { parse, scopesOf } from '../../src/scopes.js';
import { vmOpener } from '../../src/vm-recording.js';
import { build, PROGRAMS } from '../blind/index.js';
import { WAYS } from '../blind/outer.js';
import { compile } from '../compile.js';
import { hard } from '../hard-vm.js';
import { programs } from '../programs.js';
import { caseNamed } from './cases.js';
import { runChild, watchMemory } from './child.js';
import { formulasOf, solved } from './inside.js';
import { changesSince } from './numbers.js';
import { randomProgram } from './random-programs.js';
import { blindOuter, compiledLayers, hardLayer } from './truth.js';

const SECONDS = 60;
const MEGABYTES = 1200;

/** The script with other names for everything that it declares itself. */
export function renamed(source) {
  const { variables } = scopesOf(parse(source));
  const places = variables.flatMap(({ declared, refs }, n) =>
    [...declared, ...refs].map((node) => ({ node, to: `_${(n * 7919 + 4099).toString(36)}` })),
  );
  let out = source;
  for (const { node, to } of places.sort((a, b) => b.node.start - a.node.start)) {
    out = out.slice(0, node.start) + to + out.slice(node.end);
  }
  return out;
}

// Each gives [version A, version B]: { source, layer }. `isInOrder`: instruction n of A is instruction n of B.
const ofCompiler = (code, args, options) => () => ({
  isInOrder: !options.merged && !options.junk,
  versions: [31, 32].map((seed, n) => {
    const made = compile(code, { ...options, seed });
    const source = made.source(args);
    return { source: n ? renamed(source) : source, layer: compiledLayers(made)[0] };
  }),
});
const program = (name, options) => ofCompiler(programs[name].code, programs[name].seen, options);
const random = (seed) => {
  const { code, seen } = randomProgram(seed, 4);
  return ofCompiler(code, seen, {});
};
const hardened = () => ({
  isInOrder: true,
  versions: [3, 21].map((seed, n) => {
    const made = hard(seed);
    const source = made.source({ name: 'chrome', list: [5, 9, 1000] });
    return { source: n ? renamed(source) : source, layer: hardLayer(made) };
  }),
});
const blind = (name) => () => ({
  isInOrder: false,
  versions: [1, 2].map((seed) => {
    const { code, inputs, truth } = build(name, { seed, nested: false });
    const source = `(${code})(${inputs[0].map((arg) => JSON.stringify(arg)).join(', ')})`;
    return { source, layer: blindOuter(truth.outer, WAYS) };
  }),
});
// The same bytecode behind an interpreter that another tool has rewritten.
const samples = (...names) => {
  return () => ({
    isInOrder: true,
    versions: names.map((name) => {
      const { script, seen, layers } = caseNamed(name);
      return { source: script(seen), layer: layers[0] };
    }),
  });
};

export const PAIRS = new Map([
  ['plain/fnv1a', program('fnv1a', {})],
  ['plain/sort', program('sort', {})],
  ['plain/tea', program('tea', {})],
  ['text/crc32', program('crc32', { inText: true })],
  ['merged/fnv1a', program('fnv1a', { merged: true, junk: true })],
  ['merged/sort', program('sort', { merged: true, junk: true })],
  ['random/1', random(41)],
  ['random/2', random(42)],
  ['hard', hardened],
  ['virtualizer/gcd', samples('virtualizer/gcd', 'virtualizer+confuser/gcd')],
  ['virtualizer/fnv', samples('virtualizer/fnv', 'virtualizer+confuser/fnv')],
  ...Object.keys(PROGRAMS).slice(0, 1).map((name) => [`blind/${name}`, blind(name)]), // prettier-ignore
]);

/**
 * What an opcode does, as text without the names of the interpreter, so that two versions can be compared. Undefined
 * when a way of it is not explained.
 */
export function shapeOf({ blocks }, { isExact = true } = {}) {
  const names = new Map();
  const plain = (part) => {
    if (!Array.isArray(part)) return part;
    if (!isExact && part[0] === 'num' && typeof part[1] === 'number') return ['num'];
    // A variable of the interpreter by its place in a function, and an object by the order they were made in
    if (part[0] !== 'var' && part[0] !== 'object') return part.map(plain);
    if (!names.has(part[1])) names.set(part[1], names.size);
    return [part[0], names.get(part[1])];
  };
  const ways = [];
  for (const [, some] of blocks) {
    for (const way of some) {
      if (!way.proven) return undefined;
      const { conditions, effects, calls, next, ends } = way;
      ways.push([
        ...[conditions, effects, calls, next].map(plain),
        ends && Object.entries(ends).map(([how, f]) => [how, plain(f)]),
      ]);
    }
  }
  // Undefined, texts and numbers must not become the same.
  const exact = (_, v) => {
    if (typeof v === 'string') return `'${v}`;
    return v === undefined || typeof v === 'number' ? String(v) : v;
  };
  return JSON.stringify(ways, exact);
}

/**
 * Map opcode of B -> opcode of A that does the same. First everything has to be equal, then the constants may differ,
 * which junk code gets anew each time. What two opcodes of one version do is left out.
 */
export function carriedByFormula(a, b) {
  const pairs = new Map();
  for (const isExact of [true, false]) {
    const taken = new Set(pairs.values());
    const only = ({ opcodes }, isDone) => {
      const left = [...opcodes].filter(([opcode]) => !isDone.has(opcode));
      const groups = Map.groupBy(left, ([, about]) => shapeOf(about, { isExact }));
      const alone = [...groups].filter(([shape, some]) => shape && some.length === 1);
      return new Map(alone.map(([shape, [[opcode]]]) => [shape, opcode]));
    };
    const [known, mine] = [only(a, taken), only(b, pairs)];
    for (const [shape, opcode] of mine) if (known.has(shape)) pairs.set(opcode, known.get(shape));
  }
  return pairs;
}

const nameIn = ({ instructions }) => {
  const names = new Map([...instructions.values()].map(({ number, name }) => [number, name]));
  return (opcode) => names.get(Number.parseFloat(opcode));
};

/** Of the opcodes that both versions have run: { all, right, wrong, unknown } names after they were carried over. */
export function scoreNames(pairs, a, b) {
  const [nameA, nameB] = [nameIn(a.layer), nameIn(b.layer)];
  const known = new Set([...a.explained.opcodes.keys()].map(nameA));
  const score = { all: 0, right: 0, wrong: 0, unknown: 0 };
  for (const opcode of b.explained.opcodes.keys()) {
    const from = pairs.get(opcode);
    const isKnown = known.has(nameB(opcode));
    if (from === undefined) {
      if (isKnown) score.unknown++;
    } else if (nameA(from) === nameB(opcode)) score.right++;
    else score.wrong++;
    if (isKnown) score.all++;
  }
  return score;
}

// The instructions that ran, in the order of the program, and which of A stands where one of B does.
function scoreLines(pairs, a, b) {
  const back = new Map([...pairs].map(([mine, known]) => [known, mine]));
  const listOf = ({ steps, layer }) => {
    const ran = new Map(steps.map(({ pc, opcode }) => [pc, opcode]));
    const places = [...layer.instructions.keys()].sort((x, y) => x - y);
    return places.flatMap((pc, n) => (ran.has(pc) ? [{ n, opcode: ran.get(pc) }] : []));
  };
  const [linesA, linesB] = [listOf(a), listOf(b)];
  const words = linesA.map(({ opcode }, n) => String(back.get(opcode) ?? `only A ${n}`));
  const found = align(words, linesB.map(({ opcode }) => String(opcode))); // prettier-ignore
  const right = found.filter(([x, y]) => linesA[x].n === linesB[y].n).length;
  return { all: linesB.length, right, wrong: found.length - right, unknown: linesB.length - found.length };
}

export async function compareVersions(name) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'c1-versions-'));
  try {
    const { versions, isInOrder } = PAIRS.get(name)();
    const [a, b] = await Promise.all(
      versions.map(async ({ source, layer }, n) => {
        const file = path.join(folder, `version${n}.js`);
        fs.writeFileSync(file, source);
        const vm = await vmOpener(null)(file);
        return { layer, steps: solved(vm).steps, explained: { opcodes: formulasOf(vm) } };
      }),
    );
    const inBoth = [...b.explained.opcodes.keys()].filter((opcode) => a.explained.opcodes.has(opcode));
    const byNumber = new Map(inBoth.map((opcode) => [opcode, opcode]));
    const byFormula = carriedByFormula(a.explained, b.explained);
    return {
      name,
      number: scoreNames(byNumber, a, b),
      formula: scoreNames(byFormula, a, b),
      lines: isInOrder ? scoreLines(byFormula, a, b) : null,
    };
  } finally {
    fs.rmSync(folder, { recursive: true });
  }
}

const cell = (score) => (score ? `${score.right} of ${score.all}, ${score.wrong} wrong` : 'not compared');
const row = (cells) => cells.map((text, n) => text.padEnd(n ? 22 : 18)).join(' ').trimEnd(); // prettier-ignore

async function main() {
  const options = { json: { type: 'string' }, against: { type: 'string' }, measure: { type: 'string' } };
  const { values, positionals } = parseArgs({ allowPositionals: true, options });
  if (values.measure) {
    watchMemory(MEGABYTES);
    console.log(JSON.stringify(await compareVersions(values.measure)));
    return;
  }
  const numbers = {};
  console.log(row(['VM', 'by number', 'by formula', 'lines of the program']));
  for (const name of PAIRS.keys()) {
    if (positionals.length && !positionals.some((word) => name.startsWith(word))) continue;
    const limits = { seconds: SECONDS, megabytes: MEGABYTES };
    const { lines, failed } = await runChild([import.meta.filename, '--measure', name], limits);
    const result = failed ? {} : JSON.parse(lines.at(-1));
    const cells = [result.number, result.formula, result.lines].map(cell);
    console.log(failed ? `${row([name])}  failed: ${failed}` : row([name, ...cells]));
    numbers[`version ${name} failed`] = failed ? 1 : 0;
    for (const what of ['formula', 'lines']) {
      for (const verdict of ['right', 'wrong', 'unknown']) {
        if (result[what]) numbers[`version ${name} ${what} answers ${verdict}`] = result[what][verdict];
      }
    }
  }
  if (values.json) fs.writeFileSync(values.json, `${JSON.stringify(numbers, null, 2)}\n`);
  if (!values.against) return;
  const { lines, worse } = changesSince(JSON.parse(fs.readFileSync(values.against, 'utf8')), numbers);
  console.log(`\n${lines.join('\n') || 'No number changed'}`);
  process.exitCode = worse ? 1 : 0;
}

if (import.meta.main) await main();
