// Whether a program gives what a made-up run gave, asked of core/src/trial/on_recorded.rs through c1-compare. It
// takes a script of its own to record a run with one certain gap, such as a length that nobody saw. Here it is a line.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Ref } from './analysis.js';
import { programOf } from './built-core.js';
import { told } from './told-programs.js';

// The program for a caller that gives every parameter. In a trace each is an argument then, and nothing else.
const HEADING = /^function vm\(.*\) \{(?: \/\/ .*)?$/m;
const GIVEN = /^ {2}\[.*\] = Object\.assign\(\[.*\], arguments\);.*\n/m;
const withoutDefaults = (code, params) =>
  code.replace(HEADING, () => `function vm(${params.map(({ name }) => name).join(', ')}) {`).replace(GIVEN, '');

const FEWER = 'JavaScript asked for fewer scripts'; // What c1-compare says when it has no answer for the next script

function asked(line) {
  const folder = mkdtempSync(path.join(tmpdir(), 'c1-made-up-'));
  const file = path.join(folder, 'line');
  try {
    writeFileSync(file, JSON.stringify(line));
    return JSON.parse(
      execFileSync(programOf('c1-compare'), ['made-up', file], { encoding: 'utf8', maxBuffer: 1 << 28 }),
    );
  } finally {
    rmSync(folder, { recursive: true });
  }
}
/**
 * { verdict, why, detail } for the function `vm` in `code` with the parameters `params`, each { name, value }, and with
 * `cells` in the objects that it begins with. The run gave `gave`. In its one step it read `reads` and called `calls`,
 * each { f, v, callee, given }: the formula, what it gave, what was called, and the numbers of what that was given.
 * `aside` is what was seen beside it, and `left` what the script read later of it. All of these are pairs of a place
 * such as `7.0` and a value. `globals`: names of objects of the browser. `unseen`: values that something wrote without
 * being seen. An object is a Ref, and so is a text of `length` letters that is recorded up to `about`. `runScript`:
 * see src/run-script.js.
 */
export async function checkedOn(program, run, runScript) {
  const { code, params = [], cells = [] } = program;
  const { gave, reads = [], calls = [], aside = [], left = [], globals = [], unseen = [] } = run;
  const objects = new Map();
  const value = (v) => {
    if (typeof v === 'symbol') return { x: 0 };
    if (!(v instanceof Ref)) return told(v);
    objects.set(v.id, v);
    return v.what === 'text' ? { c: v.id } : { o: v.id };
  };
  const pairs = (all) => all.map(([place, v]) => [place, value(v)]);
  const stretch = {
    ...{ at: '1', path: '', asks: [], effects: [], aliases: [], known: [], reads: pairs(reads), aside: pairs(aside) },
    calls: calls.map(({ f = ['const', 0], v, callee, given = [] }) => [f, value(v), { callee: value(callee), given }]),
  };
  const ofRun = { left: left.map(([at]) => at), outputs: left.map(([, v]) => ['const', value(v)]) };
  const line = {
    runs: [{ from: 0, until: 9, entry: 0, memory: { u: 0 }, gave: value(gave), ...ofRun }],
    steps: [{ kind: '1', opcode: 1, pc: 0, next: 1, run: 0, at: 1, stretches: [stretch] }],
    ...{ globals, unseen: unseen.map(value) },
  };
  const made = {
    ...{ code, bare: withoutDefaults(code, params), cells: pairs(cells) },
    params: params.map(({ name, value: v }) => [name, value(v), false, null]),
  };
  const of = (...what) => [...objects.values()].filter((one) => what.includes(one.what)).map(({ id }) => id);
  const sets = { arrays: of('Array'), plain: of('object'), code: of('function', 'native', 'bound') };
  const cuts = [...objects.values()].filter((one) => one.what === 'text');
  const kinds = [...objects.values()].map(({ id, what, about }) => [id, what, `${about}`]);
  const more = { ...sets, kinds, cuts: cuts.map(({ id, length, about }) => ({ id, length, text: about })) };
  const answers = [];
  for (;;) {
    const [scripts, said] = asked({ ...line, ...more, made: { ...made, answers } });
    if (Array.isArray(said)) {
      const [verdict, why, detail] = said;
      return { verdict, why, detail };
    }
    if (said.fault !== FEWER) throw new Error(said.fault);
    const how = {};
    answers.push((await runScript(scripts.at(-1), how)) ?? how.why ?? 'failed');
  }
}
