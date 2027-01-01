// The whole way from the trace of a script to the code of the program of its VM: that code runs by itself and gives
// what the script gave. What the core says of each is in answers/whole-vms.json, and C1_STORE=1 writes it: a place that
// is not found any more, or a program that is not checked any more, shows there. `C1_ONLY` takes one script by name.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { inspect } from 'node:util';
import vm from 'node:vm';
import { resultOf } from '../src/run-script.js';
import { traceOf } from '../src/step-traces.js';
import { vmOf } from './analysis.js';
import { BIT_VMS, bitVm } from './bit-vms.js';
import { skip as noCore } from './built-core.js';
import { FORMS } from './frame-forms.js';
import { GIVEN } from './given-programs.js';
import { skip as noHook } from './hook.js';
import { MORE, REST, RIGHT } from './made-bodies.js';
import { KINDS } from './one-instruction.js';
import { RESULTS } from './result-programs.js';
import { OTHER_FUNCTIONS, scripts } from './vm-scripts.js';
import { handlersOf } from './walk-programs.js';

const skip = noHook || noCore;
const SURE = new Set(['checked', 'fits']);
// The program is one of two runs, or its result went into another one: that is said, and the rest has to be right.
const IS_PART = /only a part of what it did|so it did more with it/;
const ONLY = process.env.C1_ONLY;
const FILE = path.join(import.meta.dirname, 'answers', 'whole-vms.json');
const INPUT = [5, 12, 7, 30];
const AT_ONCE = 4;

/** A small VM with this handler, as `switch` of test/one-instruction.js */
const withHandler = (body, [own = '', made] = []) => {
  const source = KINDS.switch(body, own);
  return made ? made(source) : `${source}(${JSON.stringify(INPUT)}, 6, 11)`;
};
/** All scripts: [name, text] */
function* all() {
  for (const [, name, script] of scripts(1, 60)) if (script) yield [`random ${name}`, script];
  for (const [name, script] of OTHER_FUNCTIONS) yield [`functions: ${name}`, script];
  for (const [name, script] of Object.entries({ ...GIVEN, ...RESULTS })) yield [name, script];
  for (const [name, source] of Object.entries(FORMS)) yield [`frames ${name}`, `(${source})(7)`];
  for (const kind of BIT_VMS) yield [`bits ${kind}`, bitVm(kind)([3, 1, 4, 1, 5, 9, 2, 6])];
  for (const [name, body] of Object.entries(RIGHT)) yield [`makes ${name}`, withHandler(body)];
  for (const [name, [body, ...more]] of Object.entries({ ...REST, ...MORE }))
    yield [`makes: ${name}`, withHandler(body, more)];
  for (let seed = 1; seed <= 40; seed++) yield [`handlers ${seed}`, handlersOf(seed)];
}

const shown = (v) => inspect(v, { depth: 9, maxArrayLength: 300, maxStringLength: 2000, sorted: true });
/** What a script gives in a page of its own, or the error */
function gives(script) {
  try {
    return shown(vm.runInNewContext(script, {}, { timeout: 20_000 }));
  } catch (e) {
    return `throws ${e?.name}: ${e?.message}`;
  }
}
/** What became of a script: its state, and whether its program gives what the script gives */
async function readingOf(script) {
  const [records] = await traceOf(script);
  const found = await vmOf(records, { runScript: resultOf });
  if (found.isNone) return { state: 'none' };
  const { state, why = [] } = found.reading;
  return { state, why, gave: gives(found.script(1).source), should: gives(script) };
}

test(
  'every program gives what its script gave, and is known as well as before',
  { skip, timeout: 900_000 },
  async (t) => {
    const now = {};
    const wrong = [];
    const left = [...all()].filter(([name]) => !ONLY || name === ONLY);
    const one = async () => {
      for (let next = left.shift(); next; next = left.shift()) {
        const [name, script] = next;
        const { state, why, gave, should } = await readingOf(script);
        const isSame = gave === should;
        const isPart = why?.some((text) => IS_PART.test(text));
        now[name] =
          state === 'none' ? state : `${state}, ${isSame ? 'the same' : isPart ? 'a part' : 'something else'}`;
        if (!isSame && !isPart && SURE.has(state)) wrong.push(`${name}: ${gave}\n  and not ${should}\n${why}`);
        if (ONLY) t.diagnostic(`${script}\n${now[name]}: ${gave}\n  and not ${should}\n${why}`);
      }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, one));
    assert.deepEqual(wrong, []);
    const count = Object.groupBy(Object.values(now), (v) => v);
    t.diagnostic(Object.entries(count).map(([v, some]) => `${some.length} ${v}`).join('; ')); // prettier-ignore
    if (ONLY) return;
    if (process.env.C1_STORE) fs.writeFileSync(FILE, `${JSON.stringify(Object.fromEntries(Object.entries(now).sort()), null, 1)}\n`); // prettier-ignore
    assert.deepEqual(now, JSON.parse(fs.readFileSync(FILE, 'utf8')));
  },
);
